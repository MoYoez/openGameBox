package collab

import (
	"context"
	"fmt"
	"log"
	"strings"
	"unicode/utf8"

	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/MoYoez/openGameBox/internal/projects"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func (s *Service) finish(ctx context.Context, t *Task, r wire.Report) error {
	why, proposal, err := s.outcome(ctx, t, r)
	if err != nil {
		return err
	}
	t.State = "succeeded"
	t.Permission = nil
	t.Question = nil
	if why != "" {
		t.State = "failed"
		t.ErrorMessage = why
	}
	if r.Stopped {
		t.State = "stopped"
	}
	var reply, opened, activity Message
	var title Task
	var renamed bool
	e := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var err error
		if t.Kind == "plan" {
			if reply, err = closePlan(tx, t, r, why, proposal); err != nil {
				return err
			}
		}
		// A task that opens a branch records it with its first commit; a turn that only talked opens none.
		if t.ResultVersionID != "" && t.Branch != "" && t.ExpectedTip == "" {
			opened = systemMessage(t.ProjectID, t.ConversationID, SystemEvent{Kind: "branch", Branch: t.Branch, VersionID: t.BaseVersionID})
			if err = tx.Create(&opened).Error; err != nil {
				return err
			}
		}
		if why == "" {
			if activity, renamed, err = succeeded(tx, t, r); err != nil {
				return err
			}
			if title, err = queueTitle(tx, t); err != nil {
				return err
			}
		}
		if err = touchConversation(tx, t.ConversationID, ""); err != nil {
			return err
		}
		if t.ToolSession != "" {
			if err = tx.Delete(&auth.Session{}, "token = ?", t.ToolSession).Error; err != nil {
				return err
			}
		}
		return tx.Save(t).Error
	})
	if e != nil {
		return e
	}
	if t.Kind == "title" && why == "" {
		s.conversationUpdated(ctx, t.ProjectID, t.ConversationID)
	}
	if renamed {
		s.projectRenamed(ctx, t.ProjectID)
	}
	if title.ID != 0 {
		s.created(ctx, &title)
	}
	if opened.ID != 0 {
		s.publish(t.ProjectID, "message.created", opened)
	}
	if activity.ID != 0 {
		s.publish(t.ProjectID, "message.created", activity)
	}
	s.conversationUpdated(ctx, t.ProjectID, t.ConversationID)
	if reply.ID != 0 {
		s.publish(t.ProjectID, "message.updated", reply)
	}
	s.publish(t.ProjectID, "task.updated", t)
	if t.ResultVersionID != "" {
		s.publish(t.ProjectID, "versions.changed", gin.H{})
	}
	if why == "" || r.Overflow {
		// After an overflow the conversation is compacted at once, so "go on" starts with room to spare.
		if _, err := s.startCompact(ctx, s.db.WithContext(ctx), projects.Conversation{ID: t.ConversationID, ProjectID: t.ProjectID}, !r.Overflow); err != nil {
			log.Printf("compact conversation %d: %v", t.ConversationID, err)
		}
	}
	if r.Overflow && (t.Kind == "build" || t.Kind == "target") {
		if err := s.continueTurn(ctx, *t); err != nil {
			log.Printf("continue task %d: %v", t.ID, err)
		}
	}
	return nil
}

// outcome is why the task failed, empty when it succeeded. It names the branch the Agent opened and keeps
// the version the task made; an Agent-mode turn that proposes a plan becomes a plan task, with the proposal.
func (s *Service) outcome(ctx context.Context, t *Task, r wire.Report) (why, proposal string, err error) {
	why = strings.TrimSpace(r.Error)
	if r.Stopped {
		why = stoppedMessage
	}
	if t.Branch == "" && r.Branch != "" {
		if !namedBranch(r.Branch, t.BranchNumber) {
			return "", "", fmt.Errorf("Harness 报的分支名 %q 不合规", r.Branch)
		}
		t.Branch = r.Branch
	}
	if r.Overflow {
		why = overflowMessage + "，这一轮还没有改动。"
		if r.Progress != "" {
			why = overflowMessage + "，已保存进度 " + r.Progress[:7] + "。"
			t.ResultVersionID = r.Progress
		}
	}
	if why != "" {
		return why, "", nil
	}
	switch t.Kind {
	case "compact":
		if !r.Summary.Valid() {
			why = "Agent 返回的摘要缺少 goal、decisions、done、open 或 files。"
		}
	case "title":
		if r.Title == "" || utf8.RuneCountInString(r.Title) > titleLimit {
			why = fmt.Sprintf("Agent 起的标题为空或超过 %d 个字。", titleLimit)
		}
	case "rebuild":
		why = accept(t, r.VersionID, s.verifyRebuild(ctx, t, r.VersionID))
	case "git":
		why = accept(t, r.VersionID, s.verifyResult(ctx, t, r.VersionID))
	case "build", "target":
		// An Agent-mode build or a targeted edit may answer without changing the project.
		if r.VersionID != "" {
			why = accept(t, r.VersionID, s.verifyResult(ctx, t, r.VersionID))
		} else if t.Kind == "build" && t.MessageID != nil {
			proposal, err = s.proposal(ctx, t)
		}
	}
	return why, proposal, err
}

// accept keeps the version the task made once check passed, or says why it did not.
func accept(t *Task, version string, check error) string {
	if check != nil {
		return check.Error()
	}
	t.ResultVersionID = version
	return ""
}

// proposal is what an Agent-mode turn that changed nothing proposes when its reply ends with the proposal
// marker; the task then becomes a plan for the author to review.
func (s *Service) proposal(ctx context.Context, t *Task) (string, error) {
	var m Message
	if err := s.db.WithContext(ctx).Take(&m, "id = ?", *t.MessageID).Error; err != nil {
		return "", err
	}
	text := strings.TrimSpace(m.Text)
	if m.Mode == nil || *m.Mode != "agent" || !strings.HasSuffix(text, wire.ProposalMarker) || m.Plan == nil || len(m.Plan.Entries) == 0 {
		return "", nil
	}
	t.Kind = "plan"
	return strings.TrimSpace(strings.TrimSuffix(text, wire.ProposalMarker)), nil
}

// closePlan settles the reply of a plan task: ready with the plan the Agent made, or failed.
func closePlan(tx *gorm.DB, t *Task, r wire.Report, why, proposal string) (Message, error) {
	var reply Message
	if err := tx.Take(&reply, "id = ?", t.MessageID).Error; err != nil {
		return reply, err
	}
	if why != "" {
		reply.Plan.State = "failed"
		return reply, tx.Save(&reply).Error
	}
	reply.Plan.State = "ready"
	if proposal != "" {
		reply.Text, reply.Plan.Summary, reply.Parts = proposal, proposal, nil
	}
	if r.Plan != nil {
		// The streamed text is the raw JSON the plan was parsed from.
		reply.Text = ""
		reply.Plan.Summary, reply.Plan.Entries, reply.Plan.Risks, reply.Plan.Acceptance = r.Plan.Summary, r.Plan.Entries, r.Plan.Risks, r.Plan.Acceptance
	}
	// The Agent judged that this turn needed no plan and answered in words.
	if len(reply.Plan.Entries) == 0 {
		reply.Plan = nil
	}
	return reply, tx.Save(&reply).Error
}

// succeeded records what a successful task did: the summary, git operation or commit it adds to the
// conversation, or the title it gives the conversation, and the project too while that is named after the idea.
func succeeded(tx *gorm.DB, t *Task, r wire.Report) (Message, bool, error) {
	var event SystemEvent
	switch t.Kind {
	case "title":
		renamed, err := retitle(tx, t, r.Title)
		return Message{}, renamed, err
	case "compact":
		event = SystemEvent{Kind: "summary", Summary: r.Summary, CoversUntil: t.CoversUntil}
	case "git":
		event = SystemEvent{Kind: "git", Branch: t.Branch, VersionID: t.ResultVersionID, SubjectID: t.SubjectID, Operation: t.Operation}
	case "build", "target":
		if t.ResultVersionID == "" {
			return Message{}, false, nil
		}
		event = SystemEvent{Kind: "commit", Branch: t.Branch, VersionID: t.ResultVersionID}
	default:
		return Message{}, false, nil
	}
	activity := systemMessage(t.ProjectID, t.ConversationID, event)
	if err := tx.Create(&activity).Error; err != nil {
		return activity, false, err
	}
	if event.Kind == "summary" {
		return activity, false, tx.Model(&projects.Conversation{}).Where("id = ?", t.ConversationID).Update("summary_message_id", activity.ID).Error
	}
	return activity, false, nil
}

// retitle names the conversation. A project created from an idea is named after the idea's first line until
// the author renames it; the first conversation's title replaces that name.
func retitle(tx *gorm.DB, t *Task, title string) (bool, error) {
	if err := tx.Model(&projects.Conversation{}).Where("id = ?", t.ConversationID).Update("title", title).Error; err != nil {
		return false, err
	}
	var project projects.Project
	var first Message
	if err := tx.Take(&project, "id = ?", t.ProjectID).Error; err != nil {
		return false, err
	}
	if err := tx.Where("conversation_id = ? AND reply_to_id IS NULL AND event IS NULL", t.ConversationID).Order("id").Take(&first).Error; err != nil {
		return false, err
	}
	idea, _, _ := strings.Cut(strings.TrimSpace(first.Text), "\n")
	if project.Name != strings.TrimSpace(idea) {
		return false, nil
	}
	return true, tx.Model(&project).Update("name", title).Error
}

// queueTitle asks the same Agent for a short title once the conversation's first turn has finished.
func queueTitle(tx *gorm.DB, t *Task) (Task, error) {
	if t.Kind != "build" && t.Kind != "plan" && t.Kind != "target" {
		return Task{}, nil
	}
	var asked int64
	if err := tx.Model(&Task{}).Where("conversation_id = ? AND kind = ?", t.ConversationID, "title").Count(&asked).Error; err != nil {
		return Task{}, err
	}
	if asked > 0 {
		return Task{}, nil
	}
	title := Task{Kind: "title", ProjectID: t.ProjectID, ConversationID: t.ConversationID, HarnessID: t.HarnessID, AgentID: t.AgentID, State: "queued",
		BaseVersionID: t.BaseVersionID, ToolCalls: []ToolCallRecord{}, Options: t.Options, PermissionMode: t.PermissionMode}
	return title, tx.Create(&title).Error
}

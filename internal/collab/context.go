package collab

import (
	"context"
	"errors"
	"log"
	"strings"
	"unicode/utf8"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/projects"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/bytedance/sonic"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// A summary can finish after new messages arrive. Its coverage, not its message ID,
// determines which messages still have to be included.
func (s *Service) contextHistory(db *gorm.DB, conversation, until, exclude uint64) (history []wire.History, chars int, last uint64, err error) {
	var conv projects.Conversation
	if err = db.Take(&conv, "id = ?", conversation).Error; err != nil {
		return
	}
	var covered uint64
	if conv.SummaryMessageID != nil {
		var summary Message
		if err = db.Take(&summary, "id = ?", conv.SummaryMessageID).Error; err != nil {
			return
		}
		if until == 0 || summary.Event.CoversUntil <= until {
			covered = summary.Event.CoversUntil
			var txt string
			txt, err = sonic.MarshalString(summary.Event.Summary)
			if err != nil {
				return
			}
			history = append(history, wire.History{Author: "system", Text: "对话摘要\n" + txt})
		}
	}
	q := db.Where("conversation_id = ? AND id > ?", conversation, covered)
	if until != 0 {
		q = q.Where("id <= ?", until)
	}
	var messages []Message
	if err = q.Order("id").Find(&messages).Error; err != nil {
		return
	}
	for _, m := range messages {
		if m.ID == exclude || m.Event != nil && m.Event.Kind == "summary" {
			continue
		}
		text := m.Text
		if m.Event != nil || len(m.Attachments) > 0 || len(m.Targets) > 0 || m.Plan != nil {
			var details string
			details, err = sonic.MarshalString(struct {
				Event       *SystemEvent      `json:"event,omitempty"`
				Plan        *wire.Plan        `json:"plan,omitempty"`
				Attachments []wire.Attachment `json:"attachments,omitempty"`
				Targets     []wire.TargetNote `json:"targets,omitempty"`
			}{m.Event, m.Plan, m.Attachments, m.Targets})
			if err != nil {
				return
			}
			text = strings.TrimSpace(text + "\n" + details)
		}
		if text == "" {
			continue
		}
		history = append(history, wire.History{Author: m.Author.Kind, Text: text})
		chars += utf8.RuneCountInString(text)
		last = m.ID
	}
	return
}
func (s *Service) assignmentHistory(ctx context.Context, db *gorm.DB, t Task, until, exclude uint64) ([]wire.History, error) {
	history, _, _, err := s.contextHistory(db, t.ConversationID, until, exclude)
	if err != nil {
		return nil, err
	}
	commits, err := s.repos.RecentLog(ctx, t.ProjectID, t.BaseVersionID)
	if err != nil {
		return nil, err
	}
	return append(history, wire.History{Author: "git", Text: commits}), nil
}
func (s *Service) compactConversation(c *gin.Context) {
	id, err := requestConversation(c)
	if err != nil {
		api.Abort(c, err)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ctx := c.Request.Context()
	db := s.db.WithContext(ctx)
	conv, err := findConversation(db, projectID(c), id)
	if err != nil {
		api.Abort(c, err)
		return
	}
	t, err := s.startCompact(ctx, db, conv, false)
	if err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, 201, t)
}
func (s *Service) startCompact(ctx context.Context, db *gorm.DB, conv projects.Conversation, automatic bool) (*Task, error) {
	// Automatic compaction waits until the conversation is idle, so it never summarizes around a turn still in progress.
	if automatic {
		var active int64
		if err := db.Model(&Task{}).Where("conversation_id = ? AND state IN ?", conv.ID, []string{"queued", "running"}).Count(&active).Error; err != nil {
			return nil, err
		}
		if active > 0 {
			return nil, nil
		}
	}
	var pendingReply struct{ ID *uint64 }
	err := db.Model(&Task{}).Select("MIN(message_id) AS id").Where("conversation_id = ? AND state IN ? AND message_id IS NOT NULL", conv.ID, []string{"queued", "running"}).Scan(&pendingReply).Error
	if err != nil {
		return nil, err
	}
	var until uint64
	if pendingReply.ID != nil {
		until = *pendingReply.ID - 1
	}
	_, chars, last, err := s.contextHistory(db, conv.ID, until, 0)
	if err != nil {
		return nil, err
	}
	if automatic && chars <= s.compactAfter {
		return nil, nil
	}
	if last == 0 {
		return nil, emptyConversation
	}
	var pending int64
	if err = db.Model(&Task{}).Where("conversation_id = ? AND kind = ? AND state IN ?", conv.ID, "compact", []string{"queued", "running"}).Count(&pending).Error; err != nil {
		return nil, err
	}
	if pending > 0 {
		if automatic {
			return nil, nil
		}
		return nil, compactPending
	}
	var previous Task
	err = db.Where("conversation_id = ? AND kind <> ?", conv.ID, "compact").Order("id DESC").Take(&previous).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, emptyConversation
	}
	if err != nil {
		return nil, err
	}
	if _, err = s.selected(previous.HarnessID, previous.AgentID); err != nil {
		return nil, err
	}
	base := previous.BaseVersionID
	if previous.ResultVersionID != "" {
		base = previous.ResultVersionID
	}
	t := Task{Kind: "compact", ProjectID: conv.ProjectID, ConversationID: conv.ID, HarnessID: previous.HarnessID, AgentID: previous.AgentID, State: "queued", CoversUntil: last, BaseVersionID: base, ToolCalls: []ToolCallRecord{}, Options: previous.Options, PermissionMode: previous.PermissionMode}
	if err = db.Create(&t).Error; err != nil {
		return nil, err
	}
	s.created(ctx, &t)
	return &t, nil
}
func (s *Service) mergeEvent(ctx context.Context, project uint64, version string) error {
	var conv projects.Conversation
	var event Message
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var err error
		if conv, err = latestConversation(tx, project); err != nil {
			return err
		}
		event = systemMessage(project, conv.ID, SystemEvent{Kind: "merge", Branch: "main", VersionID: version})
		if err := tx.Create(&event).Error; err != nil {
			return err
		}
		return touchConversation(tx, conv.ID, "")
	})
	if err == nil {
		s.publish(project, "message.created", event)
		s.conversationUpdated(ctx, project, conv.ID)
	}
	return err
}
func (s *Service) conversationUpdated(ctx context.Context, project, id uint64) {
	var conv projects.Conversation
	if err := s.db.WithContext(ctx).Take(&conv, "id = ?", id).Error; err != nil {
		log.Printf("publish conversation %d: %v", id, err)
		return
	}
	s.publish(project, "conversation.updated", conv)
}

func (s *Service) projectRenamed(ctx context.Context, id uint64) {
	var p projects.Project
	if err := s.db.WithContext(ctx).Take(&p, "id = ?", id).Error; err != nil {
		log.Printf("publish project %d: %v", id, err)
		return
	}
	sha, err := s.repos.Main(ctx, id)
	if err != nil {
		log.Printf("publish project %d: %v", id, err)
		return
	}
	s.ProjectUpdated(projects.Detail{Project: p, CurrentVersionID: sha})
}

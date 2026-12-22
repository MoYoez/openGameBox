package collab

import (
	"context"
	"errors"
	"net/http"
	"strconv"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const stoppedMessage = "已停止。"

// titleLimit is the longest conversation title, in characters.
const titleLimit = 20

var (
	missingTask = api.Problem{Status: http.StatusNotFound, Message: "未找到该任务。"}
	taskOver    = api.Problem{Status: http.StatusConflict, Message: "这个任务已经结束。"}
)

// stopTask ends a task the author no longer wants. A task still waiting in the core ends
// at once; a task handed to its Harness is stopped there and reported back as finished.
func (s *Service) stopTask(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("taskId"), 10, 64)
	if err != nil {
		api.Abort(c, missingTask)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ctx := c.Request.Context()
	var t Task
	err = s.db.WithContext(ctx).Take(&t, "id = ? AND project_id = ?", id, projectID(c)).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		api.Abort(c, missingTask)
		return
	}
	if err != nil {
		api.Abort(c, err)
		return
	}
	if t.State != "queued" && t.State != "running" {
		api.Abort(c, taskOver)
		return
	}
	if p := s.peers[t.HarnessID]; p != nil && p.online && p.assigned == t.ID {
		if err := wire.Send(p.ws, "task.stop", wire.Report{TaskID: t.ID}); err != nil {
			api.Abort(c, err)
			return
		}
		api.Success(c, http.StatusAccepted, t)
		return
	}
	if err := s.finish(ctx, &t, wire.Report{TaskID: t.ID, Stopped: true}); err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, t)
}

var (
	rebuildNotTip = api.Problem{Status: http.StatusConflict, Message: "只能重新构建分支上最新的一版。"}
	rebuildDone   = api.Problem{Status: http.StatusConflict, Message: "这一版已经可以试玩。"}
)

// rebuildTask builds the play output of a committed version again, without the Agent and without a new commit.
// The version must be the tip of main or of a feature branch, which is where the core accepts its output.
func (s *Service) rebuildTask(ctx context.Context, t *Task, version string) error {
	sha, err := s.repos.CommitID(ctx, t.ProjectID, version)
	if err != nil {
		return err
	}
	playable, err := s.repos.HasArtifact(t.ProjectID, sha)
	if err != nil {
		return err
	}
	if playable {
		return rebuildDone
	}
	branch, err := s.repos.DraftAt(ctx, t.ProjectID, sha)
	if err != nil {
		return err
	}
	main, err := s.repos.Main(ctx, t.ProjectID)
	if err != nil {
		return err
	}
	if branch == "" && sha == main {
		branch = "main"
	}
	if branch == "" {
		return rebuildNotTip
	}
	t.BaseVersionID, t.SubjectID, t.Branch, t.ExpectedTip = sha, sha, branch, sha
	return nil
}

func (s *Service) verifyRebuild(ctx context.Context, t *Task, sha string) error {
	if sha != t.BaseVersionID {
		return errors.New("Harness 返回的版本与要重新构建的不一致。")
	}
	playable, err := s.repos.HasArtifact(t.ProjectID, sha)
	if err != nil {
		return err
	}
	if !playable {
		return errors.New("任务的试玩产物尚未上传。")
	}
	return nil
}

// overflowMessage starts the error of a turn that ran out of context; the turn goes on by itself after compaction.
const overflowMessage = "上下文用完了"

// continuePrompt is the request of the turn that goes on after an overflow, on the summary and the saved progress.
const continuePrompt = "上一轮做到一半时上下文用完了，已做的改动已经保存在当前版本里。先看看现在的工程状态，再接着把还没完成的部分做完，不要重做已经完成的部分。"

// continueTurn queues, behind the compaction that follows an overflow, a turn that picks up where t ran out of
// context. A continuation that runs out again is left for the author to resume.
func (s *Service) continueTurn(ctx context.Context, t Task) error {
	db := s.db.WithContext(ctx)
	var reply, request Message
	if err := db.Take(&reply, "id = ?", *t.MessageID).Error; err != nil {
		return err
	}
	if err := db.Take(&request, "id = ?", *reply.ReplyToID).Error; err != nil {
		return err
	}
	if request.Event != nil && request.Event.Kind == "continue" {
		return nil
	}
	agent, err := s.selected(t.HarnessID, t.AgentID)
	if err != nil {
		return err
	}
	base := t.BaseVersionID
	if t.ResultVersionID != "" {
		base = t.ResultVersionID
	}
	mode := "agent"
	m := systemMessage(t.ProjectID, t.ConversationID, SystemEvent{Kind: "continue", Resumes: t.ID})
	// The request's author stays the one whose library assets the turn may use.
	m.Text, m.Author.AuthorID = continuePrompt, request.Author.AuthorID
	next := Message{ProjectID: t.ProjectID, ConversationID: t.ConversationID, Author: MessageAuthor{Kind: "agent", Name: agent.Name, HarnessID: t.HarnessID, AgentID: agent.ID}, Mode: &mode, Attachments: []wire.Attachment{}, Targets: []wire.TargetNote{}}
	task := Task{Kind: "build", ProjectID: t.ProjectID, ConversationID: t.ConversationID, HarnessID: t.HarnessID, AgentID: t.AgentID, State: "queued", BaseVersionID: base, Options: t.Options, PermissionMode: t.PermissionMode, Plain: t.Plain}
	err = db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&m).Error; err != nil {
			return err
		}
		next.ReplyToID = &m.ID
		if err := tx.Create(&next).Error; err != nil {
			return err
		}
		task.MessageID = &next.ID
		if err := s.branch(ctx, tx, &task, ""); err != nil {
			return err
		}
		return s.storeTask(tx, &task)
	})
	if err != nil {
		return err
	}
	s.created(ctx, &task, m, next)
	return nil
}

// compactBeforeTurn is the share of the Agent's context window past which a conversation is compacted before its next turn.
const compactBeforeTurn = 0.8

// compactBeforeTurn starts a compaction ahead of a new turn when the Agent's context is nearly full.
// The compaction is queued first, so the turn runs on the summary.
func (s *Service) compactBeforeTurn(ctx context.Context, project, conversation uint64) error {
	db := s.db.WithContext(ctx)
	conv, err := findConversation(db, project, conversation)
	if err != nil {
		return err
	}
	if conv.Usage == nil || conv.Usage.Limit == 0 || float64(conv.Usage.Used) < compactBeforeTurn*float64(conv.Usage.Limit) {
		return nil
	}
	var pending int64
	if err := db.Model(&Task{}).Where("conversation_id = ? AND kind = ? AND state IN ?", conv.ID, "compact", []string{"queued", "running"}).Count(&pending).Error; err != nil {
		return err
	}
	if pending > 0 {
		return nil
	}
	_, err = s.startCompact(ctx, db, conv, false)
	return err
}

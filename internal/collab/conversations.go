package collab

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/projects"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const conversationTitleLength = 40

var conversationMissing = api.Problem{Status: 404, Message: "未找到该对话。"}
var conversationTitleRequired = api.Problem{Status: 400, Message: "对话标题不能为空。"}
var summaryMissing = api.Problem{Status: 409, Message: "请先压缩来源对话，再从摘要继续。"}
var emptyConversation = api.Problem{Status: 409, Message: "对话里还没有可压缩的消息。"}
var compactPending = api.Problem{Status: 409, Message: "这段对话正在压缩。"}

func firstTitle(m Message) string {
	text := strings.TrimSpace(m.Text)
	if text == "" {
		for _, n := range m.Targets {
			if n.Comment != "" {
				text = n.Comment
				break
			}
		}
	}
	chars := []rune(text)
	return string(chars[:min(len(chars), conversationTitleLength)])
}
func findConversation(db *gorm.DB, project, id uint64) (projects.Conversation, error) {
	var conv projects.Conversation
	q := db.Where("project_id = ?", project)
	if id != 0 {
		q = q.Where("id = ?", id)
	}
	err := q.Order("id").Take(&conv).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		err = conversationMissing
	}
	return conv, err
}
func requestConversation(c *gin.Context) (uint64, error) {
	id, err := strconv.ParseUint(c.Param("conversationId"), 10, 64)
	if err != nil || id == 0 {
		return 0, conversationMissing
	}
	return id, nil
}
func touchConversation(db *gorm.DB, id uint64, title string) error {
	values := map[string]any{"updated_at": db.NowFunc()}
	if title != "" {
		values["title"] = gorm.Expr("CASE WHEN title = '' THEN ? ELSE title END", title)
	}
	return db.Model(&projects.Conversation{}).Where("id = ?", id).Updates(values).Error
}
func (s *Service) migrateConversations() error {
	var ids []uint64
	if err := s.db.Model(&projects.Project{}).Where("NOT EXISTS (SELECT 1 FROM conversations WHERE conversations.project_id = projects.id)").Pluck("id", &ids).Error; err != nil {
		return err
	}
	for _, id := range ids {
		err := s.db.Transaction(func(tx *gorm.DB) error {
			conv := projects.Conversation{ProjectID: id}
			var first []Message
			if err := tx.Where("project_id = ? AND reply_to_id IS NULL", id).Order("id").Limit(1).Find(&first).Error; err != nil {
				return err
			}
			if len(first) > 0 {
				conv.Title = firstTitle(first[0])
				conv.CreatedAt = first[0].CreatedAt
			}
			if err := tx.Create(&conv).Error; err != nil {
				return err
			}
			for _, model := range []any{&Message{}, &Task{}} {
				if err := tx.Model(model).Where("project_id = ? AND conversation_id = 0", id).UpdateColumn("conversation_id", conv.ID).Error; err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			return err
		}
	}
	return nil
}
func (s *Service) listMessages(c *gin.Context) {
	var cid uint64
	if q, ok := c.GetQuery("conversation"); ok {
		var err error
		cid, err = strconv.ParseUint(q, 10, 64)
		if err != nil || cid == 0 {
			api.Abort(c, conversationMissing)
			return
		}
	}
	db := s.db.WithContext(c.Request.Context())
	conv, err := findConversation(db, projectID(c), cid)
	if err != nil {
		api.Abort(c, err)
		return
	}
	items := []Message{}
	if err = db.Where("conversation_id = ?", conv.ID).Order("id").Find(&items).Error; err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, items)
}
func (s *Service) listConversations(c *gin.Context) {
	items := []projects.Conversation{}
	err := s.db.WithContext(c.Request.Context()).Where("project_id = ?", projectID(c)).Order("pinned DESC,updated_at DESC,id DESC").Find(&items).Error
	if err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, items)
}
func (s *Service) newConversation(c *gin.Context) {
	var in struct {
		SeedID *uint64 `json:"seedId"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	conv := projects.Conversation{ProjectID: projectID(c), SeedID: in.SeedID}
	var seed Message
	err := s.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&conv).Error; err != nil {
			return err
		}
		if in.SeedID == nil {
			return nil
		}
		if *in.SeedID == 0 {
			return conversationMissing
		}
		from, err := findConversation(tx, conv.ProjectID, *in.SeedID)
		if err != nil {
			return err
		}
		if from.SummaryMessageID == nil {
			return summaryMissing
		}
		if err = tx.Take(&seed, "id = ?", from.SummaryMessageID).Error; err != nil {
			return err
		}
		seed.ID = 0
		seed.CreatedAt = time.Time{}
		seed.ConversationID = conv.ID
		if err = tx.Create(&seed).Error; err != nil {
			return err
		}
		return tx.Model(&conv).Update("summary_message_id", seed.ID).Error
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	s.publish(conv.ProjectID, "conversation.created", conv)
	if seed.ID != 0 {
		s.publish(conv.ProjectID, "message.created", seed)
	}
	api.Success(c, 201, conv)
}
func (s *Service) renameConversation(c *gin.Context) {
	id, err := requestConversation(c)
	if err != nil {
		api.Abort(c, err)
		return
	}
	var in struct {
		Title string `json:"title"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		api.Abort(c, conversationTitleRequired)
		return
	}
	db := s.db.WithContext(c.Request.Context())
	conv, err := findConversation(db, projectID(c), id)
	if err == nil {
		err = db.Model(&conv).Update("title", title).Error
	}
	if err != nil {
		api.Abort(c, err)
		return
	}
	s.publish(conv.ProjectID, "conversation.updated", conv)
	api.Success(c, 200, conv)
}
func systemMessage(project, conversation uint64, event SystemEvent) Message {
	return Message{ProjectID: project, ConversationID: conversation, Author: MessageAuthor{Kind: "system", Name: "系统"}, Event: &event, Attachments: []wire.Attachment{}, Targets: []wire.TargetNote{}}
}
func (s *Service) storeTask(tx *gorm.DB, t *Task, branch *Message) error {
	t.ToolCalls = []ToolCallRecord{}
	if err := tx.Create(t).Error; err != nil {
		return err
	}
	if t.Branch != "" && t.ExpectedTip == "" {
		*branch = systemMessage(t.ProjectID, t.ConversationID, SystemEvent{Kind: "branch", Branch: t.Branch, VersionID: t.BaseVersionID})
		if err := tx.Create(branch).Error; err != nil {
			return err
		}
	}
	return touchConversation(tx, t.ConversationID, "")
}

var (
	conversationWorking = api.Problem{Status: http.StatusConflict, Message: "这个对话还有任务在进行，先停止再删除。"}
	lastConversation    = api.Problem{Status: http.StatusConflict, Message: "项目至少要保留一个对话。"}
)

func (s *Service) pinConversation(c *gin.Context) {
	id, err := requestConversation(c)
	if err != nil {
		api.Abort(c, err)
		return
	}
	var in struct {
		Pinned bool `json:"pinned"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	db := s.db.WithContext(c.Request.Context())
	conv, err := findConversation(db, projectID(c), id)
	if err == nil {
		err = db.Model(&conv).UpdateColumn("pinned", in.Pinned).Error
	}
	if err != nil {
		api.Abort(c, err)
		return
	}
	conv.Pinned = in.Pinned
	s.publish(conv.ProjectID, "conversation.updated", conv)
	api.Success(c, 200, conv)
}

// deleteConversation removes a conversation with its messages and tasks. The versions it made stay in Git.
func (s *Service) deleteConversation(c *gin.Context) {
	id, err := requestConversation(c)
	if err != nil {
		api.Abort(c, err)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	db := s.db.WithContext(c.Request.Context())
	conv, err := findConversation(db, projectID(c), id)
	if err != nil {
		api.Abort(c, err)
		return
	}
	var working, total int64
	if err := db.Model(&Task{}).Where("conversation_id = ? AND state IN ?", id, []string{"queued", "running"}).Count(&working).Error; err != nil {
		api.Abort(c, err)
		return
	}
	if err := db.Model(&projects.Conversation{}).Where("project_id = ?", conv.ProjectID).Count(&total).Error; err != nil {
		api.Abort(c, err)
		return
	}
	switch {
	case working > 0:
		api.Abort(c, conversationWorking)
		return
	case total == 1:
		api.Abort(c, lastConversation)
		return
	}
	err = db.Transaction(func(tx *gorm.DB) error {
		for _, model := range []any{&Task{}, &Message{}} {
			if err := tx.Where("conversation_id = ?", id).Delete(model).Error; err != nil {
				return err
			}
		}
		return tx.Delete(&conv).Error
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	s.publish(conv.ProjectID, "conversation.deleted", gin.H{"id": id})
	api.Success(c, 200, conv)
}

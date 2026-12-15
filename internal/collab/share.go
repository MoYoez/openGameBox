package collab

import (
	"crypto/rand"
	"errors"
	"net/http"
	"time"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/MoYoez/openGameBox/internal/projects"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// ConversationShare is a public read-only link to one conversation; anyone with the token reads its messages.
type ConversationShare struct {
	Token          string    `json:"token" gorm:"primaryKey"`
	ProjectID      uint64    `json:"-" gorm:"not null;index"`
	ConversationID uint64    `json:"conversationId" gorm:"not null;index"`
	CreatedBy      uint64    `json:"createdBy" gorm:"not null"`
	CreatedAt      time.Time `json:"createdAt"`
}

var (
	messageMissing = api.Problem{Status: http.StatusNotFound, Message: "未找到这条消息。"}
	shareMissing   = api.Problem{Status: http.StatusNotFound, Message: "这个对话链接不存在或已经作废。"}
)

// branchConversation starts a conversation that copies the conversation of message up to it; from there
// the author and the Agent go another way, and the original stays as it was. s.mu is held.
func (s *Service) branchConversation(c *gin.Context, message uint64) {
	project := projectID(c)
	var conv projects.Conversation
	var copied []Message
	err := s.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		var at Message
		if err := tx.Take(&at, "id = ? AND project_id = ?", message, project).Error; errors.Is(err, gorm.ErrRecordNotFound) {
			return messageMissing
		} else if err != nil {
			return err
		}
		from, err := findConversation(tx, project, at.ConversationID)
		if err != nil {
			return err
		}
		conv = projects.Conversation{ProjectID: project, Title: from.Title + "（分支）"}
		if err := tx.Create(&conv).Error; err != nil {
			return err
		}
		if err := tx.Where("conversation_id = ? AND id <= ?", from.ID, at.ID).Order("id").Find(&copied).Error; err != nil {
			return err
		}
		// Copies keep their order, and replies and summaries point at the copies.
		ids := map[uint64]uint64{}
		for i := range copied {
			m := &copied[i]
			old := m.ID
			m.ID, m.ConversationID = 0, conv.ID
			if m.ReplyToID != nil {
				reply := ids[*m.ReplyToID]
				m.ReplyToID = &reply
			}
			if m.Event != nil && m.Event.CoversUntil != 0 {
				event := *m.Event
				event.CoversUntil = ids[event.CoversUntil]
				m.Event = &event
			}
			if err := tx.Create(m).Error; err != nil {
				return err
			}
			ids[old] = m.ID
		}
		if from.SummaryMessageID != nil && ids[*from.SummaryMessageID] != 0 {
			summary := ids[*from.SummaryMessageID]
			conv.SummaryMessageID = &summary
			return tx.Model(&conv).Update("summary_message_id", summary).Error
		}
		return nil
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	s.publish(project, "conversation.created", conv)
	api.Success(c, http.StatusCreated, conv)
}

func (s *Service) listConversationShares(c *gin.Context) {
	id, err := requestConversation(c)
	if err != nil {
		api.Abort(c, err)
		return
	}
	shares := []ConversationShare{}
	if err := s.db.WithContext(c.Request.Context()).Where("project_id = ? AND conversation_id = ?", projectID(c), id).Order("created_at").Find(&shares).Error; err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, shares)
}

func (s *Service) shareConversation(c *gin.Context) {
	id, err := requestConversation(c)
	if err != nil {
		api.Abort(c, err)
		return
	}
	db := s.db.WithContext(c.Request.Context())
	if _, err := findConversation(db, projectID(c), id); err != nil {
		api.Abort(c, err)
		return
	}
	share := ConversationShare{Token: rand.Text(), ProjectID: projectID(c), ConversationID: id, CreatedBy: auth.Current(c).ID}
	if err := db.Create(&share).Error; err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusCreated, share)
}

func (s *Service) unshareConversation(c *gin.Context) {
	result := s.db.WithContext(c.Request.Context()).Delete(&ConversationShare{}, "token = ? AND project_id = ?", c.Param("token"), projectID(c))
	if result.Error != nil {
		api.Abort(c, result.Error)
		return
	}
	if result.RowsAffected == 0 {
		api.Abort(c, shareMissing)
		return
	}
	api.Success(c, http.StatusOK, nil)
}

// sharedConversation is what a public link shows: the game's name, the conversation's title and its messages.
func (s *Service) sharedConversation(c *gin.Context) {
	db := s.db.WithContext(c.Request.Context())
	var share ConversationShare
	if err := db.Take(&share, "token = ?", c.Param("token")).Error; errors.Is(err, gorm.ErrRecordNotFound) {
		api.Abort(c, shareMissing)
		return
	} else if err != nil {
		api.Abort(c, err)
		return
	}
	var project projects.Project
	if err := db.Select("name").Take(&project, "id = ?", share.ProjectID).Error; err != nil {
		api.Abort(c, err)
		return
	}
	conv, err := findConversation(db, share.ProjectID, share.ConversationID)
	if err != nil {
		api.Abort(c, err)
		return
	}
	messages := []Message{}
	if err := db.Where("conversation_id = ?", conv.ID).Order("id").Find(&messages).Error; err != nil {
		api.Abort(c, err)
		return
	}
	s.streaming(messages)
	api.Success(c, http.StatusOK, gin.H{"game": project.Name, "title": conv.Title, "messages": messages})
}

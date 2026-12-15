package collab

import (
	"slices"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// reply is the message the peer's assigned task writes into. s.mu is held.
func (s *Service) reply(db *gorm.DB, p *peer, id uint64) (*Message, error) {
	if p.reply == nil {
		m := &Message{}
		if err := db.Take(m, "id = ?", id).Error; err != nil {
			return nil, err
		}
		p.reply = m
	}
	return p.reply, nil
}

// appendText adds a chunk the Agent streamed to its reply and sends the pages only what it added: text to
// append to the message's text, and part to append to its last part once it has parts parts. s.mu is held.
func (s *Service) appendText(project uint64, m *Message, chunk string, agentReply, streams bool) {
	text, part := chunk, ""
	if streams {
		text, part = "", chunk
		if len(m.Parts) == 0 {
			m.Parts = []string{""}
		} else if m.Parts[len(m.Parts)-1] == "" && agentReply {
			text = "\n\n"
		}
		m.Parts[len(m.Parts)-1] += chunk
		if agentReply {
			text += chunk
		}
	}
	m.Text += text
	m.Streamed++
	s.publish(project, "message.appended", gin.H{"id": m.ID, "conversationId": m.ConversationID, "seq": m.Streamed, "text": text, "part": part, "parts": len(m.Parts)})
}

// flush saves the reply of the peer's task as the task ends and sends it whole to the pages. s.mu is held.
func (s *Service) flush(p *peer) error {
	m := p.reply
	if m == nil {
		return nil
	}
	p.reply = nil
	m.Streamed = 0
	if err := s.db.Save(m).Error; err != nil {
		return err
	}
	s.publish(m.ProjectID, "message.updated", m)
	return nil
}

// streaming replaces the messages running tasks are still writing with what they have written so far.
func (s *Service) streaming(items []Message) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, p := range s.peers {
		if p.reply == nil {
			continue
		}
		for i := range items {
			if items[i].ID == p.reply.ID {
				items[i] = p.reply.snapshot()
			}
		}
	}
}

// snapshot copies what streaming changes, so the copy can be read while the task goes on.
func (m Message) snapshot() Message {
	m.Parts = slices.Clone(m.Parts)
	if m.Plan != nil {
		plan := *m.Plan
		plan.Entries = slices.Clone(plan.Entries)
		m.Plan = &plan
	}
	return m
}

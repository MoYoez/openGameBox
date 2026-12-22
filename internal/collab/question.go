package collab

import (
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/gin-gonic/gin"
)

// answerQuestion passes the author's answers to the Agent that waits for them, and keeps them in its reply.
func (s *Service) answerQuestion(c *gin.Context) {
	var in struct {
		Answers []string `json:"answers"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	db := s.db.WithContext(c.Request.Context())
	var running []Task
	if e := db.Where("project_id = ? AND state = ?", projectID(c), "running").Find(&running).Error; e != nil {
		api.Abort(c, e)
		return
	}
	for _, t := range running {
		q := t.Question
		if q == nil || q.RequestID != c.Param("requestId") || len(in.Answers) != len(q.Questions) {
			continue
		}
		p := s.peers[t.HarnessID]
		if p == nil {
			api.Abort(c, offline)
			return
		}
		m, e := s.reply(db, p, *t.MessageID)
		if e != nil {
			api.Abort(c, e)
			return
		}
		m.answered(q.Questions, in.Answers, t.Kind)
		if e := db.Save(m).Error; e != nil {
			api.Abort(c, e)
			return
		}
		t.Question = nil
		if e := db.Save(&t).Error; e != nil {
			api.Abort(c, e)
			return
		}
		if e := wire.Send(p.ws, "question.answer", wire.Answer{TaskID: t.ID, RequestID: q.RequestID, Answers: in.Answers}); e != nil {
			p.ws.Close()
			api.Abort(c, e)
			return
		}
		s.publish(t.ProjectID, "message.updated", m)
		s.publish(t.ProjectID, "task.updated", t)
		api.Success(c, 200, t)
		return
	}
	api.Abort(c, noQuestion)
}

// answered writes the questions and answers into the reply where the Agent stopped for them, as a quote of its own.
func (m *Message) answered(questions []wire.QuestionItem, answers []string, kind string) {
	quotes := make([]string, len(questions))
	for i, q := range questions {
		answer := answers[i]
		if answer == "" {
			answer = "由 AI 决定"
		}
		quotes[i] = "> " + strings.ReplaceAll(q.Question, "\n", "\n> ") + "\n>\n> **" + answer + "**"
	}
	text := strings.Join(quotes, "\n>\n")
	// A confirmed plan keeps the text it was reviewed with; what happens while it is made goes to the parts.
	if kind == "build" || kind == "target" {
		if n := len(m.Parts); n > 0 && m.Parts[n-1] == "" {
			m.Parts = m.Parts[:n-1]
		}
		m.Parts = append(m.Parts, text, "")
	}
	if kind != "build" || m.Mode != nil && *m.Mode == "agent" {
		m.Text = strings.TrimPrefix(m.Text+"\n\n"+text, "\n\n")
		if kind == "plan" || kind == "discuss" {
			m.Text += "\n\n"
		}
	}
}

package collab

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/projects"
	"github.com/MoYoez/openGameBox/internal/runnerkey"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/bytedance/sonic"
	"github.com/gin-gonic/gin"
	"golang.org/x/net/websocket"
	"gorm.io/gorm"
)

func (s *Service) connect(c *gin.Context) {
	id := c.Query("id")
	s.mu.Lock()
	configured := s.configured(id)
	s.mu.Unlock()
	if !configured {
		api.Abort(c, noAgent)
		return
	}
	var sealed runnerkey.Key
	if err := s.db.Take(&sealed, "harness_id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			err = unregistered
		}
		api.Abort(c, err)
		return
	}
	key, err := runnerkey.Open(s.master, sealed.Sealed, id)
	if err != nil {
		api.Abort(c, err)
		return
	}
	socket(c, func(ws *websocket.Conn) {
		ctx := c.Request.Context()
		if err := authenticate(ws, key, id); err != nil {
			log.Printf("Harness %s: %v", id, err)
			return
		}
		p := &peer{ws: ws, transfers: make(map[string]transfer)}
		s.mu.Lock()
		if !s.configured(id) {
			s.mu.Unlock()
			return
		}
		if prev := s.peers[id]; prev != nil {
			prev.ws.Close()
			s.disconnect(id, prev)
		}
		s.peers[id] = p
		s.mu.Unlock()
		defer func() { s.mu.Lock(); defer s.mu.Unlock(); s.disconnect(id, p) }()
		for {
			var f wire.Frame
			if e := wire.Codec.Receive(ws, &f); e != nil {
				return
			}
			s.mu.Lock()
			var err error
			if s.peers[id] != p {
				err = offline
			} else {
				err = s.receive(ctx, id, p, f)
			}
			s.mu.Unlock()
			if err != nil {
				log.Printf("Harness %s frame %s: %v", id, f.Type, err)
				return
			}
		}
	})
}
func (s *Service) disconnect(id string, p *peer) {
	if s.peers[id] != p {
		return
	}
	delete(s.peers, id)
	if err := s.flush(p); err != nil {
		log.Print(err)
	}
	if err := s.endRunning(s.db.Where("harness_id = ?", id)); err != nil {
		log.Print(err)
	}
	s.harnessesChanged()
}

// After a core restart no connection from the previous process can finish its running work.
func (s *Service) Recover() error {
	if err := s.migrateConversations(); err != nil {
		return err
	}
	if err := s.migrateTargets(); err != nil {
		return err
	}
	return s.endRunning(s.db)
}

func (s *Service) endRunning(scope *gorm.DB) error {
	var running []Task
	if e := scope.Session(&gorm.Session{}).Where("state = ?", "running").Find(&running).Error; e != nil {
		return e
	}
	for _, t := range running {
		if e := s.finish(context.Background(), &t, wire.Report{Error: "Harness 连接中断"}); e != nil {
			return e
		}
	}
	return s.disconnectTerminals(scope)
}
func (s *Service) receive(ctx context.Context, id string, p *peer, f wire.Frame) error {
	if f.Type == "hello" {
		var hello wire.Hello
		if e := sonic.Unmarshal(f.Data, &hello); e != nil {
			return e
		}
		if hello.Agents == nil || len(hello.Shells) == 0 {
			return errors.New("expected agent and shell lists")
		}
		if !p.online {
			if hello.Platform == "" || len(hello.Sandboxes) == 0 || len(hello.GVisor) == 0 {
				return errors.New("hello requires platform, sandboxes and the gVisor precheck")
			}
			p.build = hello.Build
			p.platform, p.sandboxes, p.installed, p.shells, p.gvisor = hello.Platform, hello.Sandboxes, hello.Installed, hello.Shells, hello.GVisor
			p.online = true
			return s.sendConfig(id, p)
		} else if hello.ConfigID != 0 && hello.ConfigID != p.configID {
			return nil
		}
		p.shells = hello.Shells
		names := map[string]bool{}
		for i, a := range hello.Agents {
			if a.ID == "" || a.Name == "" || names[a.ID] {
				return errors.New("invalid agent registration")
			}
			names[a.ID] = true
			if a.Imports == nil {
				hello.Agents[i].Imports = []string{}
			}
			for _, source := range a.Imports {
				if source != "figma" {
					return fmt.Errorf("unknown agent import source %q", source)
				}
			}
			if a.Skills == nil {
				hello.Agents[i].Skills = []wire.Skill{}
			}
			if a.Shells == nil {
				hello.Agents[i].Shells = []wire.Shell{}
			}
		}
		p.agents = hello.Agents
		p.probeErrors = hello.ProbeErrors
		p.online = true
		p.configPending = false
		s.harnessesChanged()
		return s.dispatchNext(ctx, id)
	}
	if !p.online {
		return errors.New("expected hello")
	}
	if f.Type == "dirs.result" {
		var result wire.DirResult
		if e := sonic.Unmarshal(f.Data, &result); e != nil {
			return e
		}
		s.dirsListed(result)
		return nil
	}
	if f.Type == "gvisor.result" {
		var result wire.GVisorResult
		if e := sonic.Unmarshal(f.Data, &result); e != nil {
			return e
		}
		if !p.gvisorInstalling || len(result.Sandboxes) == 0 || len(result.GVisor) == 0 {
			return errors.New("unexpected gVisor result")
		}
		p.sandboxes, p.gvisor, p.gvisorError, p.gvisorInstalling = result.Sandboxes, result.GVisor, result.Error, false
		if result.Error != "" {
			return nil
		}
		// Agents set to run in gVisor were left out before; probing them again brings them in.
		return s.sendConfig(id, p)
	}
	if strings.HasPrefix(f.Type, "terminal.") {
		return s.terminalFrame(ctx, id, p, f)
	}
	var r wire.Report
	if e := sonic.Unmarshal(f.Data, &r); e != nil {
		return e
	}
	db := s.db.WithContext(ctx)
	var t Task
	if e := db.Take(&t, "id = ? AND harness_id = ?", r.TaskID, id).Error; e != nil {
		return e
	}
	if t.ID != p.assigned {
		return invalidTask
	}
	if f.Type == "task.started" {
		if t.State != "queued" {
			return invalidTask
		}
		t.State = "running"
		if e := db.Save(&t).Error; e != nil {
			return e
		}
		s.publish(t.ProjectID, "task.updated", t)
		return nil
	}
	if t.State != "running" {
		return invalidTask
	}
	switch f.Type {
	case "task.finished":
		if err := s.flush(p); err != nil {
			return err
		}
		if err := s.finish(ctx, &t, r); err != nil {
			return err
		}
		p.revoke(t.ID, 0)
		p.assigned = 0
		return s.dispatchNext(ctx, id)
	case "task.update":
		var u struct {
			Type    string                 `json:"sessionUpdate"`
			Content sonic.NoCopyRawMessage `json:"content"`
			Entries []wire.PlanEntry       `json:"entries"`
			Used    int64                  `json:"used"`
			Size    int64                  `json:"size"`
		}
		if e := sonic.Unmarshal(r.Update, &u); e != nil {
			return e
		}
		if u.Type == "usage_update" {
			var conv projects.Conversation
			if e := db.Take(&conv, "id = ?", t.ConversationID).Error; e != nil {
				return e
			}
			conv.Usage = &projects.Usage{Used: u.Used, Limit: u.Size}
			if e := db.Save(&conv).Error; e != nil {
				return e
			}
			s.publish(t.ProjectID, "conversation.updated", conv)
		}
		if u.Type == "tool_call" || u.Type == "tool_call_update" {
			if err := s.recordTool(db, &t, u.Type, r.Update); err != nil {
				return err
			}
		}
		var text struct{ Type, Text string }
		if u.Type == "agent_message_chunk" {
			if e := sonic.Unmarshal(u.Content, &text); e != nil {
				return e
			}
		}
		chunk := u.Type == "agent_message_chunk" && text.Type == "text"
		if t.MessageID != nil && (u.Type == "plan" || u.Type == "tool_call" || chunk) {
			m, e := s.reply(db, p, *t.MessageID)
			if e != nil {
				return e
			}
			// Agent-mode replies stream their text; a confirmed plan keeps the text it was reviewed with, and
			// what the Agent says while making it streams into the message's parts.
			agentReply := m.Mode != nil && *m.Mode == "agent"
			streams := agentReply || t.Kind == "build" || t.Kind == "target"
			if chunk {
				if streams || t.Kind == "plan" {
					s.appendText(t.ProjectID, m, text.Text, agentReply, streams)
				}
				return nil
			}
			changed := true
			switch {
			// Text after a tool call is a new message from the Agent, so it opens a new part.
			case u.Type == "tool_call":
				changed = streams && len(m.Parts) > 0 && m.Parts[len(m.Parts)-1] != ""
				if changed {
					m.Parts = append(m.Parts, "")
				}
			case t.Kind == "plan":
				m.Plan.Entries = u.Entries
			case m.Plan == nil:
				m.Plan = &wire.Plan{State: "ready", Entries: u.Entries}
			default:
				m.Plan.Entries = progress(m.Plan.Entries, u.Entries)
			}
			if changed {
				if e := db.Save(m).Error; e != nil {
					return e
				}
				s.publish(t.ProjectID, "message.updated", m)
			}
		}
		// Text reaches the pages as message.appended.
		if u.Type != "agent_message_chunk" {
			s.publish(t.ProjectID, "task.stream", gin.H{"taskId": t.ID, "update": r.Update})
		}
		return nil
	case "permission.request":
		if t.Permission != nil || r.RequestID == "" || len(r.Options) == 0 {
			return noPermission
		}
		t.Permission = &r.Permission
		if e := db.Save(&t).Error; e != nil {
			return e
		}
		s.publish(t.ProjectID, "task.updated", t)
		return nil
	case "question.request":
		if t.Question != nil || r.Question == nil || r.Question.RequestID == "" || len(r.Question.Questions) == 0 {
			return noQuestion
		}
		t.Question = r.Question
		if e := db.Save(&t).Error; e != nil {
			return e
		}
		s.publish(t.ProjectID, "task.updated", t)
		return nil
	default:
		return fmt.Errorf("unknown Harness frame %q", f.Type)
	}
}

// ACP plan updates carry only content, priority and status. While a confirmed plan keeps
// its steps, an update refreshes the statuses and the detailed steps stay as reviewed.
func progress(current, update []wire.PlanEntry) []wire.PlanEntry {
	if len(current) != len(update) {
		return update
	}
	for i := range current {
		current[i].Status = update[i].Status
	}
	return current
}
func (s *Service) verifyResult(ctx context.Context, t *Task, sha string) error {
	if sha == "" {
		return errors.New("Harness 未返回提交。")
	}
	tip, e := s.repos.BranchTip(ctx, t.ProjectID, t.Branch)
	if e != nil {
		return e
	}
	if tip != sha {
		return errors.New("提交与任务分支不一致。")
	}
	v, e := s.repos.Versions(ctx, t.ProjectID, sha)
	if e != nil {
		return e
	}
	commit := v.Commits[0]
	if commit.TaskID == nil || *commit.TaskID != t.ID {
		return errors.New("提交缺少对应的任务编号。")
	}
	if !commit.Playable {
		return errors.New("任务的试玩产物尚未上传。")
	}
	return nil
}

// authenticate has the runner registered as id prove it holds key: it must seal a fresh challenge.
func authenticate(ws *websocket.Conn, key []byte, id string) error {
	challenge := runnerkey.New()
	if err := wire.Send(ws, "challenge", wire.Challenge{Challenge: challenge}); err != nil {
		return err
	}
	var f wire.Frame
	if err := wire.Codec.Receive(ws, &f); err != nil {
		return err
	}
	var auth wire.Auth
	if f.Type != "auth" || sonic.Unmarshal(f.Data, &auth) != nil || !runnerkey.Verify(key, challenge, auth.Answer, id) {
		return errors.New("the runner did not answer the challenge with its key")
	}
	return nil
}

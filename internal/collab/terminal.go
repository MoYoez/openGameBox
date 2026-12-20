package collab

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/bytedance/sonic"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

var shellMissing = api.Problem{Status: 400, Message: "这台机器上没有这个 Shell。"}
var agentTerminalInput = api.Problem{Status: 409, Message: "Agent 终端不接受输入。"}

var sizeInvalid = api.Problem{Status: 400, Message: "终端窗口尺寸无效。"}

var noTerminal = api.Problem{Status: 404, Message: "未找到该终端。"}
var terminalExited = api.Problem{Status: 409, Message: "该终端已退出。"}

func (s *Service) logPath(id uint64) string {
	return filepath.Join(s.repos.Dir, "terminals", fmt.Sprintf("%d.log", id))
}
func (s *Service) createTerminal(ctx context.Context, t *Terminal) error {
	t.State = "running"
	var name string
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(t).Error; err != nil {
			return err
		}
		name = s.logPath(t.ID)
		return os.WriteFile(name, nil, 0644)
	})
	if err != nil {
		if name != "" {
			_ = os.Remove(name)
		}
		return err
	}
	s.publish(t.ProjectID, "terminal.created", t)
	return nil
}
func (s *Service) startTerminal(c *gin.Context) {
	var input struct {
		VersionID string            `json:"versionId"`
		Shell     string            `json:"shell"`
		HarnessID string            `json:"harnessId"`
		AgentID   string            `json:"agentId"`
		Size      wire.TerminalSize `json:"size"`
	}
	if !api.ReadJSON(c, &input) {
		return
	}
	if input.Size.Cols < 1 || input.Size.Rows < 1 {
		api.Abort(c, sizeInvalid)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.inScope(c, input.HarnessID); err != nil {
		api.Abort(c, err)
		return
	}
	agent, err := s.selected(input.HarnessID, input.AgentID)
	if err != nil {
		api.Abort(c, err)
		return
	}
	if !slices.ContainsFunc(agent.Shells, func(sh wire.Shell) bool { return sh.ID == input.Shell }) {
		api.Abort(c, shellMissing)
		return
	}
	ctx := c.Request.Context()
	project := projectID(c)
	sha, err := s.repos.CommitID(ctx, project, input.VersionID)
	if err != nil {
		api.Abort(c, err)
		return
	}
	t := Terminal{ProjectID: project, Source: "author", VersionID: sha, HarnessID: input.HarnessID, AgentID: input.AgentID, Shell: input.Shell, Command: input.Shell}
	if err = s.createTerminal(ctx, &t); err != nil {
		api.Abort(c, err)
		return
	}
	place, err := s.project(s.db.WithContext(ctx), project)
	if err != nil {
		api.Abort(c, err)
		return
	}
	server, err := s.box.OpenRemote(place.Server)
	if err != nil {
		api.Abort(c, err)
		return
	}
	p := s.peers[t.HarnessID]
	token := p.grant(t.HarnessID, transfer{project: project, terminal: t.ID})
	err = wire.Send(p.ws, "terminal.start", wire.TerminalStart{TerminalID: t.ID, ProjectID: project, Transfer: token, AgentID: t.AgentID, VersionID: sha, Shell: t.Shell, Size: input.Size, WorkDir: place.WorkDir, Server: server})
	if err != nil {
		p.ws.Close()
		api.Abort(c, err)
		return
	}
	api.Success(c, 201, t)
}
func (s *Service) projectTerminal(c *gin.Context) (Terminal, error) {
	var t Terminal
	id, err := strconv.ParseUint(c.Param("terminalId"), 10, 64)
	if err != nil {
		return t, noTerminal
	}
	err = s.db.WithContext(c.Request.Context()).Take(&t, "project_id = ? AND id = ?", projectID(c), id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		err = noTerminal
	}
	return t, err
}
func (s *Service) terminalOutput(c *gin.Context) {
	t, err := s.projectTerminal(c)
	if err != nil {
		api.Abort(c, err)
		return
	}
	content, err := os.ReadFile(s.logPath(t.ID))
	if err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, 200, gin.H{"output": string(content)})
}

// input forwards keystrokes the page sent over the project WebSocket to the Shell.
func (s *Service) input(ctx context.Context, project uint64, in wire.TerminalInput) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var t Terminal
	err := s.db.WithContext(ctx).Take(&t, "project_id = ? AND id = ?", project, in.TerminalID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return noTerminal
	}
	if err != nil {
		return err
	}
	if t.State != "running" {
		return terminalExited
	}
	if t.Source != "author" {
		return agentTerminalInput
	}
	p := s.peers[t.HarnessID]
	if p == nil || !p.online {
		return offline
	}
	if err = wire.Send(p.ws, "terminal.input", in); err != nil {
		p.ws.Close()
	}
	return err
}
func (s *Service) resizeTerminal(c *gin.Context) {
	var size wire.TerminalSize
	if !api.ReadJSON(c, &size) {
		return
	}
	if size.Cols < 1 || size.Rows < 1 {
		api.Abort(c, sizeInvalid)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	t, err := s.projectTerminal(c)
	if err != nil {
		api.Abort(c, err)
		return
	}
	if t.State != "running" {
		api.Abort(c, terminalExited)
		return
	}
	if t.Source != "author" {
		api.Abort(c, agentTerminalInput)
		return
	}
	p := s.peers[t.HarnessID]
	if p == nil || !p.online {
		api.Abort(c, offline)
		return
	}
	if err = wire.Send(p.ws, "terminal.resize", wire.TerminalResize{TerminalID: t.ID, TerminalSize: size}); err != nil {
		p.ws.Close()
		api.Abort(c, err)
		return
	}
	api.Success(c, 200, nil)
}
func (s *Service) killTerminal(c *gin.Context) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, err := s.projectTerminal(c)
	if err != nil {
		api.Abort(c, err)
		return
	}
	if t.State != "running" {
		api.Abort(c, terminalExited)
		return
	}
	p := s.peers[t.HarnessID]
	if p == nil || !p.online {
		api.Abort(c, offline)
		return
	}
	if err = wire.Send(p.ws, "terminal.kill", gin.H{"terminalId": t.ID}); err != nil {
		p.ws.Close()
		api.Abort(c, err)
		return
	}
	api.Success(c, 200, t)
}
func (s *Service) exitTerminal(db *gorm.DB, t *Terminal, code *int) error {
	t.State, t.ExitCode = "exited", code
	if err := db.Save(t).Error; err != nil {
		return err
	}
	s.publish(t.ProjectID, "terminal.updated", t)
	return nil
}
func (s *Service) disconnectTerminals(scope *gorm.DB) error {
	var list []Terminal
	if err := scope.Where("state = ?", "running").Find(&list).Error; err != nil {
		return err
	}
	for i := range list {
		if err := s.exitTerminal(s.db, &list[i], nil); err != nil {
			return err
		}
	}
	return nil
}
func (s *Service) terminalFrame(ctx context.Context, harness string, p *peer, f wire.Frame) error {
	db := s.db.WithContext(ctx)
	if f.Type == "terminal.opened" {
		var in wire.TerminalOpened
		if err := sonic.Unmarshal(f.Data, &in); err != nil {
			return err
		}
		var task Task
		if err := db.Take(&task, "id = ? AND harness_id = ? AND state = ?", in.TaskID, harness, "running").Error; err != nil {
			return err
		}
		if task.Kind == "plan" || task.Kind == "discuss" || in.VersionID != task.BaseVersionID || in.RequestID == "" || in.Command == "" {
			return invalidTask
		}
		t := Terminal{ProjectID: task.ProjectID, Source: "agent", TaskID: &task.ID, VersionID: in.VersionID, HarnessID: harness, AgentID: task.AgentID, Command: in.Command}
		if err := s.createTerminal(ctx, &t); err != nil {
			return err
		}
		return wire.Send(p.ws, "terminal.bound", wire.TerminalBound{TerminalID: t.ID, RequestID: in.RequestID})
	}
	var in struct {
		wire.TerminalExit
		Data string `json:"data"`
	}
	if err := sonic.Unmarshal(f.Data, &in); err != nil {
		return err
	}
	var t Terminal
	if err := db.Take(&t, "id = ? AND harness_id = ? AND state = ?", in.TerminalID, harness, "running").Error; err != nil {
		return err
	}
	switch f.Type {
	case "terminal.exit":
		p.revoke(0, t.ID)
		return s.exitTerminal(db, &t, in.ExitCode)
	case "terminal.output":
		out, err := os.OpenFile(s.logPath(t.ID), os.O_WRONLY|os.O_APPEND, 0644)
		if err != nil {
			return err
		}
		_, err = out.WriteString(in.Data)
		if err = errors.Join(err, out.Close()); err != nil {
			return err
		}
		s.publish(t.ProjectID, "terminal.output", wire.TerminalOutput{TerminalID: t.ID, Data: in.Data})
		return nil
	default:
		return fmt.Errorf("unknown terminal frame %q", f.Type)
	}
}

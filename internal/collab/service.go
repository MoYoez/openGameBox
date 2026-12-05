package collab

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"reflect"
	"strconv"
	"strings"
	"sync"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/deploykey"
	"github.com/MoYoez/openGameBox/internal/projects"
	"github.com/MoYoez/openGameBox/internal/repo"
	"github.com/MoYoez/openGameBox/internal/settings"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/bytedance/sonic"
	"github.com/gin-gonic/gin"
	"golang.org/x/net/websocket"
	"gorm.io/gorm"
)

type peer struct {
	ws            *websocket.Conn
	agents        []wire.Agent
	online        bool
	assigned      uint64
	platform      string
	sandboxes     []string
	installed     []string
	shells        []wire.Shell
	configID      uint64
	configPending bool
}
type Service struct {
	compactAfter int
	db           *gorm.DB
	repos        *repo.Store
	harnesses    []settings.HarnessConfig
	mu           sync.Mutex
	peers        map[string]*peer
	eventMu      sync.Mutex
	subs         map[uint64]map[*websocket.Conn]bool
	rooms        *liveRooms
}

func New(db *gorm.DB, r *repo.Store, h []settings.HarnessConfig, compactAfter int) *Service {
	return &Service{compactAfter: compactAfter, db: db, repos: r, harnesses: h, peers: map[string]*peer{}, subs: map[uint64]map[*websocket.Conn]bool{}, rooms: &liveRooms{rooms: map[uint64]*liveRoom{}}}
}
func (s *Service) ProjectUpdated(p projects.Detail) { s.publish(p.ID, "project.updated", p) }

var noAgent = api.Problem{Status: 400, Message: "所选的 Agent 不可用。"}
var offline = api.Problem{Status: 409, Message: "所选的 Harness 未连接。"}
var noTask = api.Problem{Status: 404, Message: "未找到该任务。"}
var badPlan = api.Problem{Status: 409, Message: "请选择已就绪的 Agent 方案。"}
var started = api.Problem{Status: 409, Message: "这份方案已经开始制作。"}
var promptRequired = api.Problem{Status: 400, Message: "请写下想改什么。"}
var invalidTask = api.Problem{Status: 400, Message: "任务参数无效。"}
var noPermission = api.Problem{Status: 409, Message: "权限请求或选项无效。"}
var screenshotMissing = api.Problem{Status: 404, Message: "未找到任务截图。"}
var artifactMismatch = api.Problem{Status: 409, Message: "产物与任务分支的提交不一致。"}

func (s *Service) configured(id string) bool {
	for _, h := range s.harnesses {
		if h.ID == id {
			return true
		}
	}
	return false
}
func (s *Service) SetHarnesses(list []settings.HarnessConfig) {
	s.mu.Lock()
	defer s.mu.Unlock()
	old := s.harnesses
	s.harnesses = list
	for id, p := range s.peers {
		if !s.configured(id) {
			p.ws.Close()
			s.disconnect(id, p)
			continue
		}
		if !reflect.DeepEqual(configuredAgents(old, id), configuredAgents(list, id)) {
			if err := s.sendConfig(id, p); err != nil {
				log.Printf("configure Harness %s: %v", id, err)
				p.ws.Close()
				s.disconnect(id, p)
			}
		}
	}
}
func configuredAgents(list []settings.HarnessConfig, id string) map[string]settings.AgentConfig {
	agents := map[string]settings.AgentConfig{}
	for _, h := range list {
		if h.ID == id {
			for _, a := range h.Agents {
				agents[a.ID] = a
			}
			break
		}
	}
	return agents
}

// A Harness with remote Agents also receives the deploy key, once the admin has generated it.
func (s *Service) sendConfig(id string, p *peer) error {
	p.configID++
	p.configPending = true
	p.agents = []wire.Agent{}
	agents := configuredAgents(s.harnesses, id)
	frame := gin.H{"configId": p.configID, "agents": agents}
	if hasRemote(agents) {
		key, err := os.ReadFile(deploykey.Path(s.repos.Dir))
		if err == nil {
			frame["deployKey"] = string(key)
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return wire.Send(p.ws, "config", frame)
}
func hasRemote(agents map[string]settings.AgentConfig) bool {
	for _, a := range agents {
		if a.Sandbox == "remote" {
			return true
		}
	}
	return false
}

// DeployKeyCreated sends the new key to every connected Harness that runs remote Agents.
func (s *Service) DeployKeyCreated() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, p := range s.peers {
		if p.online && hasRemote(configuredAgents(s.harnesses, id)) {
			if err := s.sendConfig(id, p); err != nil {
				log.Printf("configure Harness %s: %v", id, err)
				p.ws.Close()
				s.disconnect(id, p)
			}
		}
	}
}
func (s *Service) selected(h, a string) (wire.Agent, error) {
	if !s.configured(h) {
		return wire.Agent{}, noAgent
	}
	p := s.peers[h]
	if p == nil || !p.online {
		return wire.Agent{}, offline
	}
	for _, agent := range p.agents {
		if agent.ID == a {
			return agent, nil
		}
	}
	return wire.Agent{}, noAgent
}
func projectID(c *gin.Context) uint64 { return c.MustGet("projectID").(uint64) }
func (s *Service) Register(router *gin.Engine, v1 *gin.RouterGroup, project *gin.RouterGroup) {
	v1.GET("/harnesses", s.listHarnesses)
	project.GET("/messages", s.listMessages)
	project.GET("/conversations", s.listConversations)
	project.POST("/conversations", s.newConversation)
	project.PATCH("/conversations/:conversationId", s.renameConversation)
	project.PUT("/conversations/:conversationId/pinned", s.pinConversation)
	project.DELETE("/conversations/:conversationId", s.deleteConversation)
	project.POST("/conversations/:conversationId/compact", s.compactConversation)
	project.GET("/tasks", func(c *gin.Context) { list[Task](s, c) })
	project.POST("/messages", s.newMessage)
	project.POST("/tasks", s.newTask)
	project.POST("/tasks/:taskId/stop", s.stopTask)
	project.PUT("/messages/:messageId/plan-document", s.savePlanDocument)
	project.POST("/permissions/:requestId", s.answer)
	project.GET("/events", s.events)
	project.GET("/live", s.live)
	project.GET("/attachments/:file", s.attachment)
	project.GET("/tasks/:taskId/screenshots/:index", s.screenshot)
	project.GET("/tasks/:taskId/screenshot", s.screenshot)
	project.GET("/terminals", func(c *gin.Context) { list[Terminal](s, c) })
	project.POST("/terminals", s.startTerminal)
	project.GET("/terminals/:terminalId/output", s.terminalOutput)
	project.POST("/terminals/:terminalId/resize", s.resizeTerminal)
	project.POST("/terminals/:terminalId/kill", s.killTerminal)
	project.GET("/versions/:version/files/*path", func(c *gin.Context) {
		content, err := s.repos.FileText(c.Request.Context(), projectID(c), c.Param("version"), strings.TrimPrefix(c.Param("path"), "/"))
		if err != nil {
			api.Abort(c, err)
			return
		}
		api.Success(c, 200, gin.H{"content": content})
	})
	project.PUT("/versions/:version/files/*path", s.saveFile)
	project.GET("/compare", s.compare)
	project.GET("/versions/:version/game-config", func(c *gin.Context) {
		text, err := s.repos.FileText(c.Request.Context(), projectID(c), c.Param("version"), repo.BuildFile)
		if err != nil {
			api.Abort(c, err)
			return
		}
		cfg, err := repo.ParseBuild([]byte(text))
		if err != nil {
			api.Abort(c, err)
			return
		}
		api.Success(c, 200, gin.H{"properties": append([]repo.Property{}, cfg.Properties...), "cheats": append([]repo.Cheat{}, cfg.Cheats...), "viewport": cfg.Viewport})
	})
	project.GET("/versions/:version/files", func(c *gin.Context) {
		files, err := s.repos.Files(c.Request.Context(), projectID(c), c.Param("version"))
		if err != nil {
			api.Abort(c, err)
			return
		}
		api.Success(c, 200, files)
	})
	project.GET("/versions", func(c *gin.Context) {
		v, e := s.repos.Versions(c.Request.Context(), projectID(c), "")
		if e != nil {
			api.Abort(c, e)
			return
		}
		api.Success(c, 200, v)
	})
	project.GET("/versions/:version", func(c *gin.Context) {
		v, e := s.repos.Versions(c.Request.Context(), projectID(c), c.Param("version"))
		if e != nil {
			api.Abort(c, e)
			return
		}
		api.Success(c, 200, v.Commits[0])
	})
	project.PUT("/current-version", func(c *gin.Context) {
		var v struct {
			VersionID string `json:"versionId"`
		}
		if !api.ReadJSON(c, &v) {
			return
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		id := projectID(c)
		before, e := s.repos.Main(c.Request.Context(), id)
		if e != nil {
			api.Abort(c, e)
			return
		}
		sha, e := s.repos.Adopt(c.Request.Context(), id, v.VersionID)
		if e != nil {
			api.Abort(c, e)
			return
		}
		if before != sha {
			if e = s.mergeEvent(c.Request.Context(), id, sha); e != nil {
				api.Abort(c, e)
				return
			}
		}
		reply := gin.H{"currentVersionId": sha}
		s.publish(id, "main.updated", reply)
		api.Success(c, 200, reply)
	})
	router.GET("/harness/v1/connect", s.connect)
	router.GET("/harness/v1/attachments/:file", s.attachment)
	router.GET("/harness/v1/tasks/:taskId/screenshot", s.screenshot)
	router.GET("/harness/v1/tasks/:taskId/screenshots/:index", s.screenshot)
	router.PUT("/harness/v1/tasks/:taskId/artifact", s.upload)
}
func list[T any](s *Service, c *gin.Context) {
	items := []T{}
	if e := s.db.WithContext(c.Request.Context()).Where("project_id = ?", projectID(c)).Order("id").Find(&items).Error; e != nil {
		api.Abort(c, e)
		return
	}
	api.Success(c, 200, items)
}
func (s *Service) listHarnesses(c *gin.Context) {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]gin.H, 0, len(s.harnesses))
	for _, h := range s.harnesses {
		p := s.peers[h.ID]
		online := p != nil && p.online
		agents := []wire.Agent{}
		if online {
			agents = p.agents
		}
		item := gin.H{"id": h.ID, "name": h.Name, "online": online, "agents": agents, "platform": "", "sandboxes": []string{}, "installed": []string{}, "shells": []wire.Shell{}}
		if online {
			item["platform"] = p.platform
			item["sandboxes"] = p.sandboxes
			item["installed"] = p.installed
			item["shells"] = p.shells
		}
		out = append(out, item)
	}
	api.Success(c, 200, out)
}
func socket(c *gin.Context, serve func(*websocket.Conn)) {
	ws := websocket.Server{Handler: websocket.Handler(serve), Handshake: func(*websocket.Config, *http.Request) error { return nil }}
	ws.ServeHTTP(c.Writer, c.Request)
}

// events pushes project updates to the page and takes the keystrokes of its author terminals.
func (s *Service) events(c *gin.Context) {
	id := projectID(c)
	editor := projects.Role(c) != projects.RoleViewer
	socket(c, func(ws *websocket.Conn) {
		s.eventMu.Lock()
		if s.subs[id] == nil {
			s.subs[id] = map[*websocket.Conn]bool{}
		}
		s.subs[id][ws] = true
		s.eventMu.Unlock()
		if err := s.typing(ws, id, editor); err != nil {
			log.Printf("project %d events: %v", id, err)
		}
		s.eventMu.Lock()
		delete(s.subs[id], ws)
		if len(s.subs[id]) == 0 {
			delete(s.subs, id)
		}
		s.eventMu.Unlock()
	})
}

// typing reads terminal.input frames until the page goes away. A rejected keystroke is
// answered with terminal.rejected on the same socket; anything else ends the connection.
func (s *Service) typing(ws *websocket.Conn, project uint64, editor bool) error {
	for {
		var f wire.Frame
		if err := wire.Codec.Receive(ws, &f); err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
		if f.Type != "terminal.input" || !editor {
			return fmt.Errorf("unexpected %q frame (editor %v)", f.Type, editor)
		}
		var in wire.TerminalInput
		if err := sonic.Unmarshal(f.Data, &in); err != nil {
			return err
		}
		err := s.input(ws.Request().Context(), project, in)
		var p api.Problem
		if !errors.As(err, &p) {
			if err != nil {
				return err
			}
			continue
		}
		s.eventMu.Lock()
		err = wire.Send(ws, "terminal.rejected", gin.H{"terminalId": in.TerminalID, "message": p.Message})
		s.eventMu.Unlock()
		if err != nil {
			return err
		}
	}
}
func (s *Service) publish(id uint64, kind string, data any) {
	s.eventMu.Lock()
	defer s.eventMu.Unlock()
	for ws := range s.subs[id] {
		if e := wire.Send(ws, kind, data); e != nil {
			ws.Close()
			delete(s.subs[id], ws)
		}
	}
}
func (s *Service) lookupTask(c *gin.Context) (Task, error) {
	var t Task
	id, e := strconv.ParseUint(c.Param("taskId"), 10, 64)
	if e != nil {
		return t, noTask
	}
	e = s.db.WithContext(c.Request.Context()).Take(&t, "id = ?", id).Error
	if errors.Is(e, gorm.ErrRecordNotFound) {
		e = noTask
	}
	return t, e
}
func (s *Service) screenshot(c *gin.Context) {
	t, e := s.lookupTask(c)
	if e != nil {
		api.Abort(c, e)
		return
	}
	if current, ok := c.Get("projectID"); ok && current != t.ProjectID {
		api.Abort(c, screenshotMissing)
		return
	}
	name := s.repos.Screenshot(t.ID)
	if index := c.Param("index"); index != "" {
		i, err := strconv.Atoi(index)
		if err != nil || i < 0 {
			api.Abort(c, screenshotMissing)
			return
		}
		name = s.repos.TargetScreenshot(t.ID, i)
	}
	f, e := os.Open(name)
	if errors.Is(e, os.ErrNotExist) {
		e = screenshotMissing
	}
	if e != nil {
		api.Abort(c, e)
		return
	}
	defer f.Close()
	stat, e := f.Stat()
	if e != nil {
		api.Abort(c, e)
		return
	}
	http.ServeContent(c.Writer, c.Request, "target.png", stat.ModTime(), f)
}
func (s *Service) upload(c *gin.Context) {
	t, e := s.lookupTask(c)
	if e != nil {
		api.Abort(c, e)
		return
	}
	rev := c.Query("versionId")
	if t.Branch == "" || t.State != "running" {
		api.Abort(c, invalidTask)
		return
	}
	sha, e := s.repos.BranchTip(c.Request.Context(), t.ProjectID, t.Branch)
	if e != nil || sha != rev {
		api.Abort(c, artifactMismatch)
		return
	}
	if e = s.repos.PutArtifact(t.ProjectID, sha, c.Request.Body); e != nil {
		// Read the rest of the upload, so the Harness receives this error instead of a closed connection.
		_, _ = io.Copy(io.Discard, c.Request.Body)
		log.Printf("artifact of task %d: %v", t.ID, e)
		api.Abort(c, e)
		return
	}
	api.Success(c, 200, nil)
}
func (s *Service) assignment(ctx context.Context, t Task) (wire.Assignment, error) {
	a := wire.Assignment{ConversationID: t.ConversationID, ID: t.ID, Kind: t.Kind, ProjectID: t.ProjectID, AgentID: t.AgentID, Repo: fmt.Sprintf("/git/%d.git", t.ProjectID), BaseVersionID: t.BaseVersionID, Branch: t.Branch, ExpectedTip: t.ExpectedTip, Options: t.Options, PermissionMode: t.PermissionMode}
	p, err := s.project(s.db.WithContext(ctx), t.ProjectID)
	if err != nil {
		return a, err
	}
	a.WorkDir, a.Server = p.WorkDir, p.Server
	if t.Kind == "git" {
		a.Input = wire.Input{Operation: t.Operation, SubjectID: t.SubjectID}
		return a, nil
	}
	if t.Kind == "rebuild" {
		return a, nil
	}
	db := s.db.WithContext(ctx)
	if t.Kind == "compact" {
		var err error
		a.Input.History, err = s.assignmentHistory(ctx, db, t, t.CoversUntil, 0)
		return a, err
	}
	if t.Kind == "title" {
		var first Message
		err := db.Where("conversation_id = ? AND reply_to_id IS NULL AND event IS NULL", t.ConversationID).Order("id").Take(&first).Error
		a.Input.Text = first.Text
		return a, err
	}
	var reply, request Message
	if e := db.Take(&reply, "project_id = ? AND id = ?", t.ProjectID, t.MessageID).Error; e != nil {
		return a, e
	}
	if e := db.Take(&request, "project_id = ? AND id = ?", t.ProjectID, reply.ReplyToID).Error; e != nil {
		return a, e
	}
	a.Input.Attachments = agentAttachments(request.Attachments)
	var first uint64
	if e := db.Model(&Message{}).Where("conversation_id = ? AND reply_to_id IS NULL AND event IS NULL", t.ConversationID).Select("MIN(id)").Scan(&first).Error; e != nil {
		return a, e
	}
	if first == request.ID {
		var p projects.Project
		if e := db.Take(&p, "id = ?", t.ProjectID).Error; e != nil {
			return a, e
		}
		a.Input.Project = &wire.ProjectContext{Description: p.Description, Attachments: agentAttachments(p.Attachments)}
	}
	switch t.Kind {
	case "discuss", "plan":
		a.Input.Text = request.Text
	case "build":
		a.Input.Request = request.Text
		if reply.Plan != nil {
			a.Input.Plan, a.Input.Document = reply.Plan, reply.Plan.Document
		}
	case "target":
		a.Input.Text = request.Text
		a.Input.Targets = append([]wire.TargetNote{}, request.Targets...)
		public := fmt.Sprintf("%s/projects/%d/tasks/%d/", api.Prefix, t.ProjectID, t.ID)
		for i := range a.Input.Targets {
			note := &a.Input.Targets[i]
			if note.ScreenshotURL != "" {
				note.ScreenshotURL = fmt.Sprintf("/harness/v1/tasks/%d/", t.ID) + strings.TrimPrefix(note.ScreenshotURL, public)
			}
		}
	}
	until := t.CoversUntil
	if until == 0 {
		until = reply.ID - 1
	}
	a.Input.History, err = s.assignmentHistory(ctx, db, t, until, request.ID)
	return a, err
}

// Build the next assignment after its predecessor finishes so session reconstruction
// includes the predecessor's final reply and any new summary.
func (s *Service) dispatchNext(ctx context.Context, harness string) error {
	p := s.peers[harness]
	if p == nil || !p.online {
		return offline
	}
	if p.configPending {
		return nil
	}
	for p.assigned == 0 {
		var t Task
		err := s.db.WithContext(ctx).Where("harness_id = ? AND state = ?", harness, "queued").Order("id").Limit(1).Find(&t).Error
		if err != nil {
			return err
		}
		if t.ID == 0 {
			return nil
		}
		a, err := s.assignment(ctx, t)
		if err != nil {
			if err := s.finish(context.WithoutCancel(ctx), &t, wire.Report{Error: err.Error()}); err != nil {
				return err
			}
			continue
		}
		if err := wire.Send(p.ws, "task.assign", a); err != nil {
			p.ws.Close()
			return err
		}
		p.assigned = t.ID
	}
	return nil
}
func (s *Service) created(ctx context.Context, t *Task, msgs ...Message) {
	for _, m := range msgs {
		if m.ID == 0 {
			continue
		}
		s.publish(t.ProjectID, "message.created", m)
	}
	s.conversationUpdated(ctx, t.ProjectID, t.ConversationID)
	s.publish(t.ProjectID, "task.created", t)
	if e := s.dispatchNext(ctx, t.HarnessID); e != nil {
		log.Printf("dispatch to Harness %s: %v", t.HarnessID, e)
	}
}

// project reads where the project chose to run: its folder on the Harness's machine, or its server.
func (s *Service) project(db *gorm.DB, id uint64) (projects.Project, error) {
	var p projects.Project
	err := db.Select("work_dir", "server").Take(&p, "id = ?", id).Error
	return p, err
}

package collab

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/assets"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/MoYoez/openGameBox/internal/buildinfo"
	"github.com/MoYoez/openGameBox/internal/deploykey"
	"github.com/MoYoez/openGameBox/internal/projects"
	"github.com/MoYoez/openGameBox/internal/repo"
	"github.com/MoYoez/openGameBox/internal/runnerkey"
	"github.com/MoYoez/openGameBox/internal/secret"
	"github.com/MoYoez/openGameBox/internal/settings"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/bytedance/sonic"
	"github.com/gin-gonic/gin"
	"golang.org/x/net/websocket"
	"gorm.io/gorm"
)

type peer struct {
	ws        *websocket.Conn
	transfers map[string]transfer
	agents    []wire.Agent
	online    bool
	assigned  uint64
	build     *buildinfo.Info
	platform  string
	sandboxes []string
	installed []string
	gvisor    []wire.Check
	// gvisorInstalling is set while the Harness installs gVisor, gvisorError keeps why the last install failed.
	gvisorInstalling bool
	gvisorError      string
	shells           []wire.Shell
	configID         uint64
	configPending    bool
	probeErrors      map[string]string
	// reply is the message the assigned task writes into, ahead of the database while the Agent streams text.
	reply *Message
}
type Service struct {
	compactAfter int
	db           *gorm.DB
	repos        *repo.Store
	harnesses    []settings.HarnessConfig
	// master seals the runners' keys, see runnerkey.
	master []byte
	// box opens the SSH passwords in the settings for the Harness that logs in with them.
	box     *secret.Box
	mu      sync.Mutex
	peers   map[string]*peer
	eventMu sync.Mutex
	subs    map[uint64]map[*subscriber]bool
	// edits serializes the author's commits and main changes within each project.
	edits projectLocks
	rooms *liveRooms
	looks inspections
	dirs  dirLists
}

func New(db *gorm.DB, r *repo.Store, h []settings.HarnessConfig, compactAfter int, master []byte, box *secret.Box) *Service {
	return &Service{compactAfter: compactAfter, db: db, repos: r, harnesses: h, master: master, box: box, peers: map[string]*peer{}, subs: map[uint64]map[*subscriber]bool{}, edits: projectLocks{locks: map[uint64]*sync.Mutex{}}, rooms: &liveRooms{rooms: map[uint64]*liveRoom{}}, looks: inspections{pending: map[string]chan json.RawMessage{}}, dirs: dirLists{pending: map[string]chan wire.DirResult{}}}
}
func (s *Service) ProjectUpdated(p projects.Detail) { s.publish(p.ID, "project.updated", p) }

var noAgent = api.Problem{Status: 400, Message: "所选的 Agent 不可用。"}
var outOfScope = api.Problem{Status: 403, Message: "这个 runner 不为这个项目或这位作者工作。"}
var offline = api.Problem{Status: 409, Message: "所选的 Harness 未连接。"}
var noTask = api.Problem{Status: 404, Message: "未找到该任务。"}
var badPlan = api.Problem{Status: 409, Message: "请选择已就绪的 Agent 方案。"}
var noHarness = api.Problem{Status: 404, Message: "未找到该 Harness。"}
var unregistered = api.Problem{Status: 401, Message: "这个 Harness 还没有注册，请在它的机器上运行 opengamebox-runner register。"}
var gvisorBusy = api.Problem{Status: 409, Message: "gVisor 正在安装。"}
var gvisorUnneeded = api.Problem{Status: 409, Message: "这台机器不满足 gVisor 的系统要求，或者已经装好了。"}
var started = api.Problem{Status: 409, Message: "这份方案已经开始制作。"}
var promptRequired = api.Problem{Status: 400, Message: "请写下想改什么。"}
var invalidTask = api.Problem{Status: 400, Message: "任务参数无效。"}
var noPermission = api.Problem{Status: 409, Message: "权限请求或选项无效。"}
var noQuestion = api.Problem{Status: 409, Message: "这个问题已经回答过，或者这一轮已经结束。"}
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
func (s *Service) SetHarnesses(list []settings.HarnessConfig, probe bool) {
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
		if p.online && (probe || !reflect.DeepEqual(configuredAgents(old, id), configuredAgents(list, id))) {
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
	p.probeErrors = nil
	agents := configuredAgents(s.harnesses, id)
	for key, a := range agents {
		remote, err := s.box.OpenRemote(a.Remote)
		if err != nil {
			return err
		}
		a.Remote = remote
		agents[key] = a
	}
	frame := gin.H{"configId": p.configID, "agents": agents}
	if hasRemote(agents) {
		key, err := os.ReadFile(deploykey.Path(s.repos.Dir))
		if err == nil {
			frame["deployKey"] = string(key)
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if err := wire.Send(p.ws, "config", frame); err != nil {
		return err
	}
	s.harnessesChanged()
	return nil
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

// serves reports whether the runner may work for the author on the project: a runner without a scope
// serves everyone, others only their org's projects, their project or their author.
func serves(h settings.HarnessConfig, project projects.Project, author uint64) bool {
	scope := h.Scope
	switch {
	case scope == nil:
		return true
	case scope.Kind == settings.ScopeOrg:
		return project.OrgID != nil && *project.OrgID == scope.ID
	case scope.Kind == settings.ScopeProject:
		return project.ID == scope.ID
	}
	return scope.ID == author
}

// inScope stops an author from picking a runner that does not serve them on this project. s.mu is held.
func (s *Service) inScope(c *gin.Context, harness string) error {
	var project projects.Project
	if err := s.db.WithContext(c.Request.Context()).Take(&project, projectID(c)).Error; err != nil {
		return err
	}
	for _, h := range s.harnesses {
		if h.ID == harness && !serves(h, project, auth.Current(c).ID) {
			return outOfScope
		}
	}
	return nil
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
	project.GET("/conversations/:conversationId/shares", s.listConversationShares)
	project.POST("/conversations/:conversationId/shares", s.shareConversation)
	project.DELETE("/conversations/:conversationId/shares/:token", s.unshareConversation)
	router.GET(api.Prefix+"/conversation-shares/:token", s.sharedConversation)
	project.GET("/tasks", func(c *gin.Context) { list[Task](s, c) })
	project.POST("/messages", s.newMessage)
	project.POST("/tasks", s.newTask)
	project.POST("/tasks/:taskId/stop", s.stopTask)
	project.PUT("/messages/:messageId/plan-document", s.savePlanDocument)
	project.POST("/permissions/:requestId", s.answer)
	project.POST("/questions/:requestId", s.answerQuestion)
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
	// The raw file, for images, sounds and videos the file pane shows and plays; ranges let a player seek.
	project.GET("/versions/:version/raw/*path", func(c *gin.Context) {
		file := strings.TrimPrefix(c.Param("path"), "/")
		content, err := s.repos.File(c.Request.Context(), projectID(c), c.Param("version"), file)
		if err != nil {
			api.Abort(c, err)
			return
		}
		http.ServeContent(c.Writer, c.Request, path.Base(file), time.Time{}, strings.NewReader(content))
	})
	// export downloads a version's files as a zip, for another studio to import and go on making.
	project.GET("/versions/:version/export", func(c *gin.Context) {
		ctx := c.Request.Context()
		sha, err := s.repos.CommitID(ctx, projectID(c), c.Param("version"))
		if err != nil {
			api.Abort(c, err)
			return
		}
		var game projects.Project
		if err := s.db.WithContext(ctx).Select("name").Take(&game, "id = ?", projectID(c)).Error; err != nil {
			api.Abort(c, err)
			return
		}
		c.Header("Content-Type", "application/zip")
		c.Header("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(game.Name+"-"+sha[:7]+"-工程.zip"))
		if err := s.repos.Export(ctx, projectID(c), sha, c.Writer); err != nil {
			_ = c.Error(err)
		}
	})
	// build downloads a playable version's build as a zip that plays from any static file server.
	project.GET("/versions/:version/build", func(c *gin.Context) {
		ctx := c.Request.Context()
		sha, err := s.repos.CommitID(ctx, projectID(c), c.Param("version"))
		if err != nil {
			api.Abort(c, err)
			return
		}
		built, err := s.repos.HasArtifact(projectID(c), sha)
		if err != nil {
			api.Abort(c, err)
			return
		}
		if !built {
			api.Abort(c, notBuilt)
			return
		}
		var game projects.Project
		if err := s.db.WithContext(ctx).Select("name").Take(&game, "id = ?", projectID(c)).Error; err != nil {
			api.Abort(c, err)
			return
		}
		c.Header("Content-Type", "application/zip")
		c.Header("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(game.Name+"-"+sha[:7]+"-成品.zip"))
		if err := s.repos.WriteBuild(projectID(c), sha, c.Writer); err != nil {
			_ = c.Error(err)
		}
	})
	project.PUT("/versions/:version/files/*path", s.saveFile)
	project.POST("/versions/:version/changes", s.changeFiles)
	project.POST("/directories", s.listDirs)
	// view moves the pages of the author who asks to a version; an Agent asks for its author once the author allows it.
	project.POST("/view", func(c *gin.Context) {
		var in struct {
			VersionID string `json:"versionId"`
		}
		if !api.ReadJSON(c, &in) {
			return
		}
		sha, err := s.repos.CommitID(c.Request.Context(), projectID(c), in.VersionID)
		if err != nil {
			api.Abort(c, err)
			return
		}
		s.publish(projectID(c), "view.switch", gin.H{"versionId": sha, "authorId": auth.Current(c).ID})
		api.Success(c, http.StatusOK, gin.H{"versionId": sha})
	})
	project.POST("/game-inspections", s.inspectGame)
	project.POST("/game-inspections/:requestId", s.gameInspected)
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
		id := projectID(c)
		defer s.edits.lock(id)()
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

// listHarnesses lists every runner to an admin; with projectId it lists only the runners that serve
// the current author on that project, as the composer offers them.
func (s *Service) listHarnesses(c *gin.Context) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var project *projects.Project
	if id := c.Query("projectId"); id != "" {
		project = &projects.Project{}
		if err := s.db.WithContext(c.Request.Context()).Take(project, "id = ?", id).Error; err != nil {
			api.Abort(c, err)
			return
		}
	}
	var registered []string
	if err := s.db.Model(&runnerkey.Key{}).Pluck("harness_id", &registered).Error; err != nil {
		api.Abort(c, err)
		return
	}
	out := make([]gin.H, 0, len(s.harnesses))
	for _, h := range s.harnesses {
		if project != nil && !serves(h, *project, auth.Current(c).ID) {
			continue
		}
		p := s.peers[h.ID]
		online := p != nil && p.online
		agents := []wire.Agent{}
		if online {
			agents = p.agents
		}
		item := gin.H{"id": h.ID, "name": h.Name, "online": online, "agents": agents, "platform": "", "sandboxes": []string{}, "installed": []string{}, "shells": []wire.Shell{}, "registered": slices.Contains(registered, h.ID), "scope": h.Scope, "gvisor": gin.H{"checks": []wire.Check{}, "installable": false, "installing": false, "error": ""}}
		if online {
			item["probing"] = p.configPending
			if auth.Current(c).Admin {
				if p.build != nil {
					item["build"] = p.build
				}
				if len(p.probeErrors) != 0 {
					item["probeErrors"] = p.probeErrors
				}
			}
			item["platform"] = p.platform
			item["sandboxes"] = p.sandboxes
			item["installed"] = p.installed
			item["shells"] = p.shells
			item["gvisor"] = gin.H{"checks": p.gvisor, "installable": !p.gvisorInstalling && wire.GVisorInstallable(p.gvisor), "installing": p.gvisorInstalling, "error": p.gvisorError}
		}
		out = append(out, item)
	}
	api.Success(c, 200, out)
}
func socket(c *gin.Context, serve func(*websocket.Conn)) {
	ws := websocket.Server{Handler: websocket.Handler(serve), Handshake: func(*websocket.Config, *http.Request) error { return nil }}
	ws.ServeHTTP(c.Writer, c.Request)
}

// subscriberBacklog is how many events a page may fall behind before the core drops its connection.
const subscriberBacklog = 256

// subscriber is a page's event socket. Its own goroutine writes the queued frames, so a slow page
// never holds up the core; one that falls subscriberBacklog frames behind is disconnected and reloads.
type subscriber struct {
	ws  *websocket.Conn
	out chan string
}

// send queues a frame. s.eventMu is held.
func (sub *subscriber) send(frame string) {
	select {
	case sub.out <- frame:
	default:
		sub.ws.Close()
	}
}

// write sends the queued frames until events closes the queue.
func (sub *subscriber) write() {
	var err error
	for frame := range sub.out {
		if err == nil {
			if err = websocket.Message.Send(sub.ws, frame); err != nil {
				sub.ws.Close()
			}
		}
	}
}

// events pushes project updates to the page and takes the keystrokes of its author terminals.
func (s *Service) events(c *gin.Context) {
	id := projectID(c)
	editor := projects.Role(c) != projects.RoleViewer
	socket(c, func(ws *websocket.Conn) {
		sub := &subscriber{ws: ws, out: make(chan string, subscriberBacklog)}
		go sub.write()
		s.eventMu.Lock()
		if s.subs[id] == nil {
			s.subs[id] = map[*subscriber]bool{}
		}
		s.subs[id][sub] = true
		s.eventMu.Unlock()
		if err := s.typing(sub, id, editor); err != nil {
			log.Printf("project %d events: %v", id, err)
		}
		s.eventMu.Lock()
		delete(s.subs[id], sub)
		if len(s.subs[id]) == 0 {
			delete(s.subs, id)
		}
		close(sub.out)
		s.eventMu.Unlock()
	})
}

// typing reads terminal.input frames until the page goes away. A rejected keystroke is
// answered with terminal.rejected on the same socket; anything else ends the connection.
func (s *Service) typing(sub *subscriber, project uint64, editor bool) error {
	ws := sub.ws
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
		frame, err := wire.Encode("terminal.rejected", gin.H{"terminalId": in.TerminalID, "message": p.Message})
		if err != nil {
			return err
		}
		s.eventMu.Lock()
		sub.send(frame)
		s.eventMu.Unlock()
	}
}

// publish encodes the event at once, so the caller may go on changing data, and queues it for every open page.
func (s *Service) publish(id uint64, kind string, data any) {
	frame, err := wire.Encode(kind, data)
	if err != nil {
		log.Printf("publish %s to project %d: %v", kind, id, err)
		return
	}
	s.eventMu.Lock()
	defer s.eventMu.Unlock()
	for sub := range s.subs[id] {
		sub.send(frame)
	}
}

// harnessesChanged tells every open project that a Harness came, went or changed its Agents.
func (s *Service) harnessesChanged() {
	s.eventMu.Lock()
	projects := slices.Collect(maps.Keys(s.subs))
	s.eventMu.Unlock()
	for _, id := range projects {
		s.publish(id, "harnesses.changed", gin.H{})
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
	// A branch the Agent names reaches the task when it finishes; the upload comes first and names it.
	branch := t.Branch
	if branch == "" && namedBranch(c.Query("branch"), t.BranchNumber) {
		branch = c.Query("branch")
	}
	if branch == "" || t.State != "running" {
		api.Abort(c, invalidTask)
		return
	}
	sha, e := s.repos.BranchTip(c.Request.Context(), t.ProjectID, branch)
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
	a := wire.Assignment{ConversationID: t.ConversationID, ID: t.ID, Kind: t.Kind, ProjectID: t.ProjectID, AgentID: t.AgentID, Repo: fmt.Sprintf("/git/%d.git", t.ProjectID), BaseVersionID: t.BaseVersionID, Branch: t.Branch, BranchNumber: t.BranchNumber, ExpectedTip: t.ExpectedTip, Options: t.Options, PermissionMode: t.PermissionMode}
	p, err := s.project(s.db.WithContext(ctx), t.ProjectID)
	if err != nil {
		return a, err
	}
	a.WorkDir = p.WorkDir
	if a.Server, err = s.box.OpenRemote(p.Server); err != nil {
		return a, err
	}
	if (t.Kind == "build" || t.Kind == "target") && t.MessageID != nil {
		if a.Assets, err = s.taskAssets(s.db.WithContext(ctx), p, *t.MessageID); err != nil {
			return a, err
		}
	}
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
	a.Input.Attachments, a.Input.Plain = agentAttachments(request.Attachments), t.Plain
	if t.ToolSession == "" {
		if t.ToolSession, err = auth.NewSession(db, request.Author.AuthorID); err != nil {
			return a, err
		}
		if err = db.Model(&t).Update("tool_session", t.ToolSession).Error; err != nil {
			return a, err
		}
	}
	a.Session = t.ToolSession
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
		a.Transfer = p.grant(harness, transfer{project: t.ProjectID, task: t.ID, push: t.Kind == "build" || t.Kind == "target" || t.Kind == "git"})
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

// InstallGVisor asks the Harness id to install gVisor. It reports back with a gvisor.result frame.
func (s *Service) InstallGVisor(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.configured(id) {
		return noHarness
	}
	p := s.peers[id]
	if p == nil || !p.online {
		return offline
	}
	if p.gvisorInstalling {
		return gvisorBusy
	}
	if !wire.GVisorInstallable(p.gvisor) {
		return gvisorUnneeded
	}
	if err := wire.Send(p.ws, "gvisor.install", gin.H{}); err != nil {
		return err
	}
	p.gvisorInstalling, p.gvisorError = true, ""
	return nil
}

// taskAssets lists the library assets an Agent's turn may use: the project's, its org's and those of the
// author whose request the turn answers.
func (s *Service) taskAssets(db *gorm.DB, p projects.Project, reply uint64) ([]wire.AssetRef, error) {
	var m Message
	if err := db.Take(&m, "id = ?", reply).Error; err != nil {
		return nil, err
	}
	author := m.Author.AuthorID
	if m.ReplyToID != nil {
		var request Message
		if err := db.Take(&request, "id = ?", *m.ReplyToID).Error; err != nil {
			return nil, err
		}
		author = request.Author.AuthorID
	}
	list, err := assets.Usable(db, p, author)
	return assets.Refs(list), err
}

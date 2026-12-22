package harness

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/MoYoez/openGameBox/internal/buildinfo"
	"github.com/MoYoez/openGameBox/internal/repo"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/bytedance/sonic"
	acp "github.com/coder/acp-go-sdk"
	"golang.org/x/net/websocket"
)

type runner struct {
	cfg          Config
	core         *url.URL
	ws           *websocket.Conn
	wsDone       <-chan struct{}
	mu           sync.Mutex
	wait         map[string]chan wire.Answer
	sessions     map[string]acp.SessionId
	agents       []wire.Agent
	agentConfigs map[string]agentConfig
	configID     uint64
	platform     string
	sandboxes    []string
	engine       string
	localShells  []shellCommand
	shells       []wire.Shell
	repoMu       sync.Mutex
	terminals    map[uint64]*terminal
	bind         map[string]*terminal
	termWG       sync.WaitGroup
	// The task being executed and the tasks the author asked to stop, guarded by mu.
	runID     uint64
	running   *execution
	runCancel context.CancelFunc
	stops     map[uint64]bool
}

// Run connects the runner cfg describes and works until the studio ends the connection.
func Run(ctx context.Context, cfg Config) error {
	key, e := cfg.key()
	if e != nil {
		return e
	}
	return run(ctx, cfg, key)
}

// Public proxies drop idle sockets. WebSocket control frames keep the connection
// alive even when a task is waiting on the model and the work queue is busy.
func keepAlive(ctx context.Context, ws *websocket.Conn) {
	const pingInterval = 45 * time.Second
	ping := websocket.Codec{Marshal: func(any) ([]byte, byte, error) { return nil, websocket.PingFrame, nil }}
	ticker := time.NewTicker(pingInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := ping.Send(ws, nil); err != nil {
				log.Printf("Runner ping: %v", err)
				ws.Close()
				return
			}
		}
	}
}

func run(ctx context.Context, cfg Config, key []byte) error {
	u, e := url.Parse(cfg.Core)
	if e != nil {
		return e
	}
	for _, part := range []string{"repos", "tasks", "terminals"} {
		if e = os.MkdirAll(filepath.Join(cfg.WorkDir, part), 0755); e != nil {
			return e
		}
	}
	endpoint := u.JoinPath("harness/v1/connect")
	q := endpoint.Query()
	q.Set("id", cfg.ID)
	endpoint.RawQuery = q.Encode()
	if endpoint.Scheme == "https" {
		endpoint.Scheme = "wss"
	} else {
		endpoint.Scheme = "ws"
	}
	ws, e := websocket.Dial(endpoint.String(), "", u.String())
	if e != nil {
		return e
	}
	if e = answerChallenge(ws, key, cfg.ID); e != nil {
		ws.Close()
		return e
	}
	ctx, cancel := context.WithCancel(ctx)
	r := &runner{cfg: cfg, core: u, ws: ws, wsDone: ctx.Done(), wait: map[string]chan wire.Answer{}, sessions: map[string]acp.SessionId{}, terminals: map[uint64]*terminal{}, bind: map[string]*terminal{}, stops: map[uint64]bool{}}
	defer ws.Close()
	stop := context.AfterFunc(ctx, func() { ws.Close() })
	defer stop()
	if host := u.Hostname(); host != "localhost" && !net.ParseIP(host).IsLoopback() {
		go keepAlive(ctx, ws)
	}
	var gvisor []wire.Check
	r.platform, r.sandboxes, r.engine, gvisor = machineCapabilities(ctx)
	for _, c := range gvisor {
		if !c.OK {
			log.Printf("gVisor 预检未通过：%s：%s", c.Name, c.Detail)
		}
	}
	if r.localShells, e = localShells(ctx, cfg.WorkDir); e != nil {
		cancel()
		return e
	}
	r.agents, r.shells = []wire.Agent{}, r.machineShells()
	if e = wire.Send(ws, "hello", wire.Hello{
		Agents: r.agents, Build: &buildinfo.Current, Platform: r.platform, Sandboxes: r.sandboxes,
		Shells: r.shells, Installed: InstalledAgents(), GVisor: gvisor,
	}); e != nil {
		cancel()
		return e
	}
	log.Printf("Runner %s connected to Studio", cfg.ID)
	// One execution queue per Harness keeps each project's ACP session and local worktrees ordered.
	var queueMu sync.Mutex
	var queue []wire.Frame
	wake := make(chan struct{}, 1)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			select {
			case <-ctx.Done():
				return
			case <-wake:
			}
			for {
				queueMu.Lock()
				if len(queue) == 0 {
					queueMu.Unlock()
					break
				}
				a := queue[0]
				queue = queue[1:]
				queueMu.Unlock()
				if ctx.Err() != nil {
					return
				}
				if e := r.queued(ctx, a); e != nil {
					log.Print(e)
					ws.Close()
					return
				}
			}
		}
	}()
	defer func() { cancel(); <-done; r.termWG.Wait() }()
	for {
		var f wire.Frame
		if e = wire.Codec.Receive(ws, &f); e != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return e
		}
		switch f.Type {
		case "terminal.start", "terminal.input", "terminal.resize", "terminal.kill", "terminal.bound":
			if e = r.terminalFrame(ctx, f); e != nil {
				return e
			}
		case "config", "task.assign", "gvisor.install":
			queueMu.Lock()
			queue = append(queue, f)
			queueMu.Unlock()
			select {
			case wake <- struct{}{}:
			default:
			}
		case "dirs.list":
			var in wire.DirList
			if e = sonic.Unmarshal(f.Data, &in); e != nil {
				return e
			}
			go func() {
				if err := wire.Send(r.ws, "dirs.result", r.listDirs(ctx, in)); err != nil {
					log.Printf("send folders: %v", err)
				}
			}()
		case "task.stop":
			var stop wire.Report
			if e = sonic.Unmarshal(f.Data, &stop); e != nil {
				return e
			}
			r.stopTask(stop.TaskID)
		case "permission.answer", "question.answer":
			var a wire.Answer
			if e = sonic.Unmarshal(f.Data, &a); e != nil {
				return e
			}
			r.mu.Lock()
			ch := r.wait[a.RequestID]
			r.mu.Unlock()
			if ch == nil {
				return fmt.Errorf("unknown %s", f.Type)
			}
			select {
			case ch <- a:
			case <-ctx.Done():
				return ctx.Err()
			}
		default:
			return fmt.Errorf("unknown core frame %q", f.Type)
		}
	}
}

// Harness commits never open an editor and carry the studio identity.
var gitEnv = []string{"GIT_EDITOR=true", "GIT_SEQUENCE_EDITOR=true", "GIT_AUTHOR_NAME=openGameBox", "GIT_COMMITTER_NAME=openGameBox", "GIT_AUTHOR_EMAIL=studio@opengamebox.local", "GIT_COMMITTER_EMAIL=studio@opengamebox.local"}

func git(ctx context.Context, dir string, args ...string) (string, error) {
	return gitWith(ctx, dir, nil, args...)
}
func gitWith(ctx context.Context, dir string, env []string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = dir
	cmd.Env = append(append(os.Environ(), gitEnv...), env...)
	b, e := cmd.CombinedOutput()
	if e != nil {
		return "", fmt.Errorf("git %s: %s: %w", args[0], strings.TrimSpace(string(b)), e)
	}
	return strings.TrimSpace(string(b)), nil
}
func (r *runner) execute(ctx context.Context, a wire.Assignment) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	r.mu.Lock()
	r.runID, r.runCancel = a.ID, cancel
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		delete(r.stops, a.ID)
		r.runID, r.running, r.runCancel = 0, nil, nil
		r.mu.Unlock()
	}()
	if e := wire.Send(r.ws, "task.started", wire.Report{TaskID: a.ID}); e != nil {
		return e
	}
	result := wire.Report{TaskID: a.ID}
	var sha string
	var e error
	if !r.stopRequested(a.ID) {
		sha, e = r.work(ctx, a, &result)
	}
	switch {
	case r.stopRequested(a.ID):
		result = wire.Report{TaskID: a.ID, Stopped: true}
	case e != nil:
		result.Error = e.Error()
	case sha != "":
		result.VersionID = sha
	}
	return wire.Send(r.ws, "task.finished", result)
}

func (r *runner) stopRequested(id uint64) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.stops[id]
}

// stopTask asks the Agent to cancel its turn when it is prompting, so its session stays
// usable. Otherwise, or before the task starts, it cancels the task's work directly.
func (r *runner) stopTask(id uint64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.stops[id] {
		return
	}
	r.stops[id] = true
	if r.runID != id {
		return
	}
	t := r.running
	if t == nil || !t.prompting {
		r.runCancel()
		return
	}
	close(t.stopped)
	go func() {
		if err := t.client.Cancel(context.WithoutCancel(t.ctx), acp.CancelNotification{SessionId: t.session}); err != nil {
			log.Printf("cancel task %d: %v", id, err)
		}
	}()
}

func (r *runner) work(ctx context.Context, a wire.Assignment, result *wire.Report) (sha string, err error) {
	agent, ok := r.agentConfigs[a.AgentID]
	if !ok {
		return "", fmt.Errorf("unknown agent %q", a.AgentID)
	}
	agent = agent.on(a.Server)
	start := a.BaseVersionID
	if a.Kind == "git" && a.Input.Operation == "rebase" {
		start = a.Input.SubjectID
	}
	task := &execution{r: r, ctx: ctx, task: a, agent: agent, stopped: make(chan struct{})}
	repo := coreRepo{r.core.JoinPath(a.Repo).String(), a.Transfer}
	r.mu.Lock()
	r.running = task
	r.mu.Unlock()
	if agent.Sandbox == "remote" {
		if task.remote, err = r.remoteHost(agent); err != nil {
			return "", err
		}
		if task.dir, err = r.remoteCheckout(ctx, task.remote, a.WorkDir, a.ProjectID, repo, fmt.Sprintf("%d-%d", a.ProjectID, a.ID), start); err != nil {
			return "", err
		}
		defer func() { err = errors.Join(err, task.remote.remove(context.WithoutCancel(ctx), task.dir)) }()
	} else {
		space, e := r.space(a.WorkDir)
		if e != nil {
			return "", e
		}
		task.dir = filepath.Join(space, "tasks", strconv.FormatUint(a.ID, 10))
		if e := r.checkout(ctx, space, a.ProjectID, repo, task.dir, start); e != nil {
			return "", e
		}
		defer func() {
			err = errors.Join(err, r.removeTree(context.WithoutCancel(ctx), space, a.ProjectID, task.dir))
		}()
	}
	task.visibleDir = task.dir
	if agent.contained() {
		task.visibleDir = "/workspace"
	}
	defer func() { err = errors.Join(err, task.close(ctx)) }()
	switch a.Kind {
	case "compact", "title", "discuss", "plan", "target", "build":
		blocks, e := task.prompt(ctx)
		if e != nil {
			return "", e
		}
		if e = task.agentPrompt(ctx, blocks); e != nil {
			if !overflowed(e) {
				return "", e
			}
			// The Agent's context filled up mid-turn. Its session is spent; what it changed so far is kept.
			task.forgetSession()
			result.Overflow = true
			if a.Kind == "build" || a.Kind == "target" {
				if a.Branch == "" {
					a.Branch = wire.FeatureBranch(unfinishedName, a.BranchNumber)
				}
				if result.Progress, err = r.saveProgress(ctx, task, a); err != nil {
					return "", err
				}
				if result.Progress != "" && a.BranchNumber != 0 {
					result.Branch = a.Branch
				}
			}
			return "", e
		}
		if a.Kind == "compact" {
			// The summary replaces the history, so the next turn starts a fresh session from it.
			task.forgetSession()
		}
		if task.readOnly() {
			status, e := task.git(ctx, "status", "--porcelain", "--untracked-files=all")
			if e != nil {
				return "", e
			}
			if status != "" {
				return "", errors.New("Agent 在规划阶段改动了工作树。")
			}
			task.outputMu.Lock()
			text := task.outputText.String()
			task.outputMu.Unlock()
			if a.Kind == "title" {
				result.Title = strings.TrimSpace(text)
			}
			if a.Kind == "compact" {
				if err := unmarshalReply(text, &result.Summary); err != nil {
					return "", fmt.Errorf("解析对话摘要: %w", err)
				}
				if !result.Summary.Valid() {
					return "", errors.New("Agent 返回的摘要结构无效。")
				}
			}
			// A reply without any JSON object answers the author instead of planning.
			if a.Kind == "plan" && agent.planFormat() == "json" && lastObject(text) != "" {
				if result.Plan, err = parsePlan(text); err != nil {
					return "", err
				}
			}
			return "", nil
		}
	case "git":
		if e := task.gitOperation(ctx); e != nil {
			return "", e
		}
	case "rebuild":
		// The version is already committed and pushed; only its play build is made again.
		output, e := task.buildOutput(ctx)
		if e != nil {
			return "", e
		}
		return a.BaseVersionID, r.uploadArtifact(ctx, task, a.ID, a.Branch, a.BaseVersionID, output)
	default:
		return "", fmt.Errorf("unsupported task kind %q", a.Kind)
	}
	if a.Kind == "build" || a.Kind == "target" {
		status, e := task.git(ctx, "status", "--porcelain", "--untracked-files=all")
		if e != nil {
			return "", e
		}
		if status == "" {
			return "", nil
		}
		if e = task.checkReport(&a, result); e != nil {
			return "", e
		}
	}
	if _, e := task.git(ctx, "add", "-A"); e != nil {
		return "", e
	}
	args := []string{"-c", "trailer.task.key=OpenGameBox-Task", "-c", "trailer.task.ifExists=replace",
		"commit", "--trailer", fmt.Sprintf("task: %d", a.ID)}
	switch a.Kind {
	case "build":
		args = append(args, "-m", a.Input.Request)
	case "target":
		message := a.Input.Text
		if message == "" {
			var comments []string
			for _, note := range a.Input.Targets {
				if note.Comment != "" {
					comments = append(comments, note.Comment)
				}
			}
			message = strings.Join(comments, "\n")
		}
		args = append(args, "-m", message)
	case "git":
		head, e := task.git(ctx, "rev-parse", "HEAD")
		if e != nil {
			return "", e
		}
		if a.Input.Operation == "rebase" && head == a.BaseVersionID {
			// Git skipped commits already present upstream. Preserve main as the parent of the task result.
			args = append(args, "--allow-empty", "-C", a.Input.SubjectID)
		} else {
			args = append(args, "--amend", "--no-edit")
		}
	}
	if _, e := task.git(ctx, args...); e != nil {
		return "", e
	}
	sha, e := task.git(ctx, "rev-parse", "HEAD")
	if e != nil {
		return "", e
	}
	output, e := task.buildOutput(ctx)
	if e != nil {
		return "", e
	}
	if e = task.push(ctx, sha, "refs/heads/"+a.Branch, a.ExpectedTip); e != nil {
		return "", e
	}
	return sha, r.uploadArtifact(ctx, task, a.ID, a.Branch, sha, output)
}

// buildOutput runs the project's build and returns the directory it wrote the game to.
func (t *execution) buildOutput(ctx context.Context) (string, error) {
	build, e := t.buildConfig(ctx)
	if e != nil {
		return "", e
	}
	command := t.command(ctx, build.Build)
	command.Stdout = os.Stdout
	command.Stderr = os.Stderr
	if e = command.Run(); e != nil {
		return "", fmt.Errorf("build: %w", e)
	}
	return build.Output, t.checkOutput(ctx, build.Output)
}

func (r *runner) uploadArtifact(ctx context.Context, t *execution, task uint64, branch, sha, output string) error {
	endpoint := r.core.JoinPath("harness/v1/tasks", strconv.FormatUint(task, 10), "artifact")
	q := endpoint.Query()
	q.Set("versionId", sha)
	q.Set("branch", branch)
	endpoint.RawQuery = q.Encode()
	return t.uploadOutput(ctx, endpoint.String(), output)
}

func (t *execution) buildConfig(ctx context.Context) (repo.BuildConfig, error) {
	if t.remote == nil {
		return repo.ReadBuild(t.dir)
	}
	text, err := t.remote.run(ctx, "cat "+shellQuote(path.Join(t.dir, repo.BuildFile)))
	if err != nil {
		return repo.BuildConfig{}, err
	}
	return repo.ParseBuild([]byte(text))
}

func (t *execution) checkOutput(ctx context.Context, output string) error {
	if t.remote == nil {
		_, err := os.Stat(filepath.Join(t.dir, output, "index.html"))
		return err
	}
	if _, err := t.remote.run(ctx, "test -f "+shellQuote(path.Join(t.dir, output, "index.html"))); err != nil {
		return fmt.Errorf("build output has no index.html: %w", err)
	}
	return nil
}

// uploadOutput sends the build output as a tar.gz. A remote server packs it and streams it through SSH.
func (t *execution) uploadOutput(ctx context.Context, url, output string) error {
	if t.remote == nil {
		dir := filepath.Join(t.dir, output)
		rd, wr := io.Pipe()
		defer rd.Close()
		go func() { wr.CloseWithError(archive(wr, dir)) }()
		return t.upload(ctx, url, rd)
	}
	dir := path.Join(t.dir, output)
	pack := t.remote.command(ctx, "tar -czf - -C "+shellQuote(dir)+" .")
	var stderr bytes.Buffer
	pack.Stderr = &stderr
	body, err := pack.StdoutPipe()
	if err != nil {
		return err
	}
	if err = pack.Start(); err != nil {
		return err
	}
	err = t.upload(ctx, url, body)
	if waitErr := pack.Wait(); waitErr != nil {
		return errors.Join(err, t.remote.failure(stderr.String(), waitErr))
	}
	return err
}

func archive(out io.Writer, dir string) error {
	gz := gzip.NewWriter(out)
	tw := tar.NewWriter(gz)
	err := fs.WalkDir(os.DirFS(dir), ".", func(path string, entry fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		if entry.IsDir() {
			return nil
		}
		stat, e := entry.Info()
		if e != nil {
			return e
		}
		if !stat.Mode().IsRegular() {
			return fmt.Errorf("unsupported build output %s", path)
		}
		h, e := tar.FileInfoHeader(stat, "")
		if e != nil {
			return e
		}
		h.Name = path
		if e = tw.WriteHeader(h); e != nil {
			return e
		}
		f, e := os.OpenInRoot(dir, filepath.FromSlash(path))
		if e != nil {
			return e
		}
		defer f.Close()
		_, e = io.Copy(tw, f)
		return e
	})
	return errors.Join(err, tw.Close(), gz.Close())
}
func (t *execution) upload(ctx context.Context, url string, body io.Reader) error {
	req, e := http.NewRequestWithContext(ctx, "PUT", url, body)
	if e != nil {
		return e
	}
	req.Header.Set("Content-Type", "application/gzip")
	req.Header.Set("Authorization", "Bearer "+t.task.Transfer)
	res, e := http.DefaultClient.Do(req)
	if e != nil {
		return e
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		b, _ := io.ReadAll(res.Body)
		return fmt.Errorf("artifact upload: %s %s", res.Status, b)
	}
	return nil
}

// removeContainer force-removes a container. A container that --rm already removed counts as removed.
func (r *runner) removeContainer(ctx context.Context, name string) error {
	out, err := exec.CommandContext(ctx, r.engine, "rm", "--force", name).CombinedOutput()
	if err == nil {
		return nil
	}
	left, listErr := exec.CommandContext(ctx, r.engine, "ps", "-aq", "--filter", "name=^"+name+"$").Output()
	if listErr == nil && len(strings.TrimSpace(string(left))) == 0 {
		return nil
	}
	return errors.Join(fmt.Errorf("remove container %s: %s: %w", name, strings.TrimSpace(string(out)), err), listErr)
}

// overflowMarkers are the phrases Agents use when a prompt no longer fits their context window. A turn the
// Agent ends with the ACP stop reason max_tokens has run out of room as well.
var overflowMarkers = []string{"context length", "context window", "maximum context", "context_length_exceeded", "prompt is too long", "too many tokens", "max_tokens", "上下文"}

func overflowed(err error) bool {
	text := strings.ToLower(err.Error())
	for _, marker := range overflowMarkers {
		if strings.Contains(text, marker) {
			return true
		}
	}
	return false
}

// saveProgress commits and pushes what an interrupted turn changed, so the next turn can go on from it.
func (r *runner) saveProgress(ctx context.Context, task *execution, a wire.Assignment) (string, error) {
	status, e := task.git(ctx, "status", "--porcelain", "--untracked-files=all")
	if e != nil || status == "" {
		return "", e
	}
	if _, e = task.git(ctx, "add", "-A"); e != nil {
		return "", e
	}
	message := "未完成：" + a.Input.Request
	if a.Kind == "target" {
		message = "未完成：" + a.Input.Text
	}
	if _, e = task.git(ctx, "-c", "trailer.task.key=OpenGameBox-Task", "commit", "--trailer", fmt.Sprintf("task: %d", a.ID), "-m", message); e != nil {
		return "", e
	}
	sha, e := task.git(ctx, "rev-parse", "HEAD")
	if e != nil {
		return "", e
	}
	return sha, task.push(ctx, sha, "refs/heads/"+a.Branch, a.ExpectedTip)
}

// unfinishedName names a new branch that only holds what an interrupted turn saved.
const unfinishedName = "unfinished-work"

// checkReport takes the report the Agent made with report_work before a turn that changed the project ends. The confirmed plan's
// steps are marked done for the author, and a new branch takes the English name the Agent chose.
func (t *execution) checkReport(a *wire.Assignment, result *wire.Report) error {
	var entries []wire.PlanEntry
	if a.Input.Plan != nil {
		entries = a.Input.Plan.Entries
	}
	t.outputMu.Lock()
	report := t.report
	t.outputMu.Unlock()
	if report == nil {
		return errors.New("Agent 没有调用 report_work 汇报这一轮的改动，改动没有提交。")
	}
	if len(entries) > 0 {
		done := make([]map[string]string, len(entries))
		for i, entry := range entries {
			done[i] = map[string]string{"content": entry.Content, "status": "completed", "priority": entry.Priority}
		}
		update, err := sonic.Marshal(map[string]any{"sessionUpdate": "plan", "entries": done})
		if err != nil {
			return err
		}
		if err = wire.Send(t.r.ws, "task.update", wire.Report{TaskID: a.ID, Update: update}); err != nil {
			return err
		}
	}
	if a.Branch == "" {
		a.Branch = wire.FeatureBranch(report.Branch, a.BranchNumber)
		result.Branch = a.Branch
	}
	return nil
}

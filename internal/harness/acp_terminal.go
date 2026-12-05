package harness

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"path"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/MoYoez/openGameBox/internal/wire"
	acp "github.com/coder/acp-go-sdk"
)

func (t *execution) CreateTerminal(ctx context.Context, req acp.CreateTerminalRequest) (acp.CreateTerminalResponse, error) {
	var res acp.CreateTerminalResponse
	if t.readOnly() || req.SessionId != t.session || req.Command == "" || req.OutputByteLimit != nil && *req.OutputByteLimit < 0 {
		return res, errors.New("invalid terminal request for this session")
	}
	dir := t.visibleDir
	if req.Cwd != nil {
		dir = *req.Cwd
	}
	if t.agent.Sandbox != "local" {
		dir = path.Clean(dir)
		if dir != t.visibleDir && !strings.HasPrefix(dir, t.visibleDir+"/") {
			return res, errors.New("terminal cwd is outside the task workspace")
		}
	} else {
		rel, err := filepath.Rel(t.dir, dir)
		if err != nil || !filepath.IsAbs(dir) || !filepath.IsLocal(rel) {
			return res, errors.New("terminal cwd is outside the task workspace")
		}
	}
	term := t.r.newTerminal(t.ctx)
	term.owner = t
	term.limit = req.OutputByteLimit
	requestID := rand.Text()
	term.run = func() error { return t.runACPCommand(term, req, dir, requestID) }
	t.r.mu.Lock()
	t.r.bind[requestID] = term
	t.r.mu.Unlock()
	display := strings.Join(append([]string{req.Command}, req.Args...), " ")
	err := wire.Send(t.r.ws, "terminal.opened", wire.TerminalOpened{TaskID: t.task.ID, RequestID: requestID, Command: display, VersionID: t.task.BaseVersionID})
	if err != nil {
		t.r.mu.Lock()
		delete(t.r.bind, requestID)
		t.r.mu.Unlock()
		term.cancel()
		return res, err
	}
	select {
	case <-term.bound:
		res.TerminalId = acp.TerminalId(strconv.FormatUint(term.id, 10))
		return res, nil
	case <-ctx.Done():
		term.cancel()
		return res, ctx.Err()
	case <-t.ctx.Done():
		term.cancel()
		return res, t.ctx.Err()
	}
}
func (t *execution) runACPCommand(term *terminal, req acp.CreateTerminalRequest, dir, requestID string) error {
	if t.agent.Sandbox == "local" {
		cmd := localTerminal(term.ctx, req.Command, req.Args...)
		cmd.Dir = dir
		cmd.Env = append(cmd.Environ(), t.agent.environment()...)
		for _, env := range req.Env {
			cmd.Env = append(cmd.Env, env.Name+"="+env.Value)
		}
		return term.command(cmd)
	}
	var env []string
	for _, e := range req.Env {
		env = append(env, e.Name+"="+e.Value)
	}
	marker := "/tmp/opengamebox-terminal-" + requestID
	argv := append(groupLaunch(marker), append([]string{req.Command}, req.Args...)...)
	cmd := t.sandboxExec(term.ctx, dir, env, argv)
	cmd.Cancel = func() error {
		out, err := t.sandboxExec(context.Background(), "/", nil, groupStop(marker)).CombinedOutput()
		if err != nil {
			return fmt.Errorf("stop sandbox terminal: %s: %w", out, err)
		}
		return nil
	}
	return term.command(cmd)
}
func (t *execution) terminal(session acp.SessionId, id acp.TerminalId) (*terminal, error) {
	n, err := strconv.ParseUint(string(id), 10, 64)
	if err != nil {
		return nil, err
	}
	t.r.mu.Lock()
	defer t.r.mu.Unlock()
	term := t.r.terminals[n]
	if session != t.session || term == nil || term.owner != t {
		return nil, errors.New("unknown session terminal")
	}
	return term, nil
}
func (t *execution) TerminalOutput(_ context.Context, req acp.TerminalOutputRequest) (acp.TerminalOutputResponse, error) {
	term, err := t.terminal(req.SessionId, req.TerminalId)
	if err != nil {
		return acp.TerminalOutputResponse{}, err
	}
	term.mu.Lock()
	defer term.mu.Unlock()
	return acp.TerminalOutputResponse{Output: string(term.output), Truncated: term.truncated, ExitStatus: term.status}, nil
}
func (t *execution) WaitForTerminalExit(ctx context.Context, req acp.WaitForTerminalExitRequest) (acp.WaitForTerminalExitResponse, error) {
	var res acp.WaitForTerminalExitResponse
	term, err := t.terminal(req.SessionId, req.TerminalId)
	if err != nil {
		return res, err
	}
	select {
	case <-ctx.Done():
		return res, ctx.Err()
	case <-term.done:
		res.ExitCode = term.status.ExitCode
		res.Signal = term.status.Signal
		return res, nil
	}
}
func (t *execution) KillTerminal(ctx context.Context, req acp.KillTerminalRequest) (acp.KillTerminalResponse, error) {
	term, err := t.terminal(req.SessionId, req.TerminalId)
	if err == nil {
		term.cancel()
		select {
		case <-term.done:
		case <-ctx.Done():
			err = ctx.Err()
		}
	}
	return acp.KillTerminalResponse{}, err
}
func (t *execution) ReleaseTerminal(ctx context.Context, req acp.ReleaseTerminalRequest) (acp.ReleaseTerminalResponse, error) {
	var res acp.ReleaseTerminalResponse
	term, err := t.terminal(req.SessionId, req.TerminalId)
	if err != nil {
		return res, err
	}
	term.cancel()
	select {
	case <-ctx.Done():
		return res, ctx.Err()
	case <-term.done:
	}
	t.r.mu.Lock()
	delete(t.r.terminals, term.id)
	t.r.mu.Unlock()
	return res, nil
}
func (t *execution) closeTerminals() {
	t.r.mu.Lock()
	var owned []*terminal
	for id, term := range t.r.terminals {
		if term.owner == t {
			owned = append(owned, term)
			delete(t.r.terminals, id)
		}
	}
	t.r.mu.Unlock()
	for _, term := range owned {
		term.cancel()
		<-term.done
	}
}

// A command started through groupLaunch leads its own process group and records the
// group id in marker, so groupStop can end it together with its children.
const launchScript = `echo "$$" > "$1"; [ ! -f "$1.stop" ] || exit 137; shift; exec "$@"`
const stopScript = `: > "$1.stop"; if [ -f "$1" ] && read -r pid < "$1"; then kill -KILL "-$pid"; fi`

func groupLaunch(marker string) []string {
	return []string{"setsid", "sh", "-c", launchScript, "terminal", marker}
}
func groupStop(marker string) []string { return []string{"sh", "-c", stopScript, "terminal", marker} }

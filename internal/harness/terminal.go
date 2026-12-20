package harness

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/MoYoez/openGameBox/internal/wire"
	pty "github.com/aymanbagabas/go-pty"
	"github.com/bytedance/sonic"
	acp "github.com/coder/acp-go-sdk"
)

type terminal struct {
	r           *runner
	owner       *execution
	ctx         context.Context
	cancel      context.CancelFunc
	id          uint64
	bound, done chan struct{}
	run         func() error
	inputs      chan string
	mu          sync.Mutex
	limit       *int64
	remainder   []byte
	output      []byte
	truncated   bool
	status      *acp.TerminalExitStatus
	// An author session keeps its window size, applied once the pseudo-terminal exists.
	size wire.TerminalSize
	pty  pty.Pty
}

func (r *runner) newTerminal(ctx context.Context) *terminal {
	ctx, cancel := context.WithCancel(ctx)
	return &terminal{r: r, ctx: ctx, cancel: cancel, bound: make(chan struct{}), done: make(chan struct{})}
}
func (r *runner) terminalFrame(ctx context.Context, f wire.Frame) error {
	switch f.Type {
	case "terminal.start":
		var cmd wire.TerminalStart
		if err := sonic.Unmarshal(f.Data, &cmd); err != nil {
			return err
		}
		r.mu.Lock()
		agent, ok := r.agentConfigs[cmd.AgentID]
		r.mu.Unlock()
		if !ok {
			return fmt.Errorf("unknown terminal agent %q", cmd.AgentID)
		}
		term := r.newTerminal(ctx)
		term.id = cmd.TerminalID
		term.inputs = make(chan string, terminalInputBuffer)
		term.size = cmd.Size
		term.run = func() error { return term.authorSession(cmd, agent.on(cmd.Server)) }
		r.mu.Lock()
		r.terminals[term.id] = term
		r.mu.Unlock()
		term.start()
	case "terminal.bound":
		var b wire.TerminalBound
		if err := sonic.Unmarshal(f.Data, &b); err != nil {
			return err
		}
		r.mu.Lock()
		term := r.bind[b.RequestID]
		if term == nil {
			r.mu.Unlock()
			return fmt.Errorf("unknown terminal request %q", b.RequestID)
		}
		delete(r.bind, b.RequestID)
		term.id = b.TerminalID
		r.terminals[term.id] = term
		r.mu.Unlock()
		term.start()
		close(term.bound)
	case "terminal.input":
		var in wire.TerminalInput
		if err := sonic.Unmarshal(f.Data, &in); err != nil {
			return err
		}
		r.mu.Lock()
		term := r.terminals[in.TerminalID]
		r.mu.Unlock()
		// The core can send input while the exit frame is in flight.
		if term == nil {
			return nil
		}
		if term.inputs == nil {
			return fmt.Errorf("terminal %d does not take input", in.TerminalID)
		}
		select {
		case term.inputs <- in.Data:
		case <-term.done:
		}
	case "terminal.resize":
		var size wire.TerminalResize
		if err := sonic.Unmarshal(f.Data, &size); err != nil {
			return err
		}
		r.mu.Lock()
		term := r.terminals[size.TerminalID]
		r.mu.Unlock()
		// The core can send a resize while the exit frame is in flight.
		if term == nil {
			return nil
		}
		return term.resize(size.TerminalSize)
	case "terminal.kill":
		var id wire.TerminalBound
		if err := sonic.Unmarshal(f.Data, &id); err != nil {
			return err
		}
		r.mu.Lock()
		term := r.terminals[id.TerminalID]
		r.mu.Unlock()
		// The core can send kill while the exit frame is in flight.
		if term != nil {
			term.cancel()
		}
	}
	return nil
}
func (t *terminal) start() {
	t.r.termWG.Add(1)
	go func() {
		defer t.r.termWG.Done()
		err := t.run()
		exitCode := 0
		var signal string
		var exited *exec.ExitError
		if errors.As(err, &exited) {
			exitCode, signal = processExit(exited.ProcessState)
		} else if err != nil {
			exitCode = 1
		}
		// Anything but the Shell's own exit, such as a checkout that failed before it started, is shown in the terminal.
		if err != nil && (exited == nil || err.Error() != exited.Error()) {
			_, _ = t.Write([]byte("\r\n" + failedStyle + "终端没能启动：" + err.Error() + resetStyle + "\r\n"))
		}
		t.mu.Lock()
		if len(t.remainder) != 0 {
			_ = t.emit("�")
			t.remainder = nil
		}
		code := int64(exitCode)
		if signal != "" {
			t.status = &acp.TerminalExitStatus{Signal: &signal}
		} else {
			t.status = &acp.TerminalExitStatus{ExitCode: &code}
		}
		t.mu.Unlock()
		if err = wire.Send(t.r.ws, "terminal.exit", wire.TerminalExit{TerminalID: t.id, ExitCode: &exitCode}); err != nil {
			_ = t.r.ws.Close()
		}
		if t.owner == nil {
			t.r.mu.Lock()
			delete(t.r.terminals, t.id)
			t.r.mu.Unlock()
		}
		t.cancel()
		close(t.done)
	}()
}
func (t *terminal) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	b := append(t.remainder, p...)
	end := 0
	for end < len(b) && utf8.FullRune(b[end:]) {
		_, size := utf8.DecodeRune(b[end:])
		end += size
	}
	text := strings.ToValidUTF8(string(b[:end]), "�")
	t.remainder = append(t.remainder[:0], b[end:]...)
	if text != "" {
		if err := t.emit(text); err != nil {
			return 0, err
		}
	}
	return len(p), nil
}

// emit runs under mu and keeps the ACP output limit independent from the full project log.
func (t *terminal) emit(text string) error {
	if t.owner != nil {
		t.output = append(t.output, text...)
		if t.limit != nil && int64(len(t.output)) > *t.limit {
			offset := len(t.output) - int(*t.limit)
			for offset < len(t.output) && !utf8.RuneStart(t.output[offset]) {
				offset++
			}
			copy(t.output, t.output[offset:])
			t.output = t.output[:len(t.output)-offset]
			t.truncated = true
		}
	}
	err := wire.Send(t.r.ws, "terminal.output", wire.TerminalOutput{TerminalID: t.id, Data: text})
	if err != nil {
		_ = t.r.ws.Close()
	}
	return err
}
func (t *terminal) command(cmd *exec.Cmd) error {
	cmd.Stdout, cmd.Stderr = t, t
	return cmd.Run()
}

// authorSession keeps one Shell running in its own worktree until it exits or is killed.
func (t *terminal) authorSession(in wire.TerminalStart, agent agentConfig) (err error) {
	r := t.r
	repo := coreRepo{r.core.JoinPath(fmt.Sprintf("/git/%d.git", in.ProjectID)).String(), in.Transfer}
	if agent.Sandbox != "local" && !slices.ContainsFunc(sandboxShells, func(sh wire.Shell) bool { return sh.ID == in.Shell }) {
		return fmt.Errorf("unknown sandbox shell %q", in.Shell)
	}
	if agent.Sandbox == "remote" {
		host, err := r.remoteHost(agent)
		if err != nil {
			return err
		}
		var dir string
		dir, err = r.remoteCheckout(t.ctx, host, in.WorkDir, in.ProjectID, repo, fmt.Sprintf("%d-terminal-%d", in.ProjectID, in.TerminalID), in.VersionID)
		if err != nil {
			return err
		}
		// Closing the session first ends the Shell's process group, then removes the clone.
		marker := dir + ".pid"
		defer func() { err = errors.Join(err, host.remove(context.WithoutCancel(t.ctx), dir, marker, marker+".stop")) }()
		// setsid -c keeps the remote pseudo-terminal as the Shell's controlling terminal.
		launch := append([]string{"setsid", "-c"}, groupLaunch(marker)[1:]...)
		cmd := host.in(t.ctx, dir, append(agent.environment(), terminalType), append(launch, in.Shell), nil)
		cmd.Args = slices.Insert(cmd.Args, 1, "-tt")
		return t.session(cmd, func(p *os.Process) error {
			_, stopErr := host.run(context.WithoutCancel(t.ctx), shellWords(groupStop(marker)))
			if err := p.Kill(); !errors.Is(err, os.ErrProcessDone) {
				stopErr = errors.Join(stopErr, err)
			}
			return stopErr
		})
	}
	space, err := r.space(in.WorkDir)
	if err != nil {
		return err
	}
	dir := filepath.Join(space, "terminals", strconv.FormatUint(in.TerminalID, 10))
	if err = r.checkout(t.ctx, space, in.ProjectID, repo, dir, in.VersionID); err != nil {
		return err
	}
	defer func() { err = errors.Join(err, r.removeTree(context.WithoutCancel(t.ctx), space, in.ProjectID, dir)) }()
	if agent.contained() {
		container := fmt.Sprintf("opengamebox-terminal-%s-%d", r.cfg.ID, in.TerminalID)
		args := agent.containerArgs(container, dir+":/workspace")
		err = t.session(exec.CommandContext(t.ctx, r.engine, append(args, "-t", "-e", terminalType, agent.Image, in.Shell)...), killTree)
		if t.ctx.Err() != nil {
			err = errors.Join(err, r.removeContainer(context.WithoutCancel(t.ctx), container))
		}
		return err
	}
	i := slices.IndexFunc(r.localShells, func(sh shellCommand) bool { return sh.ID == in.Shell })
	if i < 0 {
		return fmt.Errorf("unknown shell %q", in.Shell)
	}
	shell := r.localShells[i]
	cmd := exec.CommandContext(t.ctx, shell.path, shell.args...)
	cmd.Dir = dir
	cmd.Env = append(cmd.Environ(), append(agent.environment(), terminalType)...)
	if runtime.GOOS == "windows" && shell.ID == "bash" {
		cmd.Env = append(cmd.Environ(), "PATH="+filepath.Dir(shell.path)+string(os.PathListSeparator)+os.Getenv("PATH"))
	}
	return t.session(cmd, killTree)
}

// session runs the command described by spec in a pseudo-terminal and relays keystrokes
// and window sizes until it exits; stop ends the command and its children.
func (t *terminal) session(spec *exec.Cmd, stop func(*os.Process) error) error {
	p, err := pty.New()
	if err != nil {
		return err
	}
	// The pseudo-terminal is closed exactly once, and forgotten first, so a resize never reaches a closed one;
	// closing a ConPTY twice corrupts the process's heap.
	closed := false
	release := func() error {
		t.mu.Lock()
		t.pty = nil
		t.mu.Unlock()
		if closed {
			return nil
		}
		closed = true
		return p.Close()
	}
	defer release()
	t.mu.Lock()
	t.pty = p
	size := t.size
	t.mu.Unlock()
	if err = p.Resize(size.Cols, size.Rows); err != nil {
		return err
	}
	cmd := p.CommandContext(t.ctx, spec.Path, spec.Args[1:]...)
	cmd.Dir, cmd.Env = spec.Dir, spec.Env
	cmd.Cancel = func() error { return stop(cmd.Process) }
	if err = cmd.Start(); err != nil {
		return err
	}
	copied := make(chan struct{})
	go func() {
		_, _ = io.Copy(t, p)
		close(copied)
	}()
	go t.feed(p)
	err = cmd.Wait()
	// Closing the child's side ends the output once it is drained; ConPTY has no such side.
	if u, ok := p.(pty.UnixPty); ok {
		err = errors.Join(err, u.Slave().Close())
	} else {
		err = errors.Join(err, release())
	}
	<-copied
	return err
}
func (t *terminal) resize(size wire.TerminalSize) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.size = size
	if t.pty == nil {
		return nil
	}
	return t.pty.Resize(size.Cols, size.Rows)
}

// feed writes each keystroke batch in arrival order until the session ends.
func (t *terminal) feed(in io.Writer) {
	for {
		select {
		case <-t.ctx.Done():
			return
		case data := <-t.inputs:
			if _, err := io.WriteString(in, data); err != nil {
				return
			}
		}
	}
}

// ANSI styles for the line a terminal shows when it could not start.
const (
	failedStyle = "\x1b[31m"
	resetStyle  = "\x1b[0m"
)

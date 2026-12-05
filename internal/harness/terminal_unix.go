//go:build !windows

package harness

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"syscall"

	"golang.org/x/sys/unix"
)

func processExit(state *os.ProcessState) (int, string) {
	status := state.Sys().(syscall.WaitStatus)
	if status.Signaled() {
		sig := status.Signal()
		return 128 + int(sig), unix.SignalName(sig)
	}
	return state.ExitCode(), ""
}

// killTree ends a process and the group it leads.
func killTree(p *os.Process) error {
	err := syscall.Kill(-p.Pid, syscall.SIGKILL)
	if errors.Is(err, syscall.ESRCH) {
		return os.ErrProcessDone
	}
	return err
}

func localTerminal(ctx context.Context, command string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, command, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		if errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return err
	}
	return cmd
}

// The key file is written with mode 0600, which ssh accepts.
func restrictKey(string) error { return nil }

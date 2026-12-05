package harness

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

func processExit(state *os.ProcessState) (int, string) { return state.ExitCode(), "" }

// killTree ends a process and its descendants.
func killTree(p *os.Process) error {
	return exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(p.Pid)).Run()
}

func localTerminal(ctx context.Context, command string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, command, args...)
	ext := strings.ToLower(filepath.Ext(cmd.Path))
	if cmd.Err == nil && (ext == ".cmd" || ext == ".bat") {
		line := `"` + cmd.Path + `"`
		for _, arg := range args {
			word := syscall.EscapeArg(arg)
			if strings.ContainsAny(arg, "&|<>^()") && !strings.HasPrefix(word, `"`) {
				word = `"` + word + `"`
			}
			line += " " + word
		}
		cmd = exec.CommandContext(ctx, os.Getenv("ComSpec"))
		cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: `cmd.exe /d /s /c "` + line + `"`}
	}
	cmd.Cancel = func() error { return exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(cmd.Process.Pid)).Run() }
	return cmd
}

// OpenSSH for Windows refuses a private key that other accounts can read, and a new
// file inherits its directory's access list.
func restrictKey(path string) error {
	me, err := user.Current()
	if err != nil {
		return err
	}
	out, err := exec.Command("icacls", path, "/inheritance:r", "/grant:r", me.Username+":F").CombinedOutput()
	if err != nil {
		return fmt.Errorf("icacls %s: %s: %w", path, strings.TrimSpace(string(out)), err)
	}
	return nil
}

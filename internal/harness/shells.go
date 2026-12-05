package harness

import (
	"context"
	"os/exec"
	"runtime"

	"github.com/MoYoez/openGameBox/internal/wire"
)

// Keystrokes sent to a session wait here until the Shell has started.
const terminalInputBuffer = 64

// Author sessions run in a pseudo-terminal that reports itself as xterm, which the page emulates.
const terminalType = "TERM=xterm-256color"

type shellCommand struct {
	wire.Shell
	path string
	args []string
}

var powershellArgs = []string{"-NoLogo"}

// Sandbox images and remote servers are assumed to provide bash and sh.
var sandboxShells = []wire.Shell{{ID: "bash", Name: "Bash"}, {ID: "sh", Name: "sh"}}

func localShells(ctx context.Context, dir string) ([]shellCommand, error) {
	var shells []shellCommand
	candidates := []shellCommand{
		{Shell: wire.Shell{ID: "bash", Name: "Bash"}},
		{Shell: wire.Shell{ID: "zsh", Name: "Zsh"}},
		{Shell: wire.Shell{ID: "sh", Name: "sh"}},
		{Shell: wire.Shell{ID: "pwsh", Name: "PowerShell 7"}, args: powershellArgs},
	}
	if runtime.GOOS == "windows" {
		bash, err := git(ctx, dir, "var", "GIT_SHELL_PATH")
		if err != nil {
			return nil, err
		}
		shells = append(shells, shellCommand{Shell: wire.Shell{ID: "bash", Name: "Git Bash"}, path: bash})
		candidates = []shellCommand{
			{Shell: wire.Shell{ID: "pwsh", Name: "PowerShell 7"}, args: powershellArgs},
			{Shell: wire.Shell{ID: "powershell", Name: "Windows PowerShell"}, args: powershellArgs},
		}
	}
	for _, c := range candidates {
		if path, err := exec.LookPath(c.ID); err == nil {
			c.path = path
			shells = append(shells, c)
		}
	}
	return shells, nil
}

// agentShells are the shells of this machine for a local Agent, otherwise the sandbox shells.
func (r *runner) agentShells(a agentConfig) []wire.Shell {
	if a.Sandbox != "local" {
		return sandboxShells
	}
	return r.machineShells()
}
func (r *runner) machineShells() []wire.Shell {
	shells := make([]wire.Shell, len(r.localShells))
	for i, sh := range r.localShells {
		shells[i] = sh.Shell
	}
	return shells
}

package harness

import (
	"maps"
	"slices"

	"github.com/MoYoez/openGameBox/internal/settings"
	"github.com/MoYoez/openGameBox/internal/wire"
)

type agentConfig settings.AgentConfig

// Presets report detailed plans as JSON. A custom command keeps ACP plan updates unless the wizard chose JSON.
func (a agentConfig) planFormat() string {
	if a.PlanFormat != "" {
		return a.PlanFormat
	}
	if a.Preset == "custom" {
		return "acp"
	}
	return "json"
}
func (a agentConfig) environment() []string {
	var env []string
	for _, k := range slices.Sorted(maps.Keys(a.Env)) {
		env = append(env, k+"="+a.Env[k])
	}
	return env
}

// on is the Agent as it runs for a project on server: over SSH there, whatever its own sandbox. A
// project without a server runs the Agent as configured.
func (a agentConfig) on(server *wire.Remote) agentConfig {
	if server != nil {
		a.Sandbox, a.Remote = "remote", server
	}
	return a
}

// contained reports whether the Agent runs in a Docker or Podman container.
func (a agentConfig) contained() bool { return a.Sandbox == "docker" || a.Sandbox == "isolated" }

// containerArgs are the same for Docker and Podman. gVisor only adds its runtime.
func (a agentConfig) containerArgs(name, mount string) []string {
	args := []string{"run", "--rm", "-i", "--name", name, "-v", mount, "-w", "/workspace"}
	if a.Sandbox == "isolated" {
		args = append(args, "--runtime="+a.Runtime)
	}
	for _, m := range a.Mounts {
		args = append(args, "-v", m)
	}
	if a.Preset == "deepseek" {
		// Let the container engine inherit the runner's key without putting its value in argv.
		args = append(args, "-e", "DEEPSEEK_API_KEY")
	}
	for _, e := range a.environment() {
		args = append(args, "-e", e)
	}
	return args
}

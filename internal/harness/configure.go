package harness

import (
	"context"
	"errors"
	"fmt"
	"log"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"

	"github.com/MoYoez/openGameBox/config/sandbox"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/bytedance/sonic"
)

// machineCapabilities reports the platform, the sandboxes this machine offers, the container
// engine, preferring Podman over Docker, and the gVisor precheck. Remote Agents need only ssh.
func machineCapabilities(ctx context.Context) (string, []string, string, []wire.Check) {
	sandboxes := []string{"local"}
	engine := containerEngine(ctx)
	registered := false
	if engine != "" {
		sandboxes = append(sandboxes, "docker")
		if registered = hasRunsc(ctx, engine); registered {
			sandboxes = append(sandboxes, "isolated")
		}
	}
	return machinePlatform(), append(sandboxes, "remote"), engine, gvisorChecks(engine, registered)
}
func machinePlatform() string {
	if runtime.GOOS == "windows" {
		arch := runtime.GOARCH
		if arch == "amd64" {
			arch = "x64"
		}
		return "Windows " + arch
	}
	if runtime.GOOS != "linux" {
		return runtime.GOOS + " " + runtime.GOARCH
	}
	platform := "Linux " + runtime.GOARCH
	if release, err := os.ReadFile("/proc/sys/kernel/osrelease"); err == nil {
		kernel := strings.TrimSpace(string(release))
		version, _, _ := strings.Cut(kernel, "-")
		platform = "Linux " + version
		if strings.Contains(strings.ToLower(kernel), "wsl2") {
			platform += "（WSL2）"
		}
	}
	return platform
}

// agentPresets say how to tell that an Agent preset is ready on this machine: the program its ACP
// command starts, and the folder in the home directory where the Agent keeps its login. Codex and
// Claude Code run through npx adapters that bring their own CLI, so their logins are what show them.
var agentPresets = []struct{ preset, program, login string }{
	{"codex", "npx", ".codex"},
	{"claude-code", "npx", ".claude"},
	{"deepseek", "dsh", ".dsh/llm-deepseek"},
}

// InstalledAgents lists the presets whose program is on PATH and whose login folder exists.
func InstalledAgents() []string {
	home, err := os.UserHomeDir()
	if err != nil {
		panic(err)
	}
	found := []string{}
	for _, a := range agentPresets {
		_, missing := exec.LookPath(a.program)
		_, absent := os.Stat(filepath.Join(home, a.login))
		if missing == nil && absent == nil {
			found = append(found, a.preset)
		}
	}
	return found
}

func containerEngine(ctx context.Context) string {
	for _, name := range []string{"podman", "docker"} {
		if _, err := exec.LookPath(name); err == nil && exec.CommandContext(ctx, name, "info").Run() == nil {
			return name
		}
	}
	return ""
}
func hasRunsc(ctx context.Context, engine string) bool {
	if engine == "podman" {
		out, err := exec.CommandContext(ctx, "podman", "--runtime=runsc", "info", "--format", "{{.Host.OCIRuntime.Name}}").Output()
		return err == nil && strings.TrimSpace(string(out)) == "runsc"
	}
	out, err := exec.CommandContext(ctx, "docker", "info", "--format", "{{json .Runtimes}}").Output()
	return err == nil && strings.Contains(string(out), `"runsc"`)
}

func (r *runner) queued(ctx context.Context, f wire.Frame) error {
	if f.Type == "config" {
		var update struct {
			Agents    map[string]agentConfig `json:"agents"`
			ConfigID  uint64                 `json:"configId"`
			DeployKey string                 `json:"deployKey"`
		}
		if err := sonic.Unmarshal(f.Data, &update); err != nil {
			return err
		}
		if update.Agents == nil {
			return errors.New("config requires an agents map")
		}
		if update.DeployKey != "" {
			key := filepath.Join(r.cfg.WorkDir, deployKeyFile)
			if err := os.WriteFile(key, []byte(update.DeployKey), 0600); err != nil {
				return err
			}
			if err := restrictKey(key); err != nil {
				return err
			}
		}
		return r.applyAgents(ctx, update.Agents, update.ConfigID)
	}
	if f.Type == "gvisor.install" {
		var result wire.GVisorResult
		if err := installGVisor(ctx, r.cfg.WorkDir, r.engine); err != nil {
			log.Printf("install gVisor: %v", err)
			result.Error = err.Error()
		}
		r.mu.Lock()
		defer r.mu.Unlock()
		r.platform, r.sandboxes, r.engine, result.GVisor = machineCapabilities(ctx)
		result.Sandboxes = r.sandboxes
		return wire.Send(r.ws, "gvisor.result", result)
	}
	var a wire.Assignment
	if err := sonic.Unmarshal(f.Data, &a); err != nil {
		return err
	}
	return r.execute(ctx, a)
}

func (r *runner) applyAgents(ctx context.Context, desired map[string]agentConfig, configID uint64) error {
	root, err := os.MkdirTemp(r.cfg.WorkDir, "probe-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(root)
	available := map[string]agentConfig{}
	advertised := []wire.Agent{}
	clear(r.sessions)
	for _, id := range slices.Sorted(maps.Keys(desired)) {
		a := desired[id]
		info := wire.Agent{ID: id, Name: a.Name, Skills: []wire.Skill{}, Imports: append([]string{}, a.Imports...), Modes: []wire.Mode{}, Shells: r.agentShells(a), Options: []wire.ConfigOption{}, Permission: a.Permission}
		err := r.probeAgent(ctx, root, &a, &info)
		if err != nil {
			log.Printf("probe Agent %s: %v", id, err)
			continue
		}
		available[id] = a
		advertised = append(advertised, info)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.agentConfigs, r.agents, r.configID = available, advertised, configID
	return wire.Send(r.ws, "hello", wire.Hello{Agents: r.agents, Platform: r.platform, Sandboxes: r.sandboxes, Shells: r.shells, ConfigID: configID})
}
func (r *runner) probeAgent(ctx context.Context, root string, a *agentConfig, info *wire.Agent) (err error) {
	if a.Name == "" || len(a.Command) == 0 || a.Command[0] == "" {
		return errors.New("agent requires name and command")
	}
	if a.PlanFormat != "" && a.PlanFormat != "acp" && a.PlanFormat != "json" {
		return fmt.Errorf("unknown plan format %q", a.PlanFormat)
	}
	if !slices.Contains(r.sandboxes, a.Sandbox) {
		return fmt.Errorf("this Harness offers no %q sandbox", a.Sandbox)
	}
	if !slices.Contains(wire.PermissionModes, a.Permission) {
		return fmt.Errorf("unknown permission policy %q", a.Permission)
	}
	if a.contained() {
		if err := r.prepareSandbox(ctx, root, a); err != nil {
			return err
		}
	}
	t := &execution{r: r, ctx: ctx, agent: *a, probe: info, dir: root, visibleDir: root, task: wire.Assignment{Kind: "plan", AgentID: info.ID}}
	if a.contained() {
		t.visibleDir = "/workspace"
	}
	if a.Sandbox == "remote" {
		if _, err := os.Stat(filepath.Join(r.cfg.WorkDir, deployKeyFile)); err != nil {
			return fmt.Errorf("the core has not sent a deploy key yet: %w", err)
		}
		if t.remote, err = r.remoteHost(*a); err != nil {
			return err
		}
		if t.dir, err = t.remote.workspace(ctx, "probe-"+info.ID); err != nil {
			return err
		}
		t.visibleDir = t.dir
		defer func() { err = errors.Join(err, t.remote.remove(context.WithoutCancel(ctx), t.dir)) }()
	}
	defer func() { err = errors.Join(err, t.close(ctx)) }()
	return t.startAgent(ctx)
}
func (r *runner) prepareSandbox(ctx context.Context, root string, a *agentConfig) error {
	var pkg, credentials string
	var command []string
	switch a.Preset {
	case "codex":
		pkg, credentials, command = "@agentclientprotocol/codex-acp@2.12.1", ".codex", []string{"codex-acp"}
	case "claude-code":
		pkg, credentials, command = "@agentclientprotocol/claude-agent-acp@0.113.0", ".claude", []string{"claude-agent-acp"}
	case "deepseek":
		pkg, credentials, command = "@deepseek-ai/dsh@0.2.2-rc.5", ".dsh/llm-deepseek", []string{"dsh", "--profile", "acp"}
	default:
		return fmt.Errorf("preset %q has no isolated image", a.Preset)
	}
	if a.Image == "" {
		a.Image = "localhost/opengamebox-" + a.Preset + ":1"
	}
	if a.Sandbox == "isolated" && a.Runtime == "" {
		a.Runtime = "runsc"
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	// The Agent keeps its state database and refreshed tokens beside the credentials, so the directory is writable.
	a.Mounts = append(slices.Clone(a.Mounts), filepath.Join(home, credentials)+":/root/"+credentials)
	a.Command = command
	images, err := exec.CommandContext(ctx, r.engine, "images", "-q", a.Image).Output()
	if err != nil {
		return err
	}
	if len(strings.TrimSpace(string(images))) > 0 {
		return nil
	}
	build := exec.CommandContext(ctx, r.engine, "build", "--build-arg", "AGENT_PACKAGE="+pkg, "-t", a.Image, "-f", "-", root)
	build.Stdin = strings.NewReader(sandbox.Containerfile)
	build.Stdout, build.Stderr = os.Stderr, os.Stderr
	return build.Run()
}

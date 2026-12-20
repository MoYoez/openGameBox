package harness

import (
	"context"
	"errors"
	"fmt"
	"io"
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
	"github.com/goccy/go-yaml"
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

// The npx adapters bring their own CLI, so only advertise them with a local login.
// dsh resolves its own credentials (including DEEPSEEK_API_KEY) when it starts.
var agentPresets = []struct{ preset, program, login string }{
	{"codex", "npx", ".codex"},
	{"claude-code", "npx", ".claude"},
	{"deepseek", "dsh", ""},
}

// InstalledAgents discovers candidates. Only a successful ACP probe makes an Agent available.
func InstalledAgents() []string {
	home, err := os.UserHomeDir()
	if err != nil {
		panic(err)
	}
	found := []string{}
	for _, a := range agentPresets {
		if _, err := exec.LookPath(a.program); err != nil {
			continue
		}
		if a.login != "" {
			if _, err := os.Stat(filepath.Join(home, a.login)); err != nil {
				continue
			}
		}
		found = append(found, a.preset)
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
	failures := map[string]string{}
	clear(r.sessions)
	for _, id := range slices.Sorted(maps.Keys(desired)) {
		a := desired[id]
		info := wire.Agent{ID: id, Name: a.Name, Skills: []wire.Skill{}, Imports: append([]string{}, a.Imports...), Modes: []wire.Mode{}, Shells: r.agentShells(a), Options: []wire.ConfigOption{}, Permission: a.Permission}
		err := r.probeAgent(ctx, root, &a, &info)
		if err != nil {
			failures[id] = probeFailure(a, err)
			log.Printf("probe Agent %s: %s", id, failures[id])
			continue
		}
		available[id] = a
		advertised = append(advertised, info)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.agentConfigs, r.agents, r.configID = available, advertised, configID
	return wire.Send(r.ws, "hello", wire.Hello{Agents: r.agents, Platform: r.platform, Sandboxes: r.sandboxes, Shells: r.shells, ConfigID: configID, ProbeErrors: failures})
}

// Adapter errors can echo environment values. Do not send those to the studio.
func probeFailure(a agentConfig, err error) string {
	message, _, _ := strings.Cut(err.Error(), "\n")
	if key := os.Getenv("DEEPSEEK_API_KEY"); key != "" {
		message = strings.ReplaceAll(message, key, "***")
	}
	for _, value := range a.Env {
		if value != "" {
			message = strings.ReplaceAll(message, value, "***")
		}
	}
	return message
}

func dshHome(home string) string {
	if dir := strings.TrimSpace(os.Getenv("DSH_HOME")); dir != "" {
		return dir
	}
	return filepath.Join(home, ".dsh")
}

// dsh can advertise its default model over ACP even without a login. Check
// presence locally; neither the credential document nor parser errors leave here.
func checkDeepSeek() error {
	if strings.TrimSpace(os.Getenv("DEEPSEEK_API_KEY")) != "" {
		return nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	data, err := os.ReadFile(filepath.Join(dshHome(home), ".credentials.yaml"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return errors.New("无法读取 dsh 的 .credentials.yaml，请检查 runner 用户和 DSH_HOME。")
	}
	if err == nil {
		var store struct {
			Refs    map[string]string `yaml:"refs"`
			Records map[string]struct {
				Kind string `yaml:"kind"`
			} `yaml:"records"`
			LegacyKey string `yaml:"DEEPSEEK_API_KEY"`
		}
		if yaml.Unmarshal(data, &store) != nil {
			return errors.New("dsh 的 .credentials.yaml 格式不正确，请在 runner 上重新登录。")
		}
		if strings.TrimSpace(store.Refs["DEEPSEEK_API_KEY"]) != "" || strings.TrimSpace(store.LegacyKey) != "" ||
			store.Records["deepseek-account-platform/default"].Kind == "grant" {
			return nil
		}
	}
	return errors.New("未找到 DeepSeek 凭据。请在 runner 机器上登录 dsh，或为 runner 进程设置 DEEPSEEK_API_KEY。")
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
	if a.Preset == "deepseek" && a.Sandbox != "remote" {
		if a.Sandbox == "local" {
			if _, err := exec.LookPath(a.Command[0]); err != nil {
				return err
			}
		}
		if err := checkDeepSeek(); err != nil {
			return err
		}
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
	var diagnostics strings.Builder
	var stderr io.Writer = os.Stderr
	if a.Preset == "deepseek" {
		stderr = io.MultiWriter(os.Stderr, &diagnostics)
	}
	err = t.startAgent(ctx, stderr)
	if err = errors.Join(err, t.close(ctx)); err != nil {
		return err
	}
	return checkModelListing(info, diagnostics.String())
}

// dsh still offers its bundled models after a 401. Only discard the rejected
// source: an API key and a DeepSeek Account can coexist on the same machine.
func checkModelListing(info *wire.Agent, diagnostics string) error {
	for line := range strings.Lines(diagnostics) {
		if !strings.Contains(line, "answered HTTP 401") {
			continue
		}
		var source, reason string
		switch {
		case strings.Contains(line, "[llm-deepseek-api-key] model listing"):
			source, reason = "deepseek-official", "DeepSeek API Key 认证失败（401），请在 runner 上检查 dsh 保存的 Key 或 DEEPSEEK_API_KEY。"
		case strings.Contains(line, "[llm-deepseek-account] model listing"):
			source, reason = "deepseek-account", "DeepSeek Account 认证失败（401），请在 runner 上重新登录 dsh。"
		default:
			continue
		}
		for i := range info.Options {
			o := &info.Options[i]
			if o.Category != "model" {
				continue
			}
			// A dsh model value is the JSON pair [provider, model].
			o.Values = slices.DeleteFunc(o.Values, func(v wire.ConfigValue) bool {
				if !strings.HasPrefix(v.Value, `["`+source+`",`) {
					return false
				}
				if o.Current == v.Value {
					o.Current = ""
				}
				return true
			})
			info.ModelWarning += reason
			if len(o.Values) == 0 {
				return errors.New(info.ModelWarning)
			}
		}
	}
	return nil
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
		pkg, command = "@deepseek-ai/dsh@0.2.2-rc.5", []string{"dsh", "--profile", "acp"}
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
	a.Mounts = slices.Clone(a.Mounts)
	if a.Preset == "deepseek" {
		dir := dshHome(home)
		for _, name := range []string{".credentials.yaml", "llm-deepseek"} {
			src := filepath.Join(dir, name)
			if _, err := os.Stat(src); err == nil {
				a.Mounts = append(a.Mounts, src+":/root/.dsh/"+name)
			} else if !errors.Is(err, os.ErrNotExist) {
				return err
			}
		}
	} else {
		a.Mounts = append(a.Mounts, filepath.Join(home, credentials)+":/root/"+credentials)
	}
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

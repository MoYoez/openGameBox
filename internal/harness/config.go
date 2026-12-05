package harness

import (
	"errors"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/MoYoez/openGameBox/internal/settings"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/goccy/go-yaml"
)

type config struct {
	Core    string `yaml:"core"`
	ID      string `yaml:"id"`
	WorkDir string `yaml:"workDir"`
}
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
	for _, e := range a.environment() {
		args = append(args, "-e", e)
	}
	return args
}

func loadConfig(path, core, id string) (config, error) {
	var cfg config
	if path != "" {
		if core != "" || id != "" {
			return cfg, errors.New("choose either Harness YAML or --core and --id")
		}
		b, e := os.ReadFile(path)
		if e != nil {
			return cfg, e
		}
		if e = yaml.UnmarshalWithOptions(b, &cfg, yaml.Strict()); e != nil {
			return cfg, e
		}
	} else {
		if core == "" || id == "" {
			return cfg, errors.New("specify --core and --id, or OPENGAMEBOX_HARNESS_CONFIG")
		}
		if !filepath.IsLocal(id) || strings.ContainsAny(id, "/\\") || id == "." {
			return cfg, errors.New("invalid Harness id")
		}
		dir, err := os.UserCacheDir()
		if err != nil {
			return cfg, err
		}
		cfg = config{Core: core, ID: id, WorkDir: filepath.Join(dir, "openGameBox", "harness", id)}
	}
	u, e := url.Parse(cfg.Core)
	if e != nil {
		return cfg, e
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || cfg.ID == "" || cfg.WorkDir == "" {
		return cfg, errors.New("Harness YAML requires core, id and workDir")
	}
	cfg.WorkDir, e = filepath.Abs(cfg.WorkDir)
	if e != nil {
		return cfg, e
	}
	return cfg, nil
}

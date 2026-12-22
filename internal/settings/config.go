package settings

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"path/filepath"
	"slices"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/goccy/go-yaml"
)

const defaultCompactAfter = 24000

var localRunnerMissing = api.Problem{Status: 400, Message: "服务器自带的 runner 不能删除。"}

type Config struct {
	CompactAfter    int                     `yaml:"compactAfter"`
	Listen          string                  `yaml:"listen"`
	DataDir         string                  `yaml:"dataDir"`
	PluginDir       string                  `yaml:"pluginDir"`
	ProjectTemplate string                  `yaml:"projectTemplate"`
	Harnesses       []HarnessConfig         `yaml:"harnesses"`
	Plugins         map[string]PluginConfig `yaml:"plugins"`
	// Registration lets visitors create a password account themselves; without it only administrators add accounts.
	Registration  *bool         `yaml:"registration"`
	Tunnel        *TunnelConfig `yaml:"tunnel"`
	ThinkingWords []string      `yaml:"thinkingWords,omitempty"`
	// ShareURL is the address others use to reach this instance, the base of shared play links.
	ShareURL string `yaml:"shareUrl,omitempty"`
	// LocalRunner is the Harness the studio runs in its own process, registered on its first start.
	LocalRunner string `yaml:"localRunner,omitempty"`
}

type TunnelConfig struct {
	Provider  string   `yaml:"provider" json:"provider"`
	Token     string   `yaml:"token,omitempty" json:"-"`
	Domain    string   `yaml:"domain,omitempty" json:"domain,omitempty"`
	Command   []string `yaml:"command,omitempty" json:"command,omitempty"`
	PublicURL string   `yaml:"publicUrl,omitempty" json:"publicUrl,omitempty"`
}

type HarnessConfig struct {
	ID     string        `yaml:"id" json:"id"`
	Name   string        `yaml:"name" json:"name"`
	Agents []AgentConfig `yaml:"agents,omitempty" json:"agents"`
	// Scope limits the runner to the work of one org, project or author; without it the runner serves everyone.
	Scope *HarnessScope `yaml:"scope,omitempty" json:"scope,omitempty"`
}

// HarnessScope is an org, a project or an author (personal), by ID.
type HarnessScope struct {
	Kind string `yaml:"kind" json:"kind"`
	ID   uint64 `yaml:"id" json:"id"`
}

// Harness scope kinds.
const (
	ScopeOrg      = "org"
	ScopePersonal = "personal"
	ScopeProject  = "project"
)

type AgentModes struct {
	Plan    string `yaml:"plan" json:"plan"`
	Execute string `yaml:"execute" json:"execute"`
}
type AgentConfig struct {
	ID         string            `yaml:"id" json:"id"`
	Name       string            `yaml:"name" json:"name"`
	Preset     string            `yaml:"preset" json:"preset"`
	Command    []string          `yaml:"command" json:"command"`
	Sandbox    string            `yaml:"sandbox" json:"sandbox"`
	Permission string            `yaml:"permission" json:"permission"`
	Modes      AgentModes        `yaml:"modes" json:"modes"`
	PlanFormat string            `yaml:"planFormat,omitempty" json:"planFormat,omitempty"`
	Image      string            `yaml:"image,omitempty" json:"image,omitempty"`
	Runtime    string            `yaml:"runtime,omitempty" json:"runtime,omitempty"`
	Mounts     []string          `yaml:"mounts,omitempty" json:"mounts,omitempty"`
	Env        map[string]string `yaml:"env,omitempty" json:"env,omitempty"`
	Network    []string          `yaml:"network,omitempty" json:"network,omitempty"`
	Imports    []string          `yaml:"imports,omitempty" json:"imports,omitempty"`
	Rules      []Rule            `yaml:"rules,omitempty" json:"rules,omitempty"`
	// Options are default values for the Agent's ACP config options, keyed by option id.
	Options map[string]string `yaml:"options,omitempty" json:"options,omitempty"`
	Remote  *RemoteConfig     `yaml:"remote,omitempty" json:"remote,omitempty"`
}

// RemoteConfig is the SSH destination of a remote Agent.
type RemoteConfig = wire.Remote

type Rule struct {
	Kind     string   `yaml:"kind" json:"kind"`
	Paths    []string `yaml:"paths,omitempty" json:"paths,omitempty"`
	Commands []string `yaml:"commands,omitempty" json:"commands,omitempty"`
}
type PluginConfig struct {
	AllowedHosts []string       `yaml:"allowedHosts"`
	Config       map[string]any `yaml:"config"`
}

// IsLoopback reports whether a Studio URL or listen address points back at the caller.
func IsLoopback(address string) bool {
	if !strings.Contains(address, "://") {
		address = "//" + address
	}
	u, err := url.Parse(address)
	if err != nil {
		return false
	}
	host := u.Hostname()
	return strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback()
}

func decode(document []byte) (Config, error) {
	cfg := Config{CompactAfter: defaultCompactAfter}
	if err := yaml.UnmarshalWithOptions(document, &cfg, yaml.Strict()); err != nil {
		return cfg, fmt.Errorf("studio YAML: %w", err)
	}
	if cfg.CompactAfter <= 0 {
		return cfg, errors.New("compactAfter must be a positive number of characters")
	}
	if cfg.Listen == "" || cfg.DataDir == "" || cfg.PluginDir == "" || cfg.ProjectTemplate == "" || cfg.Harnesses == nil || cfg.Registration == nil || cfg.Plugins == nil {
		return cfg, errors.New("studio YAML requires listen, dataDir, pluginDir, projectTemplate, harnesses, registration and plugins")
	}
	if _, err := net.ResolveTCPAddr("tcp", cfg.Listen); err != nil {
		return cfg, fmt.Errorf("studio listen: %w", err)
	}
	if t := cfg.Tunnel; t != nil && t.Provider == "quick" && (len(t.Command) != 0 || t.PublicURL != "" || t.Token != "" || t.Domain != "") {
		return cfg, errors.New("quick tunnel takes only provider")
	}
	if t := cfg.Tunnel; t != nil && t.Provider != "quick" {
		if t.Provider != "cloudflared" && t.Provider != "ngrok" {
			return cfg, errors.New("unknown tunnel provider")
		}
		if t.Provider == "cloudflared" && t.Domain == "" && t.PublicURL == "" {
			return cfg, tunnelDomainMissing
		}
		if len(t.Command) == 0 && t.Token == "" {
			return cfg, tunnelTokenMissing
		}
		if len(t.Command) > 0 && t.Command[0] == "" {
			return cfg, errors.New("empty tunnel command")
		}
		if t.Domain != "" {
			u, err := url.Parse("https://" + t.Domain)
			if err != nil || u.Hostname() == "" || u.Host != t.Domain || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
				return cfg, tunnelDomainInvalid
			}
		}
	}
	if t := cfg.Tunnel; t != nil && t.PublicURL != "" {
		u, err := url.Parse(t.PublicURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.RawQuery != "" || u.Fragment != "" {
			return cfg, errors.New("tunnel requires a public HTTP URL")
		}
		t.PublicURL = strings.TrimRight(t.PublicURL, "/")
	}
	ids := map[string]bool{}
	for _, h := range cfg.Harnesses {
		if h.ID == "" || h.Name == "" || ids[h.ID] {
			return cfg, fmt.Errorf("invalid or duplicate Harness %q", h.ID)
		}
		ids[h.ID] = true
		if s := h.Scope; s != nil && (s.ID == 0 || (s.Kind != ScopeOrg && s.Kind != ScopeProject && s.Kind != ScopePersonal)) {
			return cfg, fmt.Errorf("invalid scope of Harness %q", h.ID)
		}
		agents := map[string]bool{}
		for _, a := range h.Agents {
			if a.ID == "" || a.Name == "" || agents[a.ID] || len(a.Command) == 0 || a.Command[0] == "" {
				return cfg, fmt.Errorf("invalid or duplicate agent %q in Harness %q", a.ID, h.ID)
			}
			agents[a.ID] = true
			for _, source := range a.Imports {
				if source != "figma" {
					return cfg, fmt.Errorf("unknown import source %q for agent %q", source, a.ID)
				}
			}
			if a.Sandbox == "docker" || a.Sandbox == "isolated" {
				for _, mount := range a.Mounts {
					if !strings.HasSuffix(mount, ":ro") {
						return cfg, fmt.Errorf("agent %q requires read-only credential mounts", a.ID)
					}
				}
			}
			switch a.Preset {
			case "codex", "claude-code", "deepseek":
			case "custom":
				if a.Sandbox != "local" && a.Sandbox != "remote" {
					return cfg, fmt.Errorf("custom agent %q requires a local or remote sandbox", a.ID)
				}
			default:
				return cfg, fmt.Errorf("unknown preset %q for agent %q", a.Preset, a.ID)
			}
			if a.Sandbox != "local" && a.Sandbox != "docker" && a.Sandbox != "isolated" && a.Sandbox != "remote" {
				return cfg, fmt.Errorf("unknown sandbox %q for agent %q", a.Sandbox, a.ID)
			}
			if r := a.Remote; (a.Sandbox == "remote") != (r != nil) || r != nil && !r.Valid() {
				return cfg, fmt.Errorf("agent %q needs host, port, user and workDir exactly when it runs remotely", a.ID)
			}
			if !slices.Contains(wire.PermissionModes, a.Permission) {
				return cfg, fmt.Errorf("unknown permission policy %q for agent %q", a.Permission, a.ID)
			}
			if a.PlanFormat != "" && a.PlanFormat != "acp" && a.PlanFormat != "json" {
				return cfg, fmt.Errorf("unknown plan format %q for agent %q", a.PlanFormat, a.ID)
			}
		}
	}
	if cfg.LocalRunner != "" && !ids[cfg.LocalRunner] {
		return cfg, localRunnerMissing
	}
	for key, p := range cfg.Plugins {
		name := strings.TrimPrefix(key, "~")
		if !filepath.IsLocal(name) || strings.ContainsAny(name, "/\\~") || name == "." || p.Config == nil {
			return cfg, fmt.Errorf("invalid plugin configuration %q", key)
		}
		if _, dup := cfg.Plugins["~"+key]; !strings.HasPrefix(key, "~") && dup {
			return cfg, fmt.Errorf("duplicate plugin configuration %q", key)
		}
	}
	return cfg, nil
}

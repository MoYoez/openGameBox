package settings

import (
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/goccy/go-yaml"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const studioSettingName = "studio"

type Setting struct {
	Name string `gorm:"primaryKey"`
	YAML string `gorm:"column:yaml;not null"`
}

// Load reads the studio settings, seeding them from the YAML at seedPath on first start and adding keys the seed gained since.
func Load(db *gorm.DB, seedPath string) (Config, error) {
	var row Setting
	result := db.Where("name = ?", studioSettingName).Limit(1).Find(&row)
	if result.Error != nil {
		return Config{}, result.Error
	}
	if result.RowsAffected == 1 {
		return upgrade(db, row, seedPath)
	}

	seed, err := os.ReadFile(seedPath)
	if err != nil {
		return Config{}, err
	}
	cfg, err := decode(seed)
	if err != nil {
		return Config{}, fmt.Errorf("%s: %w", seedPath, err)
	}
	row = Setting{Name: studioSettingName, YAML: string(seed)}
	created := db.Clauses(clause.OnConflict{DoNothing: true}).Create(&row)
	if created.Error != nil {
		return Config{}, created.Error
	}
	if created.RowsAffected == 1 {
		return cfg, nil
	}
	if err := db.Take(&row, "name = ?", studioSettingName).Error; err != nil {
		return Config{}, err
	}
	return upgrade(db, row, seedPath)
}

func upgrade(db *gorm.DB, row Setting, seedPath string) (Config, error) {
	var stored map[string]any
	if err := yaml.Unmarshal([]byte(row.YAML), &stored); err != nil {
		return Config{}, err
	}
	if stored == nil {
		return Config{}, fmt.Errorf("studio YAML must be a mapping")
	}
	seed, err := os.ReadFile(seedPath)
	if err != nil {
		return Config{}, err
	}
	var baseline map[string]any
	if err = yaml.Unmarshal(seed, &baseline); err != nil {
		return Config{}, err
	}
	changed := adoptRegistration(stored)
	for key, value := range baseline {
		// Existing installations keep their prior public sharing choice.
		if key == "tunnel" {
			continue
		}
		if _, exists := stored[key]; !exists {
			stored[key] = value
			changed = true
		}
	}
	if !changed {
		return decode([]byte(row.YAML))
	}
	b, err := yaml.Marshal(stored)
	if err != nil {
		return Config{}, err
	}
	cfg, err := decode(b)
	if err != nil {
		return Config{}, err
	}
	err = db.Model(&row).Update("yaml", string(b)).Error
	return cfg, err
}

// adoptRegistration moves the registration choice out of the former auth-local plugin's entry.
func adoptRegistration(stored map[string]any) bool {
	plugins, _ := stored["plugins"].(map[string]any)
	local, ok := plugins["auth-local"].(map[string]any)
	if !ok {
		return false
	}
	config, _ := local["config"].(map[string]any)
	stored["registration"] = config["registration"]
	delete(plugins, "auth-local")
	return true
}

type PluginChoice struct {
	Enabled bool           `json:"enabled"`
	Config  map[string]any `json:"config"`
}
type Choices struct {
	Registration  bool                    `json:"registration"`
	Plugins       map[string]PluginChoice `json:"plugins"`
	Harnesses     []HarnessConfig         `json:"harnesses"`
	Tunnel        *TunnelChoice           `json:"tunnel"`
	ThinkingWords []string                `json:"thinkingWords"`
	ShareURL      string                  `json:"shareUrl"`
	// LocalRunner is read only: the Harness the studio runs itself, which the settings cannot remove.
	LocalRunner string `json:"localRunner"`
}
type TunnelChoice struct {
	Provider  string   `json:"provider"`
	Domain    string   `json:"domain,omitempty"`
	Token     *string  `json:"token,omitempty"`
	TokenSet  bool     `json:"tokenSet,omitempty"`
	Command   []string `json:"command,omitempty"`
	PublicURL string   `json:"publicUrl,omitempty"`
}

var tunnelDomainMissing = api.Problem{Status: 400, Message: "请填写对外域名。"}
var tunnelDomainInvalid = api.Problem{Status: 400, Message: "对外域名格式无效。"}
var tunnelTokenMissing = api.Problem{Status: 400, Message: "请填写隧道令牌。"}
var choicesMissing = api.Problem{Status: 400, Message: "请提供登录插件和 Harness 列表。"}
var pluginConfigInvalid = api.Problem{Status: 400, Message: "登录插件的配置必须是对象。"}
var pluginUnknown = api.Problem{Status: 400, Message: "未登记这个登录插件。"}
var settingsInvalid = api.Problem{Status: 400, Message: "实例设置无效。请检查 Harness、Agent 和隧道配置。"}

func (t *TunnelChoice) settings(previous *TunnelConfig) *TunnelConfig {
	if t == nil {
		return nil
	}
	next := &TunnelConfig{Provider: t.Provider, Domain: strings.TrimSpace(t.Domain), Command: t.Command, PublicURL: t.PublicURL}
	if t.Token != nil {
		next.Token = *t.Token
	}
	if t.Provider != "quick" && next.Token == "" && previous != nil && previous.Provider == t.Provider {
		next.Token = previous.Token
	}
	return next
}

func (cfg Config) Choices(admin bool) Choices {
	out := Choices{Registration: *cfg.Registration, Plugins: make(map[string]PluginChoice), Harnesses: append([]HarnessConfig{}, cfg.Harnesses...), ThinkingWords: append([]string{}, cfg.ThinkingWords...), ShareURL: cfg.ShareURL, LocalRunner: cfg.LocalRunner}
	for i, h := range out.Harnesses {
		if h.Agents == nil {
			out.Harnesses[i].Agents = []AgentConfig{}
		} else if !admin {
			agents := make([]AgentConfig, len(h.Agents))
			copy(agents, h.Agents)
			for i := range agents {
				agents[i].Env = nil
				agents[i].Mounts = nil
				agents[i].Remote = nil
				agents[i].Command = []string{}
			}
			out.Harnesses[i].Agents = agents
		}
	}
	for key, p := range cfg.Plugins {
		config := p.Config
		if !admin {
			config = map[string]any{}
		}
		out.Plugins[strings.TrimPrefix(key, "~")] = PluginChoice{!strings.HasPrefix(key, "~"), config}
	}
	if t := cfg.Tunnel; t != nil {
		out.Tunnel = &TunnelChoice{Provider: t.Provider, Domain: t.Domain, PublicURL: t.PublicURL}
		if t.Provider != "quick" {
			blank := ""
			out.Tunnel.Token = &blank
			out.Tunnel.TokenSet = t.Token != ""
		}
		if admin {
			out.Tunnel.Command = t.Command
		}
	}
	return out
}
func SaveChoices(db *gorm.DB, cfg Config, input Choices) (Config, error) {
	if input.Harnesses == nil || input.Plugins == nil {
		return cfg, choicesMissing
	}
	plugins := make(map[string]PluginConfig, len(cfg.Plugins))
	for key, p := range cfg.Plugins {
		id := strings.TrimPrefix(key, "~")
		if change, ok := input.Plugins[id]; ok {
			if change.Config == nil {
				return cfg, pluginConfigInvalid
			}
			p.Config = change.Config
			if change.Enabled {
				key = id
			} else {
				key = "~" + id
			}
		}
		plugins[key] = p
	}
	for id := range input.Plugins {
		_, on := plugins[id]
		_, off := plugins["~"+id]
		if strings.HasPrefix(id, "~") || !on && !off {
			return cfg, pluginUnknown
		}
	}
	cfg.Registration, cfg.Plugins, cfg.Harnesses, cfg.Tunnel, cfg.ThinkingWords, cfg.ShareURL = &input.Registration, plugins, input.Harnesses, input.Tunnel.settings(cfg.Tunnel), input.ThinkingWords, strings.TrimRight(strings.TrimSpace(input.ShareURL), "/")
	return save(db, cfg)
}

var harnessTaken = api.Problem{Status: 409, Message: "这个 Harness ID 已经登记。"}

// AddHarness registers one more Harness with its Agents.
func AddHarness(db *gorm.DB, cfg Config, h HarnessConfig) (Config, error) {
	if slices.ContainsFunc(cfg.Harnesses, func(existing HarnessConfig) bool { return existing.ID == h.ID }) {
		return cfg, harnessTaken
	}
	cfg.Harnesses = append(slices.Clone(cfg.Harnesses), h)
	return save(db, cfg)
}

// save checks cfg as a whole and writes it as the studio settings.
func save(db *gorm.DB, cfg Config) (Config, error) {
	data, err := yaml.Marshal(cfg)
	if err != nil {
		return cfg, err
	}
	cfg, err = decode(data)
	if err != nil {
		var problem api.Problem
		if errors.As(err, &problem) {
			return cfg, problem
		}
		return cfg, api.Problem{Status: settingsInvalid.Status, Message: settingsInvalid.Message + "（" + err.Error() + "）"}
	}
	err = db.Model(&Setting{}).Where("name = ?", studioSettingName).Update("yaml", string(data)).Error
	return cfg, err
}

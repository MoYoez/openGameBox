package harness

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"

	"github.com/MoYoez/openGameBox/internal/runnerkey"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/bytedance/sonic"
	"github.com/goccy/go-yaml"
	"golang.org/x/net/websocket"
)

// Config is what a runner needs to connect, as opengamebox-runner register writes it to runner.yaml:
// the studio, the Harness ID it registered as, its work directory and its long-term key in base64.
type Config struct {
	Core    string `yaml:"core"`
	ID      string `yaml:"id"`
	WorkDir string `yaml:"workDir"`
	Key     string `yaml:"key"`
}

var configInvalid = errors.New("runner.yaml requires an HTTP core, an id, an absolute workDir and a 32-byte key in base64")

// LoadConfig reads runner.yaml.
func LoadConfig(path string) (Config, error) {
	var cfg Config
	b, err := os.ReadFile(path)
	if err != nil {
		return cfg, err
	}
	if err = yaml.UnmarshalWithOptions(b, &cfg, yaml.Strict()); err != nil {
		return cfg, err
	}
	_, err = cfg.key()
	return cfg, err
}

// SaveConfig writes runner.yaml readable only by its owner, since it holds the key.
func SaveConfig(path string, cfg Config) error {
	if _, err := cfg.key(); err != nil {
		return err
	}
	b, err := yaml.Marshal(cfg)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	return os.WriteFile(path, b, 0600)
}

func (cfg Config) key() ([]byte, error) {
	u, err := url.Parse(cfg.Core)
	key, keyErr := base64.StdEncoding.DecodeString(cfg.Key)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || cfg.ID == "" || !filepath.IsAbs(cfg.WorkDir) || keyErr != nil || len(key) != runnerkey.Size {
		return nil, configInvalid
	}
	return key, nil
}

func answerChallenge(ws *websocket.Conn, key []byte, id string) error {
	var f wire.Frame
	if err := wire.Codec.Receive(ws, &f); err != nil {
		return err
	}
	var c wire.Challenge
	if f.Type != "challenge" {
		return fmt.Errorf("the studio opened with %q instead of a challenge", f.Type)
	}
	if err := sonic.Unmarshal(f.Data, &c); err != nil {
		return err
	}
	answer, err := runnerkey.Answer(key, c.Challenge, id)
	if err != nil {
		return err
	}
	return wire.Send(ws, "auth", wire.Auth{Answer: answer})
}

// Register uses a one-time token to make this machine the runner id on the studio at core, offering
// the Agent presets found here, and returns the runner's long-term key in base64.
func Register(ctx context.Context, core, token, id, name string, agents []string) (string, error) {
	body, err := sonic.Marshal(map[string]any{"token": token, "id": id, "name": name, "agents": agents})
	if err != nil {
		return "", err
	}
	endpoint, err := url.JoinPath(core, "v1/harness-registrations")
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	var reply struct {
		Message string `json:"message"`
		Data    struct {
			Key []byte `json:"key"`
		} `json:"data"`
	}
	if err = sonic.ConfigDefault.NewDecoder(resp.Body).Decode(&reply); err != nil {
		return "", err
	}
	if resp.StatusCode != http.StatusCreated {
		return "", errors.New(reply.Message)
	}
	return base64.StdEncoding.EncodeToString(reply.Data.Key), nil
}

// Precheck lists what a runner uses on this machine: Git always, Node.js for the project templates'
// builds, then the gVisor checks for isolated Agents.
func Precheck(ctx context.Context) []wire.Check {
	_, _, _, gvisor := machineCapabilities(ctx)
	return append([]wire.Check{program("git", "Git"), program("node", "Node.js")}, gvisor...)
}

func program(name, label string) wire.Check {
	path, err := exec.LookPath(name)
	if err != nil {
		return wire.Check{ID: name, Name: label, Detail: "PATH 里没有 " + name + "。"}
	}
	return wire.Check{ID: name, Name: label, OK: true, Detail: path}
}

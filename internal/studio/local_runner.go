package studio

import (
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"slices"

	"github.com/MoYoez/openGameBox/internal/harness"
	"github.com/MoYoez/openGameBox/internal/settings"
	"gorm.io/gorm"
)

// localRunnerKey holds the long-term key of the studio's own runner, beside the other keys in {dataDir}/keys.
const localRunnerKey = "local_runner.key"

// runLocal runs the studio's own runner, cfg.LocalRunner, against the studio listening at addr. The
// first start registers it like any runner, with a token the studio issues to itself.
func runLocal(ctx context.Context, db *gorm.DB, cfg settings.Config, dataDir, workDir, addr string) error {
	_, port, err := net.SplitHostPort(addr)
	if err != nil {
		return err
	}
	core := "http://" + net.JoinHostPort("127.0.0.1", port)
	path := filepath.Join(dataDir, "keys", localRunnerKey)
	key, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		key, err = registerLocal(ctx, db, cfg, core, path)
	}
	if err != nil {
		return err
	}
	return harness.Run(ctx, harness.Config{Core: core, ID: cfg.LocalRunner, WorkDir: workDir, Key: string(key)})
}

// registerLocal registers the studio's own runner with a token the studio issues to itself, and keeps its key at path.
func registerLocal(ctx context.Context, db *gorm.DB, cfg settings.Config, core, path string) ([]byte, error) {
	token, err := newHarnessToken(db, 0, nil)
	if err != nil {
		return nil, err
	}
	h := cfg.Harnesses[slices.IndexFunc(cfg.Harnesses, func(h settings.HarnessConfig) bool { return h.ID == cfg.LocalRunner })]
	registered, err := harness.Register(ctx, core, token, h.ID, h.Name, harness.InstalledAgents())
	if err != nil {
		return nil, err
	}
	return []byte(registered), os.WriteFile(path, []byte(registered), 0600)
}

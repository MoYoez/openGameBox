package harness

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

func (r *runner) bare(project uint64) string {
	return filepath.Join(r.cfg.WorkDir, "repos", fmt.Sprintf("%d.git", project))
}
func (r *runner) checkout(ctx context.Context, project uint64, repo, dir, version string) error {
	r.repoMu.Lock()
	defer r.repoMu.Unlock()
	bare := r.bare(project)
	if _, err := os.Stat(bare); errors.Is(err, os.ErrNotExist) {
		if _, err = git(ctx, r.cfg.WorkDir, "clone", "--bare", r.core.JoinPath(repo).String(), bare); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	if _, err := git(ctx, bare, "fetch", "--prune", "origin", "+refs/heads/*:refs/heads/*"); err != nil {
		return err
	}
	_, err := git(ctx, bare, "worktree", "add", "--detach", dir, version)
	return err
}
func (r *runner) removeTree(ctx context.Context, project uint64, dir string) error {
	r.repoMu.Lock()
	defer r.repoMu.Unlock()
	_, err := git(ctx, r.bare(project), "worktree", "remove", "--force", dir)
	return err
}

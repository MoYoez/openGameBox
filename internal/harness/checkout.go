package harness

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// space is where a project's repository and checkouts live: the folder the project chose on this
// machine, or the Harness's work directory.
func (r *runner) space(workDir string) (string, error) {
	if workDir == "" {
		return r.cfg.WorkDir, nil
	}
	if !filepath.IsAbs(workDir) {
		return "", fmt.Errorf("the project's work directory %q is not an absolute path on this machine", workDir)
	}
	return workDir, nil
}
func bare(space string, project uint64) string {
	return filepath.Join(space, "repos", fmt.Sprintf("%d.git", project))
}
func (r *runner) checkout(ctx context.Context, space string, project uint64, repo, dir, version string) error {
	r.repoMu.Lock()
	defer r.repoMu.Unlock()
	bare := bare(space, project)
	if _, err := os.Stat(bare); errors.Is(err, os.ErrNotExist) {
		if err = os.MkdirAll(space, 0755); err != nil {
			return err
		}
		if _, err = git(ctx, space, "clone", "--bare", r.core.JoinPath(repo).String(), bare); err != nil {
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
func (r *runner) removeTree(ctx context.Context, space string, project uint64, dir string) error {
	r.repoMu.Lock()
	defer r.repoMu.Unlock()
	_, err := git(ctx, bare(space, project), "worktree", "remove", "--force", dir)
	return err
}

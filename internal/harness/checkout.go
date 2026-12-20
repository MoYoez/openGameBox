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

type coreRepo struct{ url, token string }

// Only Git's HTTP command receives this header. Neither origin nor the worktree
// contains a credential, and the next task uses its own token.
func (repo coreRepo) git(ctx context.Context, dir string, args ...string) (string, error) {
	env := []string{"GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=http." + repo.url + ".extraHeader", "GIT_CONFIG_VALUE_0=Authorization: Bearer " + repo.token}
	return gitWith(ctx, dir, env, args...)
}

// sync brings the project's bare repository in space up to date with the core and returns its path.
// The caller holds repoMu.
func (r *runner) sync(ctx context.Context, space string, project uint64, repo coreRepo) (string, error) {
	bare := bare(space, project)
	if _, err := os.Stat(bare); errors.Is(err, os.ErrNotExist) {
		if err = os.MkdirAll(space, 0755); err != nil {
			return "", err
		}
		if _, err = repo.git(ctx, space, "clone", "--bare", repo.url, bare); err != nil {
			return "", err
		}
	} else if err != nil {
		return "", err
	} else if _, err = git(ctx, bare, "remote", "set-url", "origin", repo.url); err != nil {
		return "", err
	}
	// The copy mirrors the core; a task's worktree left on a branch, for example after the Agent switched to it, must not hold that branch back.
	_, err := repo.git(ctx, bare, "fetch", "--prune", "--update-head-ok", "origin", "+refs/heads/*:refs/heads/*")
	return bare, err
}
func (r *runner) checkout(ctx context.Context, space string, project uint64, repo coreRepo, dir, version string) error {
	r.repoMu.Lock()
	defer r.repoMu.Unlock()
	bare, err := r.sync(ctx, space, project, repo)
	if err != nil {
		return err
	}
	_, err = git(ctx, bare, "worktree", "add", "--detach", dir, version)
	return err
}

// remoteCheckout puts version into the new directory workDir/name on the server and returns its
// absolute path. The server clones from the core, or a relayed server receives every branch from
// the Harness's copy of the repository over SSH.
func (r *runner) remoteCheckout(ctx context.Context, h *remoteHost, workDir string, project uint64, repo coreRepo, name, version string) (string, error) {
	if !h.Relay {
		return h.checkout(ctx, repo, name, version)
	}
	space, err := r.space(workDir)
	if err != nil {
		return "", err
	}
	r.repoMu.Lock()
	defer r.repoMu.Unlock()
	bare, err := r.sync(ctx, space, project, repo)
	if err != nil {
		return "", err
	}
	dir, err := h.init(ctx, name)
	if err != nil {
		return "", err
	}
	if _, err = h.git(ctx, bare, "push", "--quiet", h.url(dir), "+refs/heads/*:refs/remotes/origin/*"); err != nil {
		return "", err
	}
	_, err = h.run(ctx, "cd "+shellQuote(dir)+" && git checkout --quiet --detach "+shellQuote(version))
	return dir, err
}

// push sends the task's commit sha to ref on the core, provided ref is still at tip. A relayed
// server's commit is fetched into the Harness's copy of the repository and pushed from there.
func (t *execution) push(ctx context.Context, sha, ref, tip string) error {
	lease := "--force-with-lease=" + ref + ":" + tip
	repo := coreRepo{t.r.core.JoinPath(t.task.Repo).String(), t.task.Transfer}
	if t.remote == nil {
		_, err := repo.git(ctx, t.dir, "push", lease, "origin", "HEAD:"+ref)
		return err
	}
	if !t.remote.Relay {
		_, err := t.remote.coreGit(ctx, repo, "cd "+shellQuote(t.dir)+" && git push "+shellWords([]string{lease, "origin", "HEAD:" + ref}))
		return err
	}
	space, err := t.r.space(t.task.WorkDir)
	if err != nil {
		return err
	}
	t.r.repoMu.Lock()
	defer t.r.repoMu.Unlock()
	bare := bare(space, t.task.ProjectID)
	if _, err = t.remote.git(ctx, bare, "fetch", "--quiet", t.remote.url(t.dir), "HEAD"); err != nil {
		return err
	}
	_, err = repo.git(ctx, bare, "push", lease, "origin", sha+":"+ref)
	return err
}
func (r *runner) removeTree(ctx context.Context, space string, project uint64, dir string) error {
	r.repoMu.Lock()
	defer r.repoMu.Unlock()
	_, err := git(ctx, bare(space, project), "worktree", "remove", "--force", dir)
	return err
}

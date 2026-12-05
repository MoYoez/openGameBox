package harness

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"path"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/MoYoez/openGameBox/internal/settings"
)

const deployKeyFile = "deploy_ed25519"
const knownHostsFile = "known_hosts"

// OpenSSH prints this when a known host presents a different key.
const hostKeyChanged = "REMOTE HOST IDENTIFICATION HAS CHANGED"

// remoteHost runs commands on a remote Agent's server through the system ssh client.
// The first connection records the host key in {workDir}/known_hosts.
type remoteHost struct {
	settings.RemoteConfig
	key, knownHosts string
}

func (r *runner) remoteHost(a agentConfig) *remoteHost {
	return &remoteHost{*a.Remote, filepath.Join(r.cfg.WorkDir, deployKeyFile), filepath.Join(r.cfg.WorkDir, knownHostsFile)}
}

// command runs script in a remote bash login shell, so PATH set by the profile (nvm and
// the like) applies. Its stdin and stdout are the SSH channel.
func (h *remoteHost) command(ctx context.Context, script string) *exec.Cmd {
	return exec.CommandContext(ctx, "ssh", "-i", h.key, "-p", strconv.Itoa(h.Port),
		"-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=accept-new",
		"-o", `UserKnownHostsFile="`+filepath.ToSlash(h.knownHosts)+`"`,
		h.User+"@"+h.Host, "bash -lc "+shellQuote(script))
}

func (h *remoteHost) run(ctx context.Context, script string) (string, error) {
	cmd := h.command(ctx, script)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return "", h.failure(stderr.String(), err)
	}
	return strings.TrimSpace(string(out)), nil
}

func (h *remoteHost) failure(stderr string, err error) error {
	if strings.Contains(stderr, hostKeyChanged) {
		return fmt.Errorf("远程主机 %s 的指纹与 %s 中记录的不一致，已拒绝连接。确认主机可信后删除其中的旧记录再重试。", h.Host, h.knownHosts)
	}
	return fmt.Errorf("ssh %s@%s: %s: %w", h.User, h.Host, strings.TrimSpace(stderr), err)
}

// checkout clones the core repository into workDir/name at version and returns the absolute directory.
func (h *remoteHost) checkout(ctx context.Context, repo, name, version string) (string, error) {
	dir := remotePath(path.Join(h.WorkDir, name))
	return h.run(ctx, "set -e; mkdir -p "+remotePath(h.WorkDir)+"; git clone --quiet "+shellQuote(repo)+" "+dir+
		"; cd "+dir+"; git checkout --quiet --detach "+shellQuote(version)+"; pwd")
}

// workspace creates an empty directory workDir/name and returns its absolute path.
func (h *remoteHost) workspace(ctx context.Context, name string) (string, error) {
	dir := remotePath(path.Join(h.WorkDir, name))
	return h.run(ctx, "mkdir -p "+dir+" && cd "+dir+" && pwd")
}

func (h *remoteHost) remove(ctx context.Context, dirs ...string) error {
	_, err := h.run(ctx, "rm -rf "+shellWords(dirs))
	return err
}

// in runs argv with env in dir on the remote server.
func (h *remoteHost) in(ctx context.Context, dir string, env, argv []string) *exec.Cmd {
	return h.command(ctx, "cd "+shellQuote(dir)+" && exec env "+shellWords(env)+" "+shellWords(argv))
}

func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

func shellWords(words []string) string {
	quoted := make([]string, len(words))
	for i, w := range words {
		quoted[i] = shellQuote(w)
	}
	return strings.Join(quoted, " ")
}

// remotePath quotes p for the remote shell and keeps a leading ~ expandable.
func remotePath(p string) string {
	if p == "~" {
		return `"$HOME"`
	}
	if rest, ok := strings.CutPrefix(p, "~/"); ok {
		return `"$HOME"/` + shellQuote(rest)
	}
	return shellQuote(p)
}

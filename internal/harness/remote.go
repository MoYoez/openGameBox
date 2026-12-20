package harness

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"

	"github.com/MoYoez/openGameBox/internal/settings"
)

const deployKeyFile = "deploy_ed25519"
const knownHostsFile = "known_hosts"

// OpenSSH prints this when a known host presents a different key.
const hostKeyChanged = "REMOTE HOST IDENTIFICATION HAS CHANGED"

// remoteHost runs commands on a remote Agent's server through the system ssh client, with the
// ssh_config writeConfig made for it. The first connection records each host key in {workDir}/known_hosts.
type remoteHost struct {
	settings.RemoteConfig
	key, knownHosts, config string
	// env is what ssh needs to answer password prompts; empty when every hop uses the deploy key.
	env []string
}

func (r *runner) remoteHost(a agentConfig) (*remoteHost, error) {
	h := &remoteHost{RemoteConfig: *a.Remote, key: filepath.Join(r.cfg.WorkDir, deployKeyFile), knownHosts: filepath.Join(r.cfg.WorkDir, knownHostsFile)}
	return h, h.writeConfig(r.cfg.WorkDir)
}

// command runs script in a remote bash login shell, so PATH set by the profile (nvm and
// the like) applies. Its stdin and stdout are the SSH channel.
func (h *remoteHost) command(ctx context.Context, script string, sshArgs ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "ssh", append(append([]string{"-F", h.config}, sshArgs...), targetAlias, "bash -lc "+shellQuote(script))...)
	cmd.Env = append(os.Environ(), h.env...)
	return cmd
}

func (h *remoteHost) run(ctx context.Context, script string) (string, error) {
	return h.output(h.command(ctx, script))
}

// Pass the task header over SSH stdin, not in the remote shell's command line.
func (h *remoteHost) coreGit(ctx context.Context, repo coreRepo, script string) (string, error) {
	cmd := h.command(ctx, "set -e; IFS= read -r GIT_CONFIG_VALUE_0; export GIT_CONFIG_VALUE_0 GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="+shellQuote("http."+repo.url+".extraHeader")+"; "+script)
	cmd.Stdin = strings.NewReader("Authorization: Bearer " + repo.token + "\n")
	return h.output(cmd)
}

func (h *remoteHost) output(cmd *exec.Cmd) (string, error) {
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
func (h *remoteHost) checkout(ctx context.Context, repo coreRepo, name, version string) (string, error) {
	dir := remotePath(path.Join(h.WorkDir, name))
	return h.coreGit(ctx, repo, "mkdir -p "+remotePath(h.WorkDir)+"; git clone --quiet "+shellQuote(repo.url)+" "+dir+
		"; cd "+dir+"; git checkout --quiet --detach "+shellQuote(version)+"; pwd")
}

// init creates the empty repository workDir/name and returns its absolute path.
func (h *remoteHost) init(ctx context.Context, name string) (string, error) {
	dir := remotePath(path.Join(h.WorkDir, name))
	return h.run(ctx, "set -e; mkdir -p "+dir+"; git init --quiet "+dir+"; cd "+dir+"; pwd")
}

// url addresses the repository at the absolute path dir on the server for git over SSH.
func (h *remoteHost) url(dir string) string {
	return "ssh://" + targetAlias + dir
}

// git runs git in dir on this machine, reaching the server with the deploy key and known_hosts.
func (h *remoteHost) git(ctx context.Context, dir string, args ...string) (string, error) {
	ssh := "ssh -F " + shellQuote(filepath.ToSlash(h.config))
	out, err := gitWith(ctx, dir, append([]string{"GIT_SSH_COMMAND=" + ssh}, h.env...), args...)
	if err != nil && strings.Contains(err.Error(), hostKeyChanged) {
		return "", h.failure(hostKeyChanged, err)
	}
	return out, err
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

// in runs argv with env in dir on the remote server: directly, or in a Docker container from the
// server's image, with gVisor's runtime for isolated. The container sees dir and mounts at the same paths;
// sshArgs go to the ssh client, such as the forward that brings the studio tools to the server.
func (h *remoteHost) in(ctx context.Context, dir string, env, argv, mounts []string, sshArgs ...string) *exec.Cmd {
	if h.Sandbox == "" {
		return h.command(ctx, "cd "+shellQuote(dir)+" && exec env "+shellWords(env)+" "+shellWords(argv), sshArgs...)
	}
	args := []string{"docker", "run", "--rm", "-i", "-w", dir}
	for _, m := range append([]string{dir}, mounts...) {
		args = append(args, "-v", m+":"+m)
	}
	if h.Sandbox == "isolated" {
		args = append(args, "--runtime=runsc")
	}
	for _, e := range env {
		args = append(args, "-e", e)
	}
	return h.command(ctx, "exec "+shellWords(append(append(args, h.Image), argv...)), sshArgs...)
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

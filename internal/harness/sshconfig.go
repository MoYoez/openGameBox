package harness

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/bytedance/sonic"
)

// passwordsEnv carries the SSH passwords, by user@host, to the program answering ssh's password prompt.
const passwordsEnv = "OPENGAMEBOX_SSH_PASSWORDS"

// targetAlias is the destination's name in the generated ssh_config; jumps are hop-0, hop-1 and so on.
const targetAlias = "opengamebox-target"

var configName = regexp.MustCompile(`[^A-Za-z0-9.-]+`)

// The program that runs the Harness is also ssh's askpass: started by ssh with passwordsEnv set, it
// prints the password for the user@host in the prompt and exits before anything else runs.
func init() {
	passwords := os.Getenv(passwordsEnv)
	if passwords == "" || len(os.Args) < 2 {
		return
	}
	var byHost map[string]string
	if err := sonic.UnmarshalString(passwords, &byHost); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	for login, password := range byHost {
		if strings.Contains(os.Args[1], login) {
			fmt.Println(password)
			os.Exit(0)
		}
	}
	fmt.Fprintf(os.Stderr, "no password for prompt %q\n", os.Args[1])
	os.Exit(1)
}

// writeConfig writes the ssh_config that reaches the server through its jumps, each hop logging in
// with the deploy key or its password, and returns the path and the environment ssh needs.
func (h *remoteHost) writeConfig(dir string) error {
	var b strings.Builder
	passwords := map[string]string{}
	previous := ""
	hops := append(append([]wire.Hop{}, h.Jumps...), wire.Hop{Host: h.Host, Port: h.Port, User: h.User, Password: h.Password})
	for i, hop := range hops {
		alias := fmt.Sprintf("hop-%d", i)
		if i == len(hops)-1 {
			alias = targetAlias
		}
		fmt.Fprintf(&b, "Host %s\n  HostName %s\n  Port %d\n  User %s\n  StrictHostKeyChecking accept-new\n  UserKnownHostsFile \"%s\"\n", alias, hop.Host, hop.Port, hop.User, filepath.ToSlash(h.knownHosts))
		if hop.Password == "" {
			fmt.Fprintf(&b, "  IdentityFile \"%s\"\n  IdentitiesOnly yes\n  BatchMode yes\n", filepath.ToSlash(h.key))
		} else {
			b.WriteString("  PubkeyAuthentication no\n  PreferredAuthentications password,keyboard-interactive\n  NumberOfPasswordPrompts 1\n")
			passwords[hop.User+"@"+hop.Host] = hop.Password
		}
		if previous != "" {
			fmt.Fprintf(&b, "  ProxyJump %s\n", previous)
		}
		previous = alias
	}
	h.config = filepath.Join(dir, "ssh_config-"+configName.ReplaceAllString(h.User+"@"+h.Host+"-"+fmt.Sprint(h.Port), "_"))
	if err := os.WriteFile(h.config, []byte(b.String()), 0o600); err != nil {
		return err
	}
	h.env = nil
	if len(passwords) > 0 {
		self, err := os.Executable()
		if err != nil {
			return err
		}
		encoded, err := sonic.MarshalString(passwords)
		if err != nil {
			return err
		}
		h.env = []string{"SSH_ASKPASS=" + self, "SSH_ASKPASS_REQUIRE=force", passwordsEnv + "=" + encoded}
	}
	return nil
}

// opengamebox-runner is the worker of an openGameBox studio: the Harness that takes tasks and runs
// Agents on this machine.
//
//	opengamebox-runner register --core <address> --token <token> [--agent <preset>]
//	opengamebox-runner run [--core <address>]
//	opengamebox-runner service install [--env-file <path>] (Linux)
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"

	"github.com/MoYoez/openGameBox/internal/buildinfo"
	"github.com/MoYoez/openGameBox/internal/harness"
	"github.com/MoYoez/openGameBox/internal/settings"
)

const usage = "用法：opengamebox-runner register|run|service install [参数]"

// unitName is the systemd unit service install writes.
const unitName = "opengamebox-runner.service"

// Hostname characters a Harness ID cannot hold become hyphens.
var notID = regexp.MustCompile(`[^a-z0-9]+`)

func main() {
	if len(os.Args) < 2 {
		log.Fatal(usage)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	configDir, err := os.UserConfigDir()
	if err != nil {
		log.Fatal(err)
	}
	defaultConfig := filepath.Join(configDir, "opengamebox-runner", "runner.yaml")
	switch {
	case os.Args[1] == "register":
		err = register(ctx, os.Args[2:], defaultConfig)
	case os.Args[1] == "run":
		flags := flag.NewFlagSet("run", flag.ExitOnError)
		path := flags.String("config", defaultConfig, "runner.yaml written by register")
		core := flags.String("core", "", "use this studio address for this run, e.g. after a Quick Tunnel restart")
		flags.Parse(os.Args[2:])
		buildinfo.Print("Runner")
		var cfg harness.Config
		if cfg, err = harness.LoadConfig(*path); err == nil {
			if *core != "" {
				cfg.Core = *core
			}
			noteLocalCore(cfg.Core)
			err = harness.Run(ctx, cfg)
		}
	case os.Args[1] == "service" && len(os.Args) > 2 && os.Args[2] == "install":
		flags := flag.NewFlagSet("service install", flag.ExitOnError)
		path := flags.String("config", defaultConfig, "runner.yaml written by register")
		envFile := flags.String("env-file", "", "systemd EnvironmentFile on the runner machine")
		flags.Parse(os.Args[3:])
		err = installService(*path, *envFile)
	default:
		err = fmt.Errorf("%s", usage)
	}
	if err != nil {
		log.Fatal(err)
	}
}

func noteLocalCore(core string) {
	if settings.IsLoopback(core) {
		log.Print("主核心使用本地地址，runner 只能连接这台机器上的创作室。")
	}
}

// register checks this machine, registers it with the Agent presets installed here and writes runner.yaml.
func register(ctx context.Context, args []string, defaultConfig string) error {
	host, err := os.Hostname()
	if err != nil {
		return err
	}
	cache, err := os.UserCacheDir()
	if err != nil {
		return err
	}
	flags := flag.NewFlagSet("register", flag.ExitOnError)
	core := flags.String("core", "", "studio address this machine can reach")
	token := flags.String("token", "", "registration token from the studio")
	agent := flags.String("agent", "", "register just this installed preset: deepseek, codex or claude-code")
	id := flags.String("id", strings.Trim(notID.ReplaceAllString(strings.ToLower(host), "-"), "-"), "Harness ID, an ID already in the studio's settings to take it over")
	name := flags.String("name", host, "Harness name shown in the studio")
	workDir := flags.String("work-dir", filepath.Join(cache, "opengamebox-runner"), "where repositories and worktrees live")
	path := flags.String("config", defaultConfig, "where to write runner.yaml")
	flags.Parse(args)
	if *core == "" || *token == "" {
		return fmt.Errorf("需要 --core 和 --token，注册命令可以在创作室的 Agent 设置里生成")
	}
	noteLocalCore(*core)
	dir, err := filepath.Abs(*workDir)
	if err != nil {
		return err
	}
	fmt.Println("环境预检：")
	for _, c := range harness.Precheck(ctx) {
		mark := "缺少"
		if c.OK {
			mark = "通过"
		}
		fmt.Printf("  [%s] %s：%s\n", mark, c.Name, c.Detail)
		if c.ID == "git" && !c.OK {
			return fmt.Errorf("runner 需要 Git，装好后再注册")
		}
	}
	agents := harness.InstalledAgents()
	fmt.Printf("  已安装的 Agent：%s\n", strings.Join(agents, "、"))
	if *agent != "" {
		if !slices.Contains(agents, *agent) {
			return fmt.Errorf("未检测到指定的 Agent %q，请检查预设名和这台机器的安装环境", *agent)
		}
		agents = []string{*agent}
	}
	key, err := harness.Register(ctx, *core, *token, *id, *name, agents)
	if err != nil {
		return fmt.Errorf("注册失败：%w", err)
	}
	if err = harness.SaveConfig(*path, harness.Config{Core: *core, ID: *id, WorkDir: dir, Key: key}); err != nil {
		return err
	}
	fmt.Printf("已注册为 Harness %s（%s），配置写在 %s\n", *id, *name, *path)
	fmt.Println("启动：opengamebox-runner run，或者 opengamebox-runner service install 交给 systemd 常驻")
	return nil
}

// installService writes a systemd unit that keeps run going and starts it: a system unit for root,
// a user unit otherwise. The unit keeps this shell's PATH, where Agents installed by npm or nvm live.
func installService(path, envFile string) error {
	if runtime.GOOS != "linux" {
		return fmt.Errorf("service install 只支持 Linux 上的 systemd")
	}
	config, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	if _, err = harness.LoadConfig(config); err != nil {
		return err
	}
	var environment string
	if envFile != "" {
		file, err := filepath.Abs(envFile)
		if err != nil {
			return err
		}
		if _, err := os.Stat(file); err != nil {
			return err
		}
		// EnvironmentFile takes a single absolute path, not a shell word.
		environment = "EnvironmentFile=" + strings.ReplaceAll(file, "%", "%%") + "\n"
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	unitDir, target, systemctl := "/etc/systemd/system", "multi-user.target", []string{"systemctl"}
	if os.Geteuid() != 0 {
		configDir, err := os.UserConfigDir()
		if err != nil {
			return err
		}
		unitDir, target, systemctl = filepath.Join(configDir, "systemd", "user"), "default.target", []string{"systemctl", "--user"}
	}
	unit := fmt.Sprintf(`[Unit]
Description=openGameBox runner
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=%q run --config %q
Restart=always
RestartSec=5
Environment=%q
Environment=%q
%s
[Install]
WantedBy=%s
`, exe, config, "HOME="+home, "PATH="+os.Getenv("PATH"), environment, target)
	if err = os.MkdirAll(unitDir, 0755); err != nil {
		return err
	}
	if err = os.WriteFile(filepath.Join(unitDir, unitName), []byte(unit), 0644); err != nil {
		return err
	}
	for _, args := range [][]string{{"daemon-reload"}, {"enable", "--now", unitName}} {
		cmd := exec.Command(systemctl[0], append(systemctl[1:], args...)...)
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
		if err = cmd.Run(); err != nil {
			return err
		}
	}
	fmt.Printf("已安装并启动 %s（%s）\n", unitName, filepath.Join(unitDir, unitName))
	if os.Geteuid() != 0 {
		fmt.Println("这是用户级服务：要在退出登录后继续运行，执行 loginctl enable-linger " + os.Getenv("USER"))
	}
	return nil
}

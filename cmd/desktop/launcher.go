package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/MoYoez/openGameBox/internal/settings"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// choice is where the studio runs, as the launcher last started it.
type choice struct {
	// Remote is false to run the studio and its Harness on this computer, on Port, with the Harness
	// working in Workspace.
	Remote    bool   `json:"remote"`
	Port      int    `json:"port"`
	Workspace string `json:"workspace"`
	Server    string `json:"server"`
}

// firstChoice is the launcher's choice before the user has made one. The Harness works where a
// Harness started from the command line would.
func firstChoice() (choice, error) {
	cache, err := os.UserCacheDir()
	return choice{Port: 47780, Workspace: filepath.Join(cache, "openGameBox", "harness", harnessID)}, err
}

// loadChoice reads the choice the launcher saved, and whether there is one. A choice saved before
// the launcher asked for the workspace keeps the first one.
func loadChoice(path string) (choice, bool, error) {
	ch, err := firstChoice()
	if err != nil {
		return ch, false, err
	}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return ch, false, nil
	}
	if err != nil {
		return ch, false, err
	}
	err = json.Unmarshal(b, &ch)
	return ch, true, err
}

func saveChoice(path string, ch choice) error {
	b, err := json.Marshal(ch)
	if err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o600)
}

const studioCheckTimeout = 5 * time.Second

// Setup is available before login, including on a Studio that still needs its first admin.
func checkStudio(ctx context.Context, server string) error {
	u, err := url.Parse(server)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" ||
		u.User != nil || u.Path != "" && u.Path != "/" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return errors.New("请填写创作室根地址，例如 https://studio.example.com。")
	}
	ctx, cancel := context.WithTimeout(ctx, studioCheckTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.JoinPath("v1/setup").String(), nil)
	if err != nil {
		return err
	}
	req.Header.Set("Cache-Control", "no-cache")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return errors.New("连接创作室超时，请检查服务器和网络。")
		}
		return errors.New("无法连接创作室，请检查服务器地址和网络。")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("无法读取 openGameBox Studio 实例信息（HTTP %d），请检查地址。", resp.StatusCode)
	}
	var reply struct {
		Status int
		Data   struct {
			Completed, HasAdmin *bool
			LocalCore           string
			Settings            settings.Choices
		}
	}
	if err := json.NewDecoder(resp.Body).Decode(&reply); err != nil || reply.Status != http.StatusOK ||
		reply.Data.Completed == nil || reply.Data.HasAdmin == nil || reply.Data.LocalCore == "" ||
		reply.Data.Settings.Harnesses == nil || reply.Data.Settings.Plugins == nil {
		return errors.New("这个地址没有返回有效的 openGameBox Studio 实例信息。")
	}
	return nil
}

// launcher is the native window that chooses where the studio runs: on this computer, on a port
// the user picks, or on a server where it is deployed. It shows at the first start, when the
// user asks to change the choice, and when the saved choice fails to start.
type launcher struct {
	win       *mygo.Window
	logo      *ui.Bitmap
	editing   bool
	where     int // 0 this computer, 1 a server
	port      float64
	workspace string
	server    string
	starting  bool
	connected bool
	err       string
	// start runs the choice; a local start reports its end through failed or by closing the launcher.
	start func(choice)
}

const (
	onComputer = iota
	onServer
)

var accent = ui.Hex("#0284c7")

func newLauncher(logo *ui.Bitmap, ch choice) *launcher {
	l := &launcher{logo: logo, port: float64(ch.Port), workspace: ch.Workspace, server: ch.Server}
	if ch.Remote {
		l.where = onServer
	}
	return l
}

func (l *launcher) open(parent *mygo.Window) {
	l.editing = parent != nil
	l.win = mygo.NewWindow(mygo.WindowOptions{
		Title: "openGameBox", Width: 480, Height: 500, DisableResize: true, DisableMaximize: true,
		Parent: parent, Modal: l.editing, TitleBarStyle: mygo.TitleBarHidden, Content: ui.View(l.view),
	})
}

// Dialog.Open waits for the user, so it runs off the main thread.
func (l *launcher) browse(current string) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: l.win, Title: "选择工作目录", DefaultPath: current, Directory: true, CreateDirectories: true,
	})
	mygo.RunOnMain(func() {
		switch {
		case err != nil:
			l.err = err.Error()
		case len(paths) == 1:
			l.workspace = paths[0]
		}
		l.win.Invalidate()
	})
}

func (l *launcher) view(c *ui.Context) {
	t := *c.Theme().WithAccent(accent)
	c.SetTheme(&t)
	bar := c.TitleBar()
	ui.Column(c).Fill().Children(func() {
		ui.Row(c).FillWidth().Height(max(bar.Height, 32)).DragWindow()
		ui.Column(c).Grow(1).Padding(4, 32, 28, 32).Gap(20).Children(func() {
			ui.Row(c).Gap(14).AlignItems(ui.Center).Children(func() {
				ui.Image(c, l.logo).Size(48, 48)
				ui.Column(c).Gap(2).Children(func() {
					title, hint := "openGameBox", "选择创作室在哪里运行"
					if l.editing {
						title, hint = "客户端设置", "选择运行环境，保存后下次启动生效。"
					}
					ui.Text(c, title).FontSize(20).Bold()
					ui.Text(c, hint).TextColor(t.TextMuted)
				})
			})
			advanced := "这些是高级设置。不清楚的话保持原样，直接点「启动」就行。"
			if l.editing {
				advanced = "这些是高级设置。不清楚的话最好不要改动，点「取消」就行。"
			}
			ui.Text(c, advanced).TextColor(t.Warning)
			ui.Segmented(c, &l.where, "这台电脑", "远程服务器").FillEqually().Label("运行位置").Disabled(l.starting).OnChange(l.clearCheck)
			if l.where == onComputer {
				ui.Field(c, "端口", func() {
					ui.NumberInput(c, &l.port, 1024, 65535, 1).Width(160).Disabled(l.starting)
				}).Description("创作室只监听本地地址 127.0.0.1，其他设备无法直接访问。")
				ui.Field(c, "工作目录", func() {
					ui.Row(c).FillWidth().Gap(8).Children(func() {
						ui.TextInput(c, &l.workspace).Grow(1).Disabled(l.starting)
						if ui.Button(c, "选择…").Disabled(l.starting).Clicked() {
							go l.browse(l.workspace)
						}
					})
				}).Description("Agent 在这里检出项目、改代码和构建。项目可以在设置里另选目录。")
				if l.err != "" {
					ui.Text(c, l.err).TextColor(t.Danger)
				}
			} else {
				hint := "连接部署在服务器上的创作室，Agent 由服务器那边的 Harness 运行。"
				if settings.IsLoopback(l.server) {
					hint = "这是本地地址，只能连接这台电脑上已经运行的创作室。"
				} else if u, err := url.Parse(l.server); err == nil && net.ParseIP(u.Hostname()).IsPrivate() {
					hint = "这是内网地址，这台电脑需要接入服务器所在的内网。"
				}
				ui.Field(c, "服务器地址", func() {
					ui.Row(c).FillWidth().Gap(8).Children(func() {
						ui.TextInput(c, &l.server).Grow(1).Placeholder("https://studio.example.com").Disabled(l.starting).OnChange(l.clearCheck)
						if ui.Button(c, "测试连接").Disabled(l.starting).Clicked() {
							l.submit(true)
						}
					})
				}).Description(hint).Error(l.err)
				if l.connected {
					ui.Text(c, "已连接到 openGameBox Studio").TextColor(t.Success)
				}
			}
			ui.Column(c).Grow(1)
			ui.Row(c).Justify(ui.End).AlignItems(ui.Center).Gap(10).Children(func() {
				if l.starting {
					ui.Spinner(c)
					message := "正在启动创作室…"
					if l.where == onServer {
						message = "正在测试连接…"
					}
					ui.Text(c, message).TextColor(t.TextMuted)
				}
				label := "启动"
				if l.editing {
					if ui.Button(c, "取消").Clicked() {
						l.win.Close()
						return
					}
					label = "保存设置"
				} else if l.where == onServer {
					label = "连接"
				}
				if (ui.PrimaryButton(c, label).Disabled(l.starting).Clicked() || c.Shortcut(0, ui.KeyEnter)) && !l.starting {
					l.submit(false)
				}
			})
		})
	})
}

func (l *launcher) clearCheck() {
	l.connected, l.err = false, ""
}

func (l *launcher) submit(testOnly bool) {
	l.clearCheck()
	ch := choice{Remote: l.where == onServer, Port: int(l.port), Workspace: l.workspace, Server: l.server}
	if !ch.Remote && !filepath.IsAbs(ch.Workspace) {
		l.err = "请填写工作目录的完整路径。"
		return
	}
	l.starting = true
	if !ch.Remote {
		l.start(ch)
		return
	}

	// Always check again on save or launch. Closing the dialog cancels the pending choice.
	ch.Server = strings.TrimSpace(ch.Server)
	win := l.win
	ctx, cancel := context.WithCancel(context.Background())
	off := win.OnClosed(cancel)
	go func() {
		defer cancel()
		err := checkStudio(ctx, ch.Server)
		win.Update(func() {
			off()
			if win.IsDestroyed() {
				return
			}
			switch {
			case err != nil:
				l.failed(err.Error())
			case testOnly:
				l.starting, l.connected = false, true
			default:
				l.start(ch)
			}
		})
	}()
}

// failed shows why the studio did not start, so that another port can be tried.
func (l *launcher) failed(msg string) {
	l.starting, l.err = false, msg
}

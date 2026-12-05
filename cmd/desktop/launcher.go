package main

import (
	"encoding/json"
	"errors"
	"net/url"
	"os"

	"github.com/egoist/mygo/ui"
)

// choice is where the studio runs, as the launcher last started it.
type choice struct {
	// Remote is false to run the studio and its Harness on this computer, on Port.
	Remote bool   `json:"remote"`
	Port   int    `json:"port"`
	Server string `json:"server"`
}

// firstChoice is the launcher's choice before the user has made one.
var firstChoice = choice{Port: 47780}

// loadChoice reads the choice the launcher saved, and whether there is one.
func loadChoice(path string) (choice, bool, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return firstChoice, false, nil
	}
	if err != nil {
		return choice{}, false, err
	}
	var ch choice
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

// launcher is the native window that chooses where the studio runs: on this computer, on a port
// the user picks, or on a server where it is deployed. It shows at the first start, when the
// user asks to change the choice, and when the saved choice fails to start.
type launcher struct {
	logo     *ui.Bitmap
	where    int // 0 this computer, 1 a server
	port     float64
	server   string
	starting bool
	err      string
	// start runs the choice; a local start reports its end through failed or by closing the launcher.
	start func(choice)
}

const (
	onComputer = iota
	onServer
)

var accent = ui.Hex("#0284c7")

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
					ui.Text(c, "openGameBox").FontSize(20).Bold()
					ui.Text(c, "选择创作室在哪里运行").TextColor(t.TextMuted)
				})
			})
			ui.Segmented(c, &l.where, "这台电脑", "远程服务器").FillEqually().Label("运行位置").Disabled(l.starting)
			if l.where == onComputer {
				ui.Field(c, "端口", func() {
					ui.NumberInput(c, &l.port, 1024, 65535, 1).Width(160).Disabled(l.starting)
				}).Description("创作室和本机 Harness 在这台电脑上运行，只监听 127.0.0.1。数据保存在用户数据目录。").Error(l.err)
			} else {
				ui.Field(c, "服务器地址", func() {
					ui.TextInput(c, &l.server).Placeholder("https://studio.example.com").Disabled(l.starting)
				}).Description("连接部署在服务器上的创作室，Agent 由服务器那边的 Harness 运行。").Error(l.err)
			}
			ui.Column(c).Grow(1)
			ui.Row(c).Justify(ui.End).AlignItems(ui.Center).Gap(10).Children(func() {
				if l.starting {
					ui.Spinner(c)
					ui.Text(c, "正在启动创作室…").TextColor(t.TextMuted)
				}
				label := "启动"
				if l.where == onServer {
					label = "连接"
				}
				if (ui.PrimaryButton(c, label).Disabled(l.starting).Clicked() || c.Shortcut(0, ui.KeyEnter)) && !l.starting {
					l.submit()
				}
			})
		})
	})
}

// submit starts the choice shown, once the server address is one the window can load.
func (l *launcher) submit() {
	ch := choice{Remote: l.where == onServer, Port: int(l.port), Server: l.server}
	if ch.Remote {
		u, err := url.Parse(ch.Server)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			l.err = "请填写以 http:// 或 https:// 开头的创作室地址。"
			return
		}
	}
	l.err, l.starting = "", !ch.Remote
	l.start(ch)
}

// failed shows why the studio did not start, so that another port can be tried.
func (l *launcher) failed(msg string) {
	l.starting, l.err = false, msg
}

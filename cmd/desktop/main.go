// Command desktop is the openGameBox desktop app. A launcher chooses where the studio runs: on this
// computer, where the studio and its Harness run in this process on the loopback address, or on a
// server, whose studio the window shows.
package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/MoYoez/openGameBox/internal/studio"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"github.com/gin-gonic/gin"
)

// harnessID is the Harness that config/desktop.yaml registers.
const harnessID = "desktop"

// chooseFlag starts the app at the launcher, to change where the studio runs.
const chooseFlag = "--choose"

const clientSettingsURL = "opengamebox://client/settings"

// mastheadHeight is the height of the studio's masthead, which serves as the window's title bar.
const mastheadHeight = 56

// desktop holds what the app runs, from the launcher to the studio's window.
type desktop struct {
	ctx        context.Context
	data       string
	res        string
	choicePath string
	view       *launcher
	// front is the window a second start of the app brings forward.
	front atomic.Pointer[mygo.Window]
	// services are the studio and Harness running in this process, which quitting waits for.
	services sync.WaitGroup
}

func main() {
	mygo.App.SetName("openGameBox")
	// The desktop app has no console to read route listings in.
	gin.SetMode(gin.ReleaseMode)
	if !mygo.App.RequestSingleInstanceLock() {
		return
	}
	if err := hideConsoles(); err != nil {
		log.Fatal(err)
	}
	data, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		log.Fatal(err)
	}
	res, err := mygo.App.Path(mygo.PathResources)
	if err != nil {
		log.Fatal(err)
	}
	choicePath := filepath.Join(data, "launcher.json")
	last, saved, err := loadChoice(choicePath)
	if err != nil {
		log.Fatal(err)
	}
	icon, err := os.ReadFile(filepath.Join(res, "icon.png"))
	if err != nil {
		log.Fatal(err)
	}
	logo, err := ui.DecodeBitmap(icon)
	if err != nil {
		log.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	d := &desktop{ctx: ctx, data: data, res: res, choicePath: choicePath, view: newLauncher(logo, last)}
	d.view.start = func(ch choice) {
		if err := saveChoice(choicePath, ch); err != nil {
			d.view.failed(err.Error())
			return
		}
		if ch.Remote {
			d.show(strings.TrimSuffix(ch.Server, "/"), true)
			return
		}
		go d.local(ch)
	}
	// Starting the app again brings it forward; the jump list's task restarts it at the launcher.
	mygo.App.OnSecondInstance(func(args []string, _ string) {
		if slices.Contains(args, chooseFlag) {
			mygo.App.Relaunch(chooseFlag)
			return
		}
		if win := d.front.Load(); win != nil {
			win.Restore()
			win.Focus()
		}
	})
	mygo.App.WhenReady(func() {
		if err := mygo.App.JumpList.SetTasks([]mygo.JumpListTask{
			{Title: "更改运行位置", Description: "重新选择创作室在这台电脑还是远程服务器上运行", Args: []string{chooseFlag}},
		}); err != nil {
			log.Fatal(err)
		}
		switch {
		case !saved || slices.Contains(os.Args[1:], chooseFlag):
			d.openLauncher("")
		case last.Remote:
			go func() {
				if err := checkStudio(ctx, last.Server); err != nil {
					mygo.RunOnMain(func() { d.openLauncher(err.Error()) })
					return
				}
				d.show(strings.TrimSuffix(last.Server, "/"), true)
			}()
		default:
			go d.local(last)
		}
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
	cancel()
	d.services.Wait()
}

// local runs the studio on the choice's port in this process, its own runner working in the choice's
// workspace. A studio that fails to start, as on a port another program holds, returns the user to the
// launcher; once the studio's window is open, the studio or its runner ending before the app quits is
// a failure that ends the app.
func (d *desktop) local(ch choice) {
	studioEnded := make(chan error, 1)
	listening := make(chan string, 1)
	d.services.Go(func() {
		studioEnded <- studio.Run(d.ctx, studio.Options{
			DatabaseURL: "file:" + filepath.ToSlash(filepath.Join(d.data, "opengamebox.db")),
			Seed:        filepath.Join(d.res, "desktop.yaml"),
			Local: &studio.Local{
				Listen: "127.0.0.1:" + strconv.Itoa(ch.Port), Data: filepath.Join(d.data, "data"),
				Plugins: d.res, Templates: filepath.Join(d.res, "template"),
			},
			Listening:     func(addr string) { listening <- addr },
			RunnerWorkDir: ch.Workspace,
		})
	})
	select {
	case err := <-studioEnded:
		mygo.RunOnMain(func() { d.openLauncher(fmt.Sprintf("创作室没能启动：%v", err)) })
		return
	case addr := <-listening:
		page := "http://" + addr
		// Under mygo dev the window shows the Vite dev server, which passes requests on to this studio.
		if dev := os.Getenv("MYGO_DEV_URL"); dev != "" {
			page = dev
		}
		d.show(page, false)
	}
	err := <-studioEnded
	if d.ctx.Err() == nil {
		mygo.Dialog.Error("openGameBox 无法继续运行", fmt.Sprintf("创作室停止了：%v", err))
		os.Exit(1)
	}
}

// show opens the studio at core in a window whose title bar is the studio's masthead, and closes
// the launcher. The window appears once the page has painted. Links that open a new window show
// the studio's own pages, such as a version to play, in a window of the app, and other addresses
// in the default browser. Closing the studio's window quits the app.
func (d *desktop) show(core string, remote bool) {
	preload := fmt.Sprintf(`window.openGameBoxRemote = %t; window.openGameBoxClientSettings = () => window.open(%q)`, remote, clientSettingsURL)
	win := mygo.NewWindow(mygo.WindowOptions{
		Title: "openGameBox", URL: core + "/", Width: 1360, Height: 860, MinWidth: 720, MinHeight: 480, StateKey: "studio",
		TitleBarStyle: mygo.TitleBarHidden, TitleBarHeight: mastheadHeight, BackgroundColor: "#ffffff", Hidden: true,
		Page: mygo.PageOptions{PreloadScript: preload},
	})
	win.OnReadyToShow(win.Show)
	win.OnClosed(mygo.App.Quit)
	win.Page().SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions {
		if req.URL == clientSettingsURL {
			if req.UserInitiated {
				d.openClientSettings(win)
			}
			return nil
		}
		if strings.HasPrefix(req.URL, core+"/") {
			return &mygo.WindowOptions{Width: 1280, Height: 800, MinWidth: 480, MinHeight: 320, BackgroundColor: "#000000"}
		}
		if req.UserInitiated {
			go mygo.Shell.OpenExternal(req.URL)
		}
		return nil
	})
	d.front.Store(win)
	mygo.RunOnMain(func() {
		if d.view.win != nil {
			d.view.win.Close()
			d.view.win = nil
		}
	})
}

// openLauncher shows the launcher, with msg saying why the studio did not start, or none. It runs
// on the main thread, which owns the launcher.
func (d *desktop) openLauncher(msg string) {
	if d.view.win == nil {
		d.view.open(nil)
		d.front.Store(d.view.win)
	}
	d.view.failed(msg)
	d.view.win.Invalidate()
}

// Edit the next launch in a native window. The running studio and its projects stay open.
func (d *desktop) openClientSettings(parent *mygo.Window) {
	ch, _, err := loadChoice(d.choicePath)
	if err != nil {
		mygo.Dialog.Error("无法读取客户端设置", err.Error())
		return
	}
	view := newLauncher(d.view.logo, ch)
	view.start = func(next choice) {
		if err := saveChoice(d.choicePath, next); err != nil {
			view.failed(err.Error())
			return
		}
		view.win.Close()
	}
	view.open(parent)
}

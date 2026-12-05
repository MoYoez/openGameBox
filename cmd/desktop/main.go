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

	"github.com/MoYoez/openGameBox/internal/harness"
	"github.com/MoYoez/openGameBox/internal/studio"
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// harnessID is the Harness that config/desktop.yaml registers.
const harnessID = "desktop"

// chooseFlag starts the app at the launcher, to change where the studio runs.
const chooseFlag = "--choose"

// mastheadHeight is the height of the studio's masthead, which serves as the window's title bar.
const mastheadHeight = 56

// desktop holds what the app runs, from the launcher to the studio's window.
type desktop struct {
	ctx      context.Context
	data     string
	res      string
	launcher *mygo.Window
	view     *launcher
	// front is the window a second start of the app brings forward.
	front atomic.Pointer[mygo.Window]
	// launcher is the launcher window while it is open; only the main thread uses it.
	// services are the studio and Harness running in this process, which quitting waits for.
	services sync.WaitGroup
}

func main() {
	mygo.App.SetName("openGameBox")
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
	d := &desktop{ctx: ctx, data: data, res: res}
	d.view = &launcher{logo: logo, port: float64(last.Port), workspace: last.Workspace, server: last.Server}
	if last.Remote {
		d.view.where = onServer
	}
	d.view.start = func(ch choice) {
		if err := saveChoice(choicePath, ch); err != nil {
			d.view.failed(err.Error())
			return
		}
		if ch.Remote {
			d.show(strings.TrimRight(ch.Server, "/"))
			return
		}
		go d.local(ch)
	}
	d.view.browse = func() {
		go d.browse(d.launcher, d.view.workspace)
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
			d.show(strings.TrimRight(last.Server, "/"))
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

// local runs the studio on the choice's port and its Harness, working in the choice's workspace, in this process. A studio that fails to start, as
// on a port another program holds, returns the user to the launcher; once the studio's window is
// open, either of them ending before the app quits is a failure that ends the app.
func (d *desktop) local(ch choice) {
	studioEnded := make(chan error, 1)
	harnessEnded := make(chan error, 1)
	listening := make(chan string, 1)
	d.services.Go(func() {
		studioEnded <- studio.Run(d.ctx, studio.Options{
			DatabaseURL: "file:" + filepath.ToSlash(filepath.Join(d.data, "opengamebox.db")),
			Seed:        filepath.Join(d.res, "desktop.yaml"),
			Local: &studio.Local{
				Listen: "127.0.0.1:" + strconv.Itoa(ch.Port), Data: filepath.Join(d.data, "data"),
				Plugins: d.res, Templates: filepath.Join(d.res, "template"),
			},
			Listening: func(addr string) { listening <- addr },
		})
	})
	var addr string
	select {
	case err := <-studioEnded:
		mygo.RunOnMain(func() { d.openLauncher(fmt.Sprintf("创作室没能启动：%v", err)) })
		return
	case addr = <-listening:
	}
	core := "http://" + addr
	d.services.Go(func() { harnessEnded <- harness.RunIn(d.ctx, core, harnessID, ch.Workspace) })
	d.show(core)
	var stopped string
	select {
	case err := <-studioEnded:
		stopped = fmt.Sprintf("创作室停止了：%v", err)
	case err := <-harnessEnded:
		stopped = fmt.Sprintf("本机 Harness 停止了：%v", err)
	}
	if d.ctx.Err() == nil {
		mygo.Dialog.Error("openGameBox 无法继续运行", stopped)
		os.Exit(1)
	}
}

// show opens the studio at core in a window whose title bar is the studio's masthead, and closes
// the launcher. The window appears once the page has painted. Links that open a new window show
// the studio's own pages, such as a version to play, in a window of the app, and other addresses
// in the default browser. Closing the studio's window quits the app.
func (d *desktop) show(core string) {
	win := mygo.NewWindow(mygo.WindowOptions{
		Title: "openGameBox", URL: core + "/", Width: 1360, Height: 860, MinWidth: 720, MinHeight: 480, StateKey: "studio",
		TitleBarStyle: mygo.TitleBarHidden, TitleBarHeight: mastheadHeight, BackgroundColor: "#ffffff", Hidden: true,
	})
	win.OnReadyToShow(win.Show)
	win.OnClosed(mygo.App.Quit)
	win.Page().SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions {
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
		if d.launcher != nil {
			d.launcher.Close()
			d.launcher = nil
		}
	})
}

// openLauncher shows the launcher, with msg saying why the studio did not start, or none. It runs
// on the main thread, which owns the launcher.
func (d *desktop) openLauncher(msg string) {
	if d.launcher == nil {
		d.launcher = mygo.NewWindow(mygo.WindowOptions{
			Title: "openGameBox", Width: 480, Height: 500, DisableResize: true, DisableMaximize: true,
			TitleBarStyle: mygo.TitleBarHidden, Content: ui.View(d.view.view),
		})
		d.front.Store(d.launcher)
	}
	d.view.failed(msg)
	d.launcher.Invalidate()
}

// browse asks for the workspace folder, starting at current, and shows the folder picked in the
// launcher window win. Dialog.Open waits for the user, so it runs off the main thread.
func (d *desktop) browse(win *mygo.Window, current string) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: win, Title: "选择工作目录", DefaultPath: current, Directory: true, CreateDirectories: true})
	mygo.RunOnMain(func() {
		switch {
		case err != nil:
			d.view.err = err.Error()
		case len(paths) == 1:
			d.view.workspace = paths[0]
		}
		win.Invalidate()
	})
}

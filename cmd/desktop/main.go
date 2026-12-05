// Command desktop is the openGameBox desktop app: the studio and its Harness run in this process,
// on the loopback address, and a window shows the studio.
package main

import (
	"context"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"

	"github.com/MoYoez/openGameBox/internal/harness"
	"github.com/MoYoez/openGameBox/internal/studio"
	"github.com/egoist/mygo"
)

// harnessID is the Harness that config/desktop.yaml registers.
const harnessID = "desktop"

// mastheadHeight is the height of the studio's masthead, which serves as the window's title bar.
const mastheadHeight = 56

func main() {
	mygo.App.SetName("openGameBox")
	// Starting the app again brings the running one to the front.
	if !mygo.App.RequestSingleInstanceLock() {
		return
	}
	data, err := mygo.App.Path(mygo.PathUserData)
	if err != nil {
		log.Fatal(err)
	}
	res, err := mygo.App.Path(mygo.PathResources)
	if err != nil {
		log.Fatal(err)
	}
	database := "file:" + filepath.ToSlash(filepath.Join(data, "opengamebox.db"))

	ctx, cancel := context.WithCancel(context.Background())
	// The studio and the Harness run until the app quits; either ending sooner is a failure.
	ended := make(chan error, 2)
	listening := make(chan string, 1)
	stopped := make(chan struct{})
	go func() {
		err := studio.Run(ctx, studio.Options{
			DatabaseURL: database,
			Seed:        filepath.Join(res, "desktop.yaml"),
			Dirs:        &studio.Dirs{Data: filepath.Join(data, "data"), Plugins: res, Templates: filepath.Join(res, "template")},
			Listening:   func(addr string) { listening <- addr },
		})
		ended <- fmt.Errorf("创作室停止了：%v", err)
	}()
	wait := func(n int) {
		for range n {
			if err := <-ended; ctx.Err() == nil {
				mygo.Dialog.Error("openGameBox 无法继续运行", err.Error())
				os.Exit(1)
			}
		}
		close(stopped)
	}

	var shown atomic.Pointer[mygo.Window]
	mygo.App.OnSecondInstance(func([]string, string) {
		if win := shown.Load(); win != nil {
			win.Restore()
			win.Focus()
		}
	})
	mygo.App.WhenReady(func() {
		go func() {
			select {
			case addr := <-listening:
				core := "http://" + addr
				go func() { ended <- fmt.Errorf("本机 Harness 停止了：%v", harness.Run(ctx, "", core, harnessID)) }()
				shown.Store(open(core))
				wait(2)
			case err := <-ended:
				ended <- err
				wait(1)
			}
		}()
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
	cancel()
	<-stopped
}

// open shows the studio in a window whose title bar is the studio's masthead. The window appears
// once the page has painted. Links that open a new window show the studio's own pages, such as a
// version to play, in a window of the app, and other addresses in the default browser.
func open(core string) *mygo.Window {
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
	return win
}

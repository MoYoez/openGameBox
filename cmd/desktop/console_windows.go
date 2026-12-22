package main

import (
	"bufio"
	"errors"
	"io"
	"log"
	"os"
	"os/exec"
	"strings"
	"syscall"

	"golang.org/x/sys/windows"
)

var attachConsole = windows.NewLazySystemDLL("kernel32.dll").NewProc("AttachConsole")

// hideConsoles gives the app a console without a window, which the programs it starts share.
// A windowed program has none, so Windows would open a terminal window for every console program
// the studio and the Harness start: git, its smart HTTP backend, the Agents, ssh and the rest.
// The console comes from a cmd.exe started without a window. Once it answers an echo its console
// exists; the app attaches to it, and closing cmd's input ends cmd.
// mygo dev builds a console program instead, which already has one to share.
func hideConsoles() error {
	if _, err := windows.GetConsoleCP(); err == nil {
		return nil
	}
	helper := exec.Command(os.Getenv("ComSpec"), "/d", "/q", "/k")
	helper.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NEW_CONSOLE, HideWindow: true}
	input, err := helper.StdinPipe()
	if err != nil {
		return err
	}
	output, err := helper.StdoutPipe()
	if err != nil {
		return err
	}
	if err = helper.Start(); err != nil {
		return err
	}
	if _, err = io.WriteString(input, "echo console-ready\r\n"); err != nil {
		return err
	}
	lines := bufio.NewScanner(output)
	for lines.Scan() && !strings.HasSuffix(lines.Text(), "console-ready") {
	}
	if ok, _, err := attachConsole.Call(uintptr(helper.Process.Pid)); ok == 0 {
		return err
	}
	input.Close()
	io.Copy(io.Discard, output)
	if err = helper.Wait(); err != nil {
		return err
	}

	// Go captured these handles before AttachConsole. Keep redirected output,
	// but bind missing streams to the hidden console before starting Studio.
	if os.Stdout, err = consoleOutput(os.Stdout); err != nil {
		return err
	}
	if os.Stderr, err = consoleOutput(os.Stderr); err != nil {
		return err
	}
	log.SetOutput(os.Stderr)
	return nil
}

func consoleOutput(stream *os.File) (*os.File, error) {
	_, err := windows.GetFileType(windows.Handle(stream.Fd()))
	if errors.Is(err, windows.ERROR_INVALID_HANDLE) {
		return os.OpenFile("CONOUT$", os.O_RDWR, 0)
	}
	return stream, err
}

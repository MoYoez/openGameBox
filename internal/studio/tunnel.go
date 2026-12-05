package studio

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/MoYoez/openGameBox/internal/settings"
	"github.com/bytedance/sonic"
	"github.com/gin-gonic/gin"
)

// Browser APIs already enforce sessions. The tunnel also puts the private Git and
// Harness endpoints on its public host, where they require the same session.
func publicMachineRoutes(publicURL *atomic.Pointer[url.URL], identity *auth.Service) gin.HandlerFunc {
	matches := func(host string) bool {
		u := url.URL{Host: strings.TrimSpace(host)}
		public := publicURL.Load()
		return public != nil && strings.EqualFold(u.Hostname(), public.Hostname())
	}
	return func(c *gin.Context) {
		path := c.Request.URL.Path
		if !strings.HasPrefix(path, "/git/") && !strings.HasPrefix(path, "/harness/") {
			return
		}
		forwarded, _, _ := strings.Cut(c.GetHeader("X-Forwarded-Host"), ",")
		if matches(c.Request.Host) || matches(forwarded) {
			identity.Require(c)
		}
	}
}

var quickURL = regexp.MustCompile(`https://[a-z0-9-]+\.trycloudflare\.com\b`)

const ngrokInspector = "http://127.0.0.1:4040/api/tunnels"
const ngrokPollInterval = time.Second

func startTunnel(ctx context.Context, cfg *settings.TunnelConfig, port int, publicURL *atomic.Pointer[url.URL]) (<-chan error, error) {
	args := cfg.Command
	if len(args) == 0 {
		switch cfg.Provider {
		case "quick":
			args = []string{"cloudflared", "tunnel", "--no-autoupdate", "--url", "http://" + net.JoinHostPort("127.0.0.1", strconv.Itoa(port))}
		case "cloudflared":
			args = []string{"cloudflared", "tunnel", "--no-autoupdate", "run", "--token", cfg.Token}
		case "ngrok":
			args = []string{"ngrok", "http", strconv.Itoa(port), "--authtoken", cfg.Token}
			if cfg.Domain != "" {
				args = append(args, "--url="+cfg.Domain)
			}
		}
	}
	cmd := exec.CommandContext(ctx, args[0], args[1:]...)
	cmd.Stdout = os.Stdout
	var stderr io.ReadCloser
	if cfg.Provider == "quick" {
		var err error
		stderr, err = cmd.StderrPipe()
		if err != nil {
			return nil, err
		}
	} else {
		cmd.Stderr = os.Stderr
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start %s tunnel: %w", cfg.Provider, err)
	}
	done := make(chan error, 1)
	go func() {
		if stderr != nil {
			lines := bufio.NewScanner(io.TeeReader(stderr, os.Stderr))
			for lines.Scan() {
				if addr := quickURL.FindString(lines.Text()); addr != "" {
					u, err := url.Parse(addr)
					if err != nil {
						done <- errors.Join(err, cmd.Process.Kill(), cmd.Wait())
						return
					}
					publicURL.Store(u)
					break
				}
			}
			if err := lines.Err(); err != nil {
				done <- errors.Join(err, cmd.Process.Kill(), cmd.Wait())
				return
			}
			if _, err := io.Copy(os.Stderr, stderr); err != nil {
				done <- errors.Join(err, cmd.Process.Kill(), cmd.Wait())
				return
			}
		}
		done <- cmd.Wait()
	}()
	return done, nil
}

func discoverNgrok(ctx context.Context, publicURL *atomic.Pointer[url.URL]) error {
	ticker := time.NewTicker(ngrokPollInterval)
	defer ticker.Stop()
	for {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, ngrokInspector, nil)
		if err != nil {
			return err
		}
		response, err := http.DefaultClient.Do(req)
		if err == nil {
			body, readErr := io.ReadAll(response.Body)
			response.Body.Close()
			if readErr != nil {
				return readErr
			}
			if response.StatusCode != http.StatusOK {
				return fmt.Errorf("ngrok inspector returned HTTP %d", response.StatusCode)
			}
			var view struct {
				Tunnels []struct {
					URL string `json:"public_url"`
				} `json:"tunnels"`
			}
			if err = sonic.Unmarshal(body, &view); err != nil {
				return err
			}
			if len(view.Tunnels) > 0 {
				u, err := url.Parse(view.Tunnels[0].URL)
				if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
					return errors.New("ngrok returned an invalid public URL")
				}
				publicURL.Store(u)
				return nil
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
}

// The HTTP listener and the optional tunnel have the same lifetime.
func serve(ctx context.Context, cfg settings.Config, handler http.Handler, publicURL *atomic.Pointer[url.URL], listening func(addr string)) error {
	listener, err := net.Listen("tcp", cfg.Listen)
	if err != nil {
		return err
	}
	defer listener.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var tunnelDone <-chan error
	var discoveryFailed <-chan error
	if t := cfg.Tunnel; t != nil {
		tunnelDone, err = startTunnel(ctx, t, listener.Addr().(*net.TCPAddr).Port, publicURL)
		if err != nil {
			return err
		}
		if t.Provider == "ngrok" && publicURL.Load() == nil {
			failed := make(chan error, 1)
			discoveryFailed = failed
			go func() {
				if err := discoverNgrok(ctx, publicURL); err != nil && ctx.Err() == nil {
					failed <- err
				}
			}()
		}
	}
	server := &http.Server{Handler: handler}
	httpDone := make(chan error, 1)
	go func() { httpDone <- server.Serve(listener) }()
	listening(listener.Addr().String())
	select {
	case <-ctx.Done():
	case err = <-tunnelDone:
		tunnelDone = nil
		if ctx.Err() != nil {
			err = nil
		} else if err == nil {
			err = errors.New("tunnel exited")
		} else {
			err = fmt.Errorf("tunnel exited: %w", err)
		}
	case err = <-httpDone:
	case err = <-discoveryFailed:
	}
	cancel()
	closeErr := server.Close()
	if tunnelDone != nil {
		<-tunnelDone
	}
	return errors.Join(err, closeErr)
}

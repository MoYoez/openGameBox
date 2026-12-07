package harness

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"

	"github.com/bytedance/sonic"
	acp "github.com/coder/acp-go-sdk"
)

// studioEnv tells the runner program, started by an Agent as its MCP server, where the Harness serves the
// studio tools: tcp:<host:port> or unix:<path>. The program only pipes stdin and stdout to that address.
const studioEnv = "OPENGAMEBOX_MCP"

// studioName is the MCP server's name; Agents show it in the names of the tools it offers.
const studioName = "opengamebox"

// Inside a container the runner program and the socket are mounted at these paths.
const (
	containerRunner = "/opengamebox/runner"
	containerMCPDir = "/opengamebox/mcp"
	socketName      = "mcp.sock"
)

// Ports on a remote server that carry the studio tools back over SSH: [remotePortBase, remotePortBase+remotePorts).
const (
	remotePortBase = 20000
	remotePorts    = 40000
)

// remotePipe joins an MCP server's stdin and stdout to the forwarded port in $0, with bash and cat alone.
const remotePipe = `exec 3<>/dev/tcp/127.0.0.1/"$0" && { cat <&3 & exec cat >&3; }`

// The program that runs the Harness is also the Agent's MCP server: started with studioEnv set, it
// pipes its stdin and stdout to the Harness and exits when either side ends.
func init() {
	target := os.Getenv(studioEnv)
	if target == "" {
		return
	}
	network, address, _ := strings.Cut(target, ":")
	conn, err := net.Dial(network, address)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	go func() {
		io.Copy(conn, os.Stdin)
		conn.(interface{ CloseWrite() error }).CloseWrite()
	}()
	io.Copy(os.Stdout, conn)
	os.Exit(0)
}

// studio serves one execution's studio tools to its Agent.
type studio struct {
	listener net.Listener
	server   acp.McpServer
	// mounts and sshArgs reach the listener from a container or a remote server.
	mounts  []string
	sshArgs []string
	dir     string
}

// openStudio starts serving the studio tools where the Agent can reach them: a loopback port on this
// machine, a socket mounted into the container, or a port forwarded to the remote server.
func (t *execution) openStudio() error {
	s := &studio{}
	var err error
	switch {
	case t.remote != nil && t.remote.Sandbox != "":
		return errors.New("远程服务器上的容器里的 Agent 还不能使用创作室工具。")
	case t.agent.contained() && runtime.GOOS != "linux":
		return errors.New("只有 Linux 上的 runner 能给容器里的 Agent 提供创作室工具。")
	case t.agent.contained():
		if s.dir, err = os.MkdirTemp("", "ogb-mcp-"); err != nil {
			return err
		}
		if s.listener, err = net.Listen("unix", filepath.Join(s.dir, socketName)); err != nil {
			return err
		}
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		s.mounts = []string{exe + ":" + containerRunner + ":ro", s.dir + ":" + containerMCPDir}
		s.server = studioServer(containerRunner, nil, "unix:"+containerMCPDir+"/"+socketName)
	case t.remote != nil:
		if s.listener, err = net.Listen("tcp", "127.0.0.1:0"); err != nil {
			return err
		}
		port := remotePortBase + rand.IntN(remotePorts)
		s.sshArgs = []string{"-o", "ExitOnForwardFailure=yes", "-R", fmt.Sprintf("127.0.0.1:%d:%s", port, s.listener.Addr())}
		s.server = studioServer("/usr/bin/env", []string{"bash", "-c", remotePipe, strconv.Itoa(port)}, "")
	default:
		if s.listener, err = net.Listen("tcp", "127.0.0.1:0"); err != nil {
			return err
		}
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		s.server = studioServer(exe, nil, "tcp:"+s.listener.Addr().String())
	}
	t.studio = s
	go func() {
		for {
			conn, err := s.listener.Accept()
			if err != nil {
				return
			}
			go t.serveStudio(conn)
		}
	}()
	return nil
}

func studioServer(command string, args []string, target string) acp.McpServer {
	env := []acp.EnvVariable{}
	if target != "" {
		env = append(env, acp.EnvVariable{Name: studioEnv, Value: target})
	}
	if args == nil {
		args = []string{}
	}
	return acp.McpServer{Stdio: &acp.McpServerStdio{Name: studioName, Command: command, Args: args, Env: env}}
}

func (s *studio) close() error {
	err := s.listener.Close()
	if s.dir != "" {
		err = errors.Join(err, os.RemoveAll(s.dir))
	}
	return err
}

// studioCall reports whether an Agent's tool call goes to the studio tools.
func studioCall(raw []byte) bool {
	var call struct{ Title, Name string }
	if sonic.Unmarshal(raw, &call) != nil {
		return false
	}
	return strings.Contains(strings.ToLower(call.Title+" "+call.Name), studioName)
}

type rpcRequest struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

// methodNotFound is the JSON-RPC error code for a method the server does not have.
const methodNotFound = -32601

// serveStudio answers one MCP connection: newline-delimited JSON-RPC, one request at a time.
func (t *execution) serveStudio(conn net.Conn) {
	defer conn.Close()
	dec := sonic.ConfigDefault.NewDecoder(conn)
	enc := sonic.ConfigDefault.NewEncoder(conn)
	for {
		var req rpcRequest
		if dec.Decode(&req) != nil {
			return
		}
		if req.ID == nil {
			continue
		}
		reply := map[string]any{"jsonrpc": "2.0", "id": req.ID}
		if result, ok := t.studioMethod(t.ctx, req.Method, req.Params); ok {
			reply["result"] = result
		} else {
			reply["error"] = map[string]any{"code": methodNotFound, "message": "unknown method " + req.Method}
		}
		if enc.Encode(reply) != nil {
			return
		}
	}
}

func (t *execution) studioMethod(ctx context.Context, method string, params json.RawMessage) (any, bool) {
	switch method {
	case "initialize":
		var in struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		sonic.Unmarshal(params, &in)
		return map[string]any{"protocolVersion": in.ProtocolVersion, "capabilities": map[string]any{"tools": map[string]any{}}, "serverInfo": map[string]any{"name": studioName, "version": "1"}}, true
	case "ping":
		return map[string]any{}, true
	case "tools/list":
		tools := []map[string]any{}
		for _, tool := range t.studioTools() {
			tools = append(tools, map[string]any{"name": tool.Name, "description": tool.Description, "inputSchema": tool.Schema})
		}
		return map[string]any{"tools": tools}, true
	case "tools/call":
		var in struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := sonic.Unmarshal(params, &in); err != nil {
			return toolError(err), true
		}
		if len(in.Arguments) == 0 || string(in.Arguments) == "null" {
			in.Arguments = json.RawMessage("{}")
		}
		return t.callTool(ctx, in.Name, in.Arguments), true
	}
	return nil, false
}

func (t *execution) callTool(ctx context.Context, name string, args json.RawMessage) any {
	for _, tool := range t.studioTools() {
		if tool.Name != name {
			continue
		}
		if tool.Write {
			if err := t.approve(ctx, tool, args); err != nil {
				return toolError(err)
			}
		}
		content, err := tool.Run(t, ctx, args)
		if err != nil {
			return toolError(err)
		}
		return map[string]any{"content": content}
	}
	return toolError(fmt.Errorf("这一轮没有 %s 这个工具。", name))
}

func toolError(err error) map[string]any {
	return map[string]any{"content": []map[string]any{textContent(err.Error())}, "isError": true}
}

func textContent(text string) map[string]any { return map[string]any{"type": "text", "text": text} }

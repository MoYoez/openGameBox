package harness

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"

	"github.com/bytedance/sonic"
	acp "github.com/coder/acp-go-sdk"
)

const reviewPrompt = `你是权限审核员，只做判断，不要调用任何工具。Agent 正在游戏工程的工作目录 %s 里工作，想执行下面这次工具调用。
在工作目录内读写文件、运行构建或测试命令算安全；删除或改写工作目录外的文件、下载并执行程序、修改系统设置、读取密钥或凭据算可疑。
只回复一个 JSON 对象：{"allow":true 或 false,"reason":"一句话理由"}
工具调用：
%s`

// reviewer is a separate read-only session of the task's Agent that judges permission requests.
type reviewer struct {
	process *exec.Cmd
	input   io.WriteCloser
	conn    *acp.ClientSideConnection
	session acp.SessionId
	mu      sync.Mutex
	text    strings.Builder
}

// review reports whether the reviewer allows the tool call, with its reason.
func (t *execution) review(ctx context.Context, call []byte) (bool, string, error) {
	if t.reviewer == nil {
		if err := t.startReviewer(ctx); err != nil {
			return false, "", err
		}
	}
	v := t.reviewer
	v.mu.Lock()
	v.text.Reset()
	v.mu.Unlock()
	if _, err := v.conn.Prompt(ctx, acp.PromptRequest{SessionId: v.session, Prompt: []acp.ContentBlock{acp.TextBlock(fmt.Sprintf(reviewPrompt, t.visibleDir, call))}}); err != nil {
		return false, "", fmt.Errorf("review session/prompt: %w", err)
	}
	v.mu.Lock()
	text := v.text.String()
	v.mu.Unlock()
	var verdict struct {
		Allow  bool   `json:"allow"`
		Reason string `json:"reason"`
	}
	if err := sonic.UnmarshalString(lastObject(text), &verdict); err != nil {
		return false, "", fmt.Errorf("解析权限审核结果: %w", err)
	}
	return verdict.Allow, verdict.Reason, nil
}

func (t *execution) startReviewer(ctx context.Context) error {
	cmd := t.command(ctx, t.agent.Command)
	cmd.Stderr = os.Stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	v := &reviewer{process: cmd, input: stdin}
	t.reviewer = v
	v.conn = acp.NewClientSideConnection(v, stdin, out)
	if _, err = v.conn.Initialize(ctx, acp.InitializeRequest{ProtocolVersion: acp.ProtocolVersionNumber}); err != nil {
		return fmt.Errorf("review initialize: %w", err)
	}
	fresh, err := v.conn.NewSession(ctx, acp.NewSessionRequest{Cwd: t.visibleDir, McpServers: []acp.McpServer{}})
	if err != nil {
		return fmt.Errorf("review session/new: %w", err)
	}
	v.session = fresh.SessionId
	if _, err = setOptions(ctx, v.conn, v.session, fresh.ConfigOptions, t.chosenOptions()); err != nil {
		return err
	}
	if mode := t.agent.Modes.Plan; mode != "" {
		if _, err = v.conn.SetSessionMode(ctx, acp.SetSessionModeRequest{SessionId: v.session, ModeId: acp.SessionModeId(mode)}); err != nil {
			return fmt.Errorf("review session/set_mode %s: %w", mode, err)
		}
	}
	return nil
}

// close ends the session the way the task's own Agent is ended: closing stdin lets the Agent exit by itself.
// The exit code only reflects how the Agent treats that end of input, so it does not fail the task.
func (v *reviewer) close() error {
	_ = v.input.Close()
	var exit *exec.ExitError
	if err := v.process.Wait(); !errors.As(err, &exit) {
		return err
	}
	return nil
}

func (v *reviewer) SessionUpdate(_ context.Context, n acp.SessionNotification) error {
	if chunk := n.Update.AgentMessageChunk; chunk != nil && chunk.Content.Text != nil {
		v.mu.Lock()
		v.text.WriteString(chunk.Content.Text.Text)
		v.mu.Unlock()
	}
	return nil
}

// The reviewer only reads the request it is given, so it may not use any tool.
func (*reviewer) RequestPermission(_ context.Context, p acp.RequestPermissionRequest) (acp.RequestPermissionResponse, error) {
	for _, o := range p.Options {
		if o.Kind == acp.PermissionOptionKindRejectOnce {
			return acp.RequestPermissionResponse{Outcome: acp.NewRequestPermissionOutcomeSelected(o.OptionId)}, nil
		}
	}
	return acp.RequestPermissionResponse{}, errors.New("Agent 未提供 reject_once 权限选项。")
}
func (*reviewer) CompleteElicitation(context.Context, acp.CompleteElicitationNotification) error {
	return acp.NewMethodNotFound(acp.ClientMethodElicitationComplete)
}
func (*reviewer) CreateElicitation(context.Context, acp.CreateElicitationRequest) (acp.CreateElicitationResponse, error) {
	return acp.CreateElicitationResponse{}, acp.NewMethodNotFound(acp.ClientMethodElicitationCreate)
}
func (*reviewer) ReadTextFile(context.Context, acp.ReadTextFileRequest) (acp.ReadTextFileResponse, error) {
	return acp.ReadTextFileResponse{}, acp.NewMethodNotFound(acp.ClientMethodFsReadTextFile)
}
func (*reviewer) WriteTextFile(context.Context, acp.WriteTextFileRequest) (acp.WriteTextFileResponse, error) {
	return acp.WriteTextFileResponse{}, acp.NewMethodNotFound(acp.ClientMethodFsWriteTextFile)
}
func (*reviewer) CreateTerminal(context.Context, acp.CreateTerminalRequest) (acp.CreateTerminalResponse, error) {
	return acp.CreateTerminalResponse{}, acp.NewMethodNotFound(acp.ClientMethodTerminalCreate)
}
func (*reviewer) KillTerminal(context.Context, acp.KillTerminalRequest) (acp.KillTerminalResponse, error) {
	return acp.KillTerminalResponse{}, acp.NewMethodNotFound(acp.ClientMethodTerminalKill)
}
func (*reviewer) TerminalOutput(context.Context, acp.TerminalOutputRequest) (acp.TerminalOutputResponse, error) {
	return acp.TerminalOutputResponse{}, acp.NewMethodNotFound(acp.ClientMethodTerminalOutput)
}
func (*reviewer) ReleaseTerminal(context.Context, acp.ReleaseTerminalRequest) (acp.ReleaseTerminalResponse, error) {
	return acp.ReleaseTerminalResponse{}, acp.NewMethodNotFound(acp.ClientMethodTerminalRelease)
}
func (*reviewer) WaitForTerminalExit(context.Context, acp.WaitForTerminalExitRequest) (acp.WaitForTerminalExitResponse, error) {
	return acp.WaitForTerminalExitResponse{}, acp.NewMethodNotFound(acp.ClientMethodTerminalWaitForExit)
}

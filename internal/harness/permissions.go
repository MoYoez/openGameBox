package harness

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"slices"
	"strings"

	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/bytedance/sonic"
	acp "github.com/coder/acp-go-sdk"
)

func (t *execution) RequestPermission(ctx context.Context, p acp.RequestPermissionRequest) (res acp.RequestPermissionResponse, err error) {
	raw, err := sonic.Marshal(p.ToolCall)
	if err != nil {
		return res, err
	}
	// The Harness decides on studio tools itself when they are called, so the Agent's own ask passes.
	if studioCall(raw) {
		return choose(p.Options, acp.PermissionOptionKindAllowOnce)
	}
	return t.permit(ctx, raw, p.Options)
}

// permit decides on a tool call by the turn's permission mode.
func (t *execution) permit(ctx context.Context, raw []byte, options []acp.PermissionOption) (res acp.RequestPermissionResponse, err error) {
	t.permissionMu.Lock()
	defer t.permissionMu.Unlock()
	choice := acp.PermissionOptionKindRejectOnce
	if !t.readOnly() {
		switch t.task.PermissionMode {
		case "allow":
			choice = acp.PermissionOptionKindAllowOnce
		case "rules":
			allowed, e := t.allowed(raw)
			if e != nil {
				return res, e
			}
			if allowed {
				choice = acp.PermissionOptionKindAllowOnce
			}
		case "review":
			allowed, reason, e := t.review(ctx, raw)
			if e != nil {
				return res, e
			}
			if !allowed {
				return t.askAuthor(ctx, options, raw, reason)
			}
			choice = acp.PermissionOptionKindAllowOnce
		case "ask":
			return t.askAuthor(ctx, options, raw, "")
		default:
			return res, fmt.Errorf("unknown permission mode %q", t.task.PermissionMode)
		}
	}
	return choose(options, choice)
}

func choose(options []acp.PermissionOption, choice acp.PermissionOptionKind) (res acp.RequestPermissionResponse, err error) {
	for _, o := range options {
		if o.Kind == choice {
			res.Outcome = acp.NewRequestPermissionOutcomeSelected(o.OptionId)
			return res, nil
		}
	}
	return res, fmt.Errorf("Agent 未提供 %s 权限选项。", choice)
}

// askAuthor passes the request to the project page and waits for the author's choice.
func (t *execution) askAuthor(ctx context.Context, options []acp.PermissionOption, raw []byte, reason string) (res acp.RequestPermissionResponse, err error) {
	id := rand.Text()
	offered := make([]wire.Option, len(options))
	for i, o := range options {
		offered[i] = wire.Option{OptionID: string(o.OptionId), Name: o.Name, Kind: string(o.Kind)}
	}
	a, err := t.await(ctx, "permission.request", id, wire.Report{TaskID: t.task.ID, Permission: wire.Permission{Reason: reason, RequestID: id, ToolCall: raw, Options: offered}})
	if errors.Is(err, errStopped) {
		res.Outcome = acp.NewRequestPermissionOutcomeCancelled()
		return res, nil
	}
	if err != nil {
		return res, err
	}
	for _, o := range options {
		if string(o.OptionId) == a.OptionID {
			res.Outcome = acp.NewRequestPermissionOutcomeSelected(o.OptionId)
			return res, nil
		}
	}
	return res, fmt.Errorf("invalid option %q", a.OptionID)
}

// await sends the author a request and waits for the answer to it.
func (t *execution) await(ctx context.Context, frame, id string, request wire.Report) (a wire.Answer, err error) {
	answer := make(chan wire.Answer, 1)
	r := t.r
	r.mu.Lock()
	r.wait[id] = answer
	r.mu.Unlock()
	defer func() { r.mu.Lock(); delete(r.wait, id); r.mu.Unlock() }()
	if err = wire.Send(r.ws, frame, request); err != nil {
		return a, err
	}
	select {
	case a = <-answer:
		if a.TaskID != t.task.ID {
			return a, fmt.Errorf("answer has wrong task %d", a.TaskID)
		}
		return a, nil
	case <-t.stopped:
		return a, errStopped
	case <-ctx.Done():
		return a, ctx.Err()
	case <-r.wsDone:
		return a, context.Canceled
	}
}
func (t *execution) allowed(raw []byte) (bool, error) {
	var call struct {
		Kind      string
		Locations []struct{ Path string }
		RawInput  struct{ Command json.RawMessage }
	}
	if e := sonic.Unmarshal(raw, &call); e != nil {
		return false, e
	}
	for _, r := range t.agent.Rules {
		if call.Kind != r.Kind {
			continue
		}
		if len(r.Commands) > 0 && len(call.RawInput.Command) > 0 {
			var cmd string
			if call.RawInput.Command[0] == '[' {
				var args []string
				if e := sonic.Unmarshal(call.RawInput.Command, &args); e != nil {
					return false, e
				}
				cmd = strings.Join(args, " ")
			} else if e := sonic.Unmarshal(call.RawInput.Command, &cmd); e != nil {
				return false, e
			}
			if slices.ContainsFunc(r.Commands, func(prefix string) bool { return cmd == prefix || strings.HasPrefix(cmd, prefix+" ") }) {
				return true, nil
			}
		}
		if len(call.Locations) == 0 || len(r.Paths) == 0 {
			continue
		}
		root := strings.ReplaceAll(t.visibleDir, "\\", "/")
		matches := true
		for _, loc := range call.Locations {
			p := strings.ReplaceAll(loc.Path, "\\", "/")
			if !strings.HasPrefix(p, "/") && !(len(p) > 1 && p[1] == ':') {
				p = path.Join(root, p)
			}
			p = path.Clean(p)
			found := false
			for _, pattern := range r.Paths {
				glob := strings.ReplaceAll(pattern, "{workspace}", root)
				if matchPath(strings.Split(glob, "/"), strings.Split(p, "/")) {
					found = true
					break
				}
			}
			if !found {
				matches = false
				break
			}
		}
		if matches {
			return true, nil
		}
	}
	return false, nil
}
func matchPath(glob, file []string) bool {
	if len(glob) == 0 {
		return len(file) == 0
	}
	if glob[0] == "**" {
		return matchPath(glob[1:], file) || (len(file) > 0 && matchPath(glob, file[1:]))
	}
	if len(file) == 0 {
		return false
	}
	ok, _ := path.Match(glob[0], file[0])
	return ok && matchPath(glob[1:], file[1:])
}

package harness

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"path"
	"slices"
	"strings"

	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/bytedance/sonic"
	acp "github.com/coder/acp-go-sdk"
)

func (t *execution) RequestPermission(ctx context.Context, p acp.RequestPermissionRequest) (res acp.RequestPermissionResponse, err error) {
	t.permissionMu.Lock()
	defer t.permissionMu.Unlock()
	raw, err := sonic.Marshal(p.ToolCall)
	if err != nil {
		return res, err
	}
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
				return t.askAuthor(ctx, p, raw, reason)
			}
			choice = acp.PermissionOptionKindAllowOnce
		case "ask":
			return t.askAuthor(ctx, p, raw, "")
		default:
			return res, fmt.Errorf("unknown permission mode %q", t.task.PermissionMode)
		}
	}
	for _, o := range p.Options {
		if o.Kind == choice {
			res.Outcome = acp.NewRequestPermissionOutcomeSelected(o.OptionId)
			return res, nil
		}
	}
	return res, fmt.Errorf("Agent 未提供 %s 权限选项。", choice)
}

// askAuthor passes the request to the project page and waits for the author's choice.
func (t *execution) askAuthor(ctx context.Context, p acp.RequestPermissionRequest, raw []byte, reason string) (res acp.RequestPermissionResponse, err error) {
	id := rand.Text()
	answer := make(chan wire.Answer, 1)
	r := t.r
	r.mu.Lock()
	r.wait[id] = answer
	r.mu.Unlock()
	defer func() { r.mu.Lock(); delete(r.wait, id); r.mu.Unlock() }()
	options := make([]wire.Option, len(p.Options))
	for i, o := range p.Options {
		options[i] = wire.Option{OptionID: string(o.OptionId), Name: o.Name, Kind: string(o.Kind)}
	}
	err = wire.Send(r.ws, "permission.request", wire.Report{TaskID: t.task.ID, Permission: wire.Permission{Reason: reason, RequestID: id, ToolCall: raw, Options: options}})
	if err != nil {
		return res, err
	}
	select {
	case a := <-answer:
		if a.TaskID != t.task.ID {
			return res, fmt.Errorf("permission answer has wrong task %d", a.TaskID)
		}
		for _, o := range p.Options {
			if string(o.OptionId) == a.OptionID {
				res.Outcome = acp.NewRequestPermissionOutcomeSelected(o.OptionId)
				return res, nil
			}
		}
		return res, fmt.Errorf("invalid option %q", a.OptionID)
	case <-t.stopped:
		res.Outcome = acp.NewRequestPermissionOutcomeCancelled()
		return res, nil
	case <-ctx.Done():
		return res, ctx.Err()
	case <-t.r.wsDone:
		return res, context.Canceled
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

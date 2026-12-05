package harness

import (
	"errors"
	"fmt"
	"strings"

	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/bytedance/sonic"
)

const jsonFence = "```json"
const fence = "```"

// The Agent's JSON plan becomes the plan the author reviews. The reply is read as a whole,
// then as its last json code block, then as its last top-level object. Every step starts pending.
func parsePlan(text string) (*wire.Plan, error) {
	var plan wire.Plan
	err := errors.New("回复里没有 JSON 对象")
	for _, candidate := range []string{strings.TrimSpace(text), lastFenced(text), lastObject(text)} {
		if candidate == "" {
			continue
		}
		if err = sonic.UnmarshalString(candidate, &plan); err == nil {
			break
		}
	}
	if err != nil {
		return nil, fmt.Errorf("解析制作方案: %w", err)
	}
	if strings.TrimSpace(plan.Summary) == "" || len(plan.Entries) == 0 {
		return nil, errors.New("制作方案需要 summary 和至少一个步骤。")
	}
	for i := range plan.Entries {
		entry := &plan.Entries[i]
		entry.Content = strings.TrimSpace(entry.Content)
		if entry.Content == "" {
			return nil, errors.New("制作步骤不能为空。")
		}
		if entry.Priority != "high" && entry.Priority != "medium" && entry.Priority != "low" {
			return nil, fmt.Errorf("制作步骤的优先级 %q 无效。", entry.Priority)
		}
		entry.Status = "pending"
	}
	return &wire.Plan{Summary: plan.Summary, Entries: plan.Entries, Risks: plan.Risks, Acceptance: plan.Acceptance}, nil
}

func lastFenced(text string) string {
	at := strings.LastIndex(text, jsonFence)
	if at < 0 {
		return ""
	}
	body, _, closed := strings.Cut(text[at+len(jsonFence):], fence)
	if !closed {
		return ""
	}
	return strings.TrimSpace(body)
}

// Quotes only count inside an object, so prose around the JSON does not affect the scan.
func lastObject(text string) string {
	last, start, depth := "", 0, 0
	inString, escaped := false, false
	for i := 0; i < len(text); i++ {
		c := text[i]
		if inString {
			switch {
			case escaped:
				escaped = false
			case c == '\\':
				escaped = true
			case c == '"':
				inString = false
			}
			continue
		}
		switch c {
		case '"':
			inString = depth > 0
		case '{':
			if depth == 0 {
				start = i
			}
			depth++
		case '}':
			if depth > 0 {
				depth--
				if depth == 0 {
					last = text[start : i+1]
				}
			}
		}
	}
	return last
}

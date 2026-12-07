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

// unmarshalReply reads a JSON reply as a whole, then as its last json code block, then as its last top-level object.
func unmarshalReply(text string, v any) error {
	err := errors.New("回复里没有 JSON 对象")
	for _, candidate := range []string{strings.TrimSpace(text), lastFenced(text), lastObject(text)} {
		if candidate == "" {
			continue
		}
		if err = sonic.UnmarshalString(candidate, v); err == nil {
			return nil
		}
	}
	return err
}

// The Agent's JSON plan becomes the plan the author reviews. Every step starts pending.
func parsePlan(text string) (*wire.Plan, error) {
	var plan wire.Plan
	if err := unmarshalReply(text, &plan); err != nil {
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

// workReport is what the Agent reports with the report_work tool before a turn that changed the project ends.
type workReport struct {
	Branch string `json:"branch"`
	Steps  []struct {
		Content string `json:"content"`
		Status  string `json:"status"`
	} `json:"steps"`
}

// checkWork checks a report against the confirmed plan's steps; the Agent reads the reason and reports again.
func checkWork(r workReport, entries []wire.PlanEntry) error {
	if len(r.Branch) > wire.FeatureNameLimit || !wire.FeatureName.MatchString(r.Branch) {
		return fmt.Errorf("分支名 %q 不合规：要 2 到 5 个小写英文单词，用连字符连接，不超过 %d 个字符。", r.Branch, wire.FeatureNameLimit)
	}
	if len(r.Steps) != len(entries) {
		return fmt.Errorf("汇报了 %d 个步骤，方案有 %d 个，要一一对应。", len(r.Steps), len(entries))
	}
	for i, step := range r.Steps {
		if strings.TrimSpace(step.Content) != entries[i].Content {
			return fmt.Errorf("第 %d 步与方案不一致，应为「%s」。", i+1, entries[i].Content)
		}
		if step.Status != "completed" {
			return fmt.Errorf("第 %d 步「%s」还没有完成（%s），做完后再汇报。", i+1, entries[i].Content, step.Status)
		}
	}
	return nil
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

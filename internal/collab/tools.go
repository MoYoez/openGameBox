package collab

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/bytedance/sonic"
	"gorm.io/gorm"
)

// toolOutputLimit bounds the tool result kept for display, since tasks are saved and published on every update.
const toolOutputLimit = 4000

func clip(text string) string {
	runes := []rune(text)
	if len(runes) <= toolOutputLimit {
		return text
	}
	return string(runes[:toolOutputLimit]) + "\n…"
}

func (s *Service) recordTool(db *gorm.DB, t *Task, updateType string, data []byte) error {
	var update struct {
		ID        string          `json:"toolCallId"`
		Title     *string         `json:"title"`
		Kind      *string         `json:"kind"`
		Status    *string         `json:"status"`
		Locations *[]Location     `json:"locations"`
		RawInput  json.RawMessage `json:"rawInput"`
		Content   *[]struct {
			Type    string                      `json:"type"`
			Content struct{ Type, Text string } `json:"content"`
		} `json:"content"`
	}
	if err := sonic.Unmarshal(data, &update); err != nil {
		return err
	}
	if update.ID == "" {
		return errors.New("tool call has no id")
	}
	index := slices.IndexFunc(t.ToolCalls, func(tool ToolCallRecord) bool { return tool.ID == update.ID })
	if index < 0 {
		if updateType != "tool_call" {
			return errors.New("update for unknown tool call")
		}
		index = len(t.ToolCalls)
		t.ToolCalls = append(t.ToolCalls, ToolCallRecord{ID: update.ID, Status: "pending"})
	}
	tool := &t.ToolCalls[index]
	if update.Title != nil {
		tool.Title = *update.Title
	}
	if update.Kind != nil {
		tool.Kind = *update.Kind
	}
	if update.Status != nil {
		tool.Status = *update.Status
	}
	if update.Locations != nil {
		tool.Locations = *update.Locations
	}
	if len(update.RawInput) > 0 {
		// ACP rawInput belongs to the tool. Only an object with command contributes a display command.
		var input any
		if err := sonic.Unmarshal(update.RawInput, &input); err != nil {
			return err
		}
		if obj, ok := input.(map[string]any); ok {
			switch cmd := obj["command"].(type) {
			case string:
				tool.Command = cmd
			case []any:
				args := make([]string, len(cmd))
				for i, arg := range cmd {
					v, ok := arg.(string)
					if !ok {
						return errors.New("invalid tool command argument")
					}
					args[i] = v
				}
				tool.Command = strings.Join(args, " ")
			}
		}
		if tool.Command == "" {
			tool.Input = string(update.RawInput)
		}
	}
	if update.Content != nil {
		var texts []string
		for _, block := range *update.Content {
			if block.Type == "content" && block.Content.Type == "text" {
				texts = append(texts, block.Content.Text)
			}
		}
		tool.Output = clip(strings.Join(texts, "\n"))
	}
	if err := db.Save(t).Error; err != nil {
		return err
	}
	s.publish(t.ProjectID, "task.updated", t)
	return nil
}

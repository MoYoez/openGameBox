package collab

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/wire"
	"gorm.io/gorm"
)

var differentTargetVersion = api.Problem{Status: 400, Message: "修改目标必须属于同一个版本。"}
var targetCommentRequired = api.Problem{Status: 400, Message: "请写下要怎么改。"}

type targetInput struct {
	Target     *wire.Target `json:"target"`
	Comment    string       `json:"comment"`
	Screenshot []byte       `json:"screenshot"`
}

func (s *Service) validateTargets(ctx context.Context, project uint64, in *request) (string, error) {
	if in.Target != nil {
		if in.Targets != nil {
			return "", badTarget
		}
		in.Targets = []targetInput{{Target: in.Target, Screenshot: in.Screenshot}}
	} else if len(in.Targets) == 0 || len(in.Screenshot) > 0 {
		return "", badTarget
	}
	hasText := strings.TrimSpace(in.Text) != ""
	var base string
	for i := range in.Targets {
		note := &in.Targets[i]
		if in.Target == nil && note.Target != nil && note.Target.Kind == "screen" {
			return "", badTarget
		}
		note.Comment = strings.TrimSpace(note.Comment)
		hasText = hasText || note.Comment != ""
		sha, err := s.validateTarget(ctx, project, *note)
		if err != nil {
			return "", err
		}
		if i == 0 {
			base = sha
		} else if base != sha {
			return "", differentTargetVersion
		}
	}
	if !hasText {
		return "", targetCommentRequired
	}
	return base, nil
}

// A historical screen selection was a point in percent coordinates. Its zero-area
// region preserves that point for clients which now render element, region and file.
func displayTarget(t *wire.Target) (*wire.Target, error) {
	if t == nil {
		return nil, badTarget
	}
	if t.Kind != "screen" {
		return t, nil
	}
	if t.X == nil || t.Y == nil {
		return nil, badTarget
	}
	elements := []wire.ElementInfo{}
	return &wire.Target{Kind: "region", VersionID: t.VersionID, Region: &wire.Box{X: float64(*t.X), Y: float64(*t.Y)}, Elements: &elements}, nil
}
func (s *Service) saveTargets(tx *gorm.DB, m *Message, task Task, in request, files *[]string) error {
	for i, entry := range in.Targets {
		target, err := displayTarget(entry.Target)
		if err != nil {
			return err
		}
		note := wire.TargetNote{Target: target, Comment: entry.Comment}
		if len(entry.Screenshot) > 0 {
			suffix := fmt.Sprintf("screenshots/%d", i+1)
			name := s.repos.TargetScreenshot(task.ID, i+1)
			if in.Target != nil {
				suffix = "screenshot"
				name = s.repos.Screenshot(task.ID)
			}
			note.ScreenshotURL = fmt.Sprintf("/v1/projects/%d/tasks/%d/%s", task.ProjectID, task.ID, suffix)
			*files = append(*files, name)
			if err := os.WriteFile(name, entry.Screenshot, 0644); err != nil {
				return err
			}
		}
		m.Targets = append(m.Targets, note)
	}
	return tx.Save(m).Error
}
func (s *Service) migrateTargets() error {
	var messages []Message
	err := s.db.Where("target IS NOT NULL AND target <> ? AND (targets = ? OR targets LIKE ?)", "null", "[]", `%"kind":"screen"%`).Find(&messages).Error
	if err != nil {
		return err
	}
	for i := range messages {
		m := &messages[i]
		var task Task
		err = s.db.Joins("JOIN messages AS reply ON reply.id = tasks.message_id").Take(&task, "tasks.kind = ? AND reply.reply_to_id = ?", "target", m.ID).Error
		if err != nil {
			return err
		}
		target, err := displayTarget(m.Target)
		if err != nil {
			return err
		}
		note := wire.TargetNote{Target: target}
		if _, err = os.Stat(s.repos.Screenshot(task.ID)); err == nil {
			note.ScreenshotURL = fmt.Sprintf("/v1/projects/%d/tasks/%d/screenshot", m.ProjectID, task.ID)
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		m.Targets = []wire.TargetNote{note}
		if err = s.db.Save(m).Error; err != nil {
			return err
		}
	}
	return nil
}

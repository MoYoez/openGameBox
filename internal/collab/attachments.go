package collab

import (
	"context"
	"errors"
	"fmt"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/assets"
	"github.com/MoYoez/openGameBox/internal/attach"
	"github.com/MoYoez/openGameBox/internal/projects"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type attachmentInput = attach.Input

var unsupportedImport = api.Problem{Status: 400, Message: "所选的 Agent 不支持此来源。"}
var missingAttachment = api.Problem{Status: 404, Message: "未找到该附件。"}

// Project attachments are stored as project-{id}-{n}, message attachments as {messageId}-{n}.
const projectFilePrefix = "project-"

func removeFiles(files []string) { attach.Remove(files) }

func (s *Service) storeAttachment(ctx context.Context, m *Message, agent wire.Agent, input attachmentInput, seq int, files *[]string) (wire.Attachment, error) {
	switch input.Kind {
	case "image", "upload":
		return attach.File(s.repos.Dir, fmt.Sprintf("%d-%d", m.ID, seq), fmt.Sprintf("%s/projects/%d/attachments", api.Prefix, m.ProjectID), input, files)
	case "skill":
		if input.ID == "" || input.Name == "" {
			return wire.Attachment{}, attach.Invalid
		}
		return wire.Attachment{Kind: "skill", ID: input.ID, Name: input.Name}, nil
	case "file":
		sha, err := s.repos.CommitID(ctx, m.ProjectID, input.VersionID)
		if err != nil {
			return wire.Attachment{}, err
		}
		ok, err := s.repos.ExistsFile(ctx, m.ProjectID, sha, input.Path)
		if err != nil {
			return wire.Attachment{}, err
		}
		if !ok {
			return wire.Attachment{}, targetFileMissing
		}
		return wire.Attachment{Kind: "file", VersionID: sha, Path: input.Path}, nil
	case "asset":
		p, err := s.project(s.db.WithContext(ctx), m.ProjectID)
		if err != nil {
			return wire.Attachment{}, err
		}
		id, err := strconv.ParseUint(input.ID, 10, 64)
		if err != nil {
			return wire.Attachment{}, attach.Invalid
		}
		return assets.Attachment(s.db.WithContext(ctx), p, m.Author.AuthorID, id)
	case "link":
		if !slices.Contains(agent.Imports, input.Source) {
			return wire.Attachment{}, unsupportedImport
		}
		return attach.Link(input)
	}
	return wire.Attachment{}, attach.Invalid
}

// attachment serves a stored image or upload. Under /v1/projects/{id} it must belong to that project.
func (s *Service) attachment(c *gin.Context) {
	name := c.Param("file")
	if filepath.Base(name) != name {
		api.Abort(c, missingAttachment)
		return
	}
	items, project, err := s.attachmentOwner(c, name)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		err = missingAttachment
	}
	if err != nil {
		api.Abort(c, err)
		return
	}
	if current, ok := c.Get("projectID"); ok && current != project {
		api.Abort(c, missingAttachment)
		return
	}
	for _, a := range items {
		if (a.Kind == "image" || a.Kind == "upload") && path.Base(a.URL) == name {
			c.FileAttachment(filepath.Join(attach.Dir(s.repos.Dir), name), a.Name)
			return
		}
	}
	api.Abort(c, missingAttachment)
}
func (s *Service) attachmentOwner(c *gin.Context, name string) ([]wire.Attachment, uint64, error) {
	db := s.db.WithContext(c.Request.Context())
	rest, fromProject := strings.CutPrefix(name, projectFilePrefix)
	prefix, _, ok := strings.Cut(rest, "-")
	id, err := strconv.ParseUint(prefix, 10, 64)
	if !ok || err != nil {
		return nil, 0, missingAttachment
	}
	if fromProject {
		var p projects.Project
		err = db.Take(&p, "id = ?", id).Error
		return p.Attachments, p.ID, err
	}
	var m Message
	err = db.Take(&m, "id = ?", id).Error
	return m.Attachments, m.ProjectID, err
}
func agentAttachments(items []wire.Attachment) []wire.Attachment {
	out := slices.Clone(items)
	for i := range out {
		if out[i].Kind == "image" || out[i].Kind == "upload" {
			out[i].URL = "/harness/v1/attachments/" + path.Base(out[i].URL)
		}
	}
	return out
}

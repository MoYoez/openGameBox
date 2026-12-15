package collab

import (
	"net/http"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/MoYoez/openGameBox/internal/projects"
	"github.com/MoYoez/openGameBox/internal/repo"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

var notBuilt = api.Problem{Status: http.StatusConflict, Message: "这一版还没有试玩构建，构建完成后才能下载成品。"}
var commitMessageRequired = api.Problem{Status: http.StatusBadRequest, Message: "请写下这次修改的说明。"}
var noChanges = api.Problem{Status: http.StatusBadRequest, Message: "没有要提交的文件操作。"}

func latestConversation(tx *gorm.DB, project uint64) (projects.Conversation, error) {
	var conv projects.Conversation
	err := tx.Where("project_id = ?", project).Order("updated_at DESC,id DESC").Take(&conv).Error
	return conv, err
}

func (s *Service) compare(c *gin.Context) {
	files, err := s.repos.Compare(c.Request.Context(), projectID(c), c.Query("base"), c.Query("head"))
	if err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, gin.H{"files": files})
}

// The author's edit becomes a commit on the branch chosen by the task branch rules.
func (s *Service) saveFile(c *gin.Context) {
	var in struct {
		Content string `json:"content"`
		Message string `json:"message"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	message := strings.TrimSpace(in.Message)
	if message == "" {
		api.Abort(c, commitMessageRequired)
		return
	}
	defer s.edits.lock(projectID(c))()
	ctx := c.Request.Context()
	id := projectID(c)
	parent, err := s.repos.CommitID(ctx, id, c.Param("version"))
	if err != nil {
		api.Abort(c, err)
		return
	}
	author := auth.Current(c)
	sha, err := s.repos.CommitFile(ctx, id, parent, strings.TrimPrefix(c.Param("path"), "/"), in.Content, message, author.Name, author.ID)
	if err != nil {
		api.Abort(c, err)
		return
	}
	s.recordEdit(c, id, parent, sha)
}

// changeFiles commits what the author did in the file tree, new files, uploads, folders, deletions and
// executable bits, as one commit on top of the version, like an edit of one file.
func (s *Service) changeFiles(c *gin.Context) {
	var in struct {
		Message string            `json:"message"`
		Changes []repo.FileChange `json:"changes"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	message := strings.TrimSpace(in.Message)
	if message == "" {
		api.Abort(c, commitMessageRequired)
		return
	}
	if len(in.Changes) == 0 {
		api.Abort(c, noChanges)
		return
	}
	defer s.edits.lock(projectID(c))()
	ctx := c.Request.Context()
	id := projectID(c)
	parent, err := s.repos.CommitID(ctx, id, c.Param("version"))
	if err != nil {
		api.Abort(c, err)
		return
	}
	author := auth.Current(c)
	sha, err := s.repos.CommitChanges(ctx, id, parent, in.Changes, message, author.Name, author.ID)
	if err != nil {
		api.Abort(c, err)
		return
	}
	s.recordEdit(c, id, parent, sha)
}

// recordEdit puts the author's commit on the branch the task rules choose and tells the conversation.
func (s *Service) recordEdit(c *gin.Context, id uint64, parent, sha string) {
	ctx := c.Request.Context()
	t := Task{ProjectID: id, BaseVersionID: parent}
	var event Message
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.branch(ctx, tx, &t, fileEditName); err != nil {
			return err
		}
		conv, err := latestConversation(tx, id)
		if err != nil {
			return err
		}
		event = systemMessage(id, conv.ID, SystemEvent{Kind: "commit", Branch: t.Branch, VersionID: sha})
		if err = tx.Create(&event).Error; err != nil {
			return err
		}
		if err = touchConversation(tx, conv.ID, ""); err != nil {
			return err
		}
		return s.repos.MoveBranch(ctx, id, t.Branch, sha, t.ExpectedTip)
	})
	if err != nil {
		api.Abort(c, err)
		return
	}
	s.publish(id, "message.created", event)
	s.conversationUpdated(ctx, id, event.ConversationID)
	s.publish(id, "versions.changed", gin.H{})
	api.Success(c, http.StatusOK, gin.H{"versionId": sha, "branch": t.Branch})
}

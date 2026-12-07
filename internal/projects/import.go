package projects

import (
	"archive/zip"
	"errors"
	"net/http"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// exportSuffix is the short commit an exported zip's name ends with.
var exportSuffix = regexp.MustCompile(`-[0-9a-f]{7}$`)

var importMissing = api.Problem{Status: http.StatusBadRequest, Message: "请选择要导入的工程 zip。"}

// importProject makes a game from a project's files, a zip exported from this or another studio, so its
// author goes on making it here. The game is named as the form says, as the zip is named, or as its opengamebox.yaml says.
func (h handler) importProject(c *gin.Context) {
	author, signedIn := auth.SignedIn(c)
	if !signedIn {
		api.Abort(c, signInRequired)
		return
	}
	header, err := c.FormFile("file")
	if err != nil {
		api.Abort(c, importMissing)
		return
	}
	file, err := header.Open()
	if err != nil {
		api.Abort(c, err)
		return
	}
	defer file.Close()
	archive, err := zip.NewReader(file, header.Size)
	if errors.Is(err, zip.ErrFormat) {
		api.Abort(c, importMissing)
		return
	} else if err != nil {
		api.Abort(c, err)
		return
	}
	name := strings.TrimSpace(c.PostForm("name"))
	// An exported zip is named after its game and version, as 雾岭信使-63142c7.zip.
	fileName := exportSuffix.ReplaceAllString(strings.TrimSuffix(filepath.Base(header.Filename), filepath.Ext(header.Filename)), "")
	project := Project{Name: cmpName(name, fileName), Attachments: []wire.Attachment{}}
	ctx := c.Request.Context()
	var created bool
	var sha string
	err = h.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if e := tx.Create(&project).Error; e != nil {
			return e
		}
		if e := addOwner(tx, project.ID, author.ID); e != nil {
			return e
		}
		if e := tx.Create(&Conversation{ProjectID: project.ID}).Error; e != nil {
			return e
		}
		cfg, e := h.repos.Import(ctx, project.ID, archive)
		if e != nil {
			return e
		}
		created = true
		project.Name = cmpName(name, fileName, cfg.Name)
		project.Description = cfg.Description
		if e = tx.Save(&project).Error; e != nil {
			return e
		}
		sha, e = h.repos.Main(ctx, project.ID)
		return e
	})
	if err != nil {
		if created {
			err = errors.Join(err, h.repos.Remove(project.ID))
		}
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusCreated, Detail{project, sha})
}

// cmpName is the first name that is not empty.
func cmpName(names ...string) string {
	for _, name := range names {
		if strings.TrimSpace(name) != "" {
			return strings.TrimSpace(name)
		}
	}
	return ""
}

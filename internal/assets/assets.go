// Package assets is the library of images and sounds authors keep for their games. An asset belongs to
// one author (personal), one project or one org; a project sees its own, its org's and the author's.
package assets

import (
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/MoYoez/openGameBox/internal/projects"
	"github.com/MoYoez/openGameBox/internal/repo"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// Asset scopes.
const (
	ScopePersonal = "personal"
	ScopeProject  = "project"
	ScopeOrg      = "org"
)

// maxSize is the largest file the library takes, in bytes.
const maxSize = 50 << 20

type Asset struct {
	ID uint64 `json:"id" gorm:"primaryKey"`
	// Kind is image or audio, from the file's media type.
	Kind      string    `json:"kind" gorm:"not null"`
	Name      string    `json:"name" gorm:"not null"`
	Mime      string    `json:"mime" gorm:"not null"`
	Size      int64     `json:"size" gorm:"not null"`
	ScopeKind string    `json:"scope" gorm:"not null;index:idx_asset_scope"`
	ScopeID   uint64    `json:"scopeId" gorm:"not null;index:idx_asset_scope"`
	CreatedBy uint64    `json:"createdBy" gorm:"not null"`
	CreatedAt time.Time `json:"createdAt"`
}

var badAsset = api.Problem{Status: http.StatusBadRequest, Message: "素材只能是图片或音频，不超过 50 MB；组织素材要求项目属于某个组织。"}
var missingAsset = api.Problem{Status: http.StatusNotFound, Message: "未找到这个素材。"}
var notYours = api.Problem{Status: http.StatusForbidden, Message: "只有上传者或项目管理员可以删除这个素材。"}

type handler struct {
	db    *gorm.DB
	repos *repo.Store
	dir   string
}

// Register adds the library's routes: per project under project, and the public file download that
// Harnesses and Agents use under v1.
func Register(v1, project *gin.RouterGroup, db *gorm.DB, repos *repo.Store) error {
	h := handler{db: db, repos: repos, dir: filepath.Join(repos.Dir, "assets")}
	if err := os.MkdirAll(h.dir, 0o755); err != nil {
		return err
	}
	project.GET("/assets", h.list)
	project.POST("/assets", h.upload)
	project.POST("/assets/from-version", h.fromVersion)
	project.DELETE("/assets/:assetId", h.remove)
	v1.GET("/assets/:assetId/file", h.file)
	return nil
}

// Usable lists the assets a project's task may use: the project's, its org's and the author's own.
func Usable(db *gorm.DB, project projects.Project, author uint64) ([]Asset, error) {
	q := db.Where("(scope_kind = ? AND scope_id = ?) OR (scope_kind = ? AND scope_id = ?)", ScopeProject, project.ID, ScopePersonal, author)
	if project.OrgID != nil {
		q = q.Or("scope_kind = ? AND scope_id = ?", ScopeOrg, *project.OrgID)
	}
	var list []Asset
	return list, q.Order("id").Find(&list).Error
}

// Attachment is the asset id as an author attaches it to a request, if the project may use it.
func Attachment(db *gorm.DB, project projects.Project, author, id uint64) (wire.Attachment, error) {
	list, err := Usable(db, project, author)
	if err != nil {
		return wire.Attachment{}, err
	}
	for _, a := range list {
		if a.ID == id {
			return wire.Attachment{Kind: "asset", ID: fmt.Sprint(a.ID), Name: a.Name, URL: fileURL(a.ID)}, nil
		}
	}
	return wire.Attachment{}, missingAsset
}

// Refs is the list of assets as a task carries it, each with the URL its file downloads from.
func Refs(list []Asset) []wire.AssetRef {
	refs := make([]wire.AssetRef, len(list))
	for i, a := range list {
		refs[i] = wire.AssetRef{Name: a.Name, Kind: a.Kind, URL: fileURL(a.ID)}
	}
	return refs
}

func fileURL(id uint64) string { return fmt.Sprintf("%s/assets/%d/file", api.Prefix, id) }

func (h handler) project(c *gin.Context) (projects.Project, error) {
	var p projects.Project
	return p, h.db.WithContext(c.Request.Context()).Take(&p, c.GetUint64("projectID")).Error
}

func (h handler) list(c *gin.Context) {
	p, err := h.project(c)
	if err == nil {
		var list []Asset
		if list, err = Usable(h.db.WithContext(c.Request.Context()), p, auth.Current(c).ID); err == nil {
			api.Success(c, http.StatusOK, list)
			return
		}
	}
	api.Abort(c, err)
}

// scopeID is the owner of a new asset in scope for the project and author, or 0 when the scope does not apply.
func scopeID(scope string, p projects.Project, author uint64) uint64 {
	switch scope {
	case ScopePersonal:
		return author
	case ScopeProject:
		return p.ID
	case ScopeOrg:
		if p.OrgID != nil {
			return *p.OrgID
		}
	}
	return 0
}

// kind is image or audio by media type; anything else is not an asset.
func kind(mt string) string {
	for _, k := range []string{"image", "audio"} {
		if strings.HasPrefix(mt, k+"/") {
			return k
		}
	}
	return ""
}

// store saves an asset's file under the library directory and its record.
func (h handler) store(c *gin.Context, name, mt, scope string, body io.Reader) {
	if !projects.RequireRole(c, projects.RoleEditor) {
		return
	}
	p, err := h.project(c)
	if err != nil {
		api.Abort(c, err)
		return
	}
	a := Asset{Kind: kind(mt), Name: path.Base(name), Mime: mt, ScopeKind: scope, ScopeID: scopeID(scope, p, auth.Current(c).ID), CreatedBy: auth.Current(c).ID}
	if a.Kind == "" || a.ScopeID == 0 || a.Name == "." || a.Name == "/" {
		api.Abort(c, badAsset)
		return
	}
	err = h.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&a).Error; err != nil {
			return err
		}
		f, err := os.Create(filepath.Join(h.dir, fmt.Sprint(a.ID)))
		if err != nil {
			return err
		}
		defer f.Close()
		n, err := io.Copy(f, io.LimitReader(body, maxSize+1))
		if err != nil {
			return err
		}
		if n > maxSize {
			return badAsset
		}
		a.Size = n
		return tx.Model(&a).Update("size", n).Error
	})
	if err != nil {
		os.Remove(filepath.Join(h.dir, fmt.Sprint(a.ID)))
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusCreated, a)
}

// upload takes a multipart file and the scope to keep it in.
func (h handler) upload(c *gin.Context) {
	file, header, err := c.Request.FormFile("file")
	if err != nil {
		api.Abort(c, badAsset)
		return
	}
	defer file.Close()
	h.store(c, header.Filename, header.Header.Get("Content-Type"), c.PostForm("scope"), file)
}

// fromVersion keeps a file of the project, such as an image an Agent generated, in the library.
func (h handler) fromVersion(c *gin.Context) {
	var in struct{ VersionID, Path, Scope string }
	if !api.ReadJSON(c, &in) {
		return
	}
	content, err := h.repos.File(c.Request.Context(), c.GetUint64("projectID"), in.VersionID, in.Path)
	if err != nil {
		api.Abort(c, err)
		return
	}
	h.store(c, in.Path, mime.TypeByExtension(path.Ext(in.Path)), in.Scope, strings.NewReader(content))
}

func (h handler) take(c *gin.Context) (Asset, bool) {
	var a Asset
	err := h.db.WithContext(c.Request.Context()).Take(&a, "id = ?", c.Param("assetId")).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		err = missingAsset
	}
	if err != nil {
		api.Abort(c, err)
	}
	return a, err == nil
}

func (h handler) remove(c *gin.Context) {
	a, ok := h.take(c)
	if !ok {
		return
	}
	p, err := h.project(c)
	if err != nil {
		api.Abort(c, err)
		return
	}
	if _, err = Attachment(h.db.WithContext(c.Request.Context()), p, auth.Current(c).ID, a.ID); err != nil {
		api.Abort(c, err)
		return
	}
	if a.CreatedBy != auth.Current(c).ID && projects.Role(c) != projects.RoleAdmin {
		api.Abort(c, notYours)
		return
	}
	if err := h.db.WithContext(c.Request.Context()).Delete(&a).Error; err != nil {
		api.Abort(c, err)
		return
	}
	if err := os.Remove(filepath.Join(h.dir, fmt.Sprint(a.ID))); err != nil {
		api.Abort(c, err)
		return
	}
	api.Success(c, http.StatusOK, nil)
}

func (h handler) file(c *gin.Context) {
	a, ok := h.take(c)
	if !ok {
		return
	}
	c.Header("Content-Type", a.Mime)
	c.Header("Content-Disposition", mime.FormatMediaType("inline", map[string]string{"filename": a.Name}))
	c.File(filepath.Join(h.dir, fmt.Sprint(a.ID)))
}

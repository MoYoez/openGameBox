package projects

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const coverLimit = 5 << 20

var invalidCover = api.Problem{Status: http.StatusBadRequest, Message: "请选择不超过 5 MB 的 PNG、JPEG、WebP 或 GIF 图片。"}

func (h handler) coverPath(id uint64) string {
	return filepath.Join(h.repos.Dir, "covers", strconv.FormatUint(id, 10))
}

func (h handler) cover(c *gin.Context) {
	c.File(h.coverPath(c.GetUint64("projectID")))
}

func (h handler) setCover(c *gin.Context) {
	data, err := io.ReadAll(io.LimitReader(c.Request.Body, coverLimit+1))
	if err != nil {
		api.Abort(c, err)
		return
	}
	if len(data) > coverLimit {
		api.Abort(c, invalidCover)
		return
	}
	switch http.DetectContentType(data) {
	case "image/png", "image/jpeg", "image/webp", "image/gif":
	default:
		api.Abort(c, invalidCover)
		return
	}

	// Only replace the previous image once the upload is complete. The URL changes for browser caches.
	p := c.MustGet("project").(Project)
	path := h.coverPath(p.ID)
	file, err := os.CreateTemp(filepath.Dir(path), "cover-*")
	if err != nil {
		api.Abort(c, err)
		return
	}
	_, err = file.Write(data)
	err = errors.Join(err, file.Close())
	if err == nil {
		p.CoverURL = fmt.Sprintf("%s/projects/%d/cover?v=%d", api.Prefix, p.ID, time.Now().UnixNano())
		err = h.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
			if e := tx.Model(&p).Update("cover_url", p.CoverURL).Error; e != nil {
				return e
			}
			return os.Rename(file.Name(), path)
		})
	}
	if err != nil {
		api.Abort(c, errors.Join(err, os.Remove(file.Name())))
		return
	}
	api.Success(c, http.StatusOK, p)
}

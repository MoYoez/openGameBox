package auth

import (
	"context"
	"errors"
	"fmt"
	"mime"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const avatarLimit = 2 << 20

var avatarTooLarge = api.Problem{Status: 400, Message: "头像不能超过 2 MB。"}
var avatarMissing = api.Problem{Status: 404, Message: "未找到该头像。"}

var invalidAvatar = api.Problem{Status: 400, Message: "请上传有效的头像图片。"}

func (s *Service) uploadAvatar(c *gin.Context) {
	var in struct {
		MIME string `json:"mime"`
		Data []byte `json:"data"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	if len(in.Data) > avatarLimit {
		api.Abort(c, avatarTooLarge)
		return
	}
	exts, err := mime.ExtensionsByType(in.MIME)
	if err != nil || !strings.HasPrefix(in.MIME, "image/") || len(exts) == 0 || len(in.Data) == 0 {
		api.Abort(c, invalidAvatar)
		return
	}
	author := Current(c)
	folder := filepath.Join(s.DataDir, "avatars")
	file, err := os.CreateTemp(folder, fmt.Sprintf("%d-*%s", author.ID, exts[0]))
	if err != nil {
		api.Abort(c, err)
		return
	}
	_, err = file.Write(in.Data)
	err = errors.Join(err, file.Close())
	if err == nil {
		err = s.replaceAvatar(c.Request.Context(), &author, file.Name(), fmt.Sprintf("%d%s", author.ID, exts[0]))
	}
	if err != nil {
		_ = os.Remove(file.Name())
		api.Abort(c, err)
		return
	}
	s.profile(c, author)
}
func (s *Service) replaceAvatar(ctx context.Context, author *Author, staging, name string) error {
	s.avatarMu.Lock()
	defer s.avatarMu.Unlock()
	folder := filepath.Dir(staging)
	var old Author
	if err := s.DB.WithContext(ctx).Select("avatar_path").Take(&old, "id = ?", author.ID).Error; err != nil {
		return err
	}
	err := s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(author).Update("avatar_path", name).Error; err != nil {
			return err
		}
		return os.Rename(staging, filepath.Join(folder, name))
	})
	if err != nil {
		return err
	}
	if old.AvatarPath != "" && old.AvatarPath != name {
		return os.Remove(filepath.Join(folder, old.AvatarPath))
	}
	return nil
}
func (s *Service) avatar(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("authorId"), 10, 64)
	if err != nil {
		api.Abort(c, avatarMissing)
		return
	}
	var author Author
	err = s.DB.WithContext(c.Request.Context()).Select("avatar_path").Take(&author, "id = ?", id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) || (err == nil && author.AvatarPath == "") {
		err = avatarMissing
	}
	if err != nil {
		api.Abort(c, err)
		return
	}
	c.File(filepath.Join(s.DataDir, "avatars", author.AvatarPath))
}

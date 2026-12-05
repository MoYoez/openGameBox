package collab

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

var missingPlan = api.Problem{Status: http.StatusNotFound, Message: "未找到这份方案。"}

// savePlanDocument keeps the author's edit of a plan without starting it, so it can be polished further before running.
func (s *Service) savePlanDocument(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("messageId"), 10, 64)
	if err != nil {
		api.Abort(c, missingPlan)
		return
	}
	var in struct {
		Document string `json:"document"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	if strings.TrimSpace(in.Document) == "" {
		api.Abort(c, documentRequired)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	db := s.db.WithContext(c.Request.Context())
	var reply Message
	err = db.Take(&reply, "id = ? AND project_id = ?", id, projectID(c)).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		api.Abort(c, missingPlan)
		return
	}
	if err != nil {
		api.Abort(c, err)
		return
	}
	if reply.Plan == nil || reply.Plan.State != "ready" {
		api.Abort(c, badPlan)
		return
	}
	var builds int64
	if err := db.Model(&Task{}).Where("message_id = ? AND kind = ?", id, "build").Count(&builds).Error; err != nil {
		api.Abort(c, err)
		return
	}
	if builds > 0 {
		api.Abort(c, started)
		return
	}
	author := auth.Current(c).ID
	reply.Plan.Document, reply.Plan.EditedBy = in.Document, &author
	if err := db.Save(&reply).Error; err != nil {
		api.Abort(c, err)
		return
	}
	s.publish(reply.ProjectID, "message.updated", reply)
	api.Success(c, http.StatusOK, reply)
}

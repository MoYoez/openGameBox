package api

import (
	"errors"
	"log"
	"net/http"

	"github.com/gin-gonic/gin"
	ginjson "github.com/gin-gonic/gin/codec/json"
)

type response struct {
	Status  int    `json:"status"`
	Message string `json:"message"`
	Data    any    `json:"data"`
}

type Problem struct {
	Status  int
	Message string
}

func (p Problem) Error() string { return p.Message }

func Abort(c *gin.Context, err error) {
	c.Abort()
	var problem Problem
	if errors.As(err, &problem) {
		problem.Send(c)
		return
	}
	InternalError(c, err)
}

func Success(c *gin.Context, status int, data any) {
	c.JSON(status, response{Status: status, Message: http.StatusText(status), Data: data})
}

func (p Problem) Send(c *gin.Context) {
	c.JSON(p.Status, response{Status: p.Status, Message: p.Message})
}

var invalidJSON = Problem{http.StatusBadRequest, "请求体格式无效，请按接口约定提交 JSON 对象。"}
var internalError = Problem{http.StatusInternalServerError, "服务器未能完成请求。"}

func ReadJSON(c *gin.Context, dst any) bool {
	body, err := c.GetRawData()
	if err == nil {
		err = ginjson.API.Unmarshal(body, dst)
	}
	if err != nil {
		invalidJSON.Send(c)
		return false
	}
	return true
}

func InternalError(c *gin.Context, err error) {
	log.Printf("%s %s: %v", c.Request.Method, c.FullPath(), err)
	internalError.Send(c)
}

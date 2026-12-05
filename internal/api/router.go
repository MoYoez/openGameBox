package api

import (
	"io"
	"net/http"
	"strings"

	"github.com/bytedance/sonic"
	"github.com/gin-gonic/gin"
	ginjson "github.com/gin-gonic/gin/codec/json"
)

const Prefix = "/v1"

var routeMissing = Problem{http.StatusNotFound, "接口不存在。"}
var methodUnsupported = Problem{http.StatusMethodNotAllowed, "该接口不支持此请求方法。"}

// Gin's codec uses its own encoder and decoder interface types.
type sonicCodec struct{ sonic.API }

func (s sonicCodec) NewEncoder(w io.Writer) ginjson.Encoder { return s.API.NewEncoder(w) }
func (s sonicCodec) NewDecoder(r io.Reader) ginjson.Decoder { return s.API.NewDecoder(r) }

func Register(router *gin.Engine) *gin.RouterGroup {
	ginjson.API = sonicCodec{sonic.ConfigStd}
	router.RedirectTrailingSlash = false
	router.HandleMethodNotAllowed = true
	router.NoRoute(versioned(routeMissing))
	router.NoMethod(versioned(methodUnsupported))
	return router.Group(Prefix)
}

func versioned(problem Problem) gin.HandlerFunc {
	return func(c *gin.Context) {
		path := c.Request.URL.Path
		if path == Prefix || strings.HasPrefix(path, Prefix+"/") {
			problem.Send(c)
		}
	}
}

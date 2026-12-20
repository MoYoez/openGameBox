package collab

import (
	"crypto/rand"
	"fmt"
	"maps"
	"net/http"
	"strconv"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/gin-gonic/gin"
)

// A transfer belongs to a live, authenticated peer, not to a browser session.
// The token travels down the socket with its task or terminal, never in a URL.
type transfer struct {
	project, task, terminal uint64
	push                    bool
}

func (p *peer) grant(id string, access transfer) string {
	token := id + "." + rand.Text()
	p.transfers[token] = access
	return token
}

func (p *peer) revoke(task, terminal uint64) {
	maps.DeleteFunc(p.transfers, func(_ string, a transfer) bool {
		return a.task == task && a.terminal == terminal
	})
}

// AuthorizeTransfer limits Git to the assigned repository and HTTP to the current task.
func (s *Service) AuthorizeTransfer(c *gin.Context, token string) {
	id, _, _ := strings.Cut(token, ".")
	s.mu.Lock()
	var access transfer
	if p := s.peers[id]; p != nil {
		access = p.transfers[token]
	}
	s.mu.Unlock()
	if access.project == 0 {
		api.Abort(c, api.Problem{Status: http.StatusUnauthorized, Message: "runner 的传输凭据无效或已失效。"})
		return
	}
	if !access.allows(c) {
		api.Abort(c, outOfScope)
		return
	}
	c.Request.Header.Del("Authorization")
	c.Set("projectID", access.project)
}

func (a transfer) allows(c *gin.Context) bool {
	if c.FullPath() == "/git/*path" {
		rpc, ok := strings.CutPrefix(c.Request.URL.Path, fmt.Sprintf("/git/%d.git/", a.project))
		if !ok {
			return false
		}
		if c.Request.Method == http.MethodGet && rpc == "info/refs" {
			rpc = c.Query("service")
		} else if c.Request.Method != http.MethodPost {
			return false
		}
		return rpc == "git-upload-pack" || a.push && rpc == "git-receive-pack"
	}
	if a.task == 0 {
		return false
	}
	return c.FullPath() == "/harness/v1/attachments/:file" || c.Param("taskId") == strconv.FormatUint(a.task, 10)
}

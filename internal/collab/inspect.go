package collab

import (
	"crypto/rand"
	"encoding/json"
	"io"
	"net/http"
	"sync"
	"time"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/gin-gonic/gin"
)

// inspectWait is how long an Agent's look into the running game waits for an open play page to answer.
const inspectWait = 15 * time.Second

var (
	noPlayPage     = api.Problem{Status: http.StatusConflict, Message: "现在没有人打开这个游戏的页面，看不到正在运行的游戏。请作者打开游戏的试玩面板后再试。"}
	silentPlayPage = api.Problem{Status: http.StatusGatewayTimeout, Message: "打开着的页面没有回应，可能试玩面板没有显示或这一版还不能玩。"}
	noInspection   = api.Problem{Status: http.StatusNotFound, Message: "这次查看已经结束。"}
	badInspection  = api.Problem{Status: http.StatusBadRequest, Message: "查看结果不是 JSON。"}
)

// inspections are the looks into the running game waiting for a play page, by request ID.
type inspections struct {
	mu      sync.Mutex
	pending map[string]chan json.RawMessage
}

// inspectGame asks the project's open pages to read the game they play: the page that answers first
// sends what the play bridge saw, and the answer goes back to the caller as it is.
func (s *Service) inspectGame(c *gin.Context) {
	id := projectID(c)
	s.eventMu.Lock()
	open := len(s.subs[id])
	s.eventMu.Unlock()
	if open == 0 {
		api.Abort(c, noPlayPage)
		return
	}
	request := rand.Text()
	answer := make(chan json.RawMessage, 1)
	s.looks.mu.Lock()
	s.looks.pending[request] = answer
	s.looks.mu.Unlock()
	defer func() {
		s.looks.mu.Lock()
		delete(s.looks.pending, request)
		s.looks.mu.Unlock()
	}()
	s.publish(id, "game.inspect", gin.H{"requestId": request})
	select {
	case seen := <-answer:
		api.Success(c, http.StatusOK, seen)
	case <-time.After(inspectWait):
		api.Abort(c, silentPlayPage)
	case <-c.Request.Context().Done():
	}
}

// gameInspected takes a play page's answer to a look into the game.
func (s *Service) gameInspected(c *gin.Context) {
	body, err := io.ReadAll(c.Request.Body)
	if err != nil {
		api.Abort(c, err)
		return
	}
	if !json.Valid(body) {
		api.Abort(c, badInspection)
		return
	}
	s.looks.mu.Lock()
	answer := s.looks.pending[c.Param("requestId")]
	s.looks.mu.Unlock()
	if answer == nil {
		api.Abort(c, noInspection)
		return
	}
	select {
	case answer <- body:
	default:
	}
	api.Success(c, http.StatusOK, nil)
}

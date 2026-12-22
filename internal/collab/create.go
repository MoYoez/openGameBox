package collab

import (
	"bytes"
	"context"
	"errors"
	"image/png"
	"strings"

	"github.com/MoYoez/openGameBox/internal/api"
	"github.com/MoYoez/openGameBox/internal/auth"
	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type request struct {
	ConversationID uint64            `json:"conversationId"`
	Targets        []targetInput     `json:"targets"`
	Mode           *string           `json:"mode"`
	Attachments    []attachmentInput `json:"attachments"`
	Kind           string            `json:"kind"`
	Text           string            `json:"text"`
	HarnessID      string            `json:"harnessId"`
	AgentID        string            `json:"agentId"`
	BaseVersionID  string            `json:"baseVersionId"`
	MessageID      uint64            `json:"messageId"`
	Document       *string           `json:"document"`
	Target         *wire.Target      `json:"target"`
	Screenshot     []byte            `json:"screenshot"`
	Operation      string            `json:"operation"`
	SubjectID      string            `json:"subjectId"`
	Options        map[string]string `json:"options"`
	PermissionMode string            `json:"permissionMode"`
	Plain          bool              `json:"plain"`
}

func authorMessages(a auth.Author, agent wire.Agent, h string, id uint64, input request, state string) (Message, Message) {
	m := Message{ProjectID: id, Author: MessageAuthor{Kind: "coauthor", Name: a.Name, AuthorID: a.ID}, Text: strings.TrimSpace(input.Text), Mode: input.Mode, Target: input.Target, Attachments: []wire.Attachment{}}
	reply := Message{ProjectID: id, Author: MessageAuthor{Kind: "agent", Name: agent.Name, HarnessID: h, AgentID: agent.ID}, Attachments: []wire.Attachment{}}
	if state != "" {
		reply.Plan = &wire.Plan{State: state, Entries: []wire.PlanEntry{}}
	}
	if *input.Mode == "agent" {
		reply.Mode = input.Mode
	}
	m.Targets = []wire.TargetNote{}
	reply.Targets = []wire.TargetNote{}
	return m, reply
}
func (s *Service) savePair(tx *gorm.DB, m, reply *Message, t *Task, agent wire.Agent, attachments []attachmentInput, files *[]string) error {
	m.ConversationID, reply.ConversationID = t.ConversationID, t.ConversationID
	if e := touchConversation(tx, t.ConversationID, firstTitle(*m)); e != nil {
		return e
	}
	if e := tx.Create(m).Error; e != nil {
		return e
	}
	reply.ReplyToID = &m.ID
	if len(attachments) > 0 {
		for i, input := range attachments {
			a, err := s.storeAttachment(tx.Statement.Context, m, agent, input, i+1, files)
			if err != nil {
				return err
			}
			m.Attachments = append(m.Attachments, a)
		}
		if err := tx.Save(m).Error; err != nil {
			return err
		}
	}
	if e := tx.Create(reply).Error; e != nil {
		return e
	}
	t.MessageID = &reply.ID
	return nil
}
func (s *Service) newMessage(c *gin.Context) {
	var in request
	if !api.ReadJSON(c, &in) {
		return
	}
	if strings.TrimSpace(in.Text) == "" {
		api.Abort(c, promptRequired)
		return
	}
	if in.Target != nil || in.Targets != nil {
		api.Abort(c, badTarget)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	id := projectID(c)
	ctx := c.Request.Context()
	if e := s.inScope(c, in.HarnessID); e != nil {
		api.Abort(c, e)
		return
	}
	agent, e := s.selected(in.HarnessID, in.AgentID)
	if e != nil {
		api.Abort(c, e)
		return
	}
	if !agent.Valid(in.Options) {
		api.Abort(c, badOptions)
		return
	}
	if !wire.Allows(agent.Permission, in.PermissionMode) {
		api.Abort(c, badPermission)
		return
	}
	base, e := s.repos.CommitID(ctx, id, in.BaseVersionID)
	if e != nil {
		api.Abort(c, e)
		return
	}
	if in.Mode == nil {
		api.Abort(c, invalidMode)
		return
	}
	kind, state := "", ""
	switch *in.Mode {
	case "plan":
		kind, state = "plan", "planning"
	case "agent":
		kind = "build"
	default:
		api.Abort(c, invalidMode)
		return
	}
	if e = s.compactBeforeTurn(ctx, id, in.ConversationID); e != nil {
		api.Abort(c, e)
		return
	}
	m, reply := authorMessages(auth.Current(c), agent, in.HarnessID, id, in, state)
	t := Task{Kind: kind, ProjectID: id, HarnessID: in.HarnessID, AgentID: agent.ID, State: "queued", BaseVersionID: base, Options: in.Options, PermissionMode: in.PermissionMode, Plain: in.Plain}
	var files []string
	e = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		conv, e := findConversation(tx, id, in.ConversationID)
		if e != nil {
			return e
		}
		t.ConversationID = conv.ID
		if e := s.savePair(tx, &m, &reply, &t, agent, in.Attachments, &files); e != nil {
			return e
		}
		if kind == "build" {
			if e := s.branch(ctx, tx, &t, ""); e != nil {
				return e
			}
		}
		return s.storeTask(tx, &t)
	})
	if e != nil {
		removeFiles(files)
		api.Abort(c, e)
		return
	}
	s.created(ctx, &t, m, reply)
	api.Success(c, 201, gin.H{"message": m, "reply": reply, "task": t})
}

var (
	badPermission     = api.Problem{Status: 400, Message: "该 Agent 不允许所选的权限模式。"}
	badOptions        = api.Problem{Status: 400, Message: "所选的模型或推理强度不在该 Agent 的选项里。"}
	invalidMode       = api.Problem{Status: 400, Message: "请选择 Agent 或计划模式。"}
	badTarget         = api.Problem{Status: 400, Message: "请提供有效的修改目标。"}
	documentRequired  = api.Problem{Status: 400, Message: "修改后的方案不能为空。"}
	targetFileMissing = api.Problem{Status: 404, Message: "该版本中未找到目标文件。"}
	rebaseNeedsDraft  = api.Problem{Status: 409, Message: "只能 rebase 草稿分支的最新提交。"}
	draftIncludesMain = api.Problem{Status: 409, Message: "该分支已包含当前 main。"}
	initialCommit     = api.Problem{Status: 409, Message: "不能对初始提交执行此操作。"}
	wrongAncestry     = api.Problem{Status: 409, Message: "所选提交与起点的历史关系不符合该操作。"}
)

func (s *Service) validateTarget(ctx context.Context, id uint64, in targetInput) (string, error) {
	v := in.Target
	if v == nil {
		return "", badTarget
	}
	sha, e := s.repos.CommitID(ctx, id, v.VersionID)
	if e != nil {
		return "", e
	}
	v.VersionID = sha
	switch v.Kind {
	case "element":
		if v.Element == nil || !validElement(*v.Element) {
			return "", badTarget
		}
	case "object3d":
		if v.Object == nil || v.Object.Type == "" || len(v.Object.Chain) == 0 {
			return "", badTarget
		}
	case "region":
		if v.Region == nil || v.Region.Width <= 0 || v.Region.Height <= 0 || v.Elements == nil || len(*v.Elements) > 20 {
			return "", badTarget
		}
		for _, element := range *v.Elements {
			if !validElement(element) {
				return "", badTarget
			}
		}
	case "screen":
		if v.X == nil || v.Y == nil || *v.X < 0 || *v.X > 100 || *v.Y < 0 || *v.Y > 100 {
			return "", badTarget
		}
		if len(in.Screenshot) == 0 {
			return "", badTarget
		}
	case "file":
		if len(in.Screenshot) > 0 {
			return "", badTarget
		}
		exists, e := s.repos.ExistsFile(ctx, id, sha, v.Path)
		if e != nil {
			return "", e
		}
		if !exists {
			return "", targetFileMissing
		}
	default:
		return "", badTarget
	}
	if len(in.Screenshot) > 0 {
		if _, e = png.DecodeConfig(bytes.NewReader(in.Screenshot)); e != nil {
			return "", badTarget
		}
	}
	return sha, nil
}
func validElement(e wire.ElementInfo) bool {
	return e.Selector != "" && e.Tag != "" && e.Box.Width > 0 && e.Box.Height > 0
}
func (s *Service) gitTask(ctx context.Context, t *Task, in request) error {
	sha, e := s.repos.CommitID(ctx, t.ProjectID, in.SubjectID)
	if e != nil {
		return e
	}
	t.SubjectID = sha
	t.Operation = in.Operation
	base, e := s.repos.CommitID(ctx, t.ProjectID, in.BaseVersionID)
	if e != nil {
		return e
	}
	t.BaseVersionID = base
	switch in.Operation {
	case "rebase":
		branch, e := s.repos.DraftAt(ctx, t.ProjectID, sha)
		if e != nil {
			return e
		}
		if branch == "" {
			return rebaseNeedsDraft
		}
		main, e := s.repos.Main(ctx, t.ProjectID)
		if e != nil {
			return e
		}
		contained, e := s.repos.Ancestor(ctx, t.ProjectID, main, sha)
		if e != nil {
			return e
		}
		if contained {
			return draftIncludesMain
		}
		t.BaseVersionID = main
		t.Branch = branch
		t.ExpectedTip = sha
	case "revert", "cherry-pick":
		vs, e := s.repos.Versions(ctx, t.ProjectID, sha)
		if e != nil {
			return e
		}
		if len(vs.Commits[0].Parents) == 0 {
			return initialCommit
		}
		contained, e := s.repos.Ancestor(ctx, t.ProjectID, sha, base)
		if e != nil {
			return e
		}
		if contained != (in.Operation == "revert") {
			return wrongAncestry
		}
	default:
		return invalidTask
	}
	return nil
}

// branch continues the draft whose tip the task starts from, so each change moves that
// branch forward by one commit. Starting from main opens a feature branch named after the request.
// branch puts the task on the feature branch it continues, or opens a new one named name. An empty
// name only reserves the number: the Agent names the branch when it finishes.
func (s *Service) branch(ctx context.Context, tx *gorm.DB, t *Task, name string) error {
	if t.Branch != "" {
		return nil
	}
	main, e := s.repos.Main(ctx, t.ProjectID)
	if e != nil {
		return e
	}
	if t.BaseVersionID != main {
		b, e := s.repos.DraftAt(ctx, t.ProjectID, t.BaseVersionID)
		if e != nil {
			return e
		}
		if b != "" {
			t.Branch = b
			t.ExpectedTip = t.BaseVersionID
			return nil
		}
	}
	var counter struct{ NextDraft uint64 }
	result := tx.Table("projects").Clauses(clause.Returning{Columns: []clause.Column{{Name: "next_draft"}}}).Model(&counter).Where("id = ?", t.ProjectID).UpdateColumn("next_draft", gorm.Expr("next_draft + 1"))
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return errors.New("missing project draft counter")
	}
	t.BranchNumber = counter.NextDraft - 1
	if name != "" {
		t.Branch = wire.FeatureBranch(name, t.BranchNumber)
	}
	return nil
}
func (s *Service) newTask(c *gin.Context) {
	var in request
	if !api.ReadJSON(c, &in) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ctx := c.Request.Context()
	id := projectID(c)
	t := Task{Kind: in.Kind, ProjectID: id, HarnessID: in.HarnessID, AgentID: in.AgentID, State: "queued", Options: in.Options, PermissionMode: in.PermissionMode, Plain: in.Plain}
	var m, reply Message
	var files []string
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		switch in.Kind {
		case "build":
			e := tx.Take(&reply, "id = ? AND project_id = ?", in.MessageID, id).Error
			if errors.Is(e, gorm.ErrRecordNotFound) {
				return badPlan
			}
			if e != nil {
				return e
			}
			if reply.Author.Kind != "agent" || reply.Plan == nil || reply.Plan.State != "ready" {
				return badPlan
			}
			var count int64
			if e = tx.Model(&Task{}).Where("kind = ? AND message_id = ?", "build", reply.ID).Count(&count).Error; e != nil {
				return e
			}
			if count > 0 {
				return started
			}
			var source Task
			e = tx.Take(&source, "project_id = ? AND message_id = ? AND kind = ?", id, reply.ID, "plan").Error
			if errors.Is(e, gorm.ErrRecordNotFound) {
				return badPlan
			}
			if e != nil {
				return e
			}
			t.ConversationID = reply.ConversationID
			t.HarnessID = reply.Author.HarnessID
			t.AgentID = reply.Author.AgentID
			t.Options, t.PermissionMode, t.Plain = source.Options, source.PermissionMode, source.Plain
			t.MessageID = &reply.ID
			// Confirmation can follow later author feedback or a new summary.
			if e = tx.Model(&Message{}).Where("conversation_id = ?", t.ConversationID).Select("MAX(id)").Scan(&t.CoversUntil).Error; e != nil {
				return e
			}
			t.BaseVersionID, e = s.repos.CommitID(ctx, id, in.BaseVersionID)
			if e != nil {
				return e
			}
			if in.Document != nil {
				if strings.TrimSpace(*in.Document) == "" {
					return documentRequired
				}
				author := auth.Current(c).ID
				reply.Plan.Document, reply.Plan.EditedBy = *in.Document, &author
				if e = tx.Save(&reply).Error; e != nil {
					return e
				}
			}
		case "target":
			sha, e := s.validateTargets(ctx, id, &in)
			if e != nil {
				return e
			}
			// A queued edit starts from the previous result. Its targets still describe the captured version.
			if in.BaseVersionID != "" {
				sha, e = s.repos.CommitID(ctx, id, in.BaseVersionID)
				if e != nil {
					return e
				}
			}
			t.BaseVersionID = sha
		case "git":
			if e := s.gitTask(ctx, &t, in); e != nil {
				return e
			}
		case "rebuild":
			if e := s.rebuildTask(ctx, &t, in.SubjectID); e != nil {
				return e
			}
		default:
			return invalidTask
		}
		if t.ConversationID == 0 {
			conv, err := findConversation(tx, id, in.ConversationID)
			if err != nil {
				return err
			}
			t.ConversationID = conv.ID
		}
		if e := s.inScope(c, t.HarnessID); e != nil {
			return e
		}
		agent, e := s.selected(t.HarnessID, t.AgentID)
		if e != nil {
			return e
		}
		if !agent.Valid(t.Options) {
			return badOptions
		}
		if !wire.Allows(agent.Permission, t.PermissionMode) {
			return badPermission
		}
		if t.Kind == "target" {
			mode := "agent"
			in.Mode = &mode
			m, reply = authorMessages(auth.Current(c), agent, t.HarnessID, id, in, "")
			if e = s.savePair(tx, &m, &reply, &t, agent, in.Attachments, &files); e != nil {
				return e
			}
		}
		// The Agent names the branch of its own work; a git operation is named after what it does.
		var name string
		if t.Kind == "git" {
			name = t.Operation + "-" + t.SubjectID[:7]
		}
		if t.Kind != "rebuild" {
			if e = s.branch(ctx, tx, &t, name); e != nil {
				return e
			}
		}
		if e = s.storeTask(tx, &t); e != nil {
			return e
		}
		if t.Kind == "target" {
			if err := s.saveTargets(tx, &m, t, in, &files); err != nil {
				return err
			}
			return touchConversation(tx, t.ConversationID, firstTitle(m))
		}
		return nil
	})
	if err != nil {
		removeFiles(files)
		api.Abort(c, err)
		return
	}
	if in.Kind == "build" && in.Document != nil {
		s.publish(id, "message.updated", reply)
	}
	if t.Kind == "target" {
		s.created(ctx, &t, m, reply)
	} else {
		s.created(ctx, &t)
	}
	api.Success(c, 201, t)
}
func (s *Service) answer(c *gin.Context) {
	var in struct {
		OptionID string `json:"optionId"`
	}
	if !api.ReadJSON(c, &in) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	db := s.db.WithContext(c.Request.Context())
	var pending []Task
	if e := db.Where("project_id = ? AND state = ? AND permission IS NOT NULL", projectID(c), "running").Find(&pending).Error; e != nil {
		api.Abort(c, e)
		return
	}
	for _, t := range pending {
		if t.Permission == nil || t.Permission.RequestID != c.Param("requestId") {
			continue
		}
		for _, o := range t.Permission.Options {
			if o.OptionID != in.OptionID {
				continue
			}
			p := s.peers[t.HarnessID]
			if p == nil {
				api.Abort(c, offline)
				return
			}
			a := wire.Answer{TaskID: t.ID, RequestID: t.Permission.RequestID, OptionID: o.OptionID}
			t.Permission = nil
			if e := db.Save(&t).Error; e != nil {
				api.Abort(c, e)
				return
			}
			if e := wire.Send(p.ws, "permission.answer", a); e != nil {
				p.ws.Close()
				api.Abort(c, e)
				return
			}
			s.publish(t.ProjectID, "task.updated", t)
			api.Success(c, 200, t)
			return
		}
	}
	api.Abort(c, noPermission)
}

package harness

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/MoYoez/openGameBox/internal/wire"
	"github.com/bytedance/sonic"
	acp "github.com/coder/acp-go-sdk"
)

// sessionCookie is the core's session cookie; the tools call the core in the session of the request's author.
const sessionCookie = "ogb_session"

// studioTool is one tool the Harness offers the Agent. Run calls the core as the author of the request.
type studioTool struct {
	Name        string
	Title       string // what the author reads when asked to allow the call
	Description string
	Schema      map[string]any
	// Write tools change the project; they are left out of read-only turns and pass the turn's permission mode.
	Write bool
	Run   func(t *execution, ctx context.Context, args json.RawMessage) ([]map[string]any, error)
}

// alwaysAsk are the write tools the author confirms whatever the turn's permission mode.
var alwaysAsk = map[string]bool{"merge_to_main": true, "switch_view": true}

// reportTool is the gate a turn that changed the project passes before its changes are committed.
const reportTool = "report_work"

// studioTools are the tools this turn offers: reads always, writes and the report when the turn may change the project.
func (t *execution) studioTools() []studioTool {
	out := []studioTool{}
	for _, tool := range studioCatalog {
		if tool.Write && t.readOnly() || tool.Name == reportTool && t.task.Kind != "build" && t.task.Kind != "target" {
			continue
		}
		out = append(out, tool)
	}
	return out
}

func schema(required []string, properties map[string]any) map[string]any {
	if required == nil {
		required = []string{}
	}
	return map[string]any{"type": "object", "properties": properties, "required": required, "additionalProperties": false}
}

func str(description string) map[string]any {
	return map[string]any{"type": "string", "description": description}
}

func num(description string) map[string]any {
	return map[string]any{"type": "integer", "description": description}
}

// decode reads a tool's arguments; the schema already told the Agent their shape.
func decode[T any](args json.RawMessage) (T, error) {
	var in T
	err := sonic.Unmarshal(args, &in)
	return in, err
}

// studioAPI calls the project's core API in the request author's session and returns the response's data.
func (t *execution) studioAPI(ctx context.Context, method, path string, query url.Values, body any) (json.RawMessage, error) {
	u := t.r.core.JoinPath("v1/projects", strconv.FormatUint(t.task.ProjectID, 10), path)
	u.RawQuery = query.Encode()
	var payload []byte
	if body != nil {
		var err error
		if payload, err = sonic.Marshal(body); err != nil {
			return nil, err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(&http.Cookie{Name: sessionCookie, Value: t.task.Session})
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var out struct {
		Message string          `json:"message"`
		Data    json.RawMessage `json:"data"`
	}
	if err := sonic.ConfigDefault.NewDecoder(res.Body).Decode(&out); err != nil {
		return nil, fmt.Errorf("%s %s: %s: %w", method, path, res.Status, err)
	}
	if res.StatusCode >= 400 {
		return nil, errors.New(out.Message)
	}
	return out.Data, nil
}

// apiTool is a tool that is one call to the core: path and body come from the arguments, the data is the answer.
func apiTool(method string, path func(map[string]any) (string, url.Values), body func(map[string]any) any) func(*execution, context.Context, json.RawMessage) ([]map[string]any, error) {
	return func(t *execution, ctx context.Context, args json.RawMessage) ([]map[string]any, error) {
		in, err := decode[map[string]any](args)
		if err != nil {
			return nil, err
		}
		p, query := path(in)
		var payload any
		if body != nil {
			payload = body(in)
		}
		data, err := t.studioAPI(ctx, method, p, query, payload)
		if err != nil {
			return nil, err
		}
		if len(data) == 0 || string(data) == "null" {
			return []map[string]any{textContent("完成。")}, nil
		}
		return []map[string]any{textContent(string(data))}, nil
	}
}

func fixed(p string) func(map[string]any) (string, url.Values) {
	return func(map[string]any) (string, url.Values) { return p, nil }
}

// arg is an argument as a path segment or query value.
func arg(in map[string]any, key string) string {
	switch v := in[key].(type) {
	case string:
		return v
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	case bool:
		return strconv.FormatBool(v)
	}
	return ""
}

func pick(keys ...string) func(map[string]any) any {
	return func(in map[string]any) any {
		out := map[string]any{}
		for _, key := range keys {
			if v, ok := in[key]; ok {
				out[key] = v
			}
		}
		return out
	}
}

var (
	versionArg      = str("提交的完整哈希，从 list_versions 取")
	conversationArg = num("对话 ID，从 list_conversations 取")
)

var studioCatalog = []studioTool{
	{Name: "get_game", Description: "读取这个游戏的信息：名称、构想、工作目录、当前版本（main）和更新时间。", Schema: schema(nil, map[string]any{}),
		Run: apiTool(http.MethodGet, fixed(""), nil)},
	{Name: "list_versions", Description: "列出全部版本（提交）：分支、说明、改动的文件、能否试玩，以及当前 main。", Schema: schema(nil, map[string]any{}),
		Run: apiTool(http.MethodGet, fixed("versions"), nil)},
	{Name: "list_files", Description: "列出某个版本的全部文件路径。", Schema: schema([]string{"versionId"}, map[string]any{"versionId": versionArg}),
		Run: apiTool(http.MethodGet, func(in map[string]any) (string, url.Values) {
			return "versions/" + arg(in, "versionId") + "/files", nil
		}, nil)},
	{Name: "read_file", Description: "读取某个版本里一个文本文件的内容。", Schema: schema([]string{"versionId", "path"}, map[string]any{"versionId": versionArg, "path": str("仓库内的相对路径")}),
		Run: apiTool(http.MethodGet, func(in map[string]any) (string, url.Values) {
			return "versions/" + arg(in, "versionId") + "/files/" + strings.TrimPrefix(arg(in, "path"), "/"), nil
		}, nil)},
	{Name: "compare_versions", Description: "比较两个版本，返回每个文件的增删行数和差异。", Schema: schema([]string{"base", "head"}, map[string]any{"base": versionArg, "head": versionArg}),
		Run: apiTool(http.MethodGet, func(in map[string]any) (string, url.Values) {
			return "compare", url.Values{"base": {arg(in, "base")}, "head": {arg(in, "head")}}
		}, nil)},
	{Name: "get_game_config", Description: "读取某个版本声明的游戏属性（可调数值）和金手指。", Schema: schema([]string{"versionId"}, map[string]any{"versionId": versionArg}),
		Run: apiTool(http.MethodGet, func(in map[string]any) (string, url.Values) {
			return "versions/" + arg(in, "versionId") + "/game-config", nil
		}, nil)},
	{Name: "list_conversations", Description: "列出这个游戏的全部对话：ID、标题、是否置顶。", Schema: schema(nil, map[string]any{}),
		Run: apiTool(http.MethodGet, fixed("conversations"), nil)},
	{Name: "read_conversation", Description: "读取一段对话里的全部消息。", Schema: schema([]string{"conversationId"}, map[string]any{"conversationId": conversationArg}),
		Run: readConversation},
	{Name: "list_assets", Description: "列出这个游戏能用的资源库素材（项目的、组织的和作者自己的），带下载地址。", Schema: schema(nil, map[string]any{}),
		Run: apiTool(http.MethodGet, fixed("assets"), nil)},
	{Name: "list_skills", Description: "列出这个游戏和作者账号里的自定义 Skill。", Schema: schema(nil, map[string]any{}),
		Run: apiTool(http.MethodGet, fixed("skills"), nil)},
	{Name: "list_publications", Description: "列出这个游戏发布给玩家的版本和链接。", Schema: schema(nil, map[string]any{}),
		Run: apiTool(http.MethodGet, fixed("publications"), nil)},
	{Name: "inspect_game", Description: "查看作者正在试玩的游戏内部：画面截图、控制台日志和报错、游戏属性和金手指的当前值，以及游戏用 openGameBox.inspect 公开的状态。需要作者打开着试玩面板。", Schema: schema(nil, map[string]any{}),
		Run: inspectGame},

	{Name: "rename_game", Title: "修改游戏名", Description: "修改游戏名。", Write: true, Schema: schema([]string{"name"}, map[string]any{"name": str("新的游戏名")}),
		Run: apiTool(http.MethodPatch, fixed(""), pick("name"))},
	{Name: "set_work_dir", Title: "修改游戏的工作目录", Description: "修改游戏在 Harness 所在机器上的工作目录，空串表示用 Harness 自己的工作目录。", Write: true,
		Schema: schema([]string{"workDir"}, map[string]any{"workDir": str("绝对路径，或空串")}),
		Run:    apiTool(http.MethodPatch, fixed(""), pick("workDir"))},
	{Name: "rename_conversation", Title: "修改对话标题", Description: "修改一段对话的标题。", Write: true,
		Schema: schema([]string{"conversationId", "title"}, map[string]any{"conversationId": conversationArg, "title": str("新的标题")}),
		Run:    apiTool(http.MethodPatch, func(in map[string]any) (string, url.Values) { return "conversations/" + arg(in, "conversationId"), nil }, pick("title"))},
	{Name: "pin_conversation", Title: "置顶或取消置顶对话", Description: "置顶或取消置顶一段对话。", Write: true,
		Schema: schema([]string{"conversationId", "pinned"}, map[string]any{"conversationId": conversationArg, "pinned": map[string]any{"type": "boolean"}}),
		Run: apiTool(http.MethodPut, func(in map[string]any) (string, url.Values) {
			return "conversations/" + arg(in, "conversationId") + "/pinned", nil
		}, pick("pinned"))},
	{Name: "delete_conversation", Title: "删除对话", Description: "删除一段没有任务在进行的对话。", Write: true,
		Schema: schema([]string{"conversationId"}, map[string]any{"conversationId": conversationArg}),
		Run:    apiTool(http.MethodDelete, func(in map[string]any) (string, url.Values) { return "conversations/" + arg(in, "conversationId"), nil }, nil)},
	{Name: "merge_to_main", Title: "合并到 main", Description: "把一个版本合并到 main，成为游戏的当前版本。这个版本必须包含现在的 main。每次都要作者确认。", Write: true,
		Schema: schema([]string{"versionId"}, map[string]any{"versionId": versionArg}),
		Run:    apiTool(http.MethodPut, fixed("current-version"), pick("versionId"))},
	{Name: "switch_view", Title: "把你正在看的版本切过去", Description: "把作者页面上正在看和试玩的版本切到这个版本。每次都要作者确认。", Write: true,
		Schema: schema([]string{"versionId"}, map[string]any{"versionId": versionArg}),
		Run:    apiTool(http.MethodPost, fixed("view"), pick("versionId"))},
	{Name: "save_asset", Title: "把文件存进资源库", Description: "把某个版本里的图片或音频存进资源库。", Write: true,
		Schema: schema([]string{"versionId", "path", "scope"}, map[string]any{"versionId": versionArg, "path": str("仓库内的相对路径"), "scope": map[string]any{"type": "string", "enum": []string{"personal", "project", "org"}, "description": "存到作者个人、这个项目或项目所属的组织"}}),
		Run:    apiTool(http.MethodPost, fixed("assets/from-version"), pick("versionId", "path", "scope"))},
	{Name: "delete_asset", Title: "删除资源库素材", Description: "删除资源库里的一个素材。", Write: true,
		Schema: schema([]string{"assetId"}, map[string]any{"assetId": num("素材 ID，从 list_assets 取")}),
		Run:    apiTool(http.MethodDelete, func(in map[string]any) (string, url.Values) { return "assets/" + arg(in, "assetId"), nil }, nil)},
	{Name: "save_skill", Title: "保存 Skill", Description: "新建 Skill，带 skillId 时修改已有的 Skill。", Write: true,
		Schema: schema([]string{"scope", "name", "prompt"}, map[string]any{"skillId": num("要修改的 Skill ID，新建时不填"), "scope": map[string]any{"type": "string", "enum": []string{"project", "account"}}, "name": str("小写字母、数字和连字符，最长 32 个字符"), "description": str("说明"), "prompt": str("提示词")}),
		Run:    saveSkill},
	{Name: "delete_skill", Title: "删除 Skill", Description: "删除一个 Skill。", Write: true,
		Schema: schema([]string{"skillId"}, map[string]any{"skillId": num("Skill ID，从 list_skills 取")}),
		Run:    apiTool(http.MethodDelete, func(in map[string]any) (string, url.Values) { return "skills/" + arg(in, "skillId"), nil }, nil)},
	{Name: "publish_version", Title: "发布给玩家", Description: "把一个能试玩的版本发布给玩家，返回链接。", Write: true,
		Schema: schema([]string{"versionId"}, map[string]any{"versionId": versionArg, "cheats": map[string]any{"type": "boolean", "description": "玩家能不能用金手指"}}),
		Run:    apiTool(http.MethodPost, fixed("publications"), pick("versionId", "cheats"))},
	{Name: "unpublish", Title: "撤销发布", Description: "撤销一个发布链接。", Write: true,
		Schema: schema([]string{"token"}, map[string]any{"token": str("发布链接的令牌，从 list_publications 取")}),
		Run:    apiTool(http.MethodDelete, func(in map[string]any) (string, url.Values) { return "publications/" + arg(in, "token"), nil }, nil)},

	{Name: askTool, Description: "问作者一到四个问题，等作者回答后再继续。只问会明显影响成品、又没法从需求和工程里得知的事，一次问完。用作者看得懂的话问，每个问题给 2 到 4 个具体选项，推荐的放在第一个；作者也可以不选，自己写。调用后立即结束这次输出。",
		Schema: schema([]string{"questions"}, map[string]any{
			"questions": map[string]any{"type": "array", "minItems": 1, "maxItems": 4, "items": schema([]string{"question", "multiple", "options"}, map[string]any{
				"question": str("一句完整的问题"),
				"multiple": map[string]any{"type": "boolean", "description": "作者可以选多个时为 true，页面会标出来，不用在问题里写"},
				"options": map[string]any{"type": "array", "maxItems": 4, "description": "只能由作者自己写的问题写 []", "items": schema([]string{"label"}, map[string]any{
					"label": str("选项，几个字"), "description": str("选了会怎样，一句话")})},
			})},
		}),
		Run: askQuestions},

	{Name: reportTool, Description: "这一轮修改了工程文件时，结束前必须调用它汇报，改动才会提交。branch 是这次改动的英文简称；有确认的方案时，steps 与方案步骤一一对应、文字一致、全部 completed。不合格时按返回的原因修正后再调用。没有修改文件时不要调用。",
		Schema: schema([]string{"branch", "steps"}, map[string]any{
			"branch": str(fmt.Sprintf("2 到 5 个小写英文单词，用连字符连接，不超过 %d 个字符，例如 hud-score-size", wire.FeatureNameLimit)),
			"steps": map[string]any{"type": "array", "description": "没有方案时写 []", "items": schema([]string{"content", "status"}, map[string]any{
				"content": str("方案步骤的原文"), "status": map[string]any{"type": "string", "enum": []string{"completed"}}})},
		}),
		Run: reportWork},
}

// readConversation gives the messages without the fields only the page uses.
func readConversation(t *execution, ctx context.Context, args json.RawMessage) ([]map[string]any, error) {
	in, err := decode[struct {
		ConversationID uint64 `json:"conversationId"`
	}](args)
	if err != nil {
		return nil, err
	}
	data, err := t.studioAPI(ctx, http.MethodGet, "messages", url.Values{"conversation": {strconv.FormatUint(in.ConversationID, 10)}}, nil)
	if err != nil {
		return nil, err
	}
	var messages []struct {
		ID     uint64                      `json:"id"`
		Author struct{ Kind, Name string } `json:"author"`
		Text   string                      `json:"text"`
		Event  json.RawMessage             `json:"event"`
		Plan   json.RawMessage             `json:"plan"`
	}
	if err := sonic.Unmarshal(data, &messages); err != nil {
		return nil, err
	}
	out, err := sonic.Marshal(messages)
	return []map[string]any{textContent(string(out))}, err
}

func saveSkill(t *execution, ctx context.Context, args json.RawMessage) ([]map[string]any, error) {
	in, err := decode[map[string]any](args)
	if err != nil {
		return nil, err
	}
	method, path := http.MethodPost, "skills"
	if id := arg(in, "skillId"); id != "" {
		method, path = http.MethodPut, "skills/"+id
	}
	data, err := t.studioAPI(ctx, method, path, nil, pick("scope", "name", "description", "prompt")(in))
	return []map[string]any{textContent(string(data))}, err
}

// inspectGame asks the core for what an open play page sees inside the game; the screenshot comes back as an image.
func inspectGame(t *execution, ctx context.Context, _ json.RawMessage) ([]map[string]any, error) {
	data, err := t.studioAPI(ctx, http.MethodPost, "game-inspections", nil, map[string]any{})
	if err != nil {
		return nil, err
	}
	var seen map[string]any
	if err := sonic.Unmarshal(data, &seen); err != nil {
		return nil, err
	}
	screenshot, _ := seen["screenshot"].(string)
	delete(seen, "screenshot")
	text, err := sonic.MarshalString(seen)
	if err != nil {
		return nil, err
	}
	content := []map[string]any{textContent(text)}
	if screenshot != "" {
		content = append(content, map[string]any{"type": "image", "data": screenshot, "mimeType": "image/png"})
	}
	return content, nil
}

// reportWork checks the report against the confirmed plan and keeps it for the commit.
func reportWork(t *execution, _ context.Context, args json.RawMessage) ([]map[string]any, error) {
	report, err := decode[workReport](args)
	if err != nil {
		return nil, err
	}
	var entries []wire.PlanEntry
	if t.task.Input.Plan != nil {
		entries = t.task.Input.Plan.Entries
	}
	if err := checkWork(report, entries); err != nil {
		return nil, err
	}
	t.outputMu.Lock()
	t.report = &report
	t.outputMu.Unlock()
	return []map[string]any{textContent("汇报已记录，这一轮结束时会提交改动。")}, nil
}

// approve passes a write tool through the turn's permission mode; the author confirms the tools in alwaysAsk.
func (t *execution) approve(ctx context.Context, tool studioTool, args json.RawMessage) error {
	raw, err := sonic.Marshal(map[string]any{"toolCallId": "studio-" + rand.Text(), "title": "创作室：" + tool.Title, "kind": "other", "rawInput": args})
	if err != nil {
		return err
	}
	options := []acp.PermissionOption{
		{OptionId: "allow", Name: "允许", Kind: acp.PermissionOptionKindAllowOnce},
		{OptionId: "reject", Name: "拒绝", Kind: acp.PermissionOptionKindRejectOnce},
	}
	var res acp.RequestPermissionResponse
	if alwaysAsk[tool.Name] {
		res, err = t.askAuthor(ctx, options, raw, "")
	} else {
		res, err = t.permit(ctx, raw, options)
	}
	if err != nil {
		return err
	}
	if res.Outcome.Selected == nil || res.Outcome.Selected.OptionId != "allow" {
		return fmt.Errorf("作者没有允许「%s」。", tool.Title)
	}
	return nil
}

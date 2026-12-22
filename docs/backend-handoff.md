# 后端 Handoff：身份、插件、协作与 Harness

本文是第二、三阶段后端实现的交接说明，产品层面的取舍见 [PLAN.md](../PLAN.md)。前端已经按本文的接口和事件实现（`web/src/`），后端按本文实现后即可直接对接。

沿用现有约定：
- Gin 路由挂在 `/v1` 下，JSON 编解码走 Sonic。
- 响应统一为 `{"status","message","data"}`，`status` 与 HTTP 状态码一致，出错时 `data` 为 `null`。
- 错误用 `api.Problem` 定义为包级变量，消息用中文。
- 数据库通过 GORM 同时支持 SQLite 和 PostgreSQL，表在 `studio.Run` 里 `AutoMigrate`。
- 只处理本文列出的情况，其余情况返回错误，不做兜底、重试或降级。

## 1. 实例配置

`settings.Config` 扩展为下面的结构，严格解码，缺少必填项时启动失败。`config/studio.yaml` 和 `config/container.yaml` 同步补上新字段。

```yaml
listen: "0.0.0.0:8080"
dataDir: /data
pluginDir: /app/plugins
projectTemplate: /app/template
harnesses:
  - { id: local-dev, name: 本机 Harness }
registration: true
plugins:
  auth-github:
    allowedHosts: [github.com, api.github.com]
    config: { clientId: "...", clientSecret: "..." }
  ~auth-oidc:
    allowedHosts: [id.example.com]
    config: { issuer: "https://id.example.com", clientId: "...", clientSecret: "..." }
```

| 字段 | 含义 |
| --- | --- |
| `dataDir` | 项目仓库、试玩产物和画面截图的根目录。容器里对应命名卷 `/data`。 |
| `pluginDir` | 存放 `<插件名>.wasm` 的目录。 |
| `projectTemplate` | 新项目初始提交的模板目录，格式见第 5 节。 |
| `harnesses` | 允许连入的 Harness，`id` 唯一，`name` 用于展示。 |
| `registration` | 必填布尔值，是否开放自助注册，见 12.1。 |
| `plugins` | 键为插件名，前缀 `~` 表示跳过不加载。`config` 原样交给插件，`allowedHosts` 是该插件的出站 HTTP 白名单。 |

```go
type Config struct {
	Listen          string                  `yaml:"listen"`
	DataDir         string                  `yaml:"dataDir"`
	PluginDir       string                  `yaml:"pluginDir"`
	ProjectTemplate string                  `yaml:"projectTemplate"`
	Harnesses       []HarnessConfig         `yaml:"harnesses"`
	Plugins         map[string]PluginConfig `yaml:"plugins"`
}

type HarnessConfig struct {
	ID    string        `yaml:"id"`
	Name  string        `yaml:"name"`
	Scope *HarnessScope `yaml:"scope,omitempty"` // 见 14.11，缺省时服务所有人
}

type HarnessScope struct {
	Kind string `yaml:"kind"` // org | project | personal
	ID   uint64 `yaml:"id"`   // 组织、项目或作者的 ID
}

type PluginConfig struct {
	AllowedHosts []string       `yaml:"allowedHosts"`
	Config       map[string]any `yaml:"config"`
}
```

## 2. 启动顺序

`internal/studio.Run` 依次执行：
1. 打开数据库，`AutoMigrate` 第 3 节的全部模型。
2. 读取实例设置。
3. 为还没有仓库的已有项目补建仓库，见第 5 节。
4. 加载插件。对每个插件调用 `apply`，再检查它声明的依赖服务。任何一步出错，启动失败。
5. 注册路由：`/v1`、`/v1/plugins/<插件名>`、`/harness/v1`、`/git`、`/play`、`/p`，最后是浏览器界面。
6. 开始监听。

`web.RegisterRoutes` 保持现状。`/play`、`/p` 和 `/git` 不能与浏览器路由重叠。

## 3. 数据模型

JSON 结构字段使用 GORM 内置的 `serializer:json`，SQLite 与 PostgreSQL 都适用，不引入新依赖。

```go
// internal/auth
type Author struct {
	ID        uint64    `json:"id" gorm:"primaryKey"`
	Name      string    `json:"name" gorm:"not null"`
	CreatedAt time.Time `json:"createdAt"`
}

type Identity struct {
	ID       uint64 `gorm:"primaryKey"`
	AuthorID uint64 `gorm:"not null;index"`
	Provider string `gorm:"not null;uniqueIndex:provider_subject"`
	Subject  string `gorm:"not null;uniqueIndex:provider_subject"`
}

type Session struct {
	Token     string `gorm:"primaryKey"`
	AuthorID  uint64 `gorm:"not null;index"`
	CreatedAt time.Time
}

// internal/plugin
type PluginData struct {
	Plugin string `gorm:"primaryKey"`
	Key    string `gorm:"primaryKey"`
	Value  []byte `gorm:"not null"`
}

// internal/projects，在现有 Project 上增加
NextDraft uint64       `json:"-" gorm:"not null;default:1"`
CoverURL  string       `json:"coverUrl,omitempty" gorm:"not null;default:''"`
WorkDir   string       `json:"workDir" gorm:"not null;default:''"` // 见 4.2，空串用 Harness 自己的工作目录
Server    *wire.Remote `json:"server" gorm:"serializer:json"`      // 见 4.2，null 表示在 Harness 所在机器上运行

// internal/wire，项目的服务器和 Agent 的远程配置共用；settings.RemoteConfig 是它的别名
type Remote struct {
	Host    string `yaml:"host" json:"host"`
	Port    int    `yaml:"port" json:"port"`
	User    string `yaml:"user" json:"user"`
	WorkDir string `yaml:"workDir" json:"workDir"` // 可以 ~/ 开头
	Relay   bool   `yaml:"relay,omitempty" json:"relay,omitempty"` // 见 14.6，由 Harness 经 SSH 中转仓库
	// 以下见 14.13
	Password string `yaml:"password,omitempty" json:"password,omitempty"` // 用密码代替部署密钥，保存为 sealed:v1:<base64>
	Jumps    []Hop  `yaml:"jumps,omitempty" json:"jumps,omitempty"`       // 按顺序穿透的跳板机
	Sandbox  string `yaml:"sandbox,omitempty" json:"sandbox,omitempty"`   // 空为直接运行，docker | isolated
	Image    string `yaml:"image,omitempty" json:"image,omitempty"`       // sandbox 非空时必填
}

type Hop struct { // 没有 Password 时用部署密钥登录
	Host     string `yaml:"host" json:"host"`
	Port     int    `yaml:"port" json:"port"`
	User     string `yaml:"user" json:"user"`
	Password string `yaml:"password,omitempty" json:"password,omitempty"`
}

// internal/collab
type Message struct {
	ID        uint64      `json:"id" gorm:"primaryKey"`
	ProjectID uint64      `json:"-" gorm:"not null;index"`
	Author    MessageAuthor `json:"author" gorm:"serializer:json;not null"`
	ReplyToID *uint64     `json:"replyToId"`
	Text        string       `json:"text" gorm:"not null"`
	Parts       []string     `json:"parts" gorm:"serializer:json;not null;default:'[]'"` // agent 模式的 Agent 回复按工具调用分段，见 15.1；Text 是各段用空行连接的全文，其余消息为 [] 或 null
	Mode        *string      `json:"mode"`                                   // 作者消息：agent | plan（旧数据还有 discuss、execute）；agent 模式的 Agent 回复也为 agent，其余回复为 null
	Attachments []Attachment `json:"attachments" gorm:"serializer:json;not null"` // 见第 11.2 节，空为 []
	Targets     []TargetNote `json:"targets" gorm:"serializer:json;not null"` // 指哪改哪的各处目标，空为 []
	Plan      *Plan       `json:"plan" gorm:"serializer:json"`
	CreatedAt time.Time   `json:"createdAt"`
}

type MessageAuthor struct {
	Kind      string `json:"kind"`                // coauthor | agent
	Name      string `json:"name"`
	AuthorID  uint64 `json:"authorId,omitempty"`  // kind=coauthor
	HarnessID string `json:"harnessId,omitempty"` // kind=agent
	AgentID   string `json:"agentId,omitempty"`   // kind=agent
}

type Plan struct {
	State   string      `json:"state"` // planning | ready | failed
	Summary string      `json:"summary,omitempty"` // 整份方案的说明，Markdown
	Entries []PlanEntry `json:"entries"`
}

type PlanEntry struct {
	Content  string   `json:"content"`
	Priority string   `json:"priority"` // high | medium | low
	Status   string   `json:"status"`   // pending | in_progress | completed
	Detail   string   `json:"detail,omitempty"` // 这一步的具体做法，Markdown
	Files    []string `json:"files,omitempty"`  // 这一步会改动的文件
}

type Target struct {
	Kind      string        `json:"kind"` // element | object3d | region | file
	VersionID string        `json:"versionId"`
	Element   *ElementInfo  `json:"element,omitempty"`  // kind=element
	Object    *Object3D     `json:"object,omitempty"`   // kind=object3d，见 15.25
	Region    *Box          `json:"region,omitempty"`   // kind=region
	Elements  []ElementInfo `json:"elements,omitempty"` // kind=region：区域内的元素，最多 20 个
	Path      string        `json:"path,omitempty"`     // kind=file：仓库内相对路径
}

type TargetNote struct {
	Target        Target `json:"target"`
	Comment       string `json:"comment"`
	ScreenshotURL string `json:"screenshotUrl,omitempty"`
}

type Attachment struct { // 形态见第 11.2 节，按 Kind 只填对应字段
	Kind      string `json:"kind"` // image | upload | skill | file | link | asset
	Name      string `json:"name,omitempty"`
	URL       string `json:"url,omitempty"`
	ID        string `json:"id,omitempty"`
	VersionID string `json:"versionId,omitempty"`
	Path      string `json:"path,omitempty"`
	Plugin    string `json:"plugin,omitempty"`
	Source    string `json:"source,omitempty"`
	Title     string `json:"title,omitempty"`
}

type Box struct { // 百分比，相对试玩 iframe 的视口，0–100
	X, Y, Width, Height float64
}

type ElementInfo struct { // 前端从试玩 iframe 的 DOM 里读出
	Selector string `json:"selector"` // CSS 选择器路径，优先用 #id
	Tag      string `json:"tag"`
	Text     string `json:"text"` // textContent 前 200 字
	HTML     string `json:"html"` // outerHTML 前 2000 字
	Box      Box    `json:"box"`
	Point    *Point `json:"point,omitempty"` // 点中 canvas 时的位置 {x, y}，百分比，相对试玩 iframe 的视口
}

type Task struct {
	ID              uint64       `json:"id" gorm:"primaryKey"`
	ProjectID       uint64       `json:"-" gorm:"not null;index"`
	Kind            string       `json:"kind" gorm:"not null"` // discuss | plan | build | target | git
	HarnessID       string       `json:"harnessId" gorm:"not null"`
	AgentID         string       `json:"agentId" gorm:"not null"`
	MessageID       *uint64      `json:"messageId"`                // 进度写到这条 Agent 消息上，kind=git 时为 null
	Operation       string       `json:"operation,omitempty"`       // kind=git：rebase | cherry-pick | revert
	SubjectID       string       `json:"subjectId,omitempty"`       // kind=git：被操作的提交
	BaseVersionID   string       `json:"baseVersionId"`
	Branch          string       `json:"branch"`                    // kind≠plan：opengamebox-feat/<功能>-<n>，旧任务为 draft/<n>
	ExpectedTip     string       `json:"-"`                         // 推送前分支应有的值，空串表示分支尚不存在
	State           string       `json:"state" gorm:"not null"`     // queued | running | succeeded | failed
	ResultVersionID string       `json:"resultVersionId,omitempty"`
	ErrorMessage    string       `json:"errorMessage,omitempty"`
	Permission      *Permission  `json:"permission" gorm:"serializer:json"` // 等待作者批准的请求，同一时刻至多一个
	Question        *Question    `json:"question" gorm:"serializer:json"`   // Agent 正在等作者回答的问题，见 15.26
	CreatedAt       time.Time    `json:"createdAt"`
	UpdatedAt       time.Time    `json:"updatedAt"`
}

type Permission struct {
	RequestID string             `json:"requestId"`
	ToolCall  map[string]any     `json:"toolCall"` // ACP ToolCallUpdate 原样保存
	Options   []PermissionOption `json:"options"`
}

type PermissionOption struct {
	OptionID string `json:"optionId"`
	Name     string `json:"name"`
	Kind     string `json:"kind"` // ACP：allow_once | allow_always | reject_once | reject_always
}
```

版本元数据不单独建表，Git 是唯一来源：
- 当前版本就是 `refs/heads/main`。
- 功能分支就是 `refs/heads/opengamebox-feat/<功能>-<n>`，旧的草稿分支 `refs/heads/draft/<n>` 照常列出。
- 提交和任务的对应关系写在提交信息的 trailer `OpenGameBox-Task: <taskId>` 里。

## 4. 浏览器接口

除 `/v1/auth/*` 和插件路由外，以下接口都要求会话 Cookie，没有有效会话时返回 401。`{id}` 是项目编号，项目不存在时返回 404，提交不存在时返回 404。

### 4.1 身份

| 请求 | 说明 | 成功 |
| --- | --- | --- |
| `GET /v1/auth/entries` | 已加载插件登记的登录入口：`[{"plugin","id","label","kind","url","registerUrl"}]`。`kind` 为 `password` 时，`url` 是登录表单的提交地址，`registerUrl` 是注册表单的提交地址（插件没登记注册时省略）；为 `redirect` 时，`url` 是要跳转的地址。 | 200 |
| `GET /v1/auth/me` | 当前作者 `{"id","name"}`，无会话时 401。 | 200 |
| `POST /v1/auth/logout` | 删除服务端会话并清除 Cookie，`data` 为 `null`。 | 200 |
| `* /v1/plugins/<插件名>/<路径>` | 转给插件登记的路由，见第 6 节。 | 由插件决定 |

会话 Cookie 名为 `ogb_session`，值为 32 字节随机数的十六进制，`HttpOnly; SameSite=Lax; Path=/; Max-Age=34560000`（400 天，浏览器允许的上限），浏览器和桌面端重启后仍保持登录；服务端会话本身不过期。

### 4.2 项目

现有接口不变，`GET /v1/projects/{id}` 和 `POST /v1/projects` 的返回增加 `currentVersionId`（main 的完整哈希）和 `updatedAt`，`Project` 模型相应增加 `UpdatedAt`。

项目列表和详情的 `coverUrl` 是可选的相对地址。新建游戏用模板预览图；已有项目和导入的工程没有封面时不返回这个字段。

- `PUT /v1/projects/{id}/cover`：项目编辑或管理员直接发送图片文件作为请求体，支持 PNG、JPEG、WebP、GIF，最大 5 MB。成功返回 200 和更新后的 `Project`，格式或大小不符返回 400。
- `GET /v1/projects/{id}/cover`：按项目读取权限返回自选封面。每次上传后 `coverUrl` 带新的 `?v=` 参数。图片存放在 `{dataDir}/covers/{id}`，不加入 Git、导出包或 Agent 的对话附件。

`PATCH /v1/projects/{id}`：改游戏名，请求体为 `{"name":"雾岭信使"}`，去掉首尾空白后为空返回 400 `游戏名称不能为空。`，成功返回 200 和项目，并推送 `project.updated`。前端在页头点游戏名即可修改，页头的「已保存 · 时间」取项目、消息、任务、提交里最新的时间。创建项目时在同一个请求里建仓库并提交初始版本，任一步失败返回 500，已写入的数据库记录随事务回滚。

项目增加 `workDir`（字符串，默认空）：Harness 所在机器上这个项目的工作目录。`PATCH /v1/projects/{id}` 的请求体可以带 `name`、`workDir`、`server` 中的任意几项，只改带上的字段；三项都没有时返回 400 `请求里没有要修改的内容。`。`workDir` 去掉首尾空白后保存，空串表示用 Harness 自己的工作目录。主核心把它放进 `task.assign` 和 `terminal.start` 的 `workDir`（空时省略）。Harness 在该目录下放这个项目的 `repos/<项目>.git`、`tasks/<任务>`、`terminals/<终端>`，目录不存在时创建；不是这台机器上的绝对路径时任务失败，错误写明原因。`sandbox: remote` 的 Agent 仍用远程配置里的 `workDir`。前端在页头的「游戏设置」里修改。

项目增加 `server`（`{"host","port","user","workDir","relay"}` 或 `null`，`relay` 可省略，默认 `false`）：这个游戏在哪台服务器上运行。`PATCH /v1/projects/{id}` 带 `server` 对象时保存，前四项都要填、端口在 1 到 65535 之间，否则返回 400 `服务器需要填写主机、1 到 65535 的端口、用户和工作目录。`；带 `null` 时清除。主核心把它放进 `task.assign` 和 `terminal.start` 的 `server`。Harness 收到后不管 Agent 自己的 `sandbox`，按 `sandbox: remote` 用部署密钥经 SSH 在该服务器上运行 Agent 和终端，`workDir` 取 `server.workDir`；终端只能用 `bash`、`sh`。Agent 会话按运行位置区分，游戏换到服务器后，对话在服务器上新开会话，历史照常随任务带上。

### 4.3 Harness

管理员从 `GET /v1/harnesses` 还能看到各在线 runner 在首次 `hello` 里上报的 `build`，结构同 14.5。离线或旧版 runner 未上报时省略，不用主核心的版本代替。

`GET /v1/harnesses` 返回 `[{"id","name","online","registered","scope","agents":[{"id","name","skills":[{"id","name","description"}]}]}]`，`skills` 见第 11.3 节，`registered` 见 14.10，`scope` 见 14.11。带 `?projectId=` 时只列出为当前作者在这个项目上工作的 runner。`agents` 来自 Harness 连接时的 `hello`，离线的 Harness 返回空数组。还带 `gvisor`（`{"checks","installable","installing","error"}`，见 14.3），离线时 `checks` 为空数组。PLAN 中的 `/projects/{id}/harnesses` 改为这个全局接口，因为可用的 Harness 与项目无关。

### 4.4 消息与方案

`GET /v1/projects/{id}/messages`：按 `id` 升序返回全部消息。

`POST /v1/projects/{id}/messages`：作者发一条消息，`mode` 决定 Agent 怎么处理。

```json
{"text":"断桥太宽，想加一个二段跳。","mode":"plan","attachments":[],"harnessId":"local-dev","agentId":"claude","baseVersionId":"4c5d6e7…","plain":false}
```

`plain` 为 true 表示作者在用简易模式，`target` 任务的请求体同样可带，省略时为 false。主核心把它存在任务上，派发时写入 `Assignment.input.plain`，Harness 据此要求 Agent 用大白话回复，并把还是一整句想法的游戏名改短。确认方案后的 `build` 和压缩后自动继续的任务沿用原任务的值。

主核心在一个事务里写入作者消息、Agent 回复消息（`replyToId` 指向作者消息）和一个任务，然后把任务派给 Harness。附件的处理见第 11.2 节。

| mode | Agent 回复的 `plan` | 任务 | 说明 |
| --- | --- | --- | --- |
| `agent` | `null` | `kind=build` | 直接对话。Agent 在执行模式下回复，需要时修改工程。回复文字流式写入 Agent 回复，Agent 推送计划时主核心补上 `{"state":"ready","entries":[…]}`。分支按第 5.3 节确定。工作树没有改动时 Harness 不提交，任务成功且没有 `resultVersionId`，也不写 `commit` 系统消息。 |
| `plan` | `{"state":"planning","entries":[]}` | `kind=plan` | 先出方案，作者确认后再用 `build` 任务制作。 |

不再接受 `discuss` 和 `execute`。指哪改哪（`target`）的作者消息同样记为 `agent`，工作树没有改动时同样不提交。

返回 201：

```json
{"status":201,"message":"Created","data":{"message":{…},"reply":{…},"task":{…}}}
```

| 错误 | 状态 |
| --- | --- |
| `text` 为空 | 400 `请写下想改什么。` |
| Harness 不在配置里，或该 Harness 没有这个 Agent | 400 `所选的 Agent 不可用。` |
| Harness 离线 | 409 `所选的 Harness 未连接。` |
| `baseVersionId` 不是本项目的提交 | 404 `未找到该版本。` |

### 4.5 任务

`GET /v1/projects/{id}/tasks`：按 `id` 升序返回全部任务。

`POST /v1/projects/{id}/tasks`：根据 `kind` 分三种请求体。主核心先按第 5.3 节确定 `branch` 和 `expectedTip`，再写入任务并派发，返回 201 和任务。

| kind | 请求体 | 说明 |
| --- | --- | --- |
| `build` | `{"kind":"build","messageId":19,"baseVersionId":"…"}` | 确认一条方案。`messageId` 必须是 `plan.state=ready` 的 Agent 消息，Harness 和 Agent 沿用这条消息的。同一条方案只能确认一次，重复确认返回 409 `这份方案已经开始制作。`。 |
| `target` | `{"kind":"target","text":"","harnessId":"…","agentId":"…","targets":[{"target":{…},"comment":"这块平台挪高一点","screenshot":"<base64 PNG>"}],"attachments":[]}` | 指哪改哪，一次可以指定多处，每处带一条批注。`text` 是整体补充，可以为空，但 `text` 和所有 `comment` 不能同时为空（400 `请写下要怎么改。`）。各处的 `target.versionId` 必须相同。主核心写入一条带 `targets` 的作者消息（`mode=agent`）和一条 Agent 回复消息（`plan.state=ready`，条目由 Harness 运行时推送）。直接发送时以 `target.versionId` 为起点。待发队列可另传 `baseVersionId` 作为制作起点，截图和文件引用仍指向原版本。`element`、`object3d` 和 `region` 目标的 `screenshot` 是前端从游戏 canvas 裁出的目标区域；目标区域里没有 canvas 时省略。每处的截图存到 `{dataDir}/targets/{taskId}-{序号}.png`，消息里的 `targets[]` 保存为 `{"target","comment","screenshotUrl"}`。`kind=file` 时 `path` 必须存在于该提交中，否则 404。 |
| `git` | `{"kind":"git","operation":"rebase","subjectId":"…","baseVersionId":"…","harnessId":"…","agentId":"…"}` | 不经过 AI 的 git 操作，Agent 只在出现冲突时使用。前置条件见下表，不满足时返回 409 并给出原因。 |

| operation | 前置条件 |
| --- | --- |
| `rebase` | `subjectId` 是某条功能分支或草稿分支的最新提交，且 main 不是它的祖先。 |
| `cherry-pick` | `subjectId` 不在 `baseVersionId` 的历史里，且不是初始提交。 |
| `revert` | `subjectId` 在 `baseVersionId` 的历史里，且不是初始提交。 |

`POST /v1/projects/{id}/permissions/{requestId}`：作者回复权限请求，请求体为 `{"optionId":"allow_once"}`。`requestId` 必须等于某个 `running` 任务当前的 `permission.requestId`，`optionId` 必须在 `options` 里。主核心清空该任务的 `permission`，把选择发给 Harness，返回 200 和任务。

### 4.6 版本

`GET /v1/projects/{id}/versions` 返回：

```json
{"currentVersionId":"…","commits":[{"id":"…","parents":["…"],"branch":"draft/2","message":"雾再浓一点","createdAt":"…","changedFiles":[{"path":"src/player.ts","added":38,"removed":6}],"playable":true,"taskId":25}]}
```

- 按 `git log --topo-order --all` 的顺序返回，泳道由前端计算。
- `branch` 的取值：只有当提交可以从某个草稿分支到达、但不能从 main 到达时，才填该分支名，否则为 `null`。
- `changedFiles` 取自该提交与第一个父提交之间的 `git diff --numstat`，初始提交为 `[]`。
- `playable` 表示 `{dataDir}/artifacts/{id}/{commit}/index.html` 是否存在。
- `taskId` 取自提交信息里的 trailer，初始提交为 `null`。

`GET /v1/projects/{id}/versions/{versionId}` 返回单个提交，字段同上。

`PUT /v1/projects/{id}/current-version`：合并到 main，请求体为 `{"versionId":"…"}`。
- 先执行 `git merge-base --is-ancestor <main> <versionId>`，不成立时返回 409 `这个分支落后 main，需要先 rebase。`。
- 再执行 `git update-ref refs/heads/main <versionId> <旧 main>`。这一步是比较并交换，失败时同样返回 409。
- 成功后删除最新提交等于 `versionId` 的草稿分支，返回 `{"currentVersionId":"…"}`。
- `versionId` 已经是 main 时直接返回成功。

### 4.7 试玩

`GET /play/{projectId}/{versionId}/{path...}` 以静态文件形式返回 `{dataDir}/artifacts/{projectId}/{versionId}/` 下的内容，路径为空时返回 `index.html`。前端在试玩面板用 iframe 加载它，访问规则见 15.21。产物和页面同源，所以画面截图可以直接从游戏的 canvas 读取。

### 4.8 实时事件

`GET /v1/projects/{id}/events` 是 WebSocket 连接（`golang.org/x/net/websocket`），主核心单向推送 `{"type","data"}` 帧。数据库事务提交之后才推送。

| type | data | 前端处理 |
| --- | --- | --- |
| `message.created`、`message.updated` | 完整消息 | 更新 `messages` 查询 |
| `message.appended` | `{"id","conversationId","seq","text","part","parts"}`：Agent 流式输出的一段文字。`text` 追加到消息的 `text`；`parts` 是追加后的段数，比本地多一段时先补一个空段，再把 `part` 追加到最后一段 | `seq` 等于本地 `streamed + 1` 时应用；不大于 `streamed` 时忽略；跳号时重新读取该对话的消息 |
| `task.created`、`task.updated` | 完整任务 | 更新 `tasks` 查询 |
| `task.stream` | `{"taskId","update"}`，`update` 是 ACP `session/update` 的 `update` 原文，`agent_message_chunk` 除外（改由 `message.appended` 推送） | 工具调用写入「日志」面板，不持久化 |
| `versions.changed` | `{}` | 重新读取 `versions` |
| `main.updated` | `{"currentVersionId"}` | 更新页头和版本图 |
| `project.updated` | 完整项目 | 更新页头的游戏名 |
| `terminal.created`、`terminal.updated` | 完整终端 | 更新终端面板 |
| `terminal.output` | `{"terminalId","data"}` | 追加到对应终端的输出 |
| `harnesses.changed` | `{}` | runner 连上、断开或 Agent 列表变化时推给所有打开的项目，前端重新读取 `GET /v1/harnesses`，不用刷新页面 |
| `view.switch` | `{"versionId","authorId"}` | `POST /v1/projects/{id}/view {"versionId"}` 推送（Agent 的 `switch_view` 经作者同意后调用），`authorId` 是发起请求的作者，只有这位作者的页面切到这个版本 |
| `game.inspect` | `{"requestId"}` | Agent 调用 `inspect_game` 时推送，见 15.22；试玩面板里正在跑游戏的页面回答 |

每个项目在内存里维护一组订阅者，连接断开就移除。日志面板只显示连接期间收到的内容，刷新后为空。

## 5. 项目仓库

### 5.1 存放与访问

| 路径 | 内容 |
| --- | --- |
| `{dataDir}/repos/{projectId}.git` | bare 仓库，`git config http.receivepack true` |
| `{dataDir}/artifacts/{projectId}/{commit}/` | 该提交的可试玩产物 |
| `{dataDir}/covers/{projectId}` | 自选项目封面 |
| `{dataDir}/targets/{taskId}.png` | 指哪改哪的画面截图 |

主核心通过 `os/exec` 调用 `git` 命令。`/git/` 前缀下用标准库 `net/http/cgi` 运行 `git http-backend`，环境变量为 `GIT_PROJECT_ROOT={dataDir}/repos` 和 `GIT_HTTP_EXPORT_ALL=1`，Harness 通过它 clone、fetch 和 push。按约定，Harness 只推送 `refs/heads/draft/*`，main 只由主核心修改。容器基础镜像因此从 `scratch` 改为带 `git` 的 alpine。

### 5.2 初始提交

`projectTemplate` 目录下必须有：
- `opengamebox.yaml`，内容为 `build: [npm, run, build]` 和 `output: dist` 这类构建命令与产物目录。
- 构建好的产物目录。

建项目时，主核心依次执行：
1. `git init --bare`。
2. 在临时工作树里复制模板、提交到 main，提交说明为「初始工程」，作者为 `openGameBox <studio@opengamebox.local>`，然后推回仓库。
3. 把模板中的产物目录复制到该提交的 artifacts 目录。

启动时，为还没有仓库的已有项目做同样的初始化。

### 5.3 分支规则

主核心在创建任务时确定分支，并写入任务：

| 情况 | `branch` | `expectedTip` |
| --- | --- | --- |
| 起点是某条功能分支（或旧的草稿分支）的最新提交 | 该分支 | 起点哈希 |
| 起点是 main、历史提交，或分支中间的提交 | 主核心只把 `NextDraft` 加一、预留编号（`branch` 为空，`task.assign` 带 `branchNumber`），分支名由 Agent 的结构化汇报决定，见第 15.12 节；git 操作为 `opengamebox-feat/<operation>-<提交前 7 位>-<编号>`，作者直接编辑文件为 `opengamebox-feat/file-edit-<编号>` | 空串 |
| `rebase` | 被操作提交所在的分支 | 该分支当前的最新提交 |

| 任务类型 | 起点 |
| --- | --- |
| `build` | `baseVersionId` |
| `target` | 直接发送用 `target.versionId`，排队续作时用请求中的 `baseVersionId` |
| `cherry-pick`、`revert` | `baseVersionId` |
| `rebase` | main |

Harness 推送时使用 `git push --force-with-lease=refs/heads/<branch>:<expectedTip> origin HEAD:refs/heads/<branch>`。两个任务同时写同一分支时，后一个推送会失败，该任务以 `failed` 结束。

## 6. 插件宿主

`internal/plugin` 使用 `github.com/extism/go-sdk`，每个插件一个 `extism.Plugin` 实例和一把互斥锁，所有调用串行执行。Manifest 的写法如下：
- `Wasm` 为 `{pluginDir}/<名字>.wasm`。
- `AllowedHosts` 取自配置。
- `Config` 为 `{"config": <配置序列化后的 JSON 字符串>}`。

启动时调用插件导出的 `apply`。只有在 `apply` 期间，下列宿主函数里的登记类调用才有效；`apply` 返回后再调用，宿主报错。

| 宿主函数 | 输入（JSON） | 输出 |
| --- | --- | --- |
| `ctx_inject` | `["store","auth"]` | 无。依赖的服务不存在时 `apply` 失败，主核心启动失败。 |
| `ctx_route` | `{"method":"POST","path":"/login","export":"login"}` | 无 |
| `ctx_login_entry` | `{"id":"local","label":"账号密码","kind":"password","path":"/login","registerPath":"/register"}` | 无。`url` 和 `registerUrl` 由宿主拼成 `/v1/plugins/<名字><path>`，`registerPath` 可省略。 |
| `store_get` | `{"key":"user:alice"}` | `{"value":"<base64>"}`，键不存在时为 `{"value":null}` |
| `store_put` | `{"key":"…","value":"<base64>"}` | 无 |
| `store_delete` | `{"key":"…"}` | 无 |
| `auth_sign_in` | `{"provider":"github","subject":"12345","name":"阿岚"}` | `{"authorId":7}`。宿主找到或创建身份和作者，签发会话，并在当前请求的响应上设置 Cookie。只能在路由处理函数里调用。 |

插件路由的调用方式：宿主把请求编码为 `{"method","path","query":{…},"headers":{…},"body":"<base64>"}` 传给登记的导出函数，函数返回 `{"status":302,"headers":{"Location":"/"},"body":"<base64>"}`，宿主按此写出 HTTP 响应。插件路由的响应不套用 `status/message/data` 格式。

账号密码登录不是插件，内置在 `internal/auth/local.go`，见 12 和 12.1。

首批插件放在 `plugins/<名字>/`，每个是一个 Rust crate，使用 `extism-pdk`，编译目标为 `wasm32-unknown-unknown`：

| 插件 | 路由 | 要点 |
| --- | --- | --- |

| `auth-github` | `GET /start`、`GET /callback` | 授权码流程。`state` 存在 `store` 的 `state:<值>` 键下，回调时校验后删除。用 `GET https://api.github.com/user` 返回的 `id` 作为 `subject`。 |
| `auth-oidc` | `GET /start`、`GET /callback` | 读取 `{issuer}/.well-known/openid-configuration`，走授权码加 PKCE 流程，`code_verifier` 与 `state` 一起存在 `store` 里。校验 ID Token 的签名、`iss`、`aud` 和 `exp`，以 `sub` 作为 `subject`。 |

## 7. Harness 协议

Harness（runner）用 `GET /harness/v1/connect?id=<harnessId>` 建立 WebSocket 连接。`id` 不在配置里时拒绝；还没注册（14.10）时返回 401 `这个 Harness 还没有注册，请在它的机器上运行 opengamebox-runner register。`。连接建立后先认证：主核心发 `challenge {"challenge":"<32 字节随机数，base64>"}`，runner 回 `auth {"answer":"<base64>"}`，即用自己的长期密钥对挑战做 AES-256-GCM 加密（随机 12 字节 nonce 放在密文前，附加数据为 `challenge:<harnessId>`）；主核心解开后与挑战比对，不一致就断开。认证通过后才收 `hello`，同一 `id` 已有连接时关闭旧连接。双方都发送 `{"type","data"}` 帧。

### 7.1 Harness → 主核心

连接非本机回环地址时，runner 每 45 秒发送一个标准 WebSocket Ping，避免公开隧道在空闲时断开。Pong 由 WebSocket 库处理，不增加业务消息类型。

| type | data | 主核心处理 |
| --- | --- | --- |
| `hello` | `{"agents":[{"id":"claude","name":"Claude Code","skills":[…]}],"build","platform","sandboxes","shells","installed","gvisor","configId"}`，后几项见 11.7、14.3、14.4、14.5 | 记录在线状态和 Agent 列表，然后补发该 Harness 所有 `queued` 状态的任务。`build`、`installed` 和 `gvisor` 只在连上后的第一个 `hello` 里带，主核心保留到断开。 |
| `gvisor.result` | `{"sandboxes","gvisor","error"}` | 一键安装 gVisor 结束（14.3）。更新在线信息里的 `sandboxes` 和 `gvisor`；`error` 非空时记下原因，成功时重新下发 `config`，让选了 gVisor 的 Agent 重新探测。 |
| `task.started` | `{"taskId"}` | 任务改为 `running`，推送 `task.updated`。 |
| `task.update` | `{"taskId","update"}`，`update` 是 ACP 的 `SessionUpdate` | 按类型处理，见下表；除 `agent_message_chunk` 外同时向页面推送 `task.stream`。 |
| `permission.request` | `{"taskId","requestId","toolCall","options"}` | 写入任务的 `permission`，推送 `task.updated`。 |
| `task.finished` | `{"taskId","versionId","branch"}` 或 `{"taskId","error"}`；`branch` 只在任务新开功能分支时带，见 15.12 | 见下文。 |

`task.update` 的处理：

| `update.sessionUpdate` | 处理 |
| --- | --- |
| `agent_message_chunk` | 追加到回复消息上（`plan` 任务追加到 `text`；制作中的回复追加到 `parts`，Agent 模式的回复同时追加到 `text`），先只改主核心内存里的这条消息，推送 `message.appended`，消息的 `streamed` 加一。下一次 `tool_call`、`plan` 或任务结束时整条写库；任务结束时 `streamed` 归零并推送 `message.updated`。任务进行中 `GET …/messages` 和公开对话返回内存里的最新内容。 |
| `plan` | 任务有 `messageId` 时，用 `entries` 整体替换该消息上的 `plan.entries`，推送 `message.updated`。 |
| 其他 | 只转发，不持久化。 |

`task.finished` 的处理：
- **`plan` 任务成功**：把回复消息的 `plan.state` 改为 `ready`，任务改为 `succeeded`。
- **其他任务成功**：主核心先校验三件事：
  - `refs/heads/<branch>` 指向 `versionId`。
  - 提交信息里有 `OpenGameBox-Task: <taskId>`。
  - 产物已上传。

  校验通过后，任务改为 `succeeded`，填入 `resultVersionId`，推送 `task.updated` 和 `versions.changed`。任一项不满足就改为 `failed`。
- **失败**：任务改为 `failed` 并写入 `errorMessage`。`plan` 任务失败时，`plan.state` 同时改为 `failed`。

Harness 断开时，它名下所有 `running` 的任务都改为 `failed`，`errorMessage` 为「Harness 连接中断」。

### 7.2 主核心 → Harness

`task.assign`：

```json
{"type":"task.assign","data":{
  "id":24,"kind":"build","projectId":7,"agentId":"claude",
  "repo":"/git/7.git","baseVersionId":"4c5d6e7…","branch":"","branchNumber":3,"expectedTip":"",
  "workDir":"D:\\games\\fog",
  "server":{"host":"build.example.com","port":22,"user":"deploy","workDir":"~/opengamebox"},
  "assets":[{"name":"雾岭.png","kind":"image","url":"/v1/assets/5/file"}],
  "input":{…}
}}
```

`branch` 为空时带 `branchNumber`，新分支名由 Agent 的结构化汇报决定（5.3、15.12）。`assets` 只在 `build` 和 `target` 任务里带，见 14.12，为空时省略。

`workDir` 和 `server` 取自项目（4.2），为空时省略。有 `server` 时 Harness 把该 Agent 当作 `sandbox: remote`、`remote` 为 `server` 来运行；否则在 `workDir`（缺省为 Harness 自己的工作目录）下准备仓库和工作树。

| kind | input |
| --- | --- |
| `discuss` | 同 `plan`。 |
| `plan` | `{"text","attachments":[…],"history":[{"author":"coauthor","text":"…"}]}`，`attachments` 见第 11.2 节。`history` 是本项目按时间排列的全部消息，用于 Agent 不支持 `session/load` 时重建上下文。 |
| `build` | `{"request","attachments":[…],"plan":{"entries":[…]}}`。`mode=agent` 时没有 `plan`，Harness 只发原话，并说明需要时才改动工程。 |
| `target` | `{"text","targets":[{"target":{…},"comment","screenshotUrl":"/harness/v1/tasks/24/screenshots/1"}],"attachments":[…]}`，没有截图的那一处没有 `screenshotUrl`。提示词按序号列出各处目标和批注。 |
| `git` | `{"operation","subjectId"}` |

`permission.answer`：`{"taskId","requestId","optionId"}`，Harness 原样回给 Agent。

### 7.3 Harness 用到的 HTTP 接口

公网和内网的 `GET /harness/v1/connect` 都走第 7 节的注册密钥挑战应答，不需要浏览器 Cookie。认证后，主核心在 `task.assign` 和 `terminal.start` 中分别下发 `transfer` 字符串。runner 通过 `Authorization: Bearer <transfer>` 请求下表中的资源。Git 只在本次命令的 `http.<仓库地址>.extraHeader` 里使用它，`origin` 不带凭据。

凭据绑定当前连接和项目。任务只能读该项目的附件、访问本任务的截图和产物接口；只有制作、批注修改和 Git 操作任务能推送。作者终端只能拉取所属项目的 Git 仓库。任务结束、终端退出或连接断开后对应凭据失效。凭据无效返回 401，超出范围返回 403，其他项目的附件返回 404。`Host` 或 `X-Forwarded-Host` 匹配隧道域名或固定 `shareUrl` 时，不带 runner 凭据的 HTTP 请求仍需浏览器登录。

| 请求 | 说明 |
| --- | --- |
| `GET /harness/v1/attachments/{file}` | 下载消息或项目的图片、上传文件。 |
| `GET /harness/v1/tasks/{taskId}/screenshot` | 返回任务截图。 |
| `GET /harness/v1/tasks/{taskId}/screenshots/{序号}` | 返回该处目标的 PNG。 |
| `PUT /harness/v1/tasks/{taskId}/artifact?versionId=…` | 请求体为构建产物目录的 tar.gz，主核心解压到 `{dataDir}/artifacts/{projectId}/{versionId}/`。`versionId` 必须是推到该任务分支上的提交。 |
| `/git/{projectId}.git/…` | Git smart HTTP。 |

### 7.4 Harness 执行一次任务

下面是最初的 Harness 配置格式，Agent 部分后来移到了实例设置（14.4），runner 自己的配置见 14.10：

```yaml
core: http://127.0.0.1:8080
id: local-dev
workDir: /var/lib/opengamebox-harness
agents:
  claude:
    name: Claude Code
    command: [claude-code-acp]
    sandbox: isolated
    image: ghcr.io/example/claude-code-acp:1
    permission: allow
    modes: { plan: plan, execute: default }
```

`modes` 把规划和执行映射到该 Agent 的 ACP 模式 ID。`sandbox: isolated` 时必须提供 `image`，在 gVisor 中运行。

| 步骤 | 做法 |
| --- | --- |
| 1. 准备仓库 | 第一次遇到某个项目时，`git clone --bare` 到 `{workDir}/repos/{projectId}.git`；之后每次任务先 fetch。`{workDir}` 是 `task.assign` 带的项目目录，没有时用 Harness 配置的 `workDir`。 |
| 2. 工作树 | `git worktree add --detach {workDir}/tasks/{taskId} <baseVersionId>`，目录不存在时先创建。项目在服务器上运行时改为在 `server.workDir/{projectId}-{taskId}` 下 `git clone`，`relay` 为 `true` 时改由 Harness 经 SSH 推过去，见 14.6。 |
| 3. 拉起 Agent | `local` 时直接运行 `command`，cwd 为工作树。`isolated` 时运行 `podman run --rm -i --runtime=runsc -v <工作树>:/workspace -w /workspace <image> <command>`，cwd 为 `/workspace`。stdin/stdout 走 ACP，使用 `coder/acp-go-sdk`。 |
| 4. 会话 | 每个对话的每个 Agent 对应一个 ACP 会话，按 `<conversationId>/<agentId>` 记在内存里；项目在服务器上运行时键后再加 `@<user>@<host>:<port>`，换运行位置后新开会话。Agent 支持 `session/load` 时恢复原会话，否则新建会话，并把 `history` 放进第一次 prompt。 |
| 5. 执行 | 见下表。 |
| 6. 提交 | `plan` 之外的任务：`git add -A`，再 `git commit -m "<说明>" --trailer "OpenGameBox-Task: <taskId>"`。提交说明：`build` 用 `request`，`target` 用 `text`，`git` 用 git 自己生成的说明。 |
| 7. 构建与上传 | 按工作树里的 `opengamebox.yaml` 运行 `build`，按第 5.3 节推送草稿分支，再把 `output` 目录打成 tar.gz 上传。主核心按第 7.3 节校验分支上的提交。 |
| 8. 结束 | 发送 `task.finished`，删除工作树。 |

| kind | 执行 |
| --- | --- |
| `discuss`、`plan` | `session/set_mode` 切到 `modes.plan`，发送 `session/prompt`。所有 `session/request_permission` 一律以 `reject_once` 回复。`discuss` 不需要计划条目，只回传文字。 |
| `build` | 切到 `modes.execute`，提示词为已确认方案的 `entries` 加上原需求。 |
| `target` | 切到 `modes.execute`。文件目标作为 `resource_link` 内容块。元素目标把 `selector`、`tag`、`html` 写进提示词；区域目标写入区域和其中各元素的这些信息。有截图时下载后作为 `image` 内容块。提示词要求只改目标处。 |
| `git` | 不调用 Agent，直接执行 `git rebase`、`git cherry-pick` 或 `git revert`。有冲突时切到 `modes.execute`，把冲突文件作为 `resource_link` 交给 Agent 解决，然后 `git add -A`，再执行该操作的 `--continue`。 |

执行阶段的权限请求按 `permission` 策略处理：
- `allow`：选第一个 `allow_once` 选项。
- `rules`：按 `kind` 和路径或命令前缀匹配规则，命中就允许，否则选 `reject_once`。
- `ask`：发送 `permission.request` 给主核心，等待 `permission.answer`。

ACP 推送的 `session/update` 原样作为 `task.update` 转给主核心。

## 8. 新增依赖

引入前确认所选版本发布至少 7 天。

| 依赖 | 用途 | 位置 |
| --- | --- | --- |
| `github.com/extism/go-sdk` | 运行 WASM 插件 | 主核心 |
| `golang.org/x/net/websocket` | 浏览器事件和 Harness 连接 | 主核心、Harness |
| `github.com/coder/acp-go-sdk` | ACP Client | Harness |
| `git` 命令 | 仓库操作和 smart HTTP | 主核心镜像（alpine）、Harness 所在机器 |
| `extism-pdk` 等 crate | 登录插件 | `plugins/` |
| `golang.org/x/crypto/argon2` | 账号密码登录的密码哈希 | 主核心 |
| `github.com/aymanbagabas/go-pty` | 作者终端的伪终端（pty、ConPTY） | Harness |
| `@xterm/xterm`、`@xterm/addon-fit` | 终端模拟器 | 前端 |
| `runsc`、`podman` | 隔离运行 | Harness 所在机器，仅 `sandbox: isolated` 需要 |
| `github.com/egoist/mygo` v0.10.0 | 桌面端窗口和打包，要求 Go 1.27.3 及以上 | 桌面端 |

## 9. 实施顺序与验收

| 步骤 | 交付 | 验收 |
| --- | --- | --- |
| 1. 配置与仓库 | 扩展设置，建项目时初始化仓库，`/play`，`GET /versions`，`PUT /current-version` | 新建项目后能玩到初始工程。手动在仓库里造一个 draft 分支，接口能列出它并合并；用落后的分支合并时返回 409。 |
| 2. 身份与插件 | `internal/auth`、`internal/plugin`，以及两个登录插件 | 三种方式都能登录，`/auth/me` 返回作者，退出后返回 401。在 YAML 里给 `auth-github` 加上 `~` 前缀并重启后，`/auth/entries` 只剩两个入口。 |
| 3. 消息与任务 | `internal/collab`、`/events`、Harness 连接与派发 | 用一个按协议回放固定数据的假 Harness，跑通 plan → ready → build → succeeded，页面能收到事件。断开 Harness 后，运行中的任务变为 `failed`。 |
| 4. Harness | `cmd/harness`，含 ACP、两种运行方式和三种权限策略 | 对应 PLAN 第三阶段的验收场景：只出方案时不改文件，制作后能试玩并合并，gVisor 下宿主机除 Agent 凭据目录外不留残留，`ask` 策略下作者批准后任务继续，rebase、cherry-pick、revert 不调用 Agent。 |

## 10. 前端对接要点

| 原型 | 改为 |
| --- | --- |
| `Commit`、`rootCommit`、`newHash` | `GET /versions` 返回的 `commits`，`currentVersionId` 即 main |
| `samplePlan`、`planMs`，以及 `setTimeout` 模拟的进度 | `POST /messages` 加上 `message.updated` 事件 |
| `build()` | `POST /tasks` 的 `build`、`target` 两种请求 |
| `rebase`、`cherryPick`、`revert` | `POST /tasks` 的 `git` 请求 |
| `merge()` | `PUT /current-version` |
| 试玩画面占位 | `<iframe src="/play/{projectId}/{versionId}/">` |
| 指哪改哪 | 元素选择和区域圈选，截图从 iframe 里的 canvas 裁出，作为 `screenshot` 提交 |
| 日志 | `task.stream` 事件 |
| HEAD | 仍然只在前端保存，不写入后端 |

### 10.1 前端控件约定（后端返回的数据要能套进这些控件）

前端统一使用以下控件，不使用浏览器原生的勾选框、单选框和下拉框。后端接口里的枚举值和布尔值都按这里的方式展示，新增设置项时请沿用。

| 场景 | 控件 | 位置 | 说明 |
| --- | --- | --- | --- |
| 开关（布尔） | `Switch` | `web/src/controls.tsx` | 40×24 圆角轨道，开启时天蓝底，圆点滑过去。 |
| 少量互斥选项（不超过 4 个） | `Choice` | `web/src/controls.tsx` | 胶囊分段按钮，选中块是带轻阴影的白色块，滑动切换；选项可以单独禁用并给出提示。 |
| 较长列表、带说明的选项 | `Picker` | `web/src/Picker.tsx` | Material 3 菜单，支持分组、说明文字、在线状态和键盘方向键。 |
| 图标按钮的名称 | `data-tip` | `web/src/Tooltip.tsx` | 悬停或聚焦显示提示，不用 `title`。 |
| 图标 | Lucide | `lucide-react@1.82.0` | 统一 16 到 18px。 |

因此后端返回的选项都要带上 `id` 和面向作者的中文 `name`，例如 `agents[].modes: [{"id","name"}]`，前端直接拿来渲染，不在前端里翻译。

## 11. 第二轮补充

前端已按本节实现，代码在 `web/src/`：`api.ts` 是全部类型和请求，`Composer.tsx` 是方案区输入框，`pick.tsx` 是元素选择，`terminal.tsx` 是终端。

### 11.1 对话模式

见第 4.4 节。前端在输入框下方切换「Agent / 计划」，选择保存在浏览器本地；指定了目标时固定为 Agent。

### 11.2 附件

作者消息和 `target` 任务都可以带 `attachments`，前端提交的形态：

| kind | 提交 | 主核心保存为 | 交给 Harness |
| --- | --- | --- | --- |
| `image` | `{"kind":"image","name","mime","data":"<base64>"}`，单张不超过 5 MB | 写到 `{dataDir}/attachments/{messageId}-{序号}.{扩展名}`，消息里改存 `{"kind":"image","name","url":"/v1/projects/{id}/attachments/{文件名}"}` | `{"kind":"image","name","url":"/harness/v1/attachments/{文件名}"}`，Harness 下载后作为 ACP `image` 内容块 |
| `skill` | `{"kind":"skill","id","name"}` | 原样 | 原样，Harness 在提示词开头写 `/<id>` |
| `file` | `{"kind":"file","versionId","path"}` | 原样，`path` 必须存在于该提交 | 原样，Harness 作为 `resource_link` |
| `link` | `{"kind":"link","source":"figma","url","title"}` | 原样 | 原样，Harness 按第 11.4 节写进提示词 |
| `upload` | `{"kind":"upload","name","mime","data"}`，图片以外的任意文件，见 14.8 | 同 `image` | 同 `image`，Harness 下载后作为 ACP `resource` 内容块 |
| `asset` | `{"kind":"asset","id","name"}`，见 14.12 | 核对素材在这个项目的可用范围内，保存为 `{"kind":"asset","id","name","url":"/v1/assets/{id}/file"}` | 原样，Harness 自己下载到附件目录，在提示词里写明文件位置，见 14.12 |

新增接口：
- `GET /v1/projects/{id}/attachments/{文件名}` 返回图片。
- `GET /harness/v1/attachments/{文件名}` 供 Harness 下载。
- `GET /v1/projects/{id}/versions/{versionId}/files` 返回该提交的全部文件路径（`git ls-tree -r --name-only`），用于选择工程文件。
- `GET /v1/projects/{id}/compare?base={versionId}&head={versionId}`：返回 `{"files":[{"path","added","removed","patch"}]}`，即 `git diff --numstat` 和 `git diff -U3 <base>...<head>` 按文件拆开的结果，`patch` 从第一个 `@@` 行开始。前端「查看改动」弹窗先展示差异，作者确认后再把文件加入对话或设为修改目标。二进制文件的 `patch` 为空串。
- `PUT /v1/projects/{id}/versions/{versionId}/files/{path...}`：作者在文件页直接编辑并保存，请求体 `{"content","message"}`。主核心不经过 Harness，直接用 git 底层命令在 `versionId` 之上生成一次提交（`hash-object -w`、`read-tree`、`update-index --cacheinfo`、`write-tree`、`commit-tree`），提交信息为 `message`，作者为当前作者。分支按 5.3 规则：`versionId` 是某条功能分支的最新提交时提交到该分支，否则新开 `opengamebox-feat/<提交信息前 20 个字>-<n>`；用 `update-ref` 做比较并交换，失败时返回 409 `这个分支刚被更新，请刷新后再保存。`。成功后推送 `versions.changed`，并写一条 `commit` 系统消息到最近活跃的对话，返回 `{"versionId","branch"}`。
- `POST /v1/projects/{id}/versions/{versionId}/changes`：文件树里的操作，请求体 `{"message","changes":[…]}`，全部改动生成一次提交，分支、系统消息和返回值同上一条。每项 `op` 为：`put`（`path`、`data` 为 base64，新建、上传或覆盖，`executable` 可选）、`delete`（文件，或文件夹下的全部文件）、`mode`（`executable` 为 true 或 false，改 100755 和 100644）、`move`（`to`，改名或移动文件或文件夹）、`copy`（`to`）。空文件夹存成 `<文件夹>/.gitkeep`，文件树里不显示这个文件。路径必须是仓库内的相对路径，`move` 和 `copy` 不能到自己里面，否则 400；`changes` 为空返回 400 `没有要提交的文件操作。`，要删、改的文件不存在返回 404。
- 前端：文件树顶部有新建文件、新建文件夹、上传（可多选，二进制也行）和剪贴板里有内容时的粘贴；右键文件夹有新建、上传到这里、粘贴、重命名、复制、剪切、复制路径、删除；右键文件有重命名、复制、剪切、复制路径、设为可执行、取消可执行、删除；F2、Delete、Ctrl+C、Ctrl+X、Ctrl+V 同样可用。点文件在工作区的「文件」面板里打开（和试玩同一组标签），不再弹出对话框，打开的多个文件在面板顶部各占一个标签，双击标签改名，右键标签有重命名、复制一份、复制路径、设为或取消可执行、删除；文件树和资源库里的条目可以拖进输入框成为附件。
- `GET /v1/projects/{id}/versions/{versionId}/raw/{path...}` 原样返回文件内容，按扩展名给 `Content-Type`，支持 Range，文件面板用它显示图片、播放音频和视频，其他不能当文本打开的文件也从这里下载。
- `GET /v1/projects/{id}/versions/{versionId}/files/{path...}` 返回 `{"content"}`，即 `git show <versionId>:<path>` 的文本内容，供左侧文件树打开只读查看。路径不存在返回 404；二进制文件返回 415 `这个文件不是文本，无法预览。`。

### 11.3 Skill

Skill 就是 Agent 通过 ACP `available_commands_update` 公布的命令。Harness 在 `hello` 里给每个 Agent 带上 `skills: [{"id","name","description"}]`：`id` 取命令名，`name` 和 `description` 取命令说明。命令列表变化时，Harness 重新发送 `hello`，主核心更新在线信息。

### 11.4 从外部导入（Figma 走官方 MCP）

Figma 链接是「导入自」的素材，openGameBox 自己不调 Figma API，也不做插件，由 Agent 通过 Figma 官方 MCP 读取。Figma 官方 MCP 只接受目录里的客户端（如 Claude Code、Codex），openGameBox 主核心不是 MCP 客户端，所以连接放在 Agent 一侧。

- **Harness 配置**：每个 Agent 增加 `imports: [figma]`，表示这个 Agent 已经配好了 Figma 远程 MCP（`https://mcp.figma.com/mcp`，在 Agent 自己的客户端里用 Figma 账号授权一次）。Harness 在 `hello` 里把 `imports` 带上，`GET /v1/harnesses` 原样返回 `agents[].imports`。
- **前端**：只有当前 Agent 的 `imports` 含 `figma` 时，附件菜单里才出现「导入自 Figma」，粘贴 Figma 链接也会自动转成附件。标题由前端从链接解析（文件名和 `node-id`），不需要后端解析接口。
- **附件形态**：`{"kind":"link","source":"figma","url","title"}`，主核心原样保存，原样交给 Harness。
- **Harness**：把链接写进提示词，并明确要求 Agent 用 Figma MCP 的 `get_design_context` 和 `get_screenshot` 读取该节点，再按需求修改游戏。
- **隔离运行**：沙箱镜像里的 Agent 也要能用 Figma MCP。部署者把该 Agent 的 MCP 配置和 Figma 授权凭据以只读方式挂进容器，并在网络放行里加上 `mcp.figma.com`。

第 6 节原来的 `ctx_context_source`、`integration-figma` 插件，以及 `GET /v1/integrations`、`POST /v1/integrations/{plugin}/{id}/resolve` 两个接口都取消，不需要实现。

### 11.5 终端

项目页的「终端」面板可以在某个版本的工作目录里运行命令，Agent 通过 ACP 开的终端也显示在这里。

```go
type Terminal struct {
	ID        uint64    `json:"id" gorm:"primaryKey"`
	ProjectID uint64    `json:"-" gorm:"not null;index"`
	Source    string    `json:"source" gorm:"not null"` // author | agent
	TaskID    *uint64   `json:"taskId"`                 // source=agent
	VersionID string    `json:"versionId" gorm:"not null"`
	HarnessID string    `json:"harnessId" gorm:"not null"`
	AgentID   string    `json:"agentId" gorm:"not null"`
	Command   string    `json:"command" gorm:"not null"`
	State     string    `json:"state" gorm:"not null"` // running | exited
	ExitCode  *int      `json:"exitCode"`
	CreatedAt time.Time `json:"createdAt"`
}
```

| 请求 | 说明 |
| --- | --- |
| `GET /v1/projects/{id}/terminals` | 按 `id` 升序返回全部终端 |
| `POST /v1/projects/{id}/terminals` | 请求体 `{"versionId","command","harnessId","agentId"}`。主核心建记录，向 Harness 发 `terminal.start`，返回 201。Harness 离线时返回 409。 |
| `GET /v1/projects/{id}/terminals/{terminalId}/output` | 返回 `{"output"}`，即 `{dataDir}/terminals/{terminalId}.log` 的全部内容 |
| `POST /v1/projects/{id}/terminals/{terminalId}/kill` | 向 Harness 发 `terminal.kill`，返回 200 和终端。终端已退出时返回 409。 |

Harness 协议的增补：

| 方向 | type | data | 处理 |
| --- | --- | --- | --- |
| 主核心 → Harness | `terminal.start` | `{"terminalId","projectId","agentId","versionId","command"}` | 为 `versionId` 建一个独立工作树，按该 Agent 的 `sandbox` 配置运行 `sh -c <command>`，stdout 和 stderr 合并。不支持标准输入。 |
| 主核心 → Harness | `terminal.kill` | `{"terminalId"}` | 结束进程。 |
| Harness → 主核心 | `terminal.opened` | `{"requestId","taskId","command","versionId"}` | Agent 调用 ACP `terminal/create` 时，Harness 用自己生成的 `requestId` 发来，主核心建 `source=agent` 的记录并回 `terminal.bound` `{"terminalId","requestId"}`。Harness 在 `initialize` 时声明 `terminal` 能力。 |
| Harness → 主核心 | `terminal.output` | `{"terminalId","data"}` | 追加到日志文件，推送 `terminal.output` 事件 |
| Harness → 主核心 | `terminal.exit` | `{"terminalId","exitCode"}` | 更新记录，推送 `terminal.updated` |

Harness 断开时，它名下 `running` 的终端都改为 `exited`，`exitCode` 为 `null`。

### 11.6 方案审阅与修改

方案出来后，前端在弹窗里把方案渲染成一份完整的 Markdown 文档，询问作者「按这个方案执行」还是「修改方案」。作者可以直接编辑这份文档，再按修改后的版本执行。

**方案要足够详细。** Harness 在规划模式的提示词里要求 Agent 输出以下 JSON，解析后写入 `Plan`；ACP 的 plan 更新只用来刷新步骤状态：

```json
{"summary":"目标与思路，Markdown，至少三段：现状、目标、做法",
 "entries":[{"content":"步骤标题","priority":"high","detail":"具体做法，Markdown，写清改哪些函数、数据怎么变","files":["src/player.ts"]}],
 "risks":["可能影响的其他关卡或玩法"],
 "acceptance":["怎样算做完，作者试玩时看什么"]}
```

`Plan` 增加：

```go
	Risks      []string `json:"risks,omitempty"`
	Acceptance []string `json:"acceptance,omitempty"`
	Document   string   `json:"document,omitempty"` // 作者修改后的整份方案，Markdown；未修改时为空
	EditedBy   *uint64  `json:"editedBy,omitempty"` // 修改方案的作者
```

**执行时带上修改。** `POST /v1/projects/{id}/tasks` 的 `build` 请求体增加可选的 `document`：

```json
{"kind":"build","messageId":19,"baseVersionId":"…","document":"# 方案\n…"}
```

- 带 `document` 时，主核心在同一事务里把它写进该 Agent 回复的 `plan.document` 和 `plan.editedBy`，推送 `message.updated`，然后再派发任务。
- 派发给 Harness 的 `build` 输入增加 `document`。有 `document` 时，Harness 把它作为唯一的方案交给 Agent，提示词里写明「作者已修改方案，按此执行」；没有时沿用 `summary` 和 `entries`。
- 作者也可以不执行，直接回复修改意见，这仍是普通的 `plan` 消息，Agent 会重新出方案。

### 11.7 终端改为常驻会话

作者终端不再是「每条命令开一个终端」，而是作者手动新建的常驻 Shell 会话，命令按顺序写进同一个会话。

- **Harness 上报可用 Shell**：`hello` 增加 `shells: [{"id","name"}]`，`GET /v1/harnesses` 原样返回。Harness 按本机实际情况探测：
  - Windows：`git var GIT_SHELL_PATH` 得到的 bash（`{"id":"bash","name":"Git Bash"}`）、`pwsh`（PowerShell 7）、`powershell`（Windows PowerShell）。
  - 其他系统：`bash`、`zsh`、`sh`、`pwsh`，按 `PATH` 里存在的列出。
  - 隔离模式：容器镜像里的 `bash` 和 `sh`。
- **新建**：`POST /v1/projects/{id}/terminals` 请求体改为 `{"versionId","shell","harnessId","agentId","size":{"cols","rows"}}`。`shell` 必须是该 Harness 上报的 id，否则返回 400 `这台机器上没有这个 Shell。`；`size` 的行列数必须是正整数，否则返回 400 `终端窗口尺寸无效。`。Harness 为该版本准备工作树，在伪终端里启动交互式 Shell，窗口取 `size`，环境变量 `TERM=xterm-256color`，会话一直保持到被关闭。伪终端在 Linux 和 macOS 上是 pty，在 Windows 上是 ConPTY；容器里的 Shell 用 `docker run -t` 启动，远程服务器上的 Shell 经 `ssh -tt` 和 `setsid -c` 启动。`terminal.start` 增加 `size`，以及与 `task.assign` 相同的 `workDir`、`server`（见 7.2）：工作树放在 `{workDir}/terminals/{terminalId}`；有 `server` 时 Shell 在该服务器的 `server.workDir/{projectId}-terminal-{terminalId}` 里经 SSH 启动，只能选 `bash`、`sh`，前端此时只列这两个。`Terminal` 增加 `Shell string`（JSON 为 `shell`），`command` 等于 `shell`。
- **输入**：走项目事件 WebSocket（`GET /v1/projects/{id}/events`），页面发 `{"type":"terminal.input","data":{"terminalId","data"}}`，`data` 是终端模拟器产生的原始按键序列，同一连接上的按键按顺序到达。主核心转给 Harness（`terminal.input {"terminalId","data"}`），Harness 原样写进伪终端；回显、提示符和补全都由 Shell 自己处理，输出里带控制序列。前端用 xterm.js 显示。终端不存在、已退出、是 Agent 终端或 Harness 离线时，主核心在同一连接上回 `terminal.rejected {"terminalId","message"}`；只读成员发来输入或发来其他类型的帧时，主核心断开连接。
- **调整窗口**：`POST /v1/projects/{id}/terminals/{terminalId}/resize`，请求体 `{"cols","rows"}`，主核心转给 Harness（`terminal.resize {"terminalId","cols","rows"}`），Harness 调整伪终端尺寸。只接受运行中的作者终端，尺寸无效返回 400。
- **关闭**：沿用 `POST .../kill`，前端的标签关闭按钮调用它。Shell 自己退出（例如输入 `exit`）时，照常上报 `terminal.exit`。
- **Agent 终端**不变，仍是只读的单次命令，走管道而不是伪终端；前端显示时把单独的换行当作回车换行。前端只显示运行中的作者会话和全部 Agent 终端。

## 12. 资料与账号

| 请求 | 说明 |
| --- | --- |
| `GET /v1/auth/me` | 返回 `{"id","name","avatarUrl","identities":[{"provider","subject"}]}`，`avatarUrl` 未设置时为 `null`。 |
| `PATCH /v1/auth/me` | 请求体 `{"name"}`，去掉首尾空白后为空返回 400，成功返回作者。 |
| `PUT /v1/auth/me/avatar` | 请求体 `{"mime","data":"<base64>"}`，图片不超过 2 MB，存到 `{dataDir}/avatars/{authorId}.{扩展名}`，`avatarUrl` 为 `/v1/authors/{authorId}/avatar?v=<更新时间>`，成功返回作者。 |
| `GET /v1/authors/{authorId}/avatar` | 返回头像图片。 |
| `GET /v1/authors` | 登录后读取全部作者，按 `id` 升序。实例管理员还会收到每个账号实际加入的 `memberships: [{orgId,name,role}]`，未加入时省略。组织管理员添加已有账号时从中排除已入组的成员。 |

`Author` 模型增加 `AvatarPath string` 和 `UpdatedAt`。

账号密码登录内置在主核心，路由在 `/v1/auth/local` 下，字段以 `application/x-www-form-urlencoded` 提交，响应用统一的 `status/message/data` 格式。`/v1/auth/entries` 的第一项始终是它，`plugin` 和 `id` 都是 `local`，带 `url`、`passwordUrl`、`createUrl`，开放注册时另有 `registerUrl`。密码以 Argon2id 哈希（PHC 字符串）存在 `Identity.PasswordHash`。插件的 `ctx_login_entry` 也可以用 `passwordPath` 登记改密路由。

| 路由 | 表单字段 | 说明 |
| --- | --- | --- |
| `POST /login` | `email`（邮箱或名称）、`password` | 成功返回 200 并签发会话 Cookie。 |
| `POST /register` | `name`、`password`、可选 `email` | 成功返回 201 并签发会话 Cookie。 |
| `POST /password` | `current`、`next` | 修改当前作者的本地密码。当前密码不对返回 401 `当前密码不正确。`。 |
| `POST /users` | `name`、`password`、可选 `email` | 实例管理员创建本地账号，不切换当前会话。非实例管理员返回 403，账号已存在返回 409。 |

插件需要知道当前请求是谁，宿主新增 `auth_current` 宿主函数，返回 `{"authorId","identities":[{"provider","subject"}]}`，没有会话时插件路由由宿主直接返回 401。前端只在当前作者有 `provider=local` 的身份时显示「修改密码」。

### 12.1 邮箱注册与 Gravatar

本地账号改为用邮箱注册和登录，不再使用用户名。

- 表单字段见上表。`subject` 取规范化后的邮箱（去掉首尾空白并转为小写）。邮箱格式不对返回 400 `请填写有效的邮箱。`，已注册返回 409 `这个邮箱已经注册。`，登录失败返回 401 `登录名或密码不正确。没有填邮箱的账号请用名称登录。`。
- **没有邮箱的本地账号**：设置向导里的管理员、`POST /register` 和 `POST /users` 的邮箱都可以为空，这时 `subject` 取名称（去首尾空白），`Author.email` 为 `null`，用名称登录；名称本身是邮箱格式时按邮箱处理。`POST /login` 的 `email` 字段接受邮箱或名称。名称已被别的账号用来登录时返回 409 `已有账号用这个名称登录，请换一个名称或填写邮箱。`。
- 实例设置的 `registration` 为必填布尔值，`GET`、`PUT /v1/setup` 的 `settings` 里同名。为 `false` 时登录入口不带 `registerUrl`，`POST /register` 返回 403 `创作室没有开放注册，请联系管理员添加账号。`，新账号只能由管理员通过 `POST /users` 添加。前端在「实例设置」里用「开放注册」开关修改，保存后立即生效。
- 从插件版升级：启动时把 `plugin_data` 里 `auth-local` 的密码移到对应身份，把 `plugins.auth-local.config.registration` 移到顶层 `registration`，并删除原记录。升级后的数据不能再给旧版本使用。
- 设置向导完成前一律不开放注册：`GET /v1/auth/entries` 不返回 `registerUrl`，注册路由返回 403 `实例还没设置完成，暂不开放注册。`。这样管理员停在向导中途时，别人进不来也不会注册成普通成员后卡在「请用实例管理员账号继续设置」。
- `POST /v1/setup/admin` 的请求体改为 `{"name","email","password"}`。
- `Author` 增加 `Email *string`（JSON 为 `email`，外部登录拿不到邮箱时为 `null`）。GitHub 和 OIDC 登录时，取提供方返回的已验证邮箱。
- `PATCH /v1/auth/me` 的请求体改为 `{"name","email"}`。`email` 可为空。邮箱或名称变化时同步更新该作者 `local` 身份的 `subject`：有邮箱取邮箱，没有取名称。新邮箱已被别人使用，或新名称已是别人的登录名时返回 409。
- `avatarUrl`：作者上传过头像时返回上传的地址；否则有邮箱时返回 `https://www.gravatar.com/avatar/<sha256(规范化邮箱)>?s=160&d=identicon`；都没有时为 `null`。主核心只拼地址，不访问 Gravatar，图片由浏览器直接加载。

## 13. 试玩公开链接（ngrok / cloudflared）

默认走匿名方案，不要求作者一开始就注册任何隧道服务：

- `tunnel: { provider: quick }`：主核心启动时运行 `cloudflared tunnel --no-autoupdate --url http://127.0.0.1:<listen 端口>`（Cloudflare Quick Tunnel，不需要账号），从它的标准错误输出里匹配第一个 `https://*.trycloudflare.com` 作为 `publicUrl`，地址每次启动都会变。主核心镜像需要带上 `cloudflared`，固定版本，从官方 GitHub Release 下载。
- 需要固定地址时，作者在向导或设置里选「自己的隧道」，只填必需的凭据，启动命令由主核心生成。主核心同样把隧道作为子进程拉起，退出时一起结束：

```yaml
tunnel:
  provider: cloudflared    # cloudflared | ngrok
  token: "<token>"         # cloudflared 为 Tunnel Token，ngrok 为 Authtoken
  domain: play.example.com # cloudflared 必填；ngrok 可选
  command: []              # 可选，高级覆盖，非空时直接用它
```

| provider | 主核心生成的命令 | publicUrl |
| --- | --- | --- |
| `cloudflared` | `cloudflared tunnel --no-autoupdate run --token <token>` | `https://<domain>`，`domain` 为空时 PUT 返回 400 `请填写对外域名。` |
| `ngrok` | `ngrok http <listen 端口> --authtoken <token>`，`domain` 非空时追加 `--url=<domain>` | `domain` 非空时为 `https://<domain>`；为空时轮询 `http://127.0.0.1:4040/api/tunnels`，取第一个 `public_url` |

- `token` 只存在实例设置里，`GET /v1/setup` 返回时置为 `""`，并带上 `"tokenSet": true`，前端据此显示「已保存」，作者不改时不要求重新填写。
- 向导、管理后台、分享和发布弹窗里的「自有穿透」写入 `tunnel: null` 和 `shareUrl`（HTTP 或 HTTPS 源地址，可带端口，不带路径）。这会停止原来的托管隧道，不启动新进程。外部转发由用户维护，需支持 WebSocket。`GET /v1/tunnel` 仍只报告托管进程，此时返回 404。选「不公开」清空 `shareUrl`，不会关闭外部转发。
- 工具和启动错误旁的「？」提供 npm、系统包管理器、官方安装说明与验证命令。安装位置是主核心环境，不是 runner；Studio 不负责安装或修改 PATH。

- `GET /v1/tunnel` 返回 `{"publicUrl"}`；未配置时返回 404；`quick` 还没拿到地址时返回 503 `公开链接正在建立。`；隧道没有运行时（程序启动不了，或运行中自行退出）返回 502 `公开链接没有运行：<原因>`，直到重新连接或换一种隧道设置。
- `POST /v1/setup/tunnel`（管理员会话）按当前设置重新启动公开链接，返回 202；未配置时返回 404；启动不了返回 502 `公开链接没能启动：<原因>`。
- 试玩和新页面打开使用当前会话的 `/play/{projectId}/{versionId}/`。发给玩家的链接用对外地址和 `/p/{令牌}/`，见 15.21。
- 隧道随 `PUT /v1/setup` 立即切换，不用重启主核心，失败时返回 502 且设置不保存，见 14.5。
- 分享和发布对话框按实际链接的主机判断是否为本地地址（`127.0.0.1` 等 IPv4 回环地址、`localhost` 或 `[::1]`），是则提示只有运行创作室的设备能打开。实例管理员可以当场选「临时链接」（存 `tunnel: {provider: quick}`）、「ngrok」（存 `{provider: ngrok, token, domain}`）或「自有穿透」（SakuraFRP、frp 等，把对外地址存进 `shareUrl`），都是读出当前 `settings` 改这一项后 `PUT /v1/setup`，成功后前端重新读 `GET /v1/tunnel`；`/v1/tunnel` 返回 503 期间前端每 2 秒重读一次；返回 502 时提示框改为显示原因和「重新连接」（`POST /v1/setup/tunnel`）。其他作者只看到请管理员开启的说明。不新增接口。
- 隧道把整个主核心暴露出去；`/p/{令牌}/` 不需要登录，`/play` 和其余接口仍按项目成员或分享令牌判断（见 15.21）。

## 14. 启动与部署

### 14.1 主核心

1. 准备实例设置（第 1 节），首次启动时从 `config/studio.yaml` 导入数据库。
2. 容器：用 `docker buildx version` 确认 Buildx 至少为 0.17.0，再执行 `docker compose up --build -d`。使用发行镜像时设 `OPENGAMEBOX_IMAGE=ghcr.io/moyoez/opengamebox-studio:<v标签>`，执行 `docker compose pull studio` 和 `docker compose up -d --no-build`。两种方式都把 `studio-data` 挂到 `/data`。
3. 主机直接运行：`npm --prefix web ci && npm --prefix web run build && go build -o opengamebox ./cmd/studio`，然后 `OPENGAMEBOX_DATABASE_URL=file:opengamebox.db ./opengamebox`。
4. 插件：把 `.wasm` 放进 `pluginDir`，在 `plugins` 里登记后重启。

### 14.2 runner（本机运行）

1. 安装 Agent 本体，完成 Agent 自己的登录和 MCP 配置。
2. 主核心自带的 runner（`localRunner`，14.10）不用另外部署。其他机器在「Agent」页选连接地址和平台，复制一条命令，在目标机器上执行。runner 主动连主核心，不需要开放端口。

浏览器直接查询 GitHub：发行版按 `VITE_RELEASE_TAG` 取同标签 Release 的实际资源，分支构建按 `VITE_RUNNER_RUN_ID` 取同一次 Actions 产物，本地构建取 `main` 分支最近一次成功的手动 Release 工作流产物并显示提交号。缺包或已过期时显示原因，不生成自动安装命令。目标机器已有 runner 时可明确选择使用 `PATH` 中的程序。

| 请求 | 鉴权 | 用途 |
| --- | --- | --- |
| `GET /install.sh` | 无 | macOS / Linux 用 `curl -fsSL` 拉取并交给 `sh -s --`，按 `uname` 选择系统和架构。 |
| `GET /install.ps1` | 无 | Windows PowerShell 用 `curl.exe -fsSL` 拉取脚本，按 `OSArchitecture` 选择架构。 |
| `GET /install.md` | 无 | 安装教程，也是一份 Skill（`SKILL.md`）。能操作电脑的 AI 按页面上复制的一句话读取它，检查并装好 Node.js、AI 和 cloudflared；只能聊天的 AI 由页面复制全文。 |

两个脚本随主核心嵌入，走 runner 要连接的同一根地址。脚本按 `--release <标签>` 直接从 GitHub Release 下载平台包，或按 `--run <运行 ID>` 经 `nightly.link` 下载同次构建的外层 ZIP，再取出平台包。支持 amd64 和 arm64。程序解压到用户目录下的 `.opengamebox/bin`，不修改 `PATH`。脚本执行 `register`，成功后才执行 `run`，在前台运行。注册令牌只传给 `register`，不放进脚本或包的下载地址；令牌范围和单次使用规则见 14.10、14.11。

### 14.3 Harness（gVisor 隔离运行）

只支持 Linux 5.6+ 的 x86_64 和 ARM64。Windows、macOS 需要在 WSL2 或 Linux 虚拟机里跑 Harness。

1. 安装 runsc：按 gVisor 官方文档用 apt 源安装 `runsc`，或下载发行包解压到 `/usr/local/bin`（`runsc`、`containerd-shim-runsc-v1` 和 `gvisor-bin/` 放在一起）。
2. 注册运行时：
   - Docker：执行 `sudo runsc install`，重启 `dockerd`。
   - Podman：在 `/etc/containers/containers.conf` 的 `[engine.runtimes]` 下加 `runsc = ["/usr/local/bin/runsc"]`。
3. 自检：`podman run --rm --runtime=runsc docker.io/library/alpine uname -a` 能输出内核信息即可。
4. 构建沙箱镜像：基于 Agent 需要的运行时（如 `node:24`），装好 Agent 本体和 `git`，把 Agent 命令设为入口。示例：

```dockerfile
FROM docker.io/library/node:24-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
RUN npm install -g @zed-industries/claude-code-acp
WORKDIR /workspace
```

5. Agent 的凭据（API Key、MCP 配置、Figma 授权）以挂载或环境变量提供（预设的凭据目录为读写挂载，见 14.4），写在 Harness 配置里该 Agent 的 `mounts` 和 `env` 两个字段中（新增）：

```yaml
agents:
  claude:
    name: Claude Code
    command: [claude-code-acp]
    sandbox: isolated
    image: localhost/opengamebox-claude:1
    runtime: runsc
    mounts: ["/home/dev/.claude:/root/.claude:ro"]
    env: { ANTHROPIC_API_KEY: "…" }
    network: [api.anthropic.com, mcp.figma.com]
    permission: allow
    modes: { plan: plan, execute: default }
    imports: [figma]
```

6. Harness 运行容器的完整命令：`podman run --rm -i --runtime=<runtime> -v <工作树>:/workspace -w /workspace <mounts…> <env…> <image> <command>`。`network` 是出站白名单，由部署者在宿主防火墙或容器网络上按这份清单放行，Harness 不负责实现。

**环境预检与一键安装**

Harness 启动时做一次 gVisor 预检，只读本机信息、执行 `podman info`/`docker info` 和查 `PATH`，不拉镜像也不跑容器。结果随第一个 `hello` 的 `gvisor` 上报（`[{"id","name","ok","detail"}]`），未通过的项同时写进 Harness 日志。`detail` 在通过时是查到的值，未通过时是修复办法。

| id | 检查 | 未通过时 |
| --- | --- | --- |
| `linux` | 系统是 Linux | 在 WSL2 或 Linux 虚拟机里运行 Harness。非 Linux 时只有这一项。 |
| `arch` | x86_64 或 ARM64 | 不支持 |
| `kernel` | 内核 5.6 以上 | 不支持 |
| `engine` | Podman 或 Docker 可用 | 先装容器引擎 |
| `runsc` | `runsc` 在 `PATH` 中 | 可一键安装 |
| `runtime` | 容器引擎已登记 `runsc`（即 `sandboxes` 含 `isolated`） | 可一键安装 |

前四项都通过、后两项有未通过时 `installable=true`。管理员在向导和管理后台的 Harness 卡片里看到「gVisor 环境检查」，可以点「一键安装 gVisor」（`POST /v1/setup/harnesses/{harnessId}/gvisor`）。主核心发 `gvisor.install` 帧，Harness 把它和任务放在同一个队列里，按顺序执行：

1. 以 root 运行时直接执行特权步骤，否则用 `sudo -n`；`sudo -n true` 失败时报错「安装 gVisor 需要 root 权限……」。
2. 下载固定版本 `20261123.2` 的 `https://storage.googleapis.com/gvisor/releases/release/<版本>/<x86_64|aarch64>/gvisor.tar.bz2`，在 Harness 工作目录下解压，再 `cp -R` 到 `/usr/local/bin`（`runsc`、`containerd-shim-runsc-v1` 和 `gvisor-bin/`）。
3. Docker：执行 `/usr/local/bin/runsc install` 和 `systemctl reload docker`。Podman 内置的运行时表已经包含 `/usr/local/bin/runsc`，不用登记。
4. 重新探测运行环境，发 `gvisor.result`。安装期间 `installing=true`，失败时 `error` 是原因。

### 14.4 Agent 接入：在向导里配置，Harness 只认主核心

Agent、运行环境、权限和模式都在首次启动向导（14.5）第三步配置，存到实例设置，由主核心下发给 Harness。Harness 本地只需要知道主核心地址和自己的 id，不再手写 Agent 配置。

**runner 启动**

```sh
opengamebox-runner run   # 读 register 写的 runner.yaml，见 14.10
```

- Harness 连上后，主核心回 `config` 帧：`{"agents":{"codex":{"name","preset","command","sandbox","permission","modes":{"plan","execute"},"rules"}}}`，字段含义同 7.4 原来的 Agent 配置。设置变化时主核心再次推送 `config`，Harness 按新配置重建会话。
- `hello` 增加三项探测结果，主核心经 `GET /v1/harnesses` 原样返回：
  - `platform`：如 `Windows x64`、`Linux 6.6（WSL2）`。
  - `sandboxes`：`["local"]`，或在检测到 `podman` 且 `podman info` 的运行时列表里有 `runsc` 时为 `["local","isolated"]`。
  - `installed`：可添加的预设，不代表已就绪。Codex 和 Claude Code 依赖 `npx` 及各自的登录目录，DeepSeek 只要求 PATH 中能找到 `dsh`。离线时为空数组。
- `config` 带 `configId`。配置下发后 `GET /v1/harnesses` 对该 runner 返回 `probing: true`，清空上一次的结果。runner 用 ACP `initialize` 和 `session/new` 探测，上报同一 `configId` 的 `hello`，`agents` 只列成功项，`probeErrors` 按 Agent ID 给出失败原因。主核心接收后清除 `probing`，只向管理员返回错误详情。
- `dsh` 没有登录也能创建 ACP 会话。本机和本机容器预设还检查 runner 的 `DEEPSEEK_API_KEY` 或 `$DSH_HOME/.credentials.yaml` 中的 DeepSeek 凭据（`DSH_HOME` 默认为 `~/.dsh`）。凭据留在 runner 上。探测不生成内容，也不验证 Key 余额。
- `dsh` 查询模型列表时可能返回 HTTP 401 又列出内置模型。runner 从探测日志识别被拒的 API Key 或 Account 来源，移除该来源的模型。没有可用模型时记入 `probeErrors`；仍有其他来源时，`agents[].modelWarning` 返回提示，不传原始日志。原来的默认模型不可用时 `options[].current` 为空，作者须明确选择可用模型才能发送，审核会话也使用本轮选项。

**预设**

| preset | command | 隔离镜像 |
| --- | --- | --- |
| `codex` | `npx -y @agentclientprotocol/codex-acp@2.12.1` | `localhost/opengamebox-codex:1` |
| `claude-code` | `npx -y @agentclientprotocol/claude-agent-acp@0.113.0` | `localhost/opengamebox-claude:1` |
| `deepseek` | `dsh --profile acp` | `localhost/opengamebox-deepseek:1` |
| `custom` | 作者填写 | 不支持隔离运行，向导里只能选本机 |

- 隔离运行时，镜像不存在就由 Harness 用 `config/sandbox/Containerfile`（随 Harness 发布）构建。构建参数 `AGENT_PACKAGE` 取预设的 npm 包，凭据目录按预设挂载：Codex 挂 `~/.codex`，Claude 挂 `~/.claude`，都是读写挂载。Agent 要在这个目录里写状态库和刷新后的令牌，只读挂载时 Codex 启动即退出。
- 本机终端：Windows 用 `git var GIT_SHELL_PATH` 得到的 bash，其他系统用 `sh`。隔离终端改为 `bash -lc`，镜像里已装 bash。
- `codex-acp` 旧包 `@zed-industries/codex-acp` 已经弃用，而且读不了新版 Codex 配置里的 `max` 推理档位，不要再用。
- gVisor 的 `runsc` 由部署者按 14.3 安装，Harness 只负责检测。

### 14.5 首次启动向导

前端进站先读 `GET /v1/setup`，`completed=false` 时整页显示设置向导，不显示登录页。向导分五步：创建管理员、登录方式、Agent 与 Harness、公开链接、确认完成。

管理员读取或保存实例状态时，响应顶层另有只读 `build`：`{"version":"nightly-2026-12-20.17","nightly":true,"buildTime":"2026-12-20T05:36:09Z","commit":"<Git 提交号>"}`。`version` 是构建时写入的版本号，未指定时为 `dev`；`nightly` 表示版本号含 `nightly`，不区分大小写。没有构建时间或提交号时省略对应字段。此信息属于当前主核心程序，不在 `settings` 里，不写入数据库。

| 请求 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /v1/setup` | 无 | 返回 `{"completed","hasAdmin","localCore","settings"}`。只读 `localCore` 为同机 runner 的 `http://127.0.0.1:<监听端口>`。`settings` 为 `{"plugins":{"auth-github":{"enabled","config":{…}}},"harnesses":[{"id","name","agents":[{"id","name","preset","command","sandbox","permission","modes":{"plan","execute"}}]}],"tunnel":…}`，取自当前实例设置。`tunnel` 为 `{"provider":"quick"}`、`{"provider":"cloudflared"|"ngrok","command","publicUrl"}` 或 `null`；全新实例默认 `{"provider":"quick"}`。 |
| `PUT /v1/setup?probe=1` | 管理员会话 | 保存设置并让在线 runner 重新探测，即使 Agent 配置没变。普通保存只下发有变化的 Agent 配置。 |
| `POST /v1/setup/admin` | 无，仅 `hasAdmin=false` 时可用，否则 409 | 请求体 `{"name","email","password"}`，`email` 可为空，见 12.1。建本地账号，作者名用 `name`，标记为管理员，签发会话 Cookie，返回 201 和作者。 |
| `PUT /v1/setup` | 管理员会话 | 请求体即 `settings`。写回实例设置的 YAML：`plugins` 里 `enabled=false` 的插件名加 `~` 前缀保留配置。`registration` 立即生效，Harness 登记立即生效（`GET /v1/harnesses` 马上反映），插件在主核心重启后生效；隧道设置有变化时立即停掉原隧道并启动新的，启动失败时设置不保存、原来的隧道继续运行，返回 502 `公开链接没能启动，设置没有保存：<原因>`，找不到程序时原因为 `这台机器上找不到 <程序>，先安装它并加入 PATH`。隧道启动不了（包括主核心启动时）或运行中自行退出都不让主核心退出，主核心记下原因，`GET /v1/tunnel` 返回 502；隧道设置没变时 `PUT /v1/setup` 不会重启它，重新连接用 `POST /v1/setup/tunnel`。返回 200 和最新状态。 |
| `POST /v1/setup/complete` | 管理员会话 | 设置 `completed=true`，返回 200 和最新状态。 |
| `POST /v1/setup/harness-tokens` | 管理员会话 | 生成一次性注册令牌（14.10），返回 201 和 `{"token"}`。 |
| `POST /v1/harness-registrations` | 注册令牌 | `opengamebox-runner register` 注册 runner（14.10），返回 201 和 `{"id","key"}`。 |
| `POST /v1/setup/harnesses/{harnessId}/gvisor` | 管理员会话 | 让该 Harness 一键安装 gVisor（14.3），返回 202。Harness 不在配置里返回 404 `未找到该 Harness。`，离线返回 409 `所选的 Harness 未连接。`，正在安装返回 409 `gVisor 正在安装。`，`installable=false` 时返回 409 `这台机器不满足 gVisor 的系统要求，或者已经装好了。`。 |

- `Author` 增加 `Admin bool`。第一个通过向导创建的作者是管理员，`GET /v1/auth/me` 和 `/v1/authors` 都带上 `admin` 字段。
- `completed` 存在 `settings` 表另一行 `name=setup`（值为 `completed`）。**已有实例升级时，只要已有作者就视为已完成**，并把 id 最小的作者设为管理员，所以 8080 现有实例不会被打回向导。
- 向导在 Agent 和确认步骤轮询 `GET /v1/harnesses`，根据 `registered`、`online`、`probing` 和实际 `agents` 区分未注册、离线、探测中、在线但无可用 Agent、已就绪。无就绪项时可以返回配置或明确跳过，只能创建游戏、试玩模板，不能发起 AI 制作或新建终端。
- 同机注册使用 `localCore`，Docker 可改为宿主机映射地址。异地注册优先填入托管隧道的 `publicUrl`，其次是 `shareUrl`，也可单独修改，不影响浏览器分享和发布。回环地址不能生成异地注册命令。
- 实例设置写库时一并处理旧库升级：库里的 YAML 缺少新字段时，用 `config/studio.yaml` 里的对应字段补齐后写回，不再因旧库启动失败（8080 替换时遇到过）。

### 14.6 运行环境：本机、Docker、gVisor、远程服务器

Agent 的 `sandbox` 取值扩展为四种，向导第三步用分段选项选择，Harness 在 `hello` 的 `sandboxes` 里上报本机可用的种类：

| sandbox | 说明 | Harness 检测条件 |
| --- | --- | --- |
| `local` | 直接在 Harness 所在机器上运行 | 始终可用 |
| `docker` | 普通容器（不换运行时） | `docker` 或 `podman` 在 `PATH` 中，且 `info` 成功 |
| `isolated` | gVisor 容器，`--runtime=runsc` | 同上，且运行时列表里有 `runsc` |
| `remote` | 通过 SSH 在另一台服务器上运行 | 始终可用（由主核心下发连接信息） |

- **容器引擎**：`docker` 和 `isolated` 都同时支持 Docker 与 Podman，Harness 优先用 `podman`，没有时用 `docker`；参数一致（`run --rm -i -v <工作树>:/workspace -w /workspace …`），`isolated` 额外加 `--runtime=runsc`。镜像构建同 14.4。
- **远程服务器**：`SetupAgent` 增加 `remote: {"host","port","user","workDir"}`。
  - 主核心生成并保存一对 Ed25519 部署密钥：`POST /v1/setup/deploy-key`（管理员）返回 `{"publicKey"}`，已存在时返回现有公钥。私钥存在 `{dataDir}/keys/deploy_ed25519`，只在主核心和 Harness 之间经 `config` 帧下发给需要它的 Harness，不返回给浏览器。
  - 部署者把公钥加到远程用户的 `~/.ssh/authorized_keys`，并在远程机器上装好 git 和 Agent 本体。
  - Harness 用 `ssh -i <私钥> -p <port> <user>@<host>` 在 `workDir/<projectId>-<taskId>` 下拉取工作树（`git clone` 主核心的 `/git/{projectId}.git`，远程机器需能访问主核心地址），再通过同一条 SSH 连接启动 Agent，ACP 的 stdin/stdout 走 SSH 通道；结束后推回并删除目录。作者终端同理在远程启动 Shell。
  - 首次连接时 Harness 记录远程主机指纹到 `workDir/known_hosts`，之后指纹变化时任务失败并写明原因。
  - **经 Harness 同步代码**（`remote.relay: true`，可选）：服务器访问不到主核心时使用，例如桌面端的主核心只监听 `127.0.0.1`。服务器不再 `git clone` 主核心。Harness 先照常把主核心的仓库 fetch 到本机的 `{workDir}/repos/{projectId}.git`（`workDir` 同 4.2），在服务器上 `git init` 工作目录，再用部署密钥和同一份 `known_hosts` 执行 `git push ssh://<user>@<host>:<port><目录> +refs/heads/*:refs/remotes/origin/*`，然后在服务器上检出起点。提交之后，Harness 把服务器工作目录的 `HEAD` fetch 回本机仓库，再从本机按 5.3 的 `--force-with-lease` 推给主核心。中途超限保存进度（15.18）时也这样推。作者终端只做检出，不推回。服务器的 SSH 非登录 shell 的 `PATH` 里要有 `git`。前端在「游戏设置」的服务器下用「经 Harness 同步代码」开关控制。
- **按游戏选服务器**：项目的 `server`（4.2）优先于 Agent 自己的 `sandbox`。设置后这个游戏的所有任务和作者终端都按上面的远程方式运行，用同一把部署密钥，`remote` 取项目的 `server`；Agent 的启动命令、模式和权限仍取 Agent 自己的配置，所以服务器上要装好同一个 Agent。

### 14.7 作者 UUID 与实例设置

- `Author` 增加 `UUID string`（JSON 为 `uuid`，建作者时用 v4 生成，已有作者迁移时补齐，唯一索引）。前端账号菜单显示 UUID 作为唯一凭据，不再显示 `#id`。
- 实例设置增加 `thinkingWords []string`（Agent 工作时轮换显示的提示词），经 `GET /v1/setup` 的 `settings` 返回、`PUT /v1/setup` 保存。前端放在管理员的「实例设置 → 高级」里，对所有作者生效；为空时前端用内置默认值。`GET /v1/setup` 已完成后仍可由已登录作者读取，`PUT` 仍要求管理员。
- 12.1 之后，第 12 节和 14.5 表格里出现的 `username` 字段一律以 12.1 为准，改为 `email`。登录表单的邮箱框接受旧的用户名，前端不再限制为邮箱格式。

### 14.8 项目模板

首页在模板下方提供「向下查看更多」入口，滚动到游戏和组织列表。点游戏名进入工作区，点「详情」查看构想、版本、所属组织、时间和项目封面。

- 模板放在 `projectTemplate` 指向的目录下，每个子目录是一个模板：`template/<id>/opengamebox.yaml` 加工程文件。`opengamebox.yaml` 增加 `name` 和 `description` 两项，用于展示。
- 首批四个模板，由主核心随镜像提供：

| id | name | description | 内容 |
| --- | --- | --- | --- |
| `threejs` | 3D 游戏 | 用 Three.js 做的立体场景，适合探索和动作玩法 | Vite + three，一个可旋转的场景和第一人称移动示例 |
| `2d` | 2D 游戏 | 平面小游戏，自带一个跳台示例，用键盘操作 | 原生 Canvas，角色、平台、碰撞和计分 |
| `galgame` | 互动叙事 | 看对话、做选择的故事游戏，带人物立绘和分支选项 | 原生 HTML，剧本用 JSON 描述，支持选项分支和存档 |
| `blank` | 空白模板 | 一张空白画面，从零开始做 | 一个全屏 canvas 和构建脚本 |

- 所有模板都渲染到单个 canvas（指哪改哪截图依赖这一点），`opengamebox.yaml` 的 `build` 和 `output` 规则同 5.2。
- `GET /v1/templates` 返回 `[{"id","name","description"}]`，按上表顺序排列。
- `POST /v1/projects` 增加必填的 `template`，初始提交用该模板的文件生成。模板不存在时返回 400 `没有这个模板。`。
- `GET /v1/projects` 的每一项带上 `updatedAt`，首页按 `updatedAt` 倒序显示。
- **预览图**：每个模板目录带一张 `preview.png`（建议 640×400，即模板运行后的画面截图），`GET /v1/templates/{id}/preview` 返回它。首页模板卡片显示这张小图，描述放在悬停提示里。
- **创建时带上想法和素材**：`POST /v1/projects` 增加 `attachments`，形态同 11.2（`image`、`upload`、`link`）。新增 `upload` 类型，用于图片以外的任意文件：提交 `{"kind":"upload","name","mime","data"}`，存到 `{dataDir}/attachments/project-{id}-{序号}`，保存为 `{"kind":"upload","name","url"}`，交给 Harness 时下载后作为 ACP `resource` 内容块。`Project` 增加 `Attachments []Attachment`（JSON 为 `attachments`），这些素材连同 `description` 一起作为每个对话第一轮的上下文交给 Agent。前端第一行仍作为游戏名，其余作为 `description`。

### 14.9 桌面端

`cmd/desktop` 是 MyGo 应用，把主核心和 Harness 放进同一进程，HTTP 接口与浏览器版相同。

- **启动器**：原生窗口，选择「这台电脑」或「远程服务器」。选择存在用户数据目录（Windows 为 `%AppData%\openGameBox`）的 `launcher.json`：`{"remote","port","workspace","server"}`。之后启动直接按它运行；第一次启动、本机启动失败（如端口被占用，启动器显示原因）、任务栏右键「更改运行位置」或带 `--choose` 启动时才显示启动器。
- **这台电脑**：主核心从安装目录的 `config/desktop.yaml` 导入初始配置，`listen` 换成 `127.0.0.1:<port>`（默认 47780），`dataDir`、`pluginDir`、`projectTemplate` 换成用户数据目录和安装目录下的路径；不配置公开链接。主核心按 `desktop.yaml` 的 `localRunner: desktop` 在同一进程运行自带的 runner（14.10），第一次启动时自动注册，工作目录取启动器里的 `workspace`（必须是绝对路径，默认 `%LocalAppData%\openGameBox\harness\desktop`），项目可以在「游戏设置」里另选（4.2）。主核心或它自带的 runner 意外停止时弹出错误对话框后退出。
- **远程服务器**：填写创作室根地址（`http://` 或 `https://`）。回环、内网提示只说明访问范围。「测试连接」、保存和远程启动都会请求 `GET /v1/setup`，超时 5 秒。要求 HTTP 和响应体 `status` 均为 200，`data` 包含布尔型 `completed`、`hasAdmin`，非空 `localCore`、`settings.harnesses` 数组和 `settings.plugins` 映射。未初始化的 Studio 也能通过；普通网页、不可达地址和错误响应不能通过。测试不写设置，校验失败不覆盖原配置，启动失败回到启动器，不自动切到本机。
- **断线与恢复**：主窗口预加载 `window.openGameBoxRemote`。远程模式每 10 秒重新读取实例状态，项目事件 WebSocket 首次断开和恢复时也检查。顶栏显示连接状态，项目保留已读数据、当前布局、未发送消息和未保存文件。恢复后重新读取失败的活跃查询并同步项目，不刷新页面。协作文档重新加入见 15.16。
- Windows 桌面端用 `CREATE_NEW_CONSOLE` 和 `HideWindow` 启动 `cmd.exe`，挂接它的隐藏控制台后，把 Go 启动时拿到的无效标准输出和标准错误句柄重新绑定到 `CONOUT$`，保留已有的有效重定向。cloudflared 的地址解析和 DeepSeek 的模型探测仍读取原始诊断。
- 桌面端主窗口通过预加载脚本提供「头像 → 客户端设置」，打开原生启动器的设置窗口。只写这台客户端的 `launcher.json`，下次启动生效，不修改服务器的实例设置。浏览器版没有这个入口。
- 游戏工作区和管理后台左上角的「返回首页」只跳转到 `/`，沿用未保存文件确认，不退出登录或停止服务。手机布局隐藏这个按钮，点击左上角的 openGameBox 标识仍可返回首页。
- 会话 Cookie 带 `Max-Age`（4.1），桌面端重启后保持登录。

### 14.10 server、runner、client 与 runner 注册

| 角色 | 是什么 | 运行在 |
| --- | --- | --- |
| server | 主核心 `cmd/studio`，存数据、派任务，不跑 Agent | 服务器 |
| runner | `opengamebox-runner`（`cmd/runner`），即 Harness：领任务，拉起 Agent，git、构建、上传产物 | Windows、Linux、macOS，均提供 amd64 和 arm64 发行包 |
| client | 浏览器，或桌面端选「远程服务器」 | 作者的电脑 |

桌面端选「这台电脑」时，同一进程里是 client、server 和自带的 runner，Git、Node.js 和 Agent 由使用者自己装好。

**自带的 runner**

- 实例设置增加 `localRunner`（Harness ID）。`config/studio.yaml`、`container.yaml`、`release.yaml` 为 `local-dev`，`desktop.yaml` 为 `desktop`；旧库启动时按 14.5 的补齐规则从初始配置拿到它。`localRunner` 必须是已登记的 Harness，设置里删掉它返回 400 `服务器自带的 runner 不能删除。`；`GET /v1/setup` 的 `settings` 带上 `localRunner`，前端不给它显示删除按钮。
- 主核心开始监听后，在同一进程里运行这个 runner，连 `http://127.0.0.1:<端口>`，工作目录为 `{dataDir}/runner`（桌面端取启动器的 `workspace`）。第一次启动时主核心给自己发一个注册令牌（`createdBy` 为 0），按下面的流程注册，密钥存到 `{dataDir}/keys/local_runner.key`。runner 退出时主核心随之退出。
- 已经用独立 `opengamebox-harness --id local-dev` 部署的实例，升级后停掉那个进程，由主核心自带的 runner 接替。

**注册令牌**：管理员调用 `POST /v1/setup/harness-tokens`，主核心生成 `crypto/rand.Text()` 令牌，存到 `HarnessToken {token, createdBy, scopeKind, scopeId, createdAt}` 表（范围见 14.11，全局令牌两项为空），返回 `{"token"}`。令牌只能用一次，不过期。

**CLI**：

```sh
opengamebox-runner register --core <可达地址> --token <令牌> [--agent <预设>] [--id <id>] [--name <名称>] [--work-dir <目录>] [--config <路径>]
opengamebox-runner run [--core <本次地址>] [--config <路径>]
opengamebox-runner service install [--config <路径>] [--env-file <路径>]
```

- `register`：先打印环境预检（Git、Node.js 和 14.3 的 gVisor 各项），没有 Git 时退出；再用 14.4 的 `installed` 判断找出已安装的预设，发 `POST /v1/harness-registrations`（`{"token","id","name","agents":[…]}`），把 `{core,id,workDir,key}` 写进 `--config`（默认 `$XDG_CONFIG_HOME/opengamebox-runner/runner.yaml`，权限 0600，示例见 `config/runner.yaml`）。`--id` 默认取主机名转小写、非字母数字换成连字符，`--name` 默认主机名，`--work-dir` 默认 `$XDG_CACHE_HOME/opengamebox-runner`。
- `--agent deepseek` 只为新 runner 登记 DeepSeek，省略时自动检测。指定未安装的预设会在使用令牌前报错。接管已有配置的 ID 保留原 Agent 列表。
- `run`：默认读 `runner.yaml`。临时隧道换地址时 `--core` 仅覆盖这次启动，不改密钥；拉取代码前同步已有仓库的 `origin`。断线即退出。
- `service install`：只支持 Linux。root 写 `/etc/systemd/system/opengamebox-runner.service`，其他用户写 `~/.config/systemd/user/` 下的用户单元，保留 `HOME` 和 `PATH`。`--env-file` 指向 runner 本机的 systemd `EnvironmentFile`，按需设置 `DEEPSEEK_API_KEY` 和 `DSH_HOME`，单元只写文件路径。服务 `Restart=always`，用户单元退出登录后继续运行需要 `loginctl enable-linger`。

**注册**：`POST /v1/harness-registrations` 不要会话，凭令牌。

- `id` 只能是 `[a-z0-9-]+`，`name` 非空；`agents` 不重复且都是已知预设。新 ID 需要至少一个预设，否则返回 400 并提示安装 Agent、检查 PATH。
- 一个事务里：删掉令牌（不存在返回 401 `注册令牌无效或已经用过。`）；这个 `id` 已有密钥返回 409 `这个 Harness ID 已经注册了 runner。`；`id` 不在设置里时连同预设 Agent 追加进实例设置；在设置里时（如精靈里原有的 Harness、旧实例的 `local-dev`）保留它的 Agent，只发密钥。出错时事务回滚，令牌仍可用。
- 新密钥是 32 字节随机数，主核心用主密钥 `{dataDir}/keys/runner_master`（32 字节，第一次用时生成，0600）做 AES-256-GCM 加密（附加数据 `key:<harnessId>`）后存进 `runnerkey.Key {harnessId, sealed, createdAt}` 表，明文只在这次响应里返回：`{"id","key":"<base64>"}`。
- 实例设置里删掉某个 Harness 时，一并删掉它的密钥，要回来得重新注册。
- `GET /v1/harnesses` 每项增加 `registered`。未连接时，没注册的 Harness 卡片给出带 `--id` 的注册命令，已注册的提示在那台机器上 `opengamebox-runner run` 或 `systemctl start opengamebox-runner`。

**预设 Agent**：都是 `sandbox: local`、`permission: allow`，`id` 等于预设名，模式取各适配器固定版本经 ACP 上报的规划模式和默认模式。前端新加预设 Agent 用同一组值。

| preset | command | modes.plan | modes.execute |
| --- | --- | --- | --- |
| `codex` | `npx -y @agentclientprotocol/codex-acp@2.12.1` | `read-only` | `agent` |
| `claude-code` | `npx -y @agentclientprotocol/claude-agent-acp@0.113.0` | `plan` | `auto` |
| `deepseek` | `dsh --profile acp` | 空 | 空（不上报模式，方案走 JSON） |

**前置配置只留必要项**：向导和管理后台的 Agent 卡片只有 Agent、名称和运行环境（自定义 Agent 另有命令、方案格式和模式）。最高权限、规划和执行模式、模型和推理强度都不再出现在前置配置里：

- 模型、推理强度和快速模式在输入框的 Agent 菜单里按每一轮选；快速模式（ACP `category: speed`，值 `on`/`off`）显示为标着「可选」的开关。
- 权限在输入框里按每一轮选，上限为 Agent 的 `permission`（预设为全部允许），没选过时用「自动审核」。
- 运行环境点了这台机器还用不了的 Docker 或 gVisor 时，不切换，弹窗说明要补齐什么：Docker 是装 Docker 或 Podman 后重启 runner；gVisor 列出 14.3 预检里未通过的项，`installable` 时可以一键安装。Harness 卡片不再常驻「gVisor 环境检查」。
- Harness 卡片不显示 ID，没有「添加 Harness」；新机器只能经「用命令注册 Harness」加入。

**前端合并**：生成令牌时记下当时已登记的 Harness，之后每 2 秒读一次 `GET /v1/setup`，新出现的 Harness 替换或并进正在编辑的列表，保存向导或管理后台时不会把它覆盖掉。

### 14.11 runner 的范围（scope）

- Harness 设置增加可选的 `scope: {kind, id}`，`kind` 为 `org`、`project` 或 `personal`（作者 ID），缺省时为全局，服务所有人。
- 发注册令牌的接口按范围分开，令牌表增加 `scopeKind`、`scopeId`，注册出的新 Harness 带上令牌的范围：

| 接口 | 谁能调用 | 范围 |
| --- | --- | --- |
| `POST /v1/setup/harness-tokens` | 实例管理员 | 全局 |
| `POST /v1/orgs/{orgId}/harness-tokens` | 组织管理员 | 该组织的项目 |
| `POST /v1/projects/{projectId}/harness-tokens` | 项目管理员 | 该项目 |
| `POST /v1/me/harness-tokens` | 任何已登录作者 | 只接该作者发起的任务 |

- 已登记的 Harness 用令牌注册时，令牌范围必须与它的 `scope` 一致，否则 403 `这个 Harness 属于另一个范围，不能用这个令牌注册。`。
- `GET /v1/harnesses?projectId=` 只列出为当前作者在这个项目上工作的 runner，输入框用它；不带 `projectId` 时列出全部（设置页用）。每项增加 `scope`。
- 发任务、开终端时检查所选 runner 的范围，不符合返回 403 `这个 runner 不为这个项目或这位作者工作。`。
- 前端：游戏设置（项目管理员）、个人资料、组织（组织管理员）里各有「生成注册命令」；设置页的 Harness 卡片显示「组织专用」「项目专用」「个人」。

### 14.12 资源库

- `Asset {id, kind, name, mime, size, scope, scopeId, createdBy}`，`kind` 由媒体类型决定，只收图片和音频，不超过 50 MB；文件存在 `{dataDir}/assets/{id}`。
- 范围：`personal`（作者自己）、`project`、`org`（项目所属组织，项目不属于组织时 400）。项目能用的素材是项目的、组织的和当前作者自己的。

| 接口 | 说明 |
| --- | --- |
| `GET /v1/projects/{id}/assets` | 这个项目和当前作者能用的素材 |
| `POST /v1/projects/{id}/assets` | multipart：`file`、`scope`；需要编辑者 |
| `POST /v1/projects/{id}/assets/from-version` | `{versionId, path, scope}`，把工程里的文件（例如 Agent 生成的图片）存进资源库；需要编辑者 |
| `DELETE /v1/projects/{id}/assets/{assetId}` | 素材必须在这个项目和当前作者能用的范围内，否则 404 `未找到这个素材。`；上传者或项目管理员才能删 |
| `GET /v1/assets/{assetId}/file` | 下载文件，不需要会话，Harness 和 Agent 用它 |

- **Agent 自己挑**：build 和 target 任务的 `task.assign` 带 `assets: [{name, kind, url}]`（项目、组织和发起请求的作者的素材），Harness 写进提示词，Agent 需要时用 curl 下载到工程里。
- **作者指定**：输入框「＋」里的「资源库」可以选素材、上传并选存到个人、项目或组织。选中的素材作为附件 `{kind: "asset", id, name}` 发送，主核心核对它在可用范围内。Harness 自己从主核心下载，存成附件目录里的 `asset-<id>-<name>`（本机容器里是 `/attachments/…`，服务器上是工作树旁的 `-attachments` 目录），提示词写明文件位置，让 Agent 复制到工程里使用；Agent 访问不到主核心时（本机容器里、服务器开了 `relay`）也能用。
- **生成图片**：提示词告诉能生成图片的 Agent，可以生成素材放进工程；作者在「查看改动」里对新增的图片和音频点「保存」，选范围后经 `from-version` 存进资源库，不会自动入库。

### 14.13 远程服务器的连接和运行方式

- `Remote`（游戏设置的服务器，Agent 的远程服务器）增加：`password`（用密码代替部署密钥登录）、`jumps: [{host, port, user, password?}]`（按顺序穿透的跳板机，每段各自用部署密钥或密码）、`sandbox`（空为直接运行，`docker`、`isolated` 为 gVisor）和 `image`（容器镜像，由部署者在服务器上准备，里面要有 Agent 和构建工具）。
- Harness 为每个服务器在工作目录写一份 `ssh_config-<user@host-port>`：每段一个 Host，后一段用 `ProxyJump` 接前一段，目标的别名是 `opengamebox-target`。部署密钥的段 `BatchMode yes`，密码的段只用密码登录。ssh、git over SSH（`GIT_SSH_COMMAND=ssh -F …`）和 relay 都用这份配置。
- 密码由运行 Harness 的程序自己当 askpass：设置 `SSH_ASKPASS` 为自身、`SSH_ASKPASS_REQUIRE=force`，密码按 `user@host` 放在环境变量 `OPENGAMEBOX_SSH_PASSWORDS` 里，只传给 ssh 进程；程序以这个环境变量启动时，按提示里的 `user@host` 输出密码后退出。不需要 `sshpass`。
- `sandbox` 为 `docker`、`isolated` 时，Agent 和终端在服务器上用 `docker run --rm -i -w <dir> -v <dir>:<dir> [-v <附件目录>:<附件目录>] [--runtime=runsc] -e … <image>` 运行，容器里看到的工作目录和附件目录与服务器上的路径相同。
- 密码加密保存：主核心第一次用时在 `{dataDir}/keys/secret.key` 生成独立的 32 字节密钥（0600，与 runner 的密钥分开），保存实例设置和项目设置时用 AES-256-GCM（随机 nonce，附加数据 `ssh-password`）把服务器和每段跳板机的密码封成 `sealed:v1:<base64>`；库里和接口返回的都只有密文，前端原样提交时不会重复加密。只在发 `config`、`task.assign`、`terminal.start` 给 Harness 时解开。初始配置文件里直接写明文密码会在下发时报错 `SSH 密码没有加密保存，请在设置里重新填写一次。`。

### 14.14 互动叙事模板（WebGAL）

- `template/galgame` 改用 [WebGAL](https://github.com/OpenWebGAL/WebGAL) 4.6.7 发行包，按 MPL-2.0 授权；`game/LICENSE-WebGAL.txt` 是许可全文，`game/NOTICE.md` 写明来源和改动（删除三条 `@font-face` 和字体文件，界面用系统字体）。
- 剧本在 `game/game/scene/*.txt`，入口 `start.txt`；构建命令 `node check.mjs` 检查剧本引用的场景、背景和立绘都存在。模板里的 `AGENTS.md` 给 Agent 说明剧本写法，`WEBGAL.md` 是按官方文档整理的剧本速查（对话、背景立绘、音频、场景分支、标签、变量和条件、常见错误），AGENTS.md 要求写剧本前先读它。
- `opengamebox.yaml` 增加可选的 `license`，`GET /v1/templates` 每项带上它，模板卡片显示为标签（这里是「WebGAL（MPL-2.0）」）。

## 15. 对话、活动流与上下文压缩

### 15.1 对话

一个项目可以有多个对话，每个对话对应 Harness 上一个独立的 ACP 会话。新开对话等于给 Agent 一个干净的上下文，代码和版本仍然共享。

```go
type Conversation struct {
	ID        uint64    `json:"id" gorm:"primaryKey"`
	ProjectID uint64    `json:"-" gorm:"not null;index"`
	Title     string    `json:"title" gorm:"not null"` // 取第一条作者消息的前 40 字，作者可改
	SeedID    *uint64   `json:"seedId"`                // 从哪个对话的摘要继续，没有为 null
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}
```

- `Message` 和 `Task` 增加 `ConversationID uint64`（JSON 为 `conversationId`）。创建项目时自动建第一个对话。
- `GET /v1/projects/{id}/conversations`：按 `updatedAt` 倒序返回。
- `POST /v1/projects/{id}/conversations`：请求体 `{"seedId":null}` 或 `{"seedId":3}`。带 `seedId` 时，新对话的第一条消息是该对话最新摘要的副本（见 15.3），Agent 从摘要继续。
- `PATCH /v1/projects/{id}/conversations/{conversationId}`：改 `title`。
- `GET /v1/projects/{id}/messages?conversation={conversationId}`：只返回该对话的消息。`POST /messages` 和 `target` 任务的请求体增加 `conversationId`。
- 事件：`conversation.created`、`conversation.updated`，data 为完整对话。
- **从消息分支**：`POST /v1/projects/{id}/conversations` 带 `{"branchFrom": 消息 ID}` 时，新对话复制那条消息所在对话里到它为止的全部消息（回复、摘要覆盖范围指向复制后的消息），标题为原标题加「（分支）」，返回 201 和对话。原对话不变，Agent 在新对话里按复制来的历史重建会话。消息不存在返回 404 `未找到这条消息。`。前端每条消息下方常驻「从这里分支」，作者消息和 Agent 回复都有，Agent 回复写完后才显示。
- **分享对话**：项目内链接是 `/projects/{id}?conversation={对话 ID}`，打开即切到这段对话。公开只读链接：`GET|POST /v1/projects/{id}/conversations/{conversationId}/shares` 列出、新建（`ConversationShare {token, conversationId, createdBy, createdAt}`），`DELETE …/shares/{token}` 作废；`GET /v1/conversation-shares/{token}` 不需要会话，返回 `{"game","title","messages"}`，作废后 404。前端页面 `/c/{token}` 只读显示消息，不登录也能打开；对话标题旁的分享按钮里同时给出两种链接。
- **完成通知**：作者第一次发消息后，页面问一次要不要用系统通知；开启后，页面在后台时 build、target、plan、discuss 任务结束会弹通知。只在前端，不新增接口。
- **回复分段**：Agent 一轮里会先说一段、调用工具、再说一段，每段是一条独立的话。agent 模式的回复收到 `agent_message_chunk` 时追加到 `parts` 的最后一段；收到 `tool_call` 且最后一段不为空时，`parts` 追加一个空段，之后的文字进入新段。`text` 同步追加，换段时先补一个空行，供历史、摘要和字数统计使用。前端每段一个气泡，结构化汇报只从最后一段去掉；`parts` 为空时按 `text` 显示一个气泡。Agent 自行提出方案（15.14）时 `text` 换成方案正文，`parts` 清空。按确认的方案制作（build、target）时，Agent 边做边说的话同样按段写进这条方案消息的 `parts`，`text` 保持审阅时的内容；前端在方案卡片上方逐段显示，制作期间方案步骤作为 Todo 显示在输入框上方。

### 15.2 活动流

工具调用要持久化，刷新后仍能在对话里看到：

- `Task` 增加 `ToolCalls []ToolCallRecord`（JSON 为 `toolCalls`，GORM 用 json serializer，空为 `[]`）。Harness 收到 ACP `tool_call` 时追加，收到 `tool_call_update` 时按 `toolCallId` 更新，主核心推送 `task.updated`。
- `ToolCallRecord` 为 `{"toolCallId","title","kind","status","locations":[{"path","line"}],"command","input","output"}`，`status` 取 ACP 原值：`pending | in_progress | completed | failed`。`rawInput` 带 `command` 时写入 `command`，否则原样写入 `input`（JSON 文本）。`output` 取 `content` 中文本块，用换行连接，超过 4000 字符截断。前端每条工具调用可展开查看。
- 前端把工具调用折叠显示在对应 Agent 回复的气泡里。`task.stream` 仍用于实时刷新，不再是唯一来源。

分支类操作作为系统消息出现在对话里，由主核心写入：

- `MessageAuthor.Kind` 增加 `system`，`Message` 增加 `Event *SystemEvent`（JSON 为 `event`）。
- `SystemEvent` 为 `{"kind","branch","versionId","subjectId","operation","summary","coversUntil"}`，`kind` 取值：
  - `branch`：任务新开了一条功能分支。
  - `commit`：任务产生了提交。
  - `merge`：合并到 main。
  - `git`：rebase / cherry-pick / revert 完成。
  - `summary`：上下文摘要，见 15.3。
  - `continue`：超限后自动接着做的那一轮的请求，`resumes` 为超限的任务，见 15.18。
- 写入时机：任务在新分支上留下第一个提交时先写 `branch`（只聊天、没有改动的 Agent 模式回合不写）；任务成功时写 `commit` 或 `git`；`PUT current-version` 成功时写 `merge`。都写到触发它的对话里，合并写到最近活跃的对话。
- 浏览器本地的检出（切换 HEAD）只在前端显示，不入库。

### 15.3 上下文压缩

目标是长对话不丢关键信息，也不把全部历史塞给 Agent。分三层：

1. **Agent 自带的压缩**：Claude Code 等 Agent 会在自己的会话里自动压缩，Harness 不干预。
2. **对话摘要**：openGameBox 自己维护一份结构化摘要，作为重建会话和新对话继续的依据。
   - 触发：摘要之后的消息累计超过 `compactAfter` 个字符（实例设置，代码常量 `defaultCompactAfter = 24000` 作为默认值），或作者点「压缩上下文」。
   - 执行：主核心派发 `kind=compact` 任务，Harness 在规划模式下让 Agent 输出 JSON `{"goal","decisions":[…],"done":[…],"open":[…],"files":[…]}`，不允许改文件。Harness 依次按整段回复、最后一个 json 代码块、最后一个顶层对象解析，和 JSON 方案相同。
   - 存储：写一条 `author.kind=system`、`event.kind=summary` 的消息，`event.summary` 保存上面的 JSON，`event.coversUntil` 为被压缩的最后一条消息 id，并推送 `message.created`。
   - 前端显示为「已压缩前 N 条消息」的分隔卡片，可以展开看摘要。
   - 手动压缩：`POST /v1/projects/{id}/conversations/{conversationId}/compact`，返回 201 和任务。
3. **重建会话的上下文**：Harness 需要新建 ACP 会话时（Harness 重启、Agent 不支持 `session/load`、新对话带 `seedId`），`history` 只包含最新摘要、摘要之后的全部消息和当前基线的 `git log --oneline -20`，不再发送全部历史。

`discuss`、`plan`、`build`、`target`、`compact` 任务派发给 Harness 时都带上 `conversationId`，Harness 按对话复用 ACP 会话。

### 15.4 上下文用量

方案区输入框旁显示当前对话的上下文用量（环形进度和百分比），悬停显示已用、上限、缓存输入、本轮输入和提示缓存剩余时间。数据由 Harness 提供：

- `Conversation` 增加 `usage`（JSON，可为 `null`）：`{"used","limit"}`，单位为 token。
- Harness 照常把 ACP 的 `session/update` 经 `task.update` 转给主核心。主核心收到 `usage_update` 时把 `used` 和 `size` 写入该任务所在对话的 `usage`（`size` 记为 `limit`），并推送 `conversation.updated`。Agent 不发 `usage_update` 时 `usage` 保持 `null`，前端不显示。
- 超过 `compactAfter` 的自动压缩仍按 15.3。

### 15.5 模型与推理强度

- Harness 探测 Agent 时读取 `session/new` 返回的 `configOptions`，先应用向导里的默认值（`AgentConfig.options`，键为选项 id），再把结果随 `hello` 上报为 `agents[].options`：`[{"id","name","category","current","values":[{"value","name","group","description"}]}]`。只上报 `select` 类选项，`category=mode` 的不上报（模式仍由 `modes` 管理）。
- 后台的 Agent 卡片对每个上报的选项给出默认值选择，写入 `AgentConfig.options`，保存后重新探测。
- 输入框在 Agent 旁边显示 `category` 为 `model` 和 `thought_level` 的选项。`POST /messages` 和 `target`、`git` 任务的请求体带 `options`（`{"<选项 id>":"<值>"}`），主核心按该 Agent 上报的选项校验，不在其中时返回 400。确认方案后的 `build` 沿用出方案任务的 `options`，`compact` 沿用上一个任务的。
- `Task` 增加 `options`，派发时写入 `Assignment.options`。Harness 在会话建立或恢复后，把向导默认值和任务的 `options` 合并，先设 `category=model` 的选项，再逐个 `session/set_config_option`。Agent 拒绝时任务失败。

### 15.6 附件与 Agent 的提示能力

Harness 只在 Agent 初始化时声明 `promptCapabilities.image` 才发送图片块，声明 `embeddedContext` 才发送嵌入资源。未声明时，把图片或资源写成文件放进本次任务的附件目录（容器内为 `/attachments`），改发指向该文件的 `resource_link`。

### 15.7 权限模式

- 权限模式从谨慎到宽松依次为 `ask`（每次询问）、`review`（自动审核）、`rules`（按规则）、`allow`（全部允许）。向导里的 `permission` 是该 Agent 允许的最宽松模式，Harness 随 `hello` 上报为 `agents[].permission`。
- 输入框可以选择不超过该上限的模式。`POST /messages` 和 `target`、`git` 任务的请求体带 `permissionMode`，超过上限或不在上述取值中时返回 400。确认方案后的 `build` 沿用出方案任务的模式，`compact` 沿用上一个任务的。`Task` 增加 `permissionMode`，派发时写入 `Assignment.permissionMode`，Harness 按它而不是向导设置处理权限请求。
- `review`：Harness 为该任务另开一个同一 Agent 的会话（规划模式，拒绝它自己的所有权限请求），把工具调用交给它判断，要求回复 `{"allow","reason"}`。通过时以 `allow_once` 回复，不通过时按 `ask` 转给作者，`permission` 增加 `reason` 字段，方案区显示「自动审核未通过」及理由。

### 15.8 自定义 Skill

作者把常用的要求存成 Skill，在输入框输入 `/名称` 调用，调用时把提示词放进输入框，发送前可以再改。

- 模型 `skills.Skill`：`{"id","scope","name","description","prompt","createdAt","updatedAt"}`。`scope` 为 `project`（这个项目的所有作者可用）或 `account`（只属于创建者，所有项目可用）。名称为小写字母、数字和连字符，最长 32 个字符，同一项目或同一作者下不能重名，重名返回 409。
- `GET /v1/projects/{id}/skills`：返回该项目的 Skill 和当前作者的账号 Skill。
- `POST /v1/projects/{id}/skills`：请求体 `{"scope","name","description","prompt"}`，返回 201。
- `PUT /v1/projects/{id}/skills/{skillId}`、`DELETE /v1/projects/{id}/skills/{skillId}`：只能改动该项目的 Skill 或自己的账号 Skill，否则返回 404。改成 `account` 时归当前作者。
- 同名时的优先级：项目 Skill 高于账号 Skill，二者都高于内置指令和 Agent 上报的 Skill。

### 15.9 停止任务

- `POST /v1/projects/{id}/tasks/{taskId}/stop`：只能停止 `queued` 或 `running` 的任务，否则返回 409。任务还没派给 Harness 时，主核心直接把它结束，返回 200。已派给 Harness 时，主核心发 `task.stop {"taskId"}` 帧，返回 202。
- Harness 收到 `task.stop` 时，Agent 正在 `session/prompt` 中就发 ACP `session/cancel`，这一轮的待批权限请求以 `cancelled` 回复；其他阶段（检出、构建、git 操作）直接取消。之后照常发 `task.finished`，带 `"stopped": true`，没有提交。
- 主核心把这样结束的任务记为 `state=stopped`、`errorMessage="已停止。"`，出方案的回复记为 `failed`，不写 `commit` 系统消息，推送 `task.updated`。
- 待发队列只保存在浏览器里，可拖动排序，也可点一条在输入框里修改：条目留在原位，保存后更新这一条的文字、附件、批注和模式，修改期间不自动发出下一条，切换对话视为取消修改。上一轮成功后，下一条沿用同一对话的 `resultVersionId`。没有新提交时沿用该轮的 `baseVersionId`。停止或失败后由作者手动发送。主核心接受请求后才移除对应条目，发送失败保留原文、附件和目标。

### 15.10 游戏属性与金手指

- `opengamebox.yaml` 增加两个可选项，解析时校验，不合法时构建和读取都报错：
  - `properties: [{key, name, min, max, step, default}]`：要求 `min < max`、`step > 0`、`default` 在范围内。
  - `cheats: [{id, name, kind}]`：`kind` 为 `toggle` 或 `action`。
  - `viewport: {width, height}`：作者推荐的画面尺寸，要求都是正整数。不写表示画面随窗口自适应。
- `GET /v1/projects/{id}/versions/{version}/game-config`：返回该版本声明的 `{"properties":[…],"cheats":[…],"viewport":{…}|null}`，没有声明时为空数组和 `null`。
- 有 `viewport` 时，创作室试玩区在「自适应」设备下把游戏按这个尺寸布局，再等比缩放（可放大也可缩小）铺进试玩区，全屏时同样处理；选桌面、平板、手机时仍按设备尺寸。发布的玩家页面（15.21）也按这个尺寸等比缩放到窗口。没有 `viewport` 时两处都铺满。Harness 的制作提示词说明了何时写它；2D 模板写 960×540，互动叙事模板写 1280×720。
- `/play/{projectId}/{versionId}/index.html` 返回时，主核心在 `<head>` 开头注入桥接脚本，游戏里可用 `window.openGameBox`：
  - `properties(defaults)` 返回带上创作室数值的对象，之后原地更新。
  - `cheat(id, handler)`：toggle 收到 `true/false`，action 无参数调用。
- 试玩页与游戏之间用 `postMessage`：游戏加载后发 `{source:"opengamebox-game",type:"ready"}`；创作室发 `{source:"opengamebox-studio",type:"property",key,value}` 和 `{source:"opengamebox-studio",type:"cheat",id,kind,value}`。
- 试玩工具栏的「游戏属性」面板实时调整，数值只在浏览器里。点「交给 Agent 写回工程」时，把改动整理成一条消息放进输入框，由 Agent 修改 `default` 和代码。Harness 的制作提示词说明了这个约定。2D 模板带了三个属性和两个金手指作为示例。

### 15.11 对话标题

对话的第一轮（build、plan 或 target）成功后，主核心为该对话派一个 kind=title 的任务：Harness 在单独的会话里把第一条作者消息交给同一个 Agent，要求只输出不超过 20 字的标题，结果放在 task.finished 的 title 字段。主核心检查非空且不超过 20 字后写入对话标题，并推送 conversation.updated；不合格时任务失败，标题保持原样。每个对话只派一次。

### 15.12 功能分支

- 从 main 开始的改动新建 `opengamebox-feat/<英文简称>-<编号>` 分支。编号沿用项目的自增计数（next_draft），创建任务时预留；英文简称由 Agent 在结构化汇报里给出。
- **结构化汇报**：build 和 target 这一轮改动了工程文件时，Agent 结束前必须调用创作室工具 `report_work`（15.22），参数 `{"branch","steps":[{"content","status"}]}`，不再在回复里写 JSON。工具当场校验，不合格时把原因作为工具错误返回，Agent 改正后再调用；没有一次合格的汇报时，任务失败，改动不提交。校验内容：`branch` 为 2 到 5 个小写英文单词的连字符名、不超过 30 个字符；有确认的方案时，`steps` 与方案步骤一一对应、文字一致且全部 `completed`。通过后 Harness 用 ACP plan 把方案步骤标为完成，新分支推送到 `opengamebox-feat/<branch>-<branchNumber>`，并在 `task.finished` 里带上 `branch`；主核心核对前缀和编号后写入任务。上下文用完中途保存进度时，新分支名为 `unfinished-work`。没有改动时不要求汇报。
- **plan 模式非必要不出方案**：规划提示词要求 Agent 结合前面的对话判断要不要出方案；只是提问、讨论或信息不够时直接用文字回答。回复里没有 JSON 对象时，Harness 不解析方案，主核心把这条回复当作普通回答（`plan` 为 `null`）。从功能分支的最新提交继续改时，提交接在这条分支后面（快进），不另开分支。
- 以前的 draft/* 分支照常列出、照常可推送；主核心启动时为所有已有仓库重写 update 钩子，允许 opengamebox-feat/* 和 draft/*。
- 文件目标（kind=file）在发给 Agent 的提示里明确要求只改这一个文件。
- 版本列表的右键菜单和「加备注给 Agent」只在前端，把备注整理成文字放进输入框，不新增接口。

### 15.13 对话置顶与删除、项目标题

- Conversation 增加 pinned（布尔）。列表按 pinned、updatedAt、id 倒序。
- PUT /v1/projects/{id}/conversations/{conversationId}/pinned，请求体 {"pinned":true|false}，推送 conversation.updated。
- DELETE /v1/projects/{id}/conversations/{conversationId}：删除对话及其消息和任务，做出的版本留在 Git 里。对话还有 queued/running 任务时返回 409，项目只剩这一个对话时返回 409。成功后推送 conversation.deleted {"id"}。
- 标题任务完成时，如果项目名仍是第一条消息的第一行（从创意创建、作者没改过），用同一个标题给项目改名，并推送 project.updated。
- 前端：对话列表里正在工作的对话显示跳动的三个点；输入框草稿按对话保存在浏览器本地，切换对话不会丢。

### 15.14 Agent 自行提出方案、保存方案修改

- Agent 模式下，Agent 判断需要先确认方向时不修改文件，用 ACP plan 列出步骤，回复最后一行写 [需要确认方案]（wire.ProposalMarker）。主核心在这样的回合结束时（没有新版本、带标记、有步骤）把任务的 kind 改成 plan，回复去掉标记作为方案思路，plan.state=ready。前端随后按普通方案自动打开「审阅方案」。
- PUT /v1/projects/{id}/messages/{messageId}/plan-document，请求体 {"document"}：保存作者改过的方案文档，不开始制作。方案须为 ready 且还没有制作任务，否则 409；文档为空返回 400。之后点执行时，Harness 拿到的就是这份文档。

### 15.15 分享地址

- 实例设置增加 shareUrl（studio.yaml 的 shareUrl，可不填），GET/PUT 设置时随 settings 一起读写，保存时去掉首尾空格和末尾的 /。
- 试玩、分享和对话的公开只读链接依次使用隧道的 `publicUrl`、`shareUrl`、当前访问地址。对话的项目内链接始终用当前访问地址，两类链接分别标注是否为本地地址。runner 注册命令里的本地地址指向执行命令的机器，只适合同机部署。
- 自有穿透、分享、发布和异地 runner 区分回环与内网地址。`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`（含 IPv4 映射的 IPv6 地址）及 `fc00::/7` 提示未接入内网的设备可能无法访问，不阻止保存或生成命令。只判断地址本身，不查询 DNS 或探测连通性。
- 试玩工具栏可在新页面打开当前版本（/play/{projectId}/{versionId}/，限项目成员和分享令牌持有者，见 15.21）。

### 15.16 实时协作（光标、跟随、共同编辑）

- WebSocket GET /v1/projects/{id}/live，需要登录。每帧是一个 JSON 文本：{type, peer?, doc?, update?, updates?, seed?, data?, peers?, self?}。主核心只转发，不解析 data 和 Yjs 内容。
- 连上或有人离开时，主核心给房间里每人发 {type:"peers", peers:[{id,name,uuid,color,avatarUrl}], self}，颜色按进入顺序从 8 种里轮流分配，avatarUrl 与作者资料一致（没有时为 null）。前端按 uuid 去掉自己账号的其他标签页和浏览器，同一个人开了多个页面时头像只显示一次；头像外圈用这个人的光标颜色。
- 浏览器发 `{type:"presence", data}`，主核心只加上发送者的 `peer` 并转发，不保存。`data` 是当前状态快照，各字段可省略。房间成员发生变化时，浏览器重发快照，让新加入者也能看到当前视图。
  - `view`：`atom` 是正在操作的组件（`talk`、`play`、`file`、`history`、`terminal`、`logs`）。`layout.columns` 包含各列的 `size` 和 `panes`，每个分区有 `tabs`、`active`、`size`；`layout.dock` 按顺序列出停靠的组件。`sidebar` 是展开的 `files`、`conversations` 或停靠组件，省略表示收起。`browsing` 表示正在浏览文件树或对话列表，手机端据此切换列表和正文。`maximized` 表示分区最大化。
  - `view.versionId`、`conversation`、`terminal` 记录所看的版本、对话和终端会话。`files` 是按标签顺序排列的 `{path,versionId}` 列表，`file` 是选中的路径。`device` 和 `landscape` 表示试玩设备和方向。快照不含文件正文、未发送的输入或游戏按键。
  - `view.expanded` 是按内容标识记录的展开状态，如 `run:<消息 ID>`、`tools:<消息 ID>`、`call:<任务 ID>:<工具调用 ID>`、`folder:<目录路径>`。`overlay`、`plan`、`changeFile` 和 `preview` 见 15.20。
  - `pointer` 为 `{atom,anchor?,control?,offset?,x,y}` 或 `null`。先按 `anchor` 定位消息、文件、提交、标签等，再按 `control` 定位控件。文字和编辑器按 `offset` 定位字符，不按面板比例换算。`x,y` 是控件或其他非文本目标内的相对位置，`atom:"game"` 时相对试玩画面。`region` 仍为画面上的百分比矩形 `{x,y,width,height}` 或 `null`。
  - `scroll` 是各滚动区域的 `{area,anchor?,offset?,top,left,bottom?}` 列表。`top` 记录锚点相对可视区上沿的像素偏移，`left` 为横向滚动量，`bottom` 表示贴底。对话、工具输出、文件树、版本列表、编辑器和改动对比各自定位。
- 点击头像开始跟随，短暂提示跟随对象和退出方式，不额外占用顶栏。跟随只临时显示对方的视图，不写入本机保存的布局。再点同一头像、对方离开或切到手机布局时恢复自己的选择和阅读位置；直接点击或滚动工作区则接手当前内容。手机布局（宽度不超过 600px）不提供跟随入口，不显示协作者的浮动光标，仍可共同编辑。只读成员仍按自己的权限查看。旧页面不发送 `view.layout`，新版会提示对方刷新后再跟随，主核心和共同编辑协议不变。
- 共同编辑文件：文档键为 <versionId>:<path>。
  - doc.join：主核心回 doc.state {updates:[已收到的 Yjs 更新，base64], seed}；文档第一次被打开时 seed=true，由这个人把文件内容写进文档。
  - 切换文件标签时保留共享文档。关闭未保存的文件前提示作者。连接恢复后，浏览器为每个打开的文档重新发送 `doc.join`，合并 `doc.state` 的更新。若房间已经清空，首位加入者用本地文档初始化，编辑者同步断线期间的修改。
  - doc.update：主核心追加保存并转给同一文档里的其他人。
  - doc.awareness：光标和选区，只转发不保存。
  - doc.leave：最后一个人离开时丢弃这个文档。
  - 保存时，前端照常 PUT 文件生成一次提交，再发 doc.saved {data:{versionId}}；主核心转给其他人并丢弃这个文档，大家一起切到新版本。
- 前端依赖：yjs 13.6.33、y-codemirror.next 0.3.6、y-protocols 1.0.7、lib0 0.2.120。

### 15.17 重新构建、自动压缩时机

- POST /v1/projects/{id}/tasks 支持 {kind:"rebuild", conversationId, subjectId, harnessId, agentId, ...}：为已经提交、但没有试玩产物的版本重新构建。版本必须是 main 或某条功能分支的最新提交，否则返回 409；已经能玩也返回 409。任务不经过 Agent、不产生新提交：Harness 检出这一版，按 opengamebox.yaml 构建，再把产物上传到这一版。完成时主核心检查产物确实存在，并写入 resultVersionId，推送 versions.changed。
- 主核心接收产物时如果出错，会先读完这次上传再返回错误并写日志，Harness 不再只看到 EOF。
- 自动压缩只在对话里没有 queued/running 任务时触发，不会在一轮还在进行时整理摘要。

### 15.18 上下文不够时

- 开始前检查：作者发新消息时，如果这段对话最近一次上报的上下文用量（usage.used/usage.limit）达到 80%，主核心先排一个 compact 任务，再排这一轮，这一轮基于摘要进行。
- 压缩真正生效：compact 任务成功后，Harness 丢掉这段对话的 ACP 会话，下一轮新建会话，带上主核心给的摘要和最近的消息。以前会话会被 session/load 接着用，摘要并不能让 Agent 的上下文变小。
- 中途超限：Agent 的 session/prompt 报错且错误里有上下文超限的字样，或这一轮以 ACP stopReason `max_tokens` 结束时，Harness 丢掉会话；如果是 build 或 target，再把工作区已有的改动提交为「未完成：…」并推送到任务分支。task.finished 带 overflow:true 和 progress（保存的提交，可能为空）。主核心把任务记为 failed，errorMessage 以「上下文用完了」开头；有 progress 时写入 resultVersionId，并立即发起压缩。
- 超限后自动继续：build 或 target 超限时，主核心在压缩任务之后接着排一轮：先写一条系统消息（`event.kind=continue`，`event.resumes` 为超限的任务，`text` 是继续的请求，`author.authorId` 沿用原请求的作者），再写 Agent 回复和一个 agent 模式的 build 任务，起点是 progress（没有时是原起点），Harness、Agent、模型选项和权限模式沿用原任务。这一轮在压缩之后运行，基于摘要和已保存的进度接着做。自动继续的这一轮如果再次超限，不再自动继续，前端在运行卡片上给出「压缩后继续」，由作者决定。
- 前端按常见 Agent 的方式显示：自动继续了的超限任务，运行卡片和其他任务一样显示为「已处理」，不提示失败；`continue` 系统消息不显示；摘要分隔线放在它覆盖的消息和这些消息的回复之后（不按摘要消息自己的 id 排），所以自动压缩出现在这一轮中间，下面接着是继续的回复。发消息前的 80% 预检压缩同样显示在新消息之前。
- DeepSeek 用 todo_write 工具记录步骤。Harness 把它转成 ACP plan 更新，方案进度和「完成 N/M 步」因此能更新。
- 方案执行默认从这段对话最近一次改动所在分支的最新提交开始；没有这样的分支时，才用页面当前的版本。
- 分支名去掉 # + = ! $ % & ; 和反引号。

### 15.19 项目成员与分享链接

- 项目改为成员制。projects.Member {projectId, authorId, role}，role 为 viewer（只读）、editor（编辑）、admin（管理员）。创建项目的人是 admin。启动时，还没有成员的旧项目把所有作者补为成员：实例管理员为 admin，其余为 editor，保持原来人人可改的状态。实例管理员在所有项目里都按 admin 处理。
- GET /v1/projects 只返回自己是成员的项目（实例管理员返回全部）。
- 项目路由不再强制登录，由项目加载器判断角色：成员按成员角色；没有成员身份但请求带有效的分享令牌（请求头 X-Share-Token，WebSocket 用查询参数 share）时按 viewer，没登录的访客显示为「访客」；都没有时，未登录返回 401，已登录返回 403。非 GET 请求至少要 editor，否则返回 403「你在这个项目里只能查看」。
- 分享链接 projects.ShareLink {token, role: viewer|editor}：
  - 管理员：POST /v1/projects/{id}/shares {role} 新建，DELETE /v1/projects/{id}/shares/{token} 作废。
  - POST /v1/shares/{token}（登录可选）：返回 {projectId, role, signedIn}；已登录时把这个人加为成员（只升级不降级）。
- GET /v1/projects/{id}/access：返回 {role, members:[{id,name,uuid,role}], links}，links 只对管理员返回。PUT/DELETE /v1/projects/{id}/members/{authorId} 修改角色、移出成员，只有管理员能做，不能让项目没有管理员（409）。
- 实时协作房间：viewer 只能发 presence 和光标，不能改共享文档、不能发 doc.saved（第一个打开文件的人负责写入初始内容这一次除外），违反时断开连接。
- 前端：/share/{token} 打开链接；未登录时把令牌存在 sessionStorage，之后的请求都带上它，以只读方式进入项目页。

### 15.20 组织、账号管理、跟随弹窗

- 组织：projects.Org {id,name}、projects.OrgMember {orgId, authorId, role: viewer|editor|admin}，项目增加 orgId（可为空）。作者在项目里的角色取项目成员角色和所属组织角色中较高的一个。GET /v1/projects 返回作者是成员的项目，以及作者所在组织的项目。
  - GET /v1/orgs：返回 [{id,name,role,members}]。实例管理员看到全部组织，在每个组织里都按 admin 处理。
  - 首页「我的组织」进入 `/orgs/{orgId}`。只展示 `GET /v1/orgs` 中可见的组织，按 `orgId` 筛选 `GET /v1/projects` 已授权的项目，不改变成员权限。
  - POST /v1/orgs {name}：创建者成为组织管理员。
  - PATCH、DELETE /v1/orgs/{orgId}：改名、删除，只有组织管理员能做。删除组织时，项目保留，只是不再属于这个组织。
  - GET /v1/orgs/{orgId}/members：组织成员都能看。PUT /v1/orgs/{orgId}/members/{authorId} {role} 添加已有账号或改角色，账号不存在返回 404。DELETE 移出。只有组织管理员能做，并且至少保留一位管理员。组织项目页也有「组织成员」入口，不要求实例管理权限。
  - 「成员」可按名称、邮箱和组织搜索，按实例权限筛选。实例管理员可在「成员」或「组织」创建账号，前端确认密码后调用登录入口的 `createUrl`，再按本地身份取得作者 ID，按需调用入组接口。入组失败明确告知账号已创建，继续添加时不重复创建。
  - PUT /v1/projects/{id}/org {orgId|null}：调用者必须是项目管理员；把项目放进某个组织时，还必须是这个组织的编辑或管理员。
- 实例账号管理（只有实例管理员）：PUT /v1/authors/{id}/admin {admin}，DELETE /v1/authors/{id}，两者都返回最新的作者列表。不能删除自己，也不能去掉最后一位实例管理员。删除某组织唯一管理员的账号返回 409。删除账号时一并删除会话、登录身份、项目成员和组织成员记录，写过的消息保留。
- 跟随：`presence.view.overlay` 标记 `changes`、`plan`、`settings`、`share` 或 `publish` 弹窗；`plan` 是正在审阅的方案消息 ID，`changeFile` 是改动列表选中的文件路径。`preview` 标识已发消息的附件、批注或当前版本的游戏属性面板。省略相应字段时关闭弹层。光标层在浏览器顶层。文件在工作区组件中打开，不再使用 `file` 弹窗。

### 15.21 发布给玩家、/play 收紧

- `/play/{projectId}/{versionId}/...` 改为和项目接口相同的访问规则：项目成员（含组织成员、实例管理员）凭会话 Cookie，分享链接的访客在首页地址带 `?share=<令牌>`。带令牌时主核心写一个 `ogb_share` Cookie（HttpOnly，Path 为 `/play/{projectId}/`），游戏随后加载的脚本和素材凭它通过。未登录返回 401，无权访问返回 403。前端的试玩 iframe 和「在新页面打开」按这个规则拼地址。
- 发布：`projects.Publication {token, projectId, versionId, cheats, createdBy, createdAt, updatedAt}`。
  - `GET /v1/projects/{id}/publications`：项目成员都能看，按创建时间升序。
  - `POST /v1/projects/{id}/publications {versionId, cheats}`：项目管理员发布，返回 201。版本必须已有试玩产物，否则 409 `这一版还不能玩，不能发布。`。
  - `PUT /v1/projects/{id}/publications/{token} {versionId, cheats}`：项目管理员把同一个链接改到另一版本，或开关金手指。
  - `DELETE /v1/projects/{id}/publications/{token}`：撤回，链接立即失效。不存在时 404 `这个发布不存在或已经撤回。`。
- 公开地址 `/p/{token}/`，不需要登录：根路径是玩家页面，用 iframe 加载 `/p/{token}/game/`（该版本的产物，同样注入桥接脚本）。`cheats=true` 时玩家页面右上角有可收起的「金手指」面板，按该版本 `opengamebox.yaml` 的 `cheats` 生成：toggle 是可按下的按钮，action 是普通按钮，用 15.10 的 `{source:"opengamebox-studio",type:"cheat",id,kind,value}` 发给游戏；游戏重新发出 `ready` 时，已打开的 toggle 会再发一次。`cheats=false` 时没有面板。游戏属性面板不提供给玩家。
- 不带金手指的发布仍然加载桥接脚本，懂行的玩家可以在浏览器控制台里调用金手指；这里只防止误用，不防作弊。
- 前端：试玩工具栏的链接按钮和 `/share` 命令改为打开「发布给别人玩」弹窗，列出已发布的链接。管理员可以发布当前版本并选择是否带金手指，把已有链接更新到当前版本，开关金手指，或撤回。

### 15.22 创作室工具（MCP）

Agent 用一组 MCP 工具在创作室里做作者能做的事，读写项目，也能看到正在试玩的游戏内部。成员与角色、分享链接、实例管理不开放。

- **传输**：stdio。Harness 在 ACP `session/new` 和 `session/load` 的 `mcpServers` 里给出名为 `opengamebox` 的服务器，Agent 拉起的进程只把 stdin、stdout 接到 Harness，MCP 逻辑在 Harness 里，按行分隔的 JSON-RPC，支持 `initialize`、`ping`、`tools/list`、`tools/call`。
  - 本机运行：命令是运行 Harness 的程序自己（主核心、桌面端或 `opengamebox-runner`），环境变量 `OPENGAMEBOX_MCP=tcp:127.0.0.1:<端口>`，程序看到这个变量就只做管道然后退出，同 SSH askpass 的做法。
  - 本机 Docker、gVisor：只支持 Linux 上的 runner。把程序挂到容器的 `/opengamebox/runner`，把放 Unix 套接字的目录挂到 `/opengamebox/mcp`，变量为 `unix:/opengamebox/mcp/mcp.sock`。Windows、macOS 上的 runner 遇到这种情况时任务失败。
  - 远程服务器（直接运行）：启动 Agent 的 ssh 加 `-o ExitOnForwardFailure=yes -R 127.0.0.1:<20000–59999 的随机端口>:<本机监听地址>`，命令是 `/usr/bin/env bash -c 'exec 3<>/dev/tcp/127.0.0.1/"$0" && { cat <&3 & exec cat >&3; }' <端口>`，服务器上不需要别的程序。服务器上的容器里暂不支持，任务失败。
- **身份**：主核心派发 build、target、plan、discuss 任务时，为发起请求的作者建一个会话（`Task.ToolSession`，JSON 不返回），放进 `task.assign` 的 `session`；任务结束时删掉。工具以这个会话调用 `/v1/projects/{id}/…`，权限和作者自己在页面上一样。只读的轮次（plan、discuss）只给读工具，compact、title 不给工具。
- **读工具**：`get_game`、`list_versions`、`list_files`、`read_file`、`compare_versions`、`get_game_config`、`list_conversations`、`read_conversation`、`list_assets`、`list_skills`、`list_publications`、`inspect_game`。
- **写工具**：`rename_game`、`set_work_dir`、`rename_conversation`、`pin_conversation`、`delete_conversation`、`merge_to_main`、`switch_view`、`save_asset`、`delete_asset`、`save_skill`、`delete_skill`、`publish_version`、`unpublish`。每次调用先按这一轮的权限模式决定（全部允许、规则、自动审核、询问，同 15.7），`merge_to_main` 和 `switch_view` 不论模式都先问作者；被拒绝时工具返回「作者没有允许……」。Agent 自己对这些工具发的 ACP 权限请求（标题或名称里带 `opengamebox`）直接放行，避免问两次。
- **门禁**：`report_work`，见 15.12，只在 build、target 里提供。
- **问作者**：`ask_author`，见 15.26，只读的轮次也提供。
- **看游戏内部**：`inspect_game` 调 `POST /v1/projects/{id}/game-inspections`（编辑者）。主核心向这个项目打开着的页面推 `game.inspect`，最多等 15 秒；没有打开的页面返回 409，没人回答返回 504。页面在试玩面板里有游戏时，向 iframe 发 `inspect`，bridge 回答 `{title,size,canvas,properties,cheats,state,logs,screenshot}`，页面加上 `versionId` 经 `POST /v1/projects/{id}/game-inspections/{requestId}` 交回，先到的为准。bridge 记最近 200 条控制台输出和报错，`screenshot` 是第一个 canvas 的 PNG（base64），`state` 是游戏用 `openGameBox.inspect(() => ({…}))` 公开的状态。工具把截图作为 MCP `image` 内容返回，其余作为文本。
- 提示词告诉 Agent 有这些工具，工程文件仍直接在工作目录里改，并让它用 `openGameBox.inspect` 公开关键运行状态。

### 15.23 选择工作目录

游戏设置里的「工作目录」和服务器的「工作目录」旁有「选择」，浏览 Harness 那台机器或游戏服务器上的目录。

- `POST /v1/projects/{id}/directories`，项目编辑者，请求体 `{"harnessId","path","server"?}`。`path` 为空时从 Harness 用户的主目录开始；本机只接受绝对路径。`server` 是正在编辑的服务器（密码可以是刚填的明文，也可以是已保存的密文），不填 `workDir` 也行；主机、端口、用户不全时 400。Harness 要在这个作者对这个项目能用的范围里（14.11），未连接时 409，20 秒没回答 504。
- 主核心发 `dirs.list {requestId,path,server?}`（服务器密码已解开），Harness 回 `dirs.result {requestId,path,dirs,error?}`；接口返回 `{"path","dirs","error"?}`，`path` 是解析后的绝对路径。
- Harness 用自己运行的用户去读，不提权，只返回子目录名字，不读文件。本机：没有权限返回「没有权限读取这个目录。」，不存在返回「没有这个目录。」。服务器：经 SSH 以登录用户执行 `cd` 和列目录，不跟随符号链接；进不去或读不了时返回原因，SSH 连不上时返回 ssh 的报错。前端把这些原因直接显示在选择框里。

### 15.24 下载成品、导出和导入工程（第二种分享方式）

把某个版本交给别人：成品拿去直接玩，工程在另一个创作室里接着做。

- `GET /v1/projects/{id}/versions/{versionId}/build`，项目成员（含只读），返回这一版试玩产物的 zip，文件名为「游戏名-短提交号-成品.zip」。`index.html` 注入和试玩时相同的 bridge（不含 15.25 的点选脚本），包里不带 `.js.map`、`.css.map`，所以游戏里的 `properties()`、`cheat()` 离开创作室也能运行，取声明的默认值。解压后用任意静态服务器打开 `index.html` 即可。没有试玩产物时返回 409 `这一版还没有试玩构建，构建完成后才能下载成品。`。前端在提交菜单「下载这一版的成品」和发布对话框「下载成品」。

- `GET /v1/projects/{id}/versions/{versionId}/export`，项目成员（含只读），返回这一版全部文件的 zip（`git archive --format=zip`），文件名为「游戏名-短提交号-工程.zip」。前端在版本列表的提交菜单里「导出这一版的工程」，发布对话框里「导出工程」。
- `POST /v1/projects/import`，登录作者，multipart：`file` 为 zip，`name` 可选。zip 的根目录或唯一的顶层文件夹里要有 `opengamebox.yaml`，不能带 `.git`，路径必须在工程内，否则 400。新游戏的首个提交「导入的工程」即 zip 里的文件。如果包含 `output/index.html`，用 `output` 目录作为试玩产物。只含源码的工程也能导入，首版 `playable=false`，在试玩区点「重新构建」生成产物（见 15.17）。游戏名依次取表单的 `name`、zip 文件名（去掉导出时加的「-短提交号」）、`opengamebox.yaml` 的 `name`，构想取 `description`。导入者成为管理员，返回 201 和 `Detail`。前端在首页模板下方和「我的游戏」标题旁「导入工程」。
- 对话、方案、素材库和成员不随工程导出，只有版本里的文件。

### 15.25 点选 Three.js 对象

「指哪改哪」点到 Three.js 画面时，目标是被点中的 3D 对象，带着创建它的源码位置。游戏代码不需要为此改动。

- **点选脚本**：主核心只在 `/play/{projectId}/{versionId}/` 的 `index.html` 里注入（`internal/repo/bridge.go` 的 `pickScript`）。它经 `__THREE_DEVTOOLS__` 得到渲染器和加载器，记下最近一帧画了哪些场景、用哪个相机；在 `Object3D` 构造函数给 `isObject3D` 赋值时记下调用栈；加载模型时记下文件地址。
- **截图**：点选脚本让 WebGL 画布一律以 `preserveDrawingBuffer: true` 创建；WebGPU 没有这个选项，读图前先重画最近一帧（`openGameBoxPick.redraw`）。指哪改哪和 `inspect_game` 都用它，游戏暂停时也能截到画面，游戏代码不用设置。
- **发布页和成品**：不注入点选脚本，也不提供 sourcemap（`/p/{token}/game/` 下的 `.js.map`、`.css.map` 返回 404），因为里面有完整源码。
- **前端**：`web/src/object3d.ts` 用射线找到最前面的可见对象，再用 sourcemap 把调用栈换算成源码位置，去掉 `node_modules` 里的部分。

```go
type Object3D struct {
	Name, Type string
	Geometry   string             // 几何体类型
	Parameters map[string]float64 // 几何参数
	Color, Texture, Model string  // 没有时省略；model 是模型文件
	Instance   *int               // InstancedMesh、BatchedMesh 里的第几个
	Position, Point [3]float64    // 世界坐标：对象的位置、点中的位置
	Box        Box
	Chain      []ObjectNode       // 从点中的对象到最外层父级，至少一项
}
type ObjectNode struct { Name, Type string; Created, Added []SourceLine } // 从最内层调用排到外层
type SourceLine struct { Path string; Line, Column int; Code string; Built bool } // built：位置在构建产物里
```

`object.type` 为空或 `chain` 为空时返回 400。

### 15.26 Agent 问作者

Agent 差作者的一两个选择时，用创作室工具 `ask_author` 提一到四个问题，任务保持 `running`，得到回答后在同一个会话里接着做。所有 Agent 走同一条路，不依赖 ACP 的 `elicitation`（DeepSeek Harness 不支持）。

- **不在工具里等**：Agent 给工具调用的时间很短（DeepSeek Harness 是 60 秒），所以工具立即返回，让 Agent 结束这次输出。Harness 在 `session/prompt` 返回后发 `question.request`，收到回答再发一次 `session/prompt`，内容是问题和回答。
- **帧**：`question.request`（Harness → 主核心）`{"taskId","question"}`，写入任务的 `question` 并推送 `task.updated`；`question.answer`（主核心 → Harness）`{"taskId","requestId","answers"}`。
- **接口**：`POST /v1/projects/{id}/questions/{requestId}`（编辑者），请求体 `{"answers":["像素风",""]}`，与 `questions` 一一对应，空串表示由 Agent 决定；多选的几项和作者自己写的话由前端用「；」连成一条。返回 200 和任务。`requestId` 不是当前的问题或条数不符时返回 409。
- **记录**：主核心把问答作为引用写进这条回复，build、target 写在 `parts` 里单独一段，推送 `message.updated`。
- 等待期间作者可以照常停止任务；任务结束时清空 `question`。

```go
type Question struct {
	RequestID string         `json:"requestId"`
	Questions []QuestionItem `json:"questions"`
}
type QuestionItem struct {
	Question string           `json:"question"`
	Multiple bool             `json:"multiple,omitempty"` // 可以多选
	Options  []QuestionOption `json:"options"`            // 空数组表示只能自己写
}
type QuestionOption struct { Label, Description string }
```

以下目标算作未适配。照常提交，Harness 在提示词里写明缺什么，让 Agent 先完成作者的要求，并允许为这些目标做适配改造：

| 情况 | 怎么判断 | 给 Agent 的说明 |
| --- | --- | --- |
| 构建没有 sourcemap | `chain` 里有 `built` 的位置 | 按名称、几何参数、颜色和截图找源码，并让构建输出外链 sourcemap |
| 对象由库代码创建，例如来自模型文件 | `chain[0].created` 为空 | 按 `model` 和节点名处理，从加载完成后的代码里取出它再改 |
| 不是 Three.js 画面，或点在空白背景上 | `element.tag` 是 `canvas` | 按 `element.point`、截图和绘制代码找到作者指的内容 |

## 16. 变更记录

前端已按以下变更实现，后端需要配合：

| 日期 | 变更 | 涉及章节 |
| --- | --- | --- |
| 2026-12-23 | 账号密码登录内置到主核心，去掉 `auth-local` 插件：路由改到 `/v1/auth/local`，登录和注册成功返回 200、201，不再 302；`registration` 移到实例设置顶层，修改立即生效 | 1、6、12、12.1、14.5 |
| 2026-12-23 | 注册和管理员添加账号时邮箱可为空，没有邮箱的账号用名称登录；`POST /users` 的 `name` 改为必填 | 12、12.1 |
| 2026-12-23 | Agent 可以在一轮中途问作者：工具 `ask_author`，帧 `question.request`、`question.answer`，`Task` 增加 `question`，新增 `POST /v1/projects/{id}/questions/{requestId}` | 3、15.22、15.26 |
| 2026-12-23 | 导出工程的文件名改为「游戏名-短提交号-工程.zip」 | 15.24 |
| 2026-12-23 | 发消息和 `target` 任务的请求体增加 `plain`，简易模式下 Agent 用大白话回复 | 4.4 |
| 2026-12-23 | 设置向导里管理员的邮箱可为空，没有邮箱的本地账号用名称登录；`PATCH /v1/auth/me` 的 `email` 可为空；登录失败的提示改了文字 | 12.1、14.5 |
| 2026-12-23 | 指哪改哪可以点选 Three.js 对象：`Target` 增加 `kind=object3d` 和 `object`，`ElementInfo` 增加 `point`；试玩页注入点选脚本，发布页和成品不带 sourcemap；未适配的目标由 Agent 处理并允许适配改造 | 3、4.5、15.24、15.25 |
| 2026-12-23 | 新增 `GET /install.md`，提供安装教程 Skill，内容在 `web/install.md`，随主核心一起嵌入。 |
| 2026-12-21 | 新增 `GET /install.sh`、`GET /install.ps1`，runner 一条命令安装、注册并启动。远程客户端通过 `GET /v1/setup` 验证实例并检测掉线，重连保留编辑现场。跟随改为点击头像切换，文件标签用黄圈标出未保存改动 | 14.2、14.5、14.9、14.10、15.16 |
| 2026-12-21 | 工作区支持侧栏停靠；扩展 `/live` 的 `presence`，按内容同步标签、对话、文件、展开项、弹窗、滚动和光标。主核心仍只转发。对外链接和客户端设置区分本地与内网地址 | 14.9、15.15、15.16、15.20 |
| 2026-12-21 | 成员列表增加组织角色；本地账号支持显示名，明确实例和组织管理权限，创建后可直接加入组织 | 12、15.20 |
| 2026-12-21 | 桌面客户端设置、自有穿透与安装帮助；runner 按平台生成一条 GitHub 拉取命令，异地注册与分享共用对外地址 | 13、14.2、14.5、14.9、14.10 |
| 2026-12-20 | 项目增加 `coverUrl` 和封面读写接口；首页提供项目详情和组织项目页 | 4.2、14.8、15.20 |
| 2026-12-20 | 修复 Windows 桌面端隐藏控制台的输出句柄，统一标注本地地址，增加返回首页入口。接口不变 | 13、14.9、15.15 |
| 2026-12-20 | 异地 runner 用 WebSocket Ping 保持空闲连接，兼容原有主核心 | 7.1 |
| 2026-12-20 | 管理员在实例设置和 Agent 页可查主核心及各在线 runner 的版本、Nightly 标记、构建时间和提交号。`/v1/setup`、`/v1/harnesses` 及首次 `hello` 增加可选的 `build` | 4.3、7.1、14.5 |
| 2026-12-20 | 公网 runner 沿用 WebSocket 密钥认证，任务和终端下发 `transfer`；新增 `localCore`、`probing`、`probeErrors`、`modelWarning`、`PUT /v1/setup?probe=1`；更新 DeepSeek 探测、runner CLI、独立发行包与容器部署说明 | 7.3、14.1、14.2、14.4、14.5、14.10 |
| 2026-12-20 | 公开链接启动不了或运行中自行退出都不再让主核心退出：`GET /v1/tunnel` 返回 502 和原因；新增 `POST /v1/setup/tunnel` 重新连接，`PUT /v1/setup` 在隧道设置没变时不重启隧道；前端只在 503 时轮询 `/v1/tunnel` | 13、14.5 |
| 2026-12-20 | 只改前端、不改接口：待发消息改为原位编辑后保存；每条消息下方常驻复制、分支和分享，Agent 回复写完后才显示 | 15.1、15.9 |
| 2026-12-20 | 待发消息沿用上一轮的版本，`target` 允许单独指定 `baseVersionId`。保留文件草稿，重连时重新加入文档。允许导入不含试玩产物的源码包 | 4、5.3、15.9、15.16、15.24 |
| 2026-12-15 | Agent 流式文字不再逐段写库和推送整条 `message.updated`，改为新增的 `message.appended` 增量事件，按 `seq` 和消息的 `streamed` 字段排序；`task.stream` 不再转发 `agent_message_chunk`。页面事件按连接排队发送，积压超过 256 帧的连接会被断开，页面重连后重新读取 | 4.8、7.1 |
| 2026-12-07 | cloudflared（匿名临时链接和自己的隧道）固定用 `--protocol http2`，不再依赖出站 UDP；匿名临时链接等 cloudflared 报告 `Registered tunnel connection` 后才作为公开链接，之前 `GET /v1/tunnel` 仍是 404 | 14.5 |
| 2026-12-07 | 下载成品：`GET …/versions/{versionId}/build` | 15.24 |
| 2026-12-07 | 导出和导入工程：`GET …/versions/{versionId}/export`、`POST /v1/projects/import` | 15.24 |
| 2026-12-07 | 按方案制作时 Agent 的文字流进方案消息的 `parts`；方案步骤在制作期间作为 Todo 显示在输入框上方 | 15.1 |
| 2026-12-07 | Agent 工具 `switch_view`（每次问作者）和 `POST /v1/projects/{id}/view`、`view.switch` 事件；停在 main 上的页面在 main 前进时跟过去 | 4.8、15.22 |
| 2026-12-07 | 选择工作目录：`POST /v1/projects/{id}/directories`（编辑者），主核心经 `dirs.list` / `dirs.result` 帧让 Harness 列出本机或游戏服务器上的子目录 | 14.13、15.23 |
| 2026-12-07 | 对话分支（`branchFrom`）、对话分享（项目内链接、`/conversations/{id}/shares`、公开的 `/v1/conversation-shares/{token}` 和 `/c/{token}` 页面）；`GET /v1/deploy-key` 让编辑游戏服务器的作者看到并复制部署公钥；Agent 完成时的系统通知 | 15.1、14.13 |
| 2026-12-07 | 创作室工具：Harness 经 stdio 提供 `opengamebox` MCP 服务器（读写工具、`inspect_game`、`report_work`），`task.assign` 增加 `session`，`Task` 增加 `ToolSession`；结构化汇报改为调用 `report_work`；新增 `POST /v1/projects/{id}/game-inspections`、`…/game-inspections/{requestId}` 和 `game.inspect` 事件，bridge 增加 `openGameBox.inspect`、控制台记录和截图 | 3、4.8、7.2、15.12、15.22 |
| 2026-12-07 | 文件树操作：`POST /v1/projects/{id}/versions/{versionId}/changes`（put、delete、mode、move、copy）；`GET …/versions/{versionId}/raw/{path...}` 原样返回文件；文件在工作区「文件」面板里以多个标签打开，图片直接显示，音频和视频可以播放；文件树和资源库可拖进输入框 | 11.2 |
| 2026-12-07 | `harnesses.changed` 事件；管理后台可改公开链接；注册 runner 的命令用公开地址，地址只在本机时提示先开公开链接；起标题的提示把作者原话当材料，避免 Agent 照做 | 4.8、14.5、14.10 |
| 2026-12-07 | 中途超限改为压缩后自动继续：`SystemEvent` 增加 `continue` 和 `resumes`；ACP stopReason `max_tokens` 也按超限处理；对话摘要和方案一样，可以包在 json 代码块里 | 15.2、15.3、15.18 |
| 2026-12-07 | `Message` 增加 `parts`：agent 模式的回复按工具调用分段，前端每段一个气泡 | 3、15.1 |
| 2026-12-07 | 作者指定的 `asset` 附件改由 Harness 下载进附件目录，不再让 Agent 去 curl；服务器上的 Docker、gVisor 同时挂载附件目录；`DELETE /v1/projects/{id}/assets/{assetId}` 先核对素材在这个项目的可用范围内，否则 404 | 11.2、14.12、14.13、17 |
| 2026-12-07 | `assets/from-version` 改为读取原始文件，图片和音频不再返回 415；文档同步：数据模型补 `HarnessScope`、`Remote` 的 14.13 字段和 `Hop`，附件补 `upload`、`asset`，`GET /v1/harnesses` 补 `registered`、`scope`、`?projectId=`，`task.assign` 补 `branchNumber`、`assets`，`task.finished` 补 `branch`，`HarnessToken` 补范围字段 | 1、3、4.3、7.1、7.2、11.2、14.10、14.12、17 |
| 2026-12-07 | runner 范围（全局、组织、项目、个人）和三个新的注册令牌接口；资源库（`/v1/projects/{id}/assets`、`/v1/assets/{id}/file`、`asset` 附件、`task.assign.assets`）；远程服务器支持密码登录、多段跳板机和服务器上的 Docker、gVisor；互动叙事模板改用 WebGAL（MPL-2.0），模板增加 `license`；对话里不再显示结构化汇报 JSON | 14.11、14.12、14.13、14.14 |
| 2026-12-07 | 功能分支改为英文简称，由 Agent 的结构化汇报给出（`branchNumber`、`task.finished.branch`）；build/target 有改动时必须输出结构化汇报，Harness 验证不通过则任务失败；plan 模式非必要不出方案 | 5.3、7、15.12 |
| 2026-12-07 | server、runner、client 三个角色：`cmd/register` 和 `cmd/harness` 合并为 `cmd/runner`（register、run、service install）；runner 注册后拿长期密钥，连接时做 AES-256-GCM 挑战应答，主核心用主密钥加密保存；主核心按 `localRunner` 自带一个 runner；`GET /v1/harnesses` 增加 `registered`，`settings` 增加 `localRunner`；前置配置去掉权限、模式和模型选项，运行环境缺东西时弹窗说明 | 7、14.2、14.4、14.5、14.9、14.10 |
| 2026-12-07 | 一键注册 Harness：新增 `cmd/register` CLI、一次性注册令牌 `POST /v1/setup/harness-tokens`、`POST /v1/harness-registrations` 和 `HarnessToken` 表；Harness 列表下方增加「用命令注册 Harness」 | 14.5、14.10 |
| 2026-12-07 | gVisor 环境预检：`hello` 和 `GET /v1/harnesses` 增加 `gvisor`；管理员可一键安装（`POST /v1/setup/harnesses/{harnessId}/gvisor`、`gvisor.install` 和 `gvisor.result` 帧），Harness 卡片增加「gVisor 环境检查」 | 4.3、7.1、14.3、14.5 |
| 2026-12-07 | 游戏的 `server` 增加可选 `relay`，打开后由 Harness 经 SSH 中转仓库，服务器不需要访问主核心；「游戏设置」增加「经 Harness 同步代码」开关 | 3、4.2、7.4、14.6、17 |
| 2026-12-07 | 文档同步：数据模型补 `Project.WorkDir`、`Server` 和 `wire.Remote`；`hello`、`task.assign` 示例、Harness 工作目录与会话键、终端的 `workDir`/`server`、公开链接提示、按游戏选服务器、新增桌面端一节；待确认补服务器拉取仓库的限制。接口不变 | 3、4.2、7、11.7、13、14.6、14.9、17 |
| 2026-12-06 | 隧道设置保存后立即生效，启动失败返回 502；分享和发布对话框在本机地址上提示开启公开链接（临时链接、ngrok、自有穿透地址） | 14.5 |
| 2026-12-06 | 项目增加 `workDir` 和 `server`，`PATCH /v1/projects/{id}` 可单独修改；`task.assign`、`terminal.start` 增加 `workDir`、`server`；桌面端启动器可选 Harness 工作目录 | 4.2、7.2、11.5 |
| 2026-12-06 | `branch` 系统消息改在任务留下第一个提交时写入，只聊天的 Agent 模式回合不再记新分支；试玩区在 Agent 改动文件后才显示「制作中」 | 15 |
| 2026-12-06 | `hello` 和 `GET /v1/harnesses` 增加 `installed`，列出 Harness 所在机器上已安装并登录的 Agent 预设 | 14.4 |
| 2026-12-06 | 会话 Cookie 加 `Max-Age` 400 天，浏览器和桌面端重启后不再要求重新登录 | 4 |
| 2026-12-06 | Go 升级到 1.27.4；新增桌面端 `cmd/desktop`（MyGo），主核心与 Harness 同进程，初始配置 `config/desktop.yaml`，接口不变 | 1、8 |
| 2026-12-04 | 指哪改哪改为多处目标，每处带批注和截图 | 3、4.5、7.2、7.3 |
| 2026-12-04 | Figma 改为 Agent 侧官方 MCP，取消内容源插件和集成接口 | 6、11.2、11.4 |
| 2026-12-04 | 资料与账号：改名、头像、改密码、创建用户 | 12 |
| 2026-12-04 | 试玩公开链接，ngrok 或 cloudflared 在实例设置中配置 | 13 |
| 2026-12-04 | 对话、活动流（工具调用持久化、分支系统消息）、上下文压缩 | 15 |
| 2026-12-04 | 工作区侧边栏：文件树与只读查看，新增按路径读取文件内容的接口 | 11.2 |
| 2026-12-04 | 成员列表 `GET /v1/authors`；创建本地账号移到「成员」弹窗 | 12 |
| 2026-12-04 | 首个接入方案：Codex（codex-acp 2.12.1），本机与 gVisor 两个 Harness，沙箱镜像 | 14.4 |
| 2026-12-04 | 首次启动向导：/v1/setup 系列接口、管理员标记、旧库设置自动补齐 | 14.5 |
| 2026-12-04 | Agent 改为在向导里配置，Harness 只需 `--core` 和 `--id`；探测平台、gVisor 可用性和 Agent 模式；预设 Codex 与 Claude Code | 14.4 |
| 2026-12-04 | 公开链接默认走 cloudflared 匿名 Quick Tunnel；自有隧道只填 token 和域名，命令由主核心生成，`command` 仅作高级覆盖 | 13、14.5 |
| 2026-12-04 | 前端控件约定：Switch、Choice、Picker、data-tip、Lucide | 10.1 |
| 2026-12-04 | 文件页可直接编辑保存，`PUT .../files/{path}` 由主核心直接生成提交 | 11.2 |
| 2026-12-04 | 查看改动弹窗：`GET /compare` 返回按文件拆分的 diff | 11.2 |
| 2026-12-04 | 方案详情：`Plan.summary`、`PlanEntry.detail` 和 `files`。ACP 的 plan 只有 `content`，Harness 在规划模式的提示词里要求 Agent 最后输出一段 JSON `{"summary","entries":[{"content","priority","detail","files"}]}`（即 `planFormat: json`），解析后写入；`planFormat: acp` 时只用 ACP plan，`summary` 留空。前端用 Markdown 渲染 summary、detail 和 Agent 回复 | 3 |
| 2026-12-04 | 方案审阅弹窗：方案增加 risks、acceptance、document、editedBy；build 可带作者修改后的 document | 11.6 |
| 2026-12-04 | 本地账号改为邮箱注册与登录，Author 增加 email，未上传头像时用 Gravatar | 12.1、14.5 |
| 2026-12-04 | 终端改为手动新建的常驻会话：Harness 上报 shells，新建时选 Shell，新增 /input | 11.7 |
| 2026-12-04 | 运行环境增加 Docker（兼容 Podman）与远程服务器（SSH 部署密钥）| 14.6 |
| 2026-12-04 | 作者 UUID；思考提示词移入实例设置 thinkingWords；ACP 格式 summary 留空 | 14.7 |
| 2026-12-04 | 项目模板：threejs、2d、galgame、blank；GET /v1/templates；创建项目必填 template；首页列出项目 | 14.8 |
| 2026-12-04 | 模板预览图 /v1/templates/{id}/preview；创建项目可带 attachments，新增 upload 附件类型 | 14.8 |
| 2026-12-04 | 对话上下文用量 usage，由 Harness 按 Agent 实际提供的数据上报 | 15.4 |
| 2026-12-04 | 启动与部署，含 gVisor 隔离运行步骤，Harness 配置新增 `runtime`、`mounts`、`env`、`network`、`imports` | 14 |
| 2026-12-05 | 组织与组织角色、项目归属组织；实例账号管理；跟随同步弹窗 | 15.20 |
| 2026-12-05 | 项目成员制（只读/编辑/管理员）、分享链接、访客只读 | 15.19 |
| 2026-12-05 | 上下文不够时：开始前压缩、中途超限保存进度并压缩后继续；todo_write 转方案进度 | 15.18 |
| 2026-12-05 | rebuild 任务；产物上传错误可见；自动压缩等对话空闲 | 15.17 |
| 2026-12-05 | 实时协作：/live 房间、光标、跟随、Yjs 共同编辑 | 15.16 |
| 2026-12-05 | 分享地址 shareUrl；新页面打开试玩；不安全地址的提示 | 15.15 |
| 2026-12-05 | Agent 模式可提出方案（[需要确认方案]）；方案修改可只保存（plan-document） | 15.14 |
| 2026-12-05 | 对话置顶与删除（pinned、PUT pinned、DELETE、conversation.deleted）；项目名跟随首个对话标题 | 15.13 |
| 2026-12-05 | 功能分支改名 opengamebox-feat/<功能>，同分支快进；文件目标只改该文件 | 15.12 |
| 2026-12-05 | 对话标题由 Agent 生成，限 20 字（kind=title） | 15.11 |
| 2026-12-05 | 游戏属性与金手指：`opengamebox.yaml` 声明、`game-config` 接口、试玩桥接脚本 | 15.10 |
| 2026-12-05 | 停止任务：`/stop` 接口、`task.stop` 帧、`stopped` 状态 | 15.9 |
| 2026-12-05 | 自定义 Skill：项目和账号两种范围，可覆盖同名指令 | 15.8 |
| 2026-12-05 | 上下文用量改由主核心读取 ACP `usage_update` | 15.4 |
| 2026-12-05 | Agent 未声明图片或嵌入资源能力时改发文件链接 | 15.6 |
| 2026-12-05 | 权限模式：输入框按任务选择，向导设上限，新增自动审核 `review` | 15.7 |
| 2026-12-05 | 模型与推理强度：Agent 上报 ACP config options，后台设默认值，输入框按任务选择 | 15.5 |
| 2026-12-05 | 讨论和执行合并为 `agent` 模式：可以只回答不改动，无改动时不提交、不算失败，回复文字流式显示 | 4 |
| 2026-12-05 | 工具调用记录增加 `input`、`output`；`planFormat: json` 的方案也转发文本片段，解析成功后主核心清空回复的 `text` | 3、15.2 |
| 2026-12-05 | 隔离运行时预设的凭据目录改为读写挂载，Codex 要在 `~/.codex` 写状态库 | 9、14.3、14.4 |
| 2026-12-06 | `opengamebox.yaml` 增加可选 `viewport`，`game-config` 返回它；试玩区「自适应」和玩家页面按推荐尺寸等比缩放 | 15.10 |
| 2026-12-06 | 实时协作的 peers 增加 avatarUrl；前端不显示自己账号的其他页面，同一人多页面只显示一个头像 | 15.16 |
| 2026-12-06 | 发布给玩家：`publications` 接口和 `/p/{token}/` 玩家页面，可选金手指面板；`/play` 改为限项目成员和分享令牌持有者 | 4、13、15.15、15.21 |
| 2026-12-06 | 终端输入改走项目事件 WebSocket 的 `terminal.input` 帧，拒绝时回 `terminal.rejected`；删除 `POST .../terminals/{terminalId}/input` | 11.7 |
| 2026-12-05 | 作者终端改为伪终端：新建时带窗口尺寸，新增 `resize` 接口和 `terminal.resize` 帧，输入为原始按键，Harness 不再回显命令 | 11.7 |
| 2026-12-05 | 设置完成前不开放注册：登录入口不带 `registerUrl`，注册路由返回 403 | 12.1 |
| 2026-12-05 | `auth-local` 增加必填配置 `registration`，关闭后不登记注册路由；实例设置增加「开放注册」开关 | 1、12.1 |
| 2026-12-05 | 文档同步：模式改为 `agent`/`plan`，分支规则改为 `opengamebox-feat/*`，指哪改哪的作者消息记为 `agent`；接口不变 | 3、4.5、5.3、11.1、11.2、15.2、17 |

## 17. 待确认

1. 账号关联。目前每个外部身份对应一个独立作者。
2. GitHub OAuth 和通用 OIDC 的真实登录还没验，需要部署者自己的 OAuth 应用。
3. 验收时观察到一次：刚修改 Agent 设置后发出的计划任务以 `ACP prompt stopped: cancelled` 失败，几分钟后重发就成功了。推测是撞上了 Harness 重新探测 Agent，还需要复现确认。
4. 主核心断开时 Harness 会退出，部署时需要由 systemd 等进程管理器拉起，并为它设置 `HOME`。
5. 「Agent 自己挑」的资源库素材（14.12）仍由 Agent 用 curl 从 runner 的 `core` 地址下载。自带 runner 的 `core` 是 `127.0.0.1:<端口>`，Agent 在本机 Docker、gVisor 容器里时访问不到；游戏的服务器打开 `relay` 时，服务器也访问不到主核心。作者指定的素材已改由 Harness 下载，这一类怎么处理待定。
6. 创作室工具在远程服务器上的容器里、以及 Windows、macOS 上 runner 的容器里还不能用（15.22），这两种运行方式下 build 和 target 因此无法提交。要支持，需要把对应平台的 runner 程序放进容器或服务器。

已解决：
- runner 按目标平台提供一条下载、解压、注册并启动的命令，见 14.2。公开链接启动失败时保留主核心并显示具体原因，见 14.5。
- 服务器访问不到主核心时（如桌面端只监听 `127.0.0.1`），在游戏的服务器设置里打开 `relay`，由 Harness 经 SSH 中转仓库，见 14.6。默认仍由服务器直接连主核心拉取和推送。
- 游戏模板和首个 Agent 见第 14.4、14.8 节，四个模板都用 canvas 渲染。
- Extism Go SDK v1.7.1 在 Go 1.27.4 下可以编译和运行。
- 第 9 节第 2、4 步已在 Debian 13（Docker 26 + runsc）上用 Codex 验收，过程中把隔离运行的凭据目录改为读写挂载。

# openGameBox Studio 开发计划

openGameBox 是可自托管的游戏创作室。CoAuthor 作者通过浏览器进入 Playground，与自己选择的 Harness Agent 商定方案、修改游戏、试玩并分享一个具体版本。主核心优先部署在服务器，也能放在作者本机。Harness 的位置可以独立选择。

## 技术决定

| 部分 | 设计 |
| --- | --- |
| 主核心 | Go + Gin，采用模块化单体。浏览器界面和项目 API 由同一个 Go 进程提供，当前以一个应用容器交付。 |
| HTTP API | 所有资源挂在 `/v1` 下，Go 端使用 ByteDance Sonic 读写 JSON。响应包含 `status`、`message` 和 `data`，`status` 与 HTTP 状态码一致。 |
| 配置 | 环境变量只提供数据库连接地址。实例设置保存在所选数据库的 `settings` 表中，使用 YAML 格式。`config/` 中的 YAML 在实例首次初始化时读取。 |
| 浏览器创作室 | 打开即写游戏构想，首行作为游戏名，后续行记录玩法。侧边菜单列出已有游戏，选择后在同一创作室阅读详情。使用 TanStack Router、TanStack Query 和 Material Web，桌面和手机共用一套界面。 |
| 数据 | 部署者显式选 SQLite 或 PostgreSQL，GORM 共用模型。每个项目在主核心上有一个 Git 仓库，保存工程文件和素材，版本就是其中的提交。可试玩产物按提交保存，数据库记录项目、协作，以及提交与任务、消息的对应关系。 |
| 实时协作 | 浏览器和远程 Harness 主动连接主核心。项目消息和任务更新使用 Go 项目的 `golang.org/x/net/websocket` 扩展包。 |
| Agent | Harness 是独立的 Go 进程，作为 ACP Client 在 Agent 所在机器上拉起 Agent，传输采用协议定义的 JSON-RPC/stdio。Agent 有两种运行方式，由部署者在 Harness 配置里按 Agent 指定：隔离运行在 gVisor（`runsc`）沙箱容器里，只能看到本次任务的工作目录，用来防止污染宿主机；本机运行则直接在 Harness 所在机器上执行，可以使用本机已装好的引擎和工具链。主核心与 Harness 之间的跨机消息使用 openGameBox 自己的任务接口。Agent 接入不走 WASM 插件。 |
| 插件和登录 | 按 Cordis 的插件模型组织：插件在自己的上下文里注册能力，声明依赖的服务，启用哪些插件写在实例设置的 YAML 里。插件编译为 WebAssembly，由主核心通过 Extism Go SDK 加载，可以用 Rust 等语言编写，单独交付 `.wasm` 文件。改动插件列表或配置后重启生效。首批登录插件为本地账号密码、GitHub OAuth 和通用 OIDC。 |
| 客户端 | 可选的桌面客户端采用 `egoist/mygo` 的 WebView 方案，加载同一份创作室和主题。桌面端支持独立单机运行：主核心和 Harness 都在作者本机，窗口打开本机回环地址上的创作室，不依赖服务器。前提条件见「后续逐项确认」第 5 项。 |

Material Web 官方已标注进入维护模式。Go 的 WebSocket 扩展包实现 RFC 6455，官方文档也列出了其功能限制。浏览器和真实 Harness 的互通列入第三阶段验收。[Material Web](https://github.com/material-components/material-web#readme) · [Cordis](https://cordis.moe/zh-CN/guide/essential/) · [Extism Go SDK](https://github.com/extism/go-sdk) · [Go WebSocket](https://pkg.go.dev/golang.org/x/net/websocket) · [ACP 传输](https://agentclientprotocol.com/protocol/v1/transports) · [MyGo](https://github.com/egoist/mygo)

界面以黑白灰为底，天蓝 `#0284c7` 作唯一强调色。按 Material 3 的形状和状态层组织：面板为 16px 圆角卡片，按钮和导航项为胶囊形，悬停和按压用 md-ripple，区块靠底色区分而不用分隔线。字体为随应用打包的 Ubuntu（西文）与 Noto Sans SC（中文），只用 Regular 和 Medium 两个字重。时间、ID、版本号用等宽字体。动效限于消息淡入、制作中的进度提示和版本切换反馈，系统开启“减少动态效果”时关闭。

## 项目创作室草案

首页用「你想做什么游戏？」接住第一句话。创建游戏或从目录选中游戏，都进入同一个项目页 `/projects/$projectId`。目前这里可以阅读游戏名和玩法构想。下面是这页的交互提案。

### 从一句构想到能玩的一版

1. **打开项目。** 游戏名放在页头，已有玩法构想放在页首。刚开始只有一栏，作者在输入框里写下想改什么。只有游戏名的旧项目也从这里开始。
2. **先出方案。** 采用通用 Agent 的 Plan 流程。作者说明想改什么，Agent 先只读工程，回复一份分步方案，这一步不改任何文件。作者可以继续回复，让 Agent 修订方案。几位 CoAuthor 和 Agent 的发言都显示署名。
3. **确认后制作。** 作者对某份方案点「开始制作」，这份方案连同起始版本交给选定的 Harness 执行。执行中方案的每一步实时更新状态，完成后得到一版可玩草稿。
4. **试玩并决定。** 每次制作都在一条功能分支上提交。作者可以在试玩区切到任意一个提交来玩，能看到每次改了什么。玩完可以回到方案区提修改意见，也可以点「合并到 main」。只有合并进 main 的提交成为当前版本，分享时绑定选定的具体提交。
5. **指哪改哪。** 作者在试玩画面上点一个位置，或在改动清单里点一个文件，再写一句要怎么改。这条修改不出方案，直接交给 Harness 只改指定处，提交到被指定提交所在的分支上。

桌面草图以《雾岭邮差》已经生成一版试玩草稿为例。

```text
openGameBox Studio  /  雾岭邮差                              游戏目录
────────────────────────────────────────────────────────────────────
方案                                     │  试玩 9f8e7d6 (断桥太宽-想加一个二段跳-2)  ·  main 4c5d6e7
你       断桥太宽，想加一个二段跳。      │
Agent    方案                            │         [ 游戏运行画面 ]
         ✓ 给角色增加二段跳状态          │
         ✓ 第二跳高度设为第一跳的 70%    │
         ✓ 构建可试玩版本                │
         9f8e7d6 已完成 · 查看本次改动   │  重新试玩       合并到 main
─────────────────────────────────────────┤
[ 接下来想改哪里？            发送 ]     │
```

项目页由「方案」「试玩」「版本」「终端」「日志」五个原子面板组成，以标签页的形式放在最多三个分区里，见下文「原子化布局」。

前端已按[后端 Handoff](docs/backend-handoff.md) 接好真实接口，具体如下：
- **登录**：未登录时显示登录页，按 `/v1/auth/entries` 展示账号密码表单和跳转式登录。右上角头像打开账号菜单，可以退出。
- **页头**：点游戏名可以直接改名。旁边显示「已保存」和最近一次保存的时间，连接断开时提示刷新。
- **方案区**：消息按 IRC 式排列，左列是时间和署名，右列是内容。输入框下方切换「Agent / 计划」两种模式，并选择 Agent。Agent 模式直接对话，需要时修改工程，没有改动时不提交；计划模式先出方案，确认后再制作。「+」菜单可以加入 Skill、图片、游戏元素、工程文件和 Figma 等第三方链接，图片也可以直接粘贴或拖入。
- **指哪改哪**：在试玩画面里点选 DOM 元素或 Three.js 对象，或拖动圈出区域，并从 canvas 截取对应画面，目前先适配 web 游戏。
- **终端**：在 HEAD 版本的工作目录里运行命令，Agent 开的终端也显示在这里。
- **其他**：Agent 请求权限时，方案区出现批准卡片。出方案失败、制作失败、合并时返回 409 都有对应提示。

### 版本即 Git 提交

| 作者看到的 | Git 中的对应 |
| --- | --- |
| 当前版本 | `main` 分支的最新提交。 |
| 从任意版本继续 | 新的制作从 HEAD 出发。HEAD 是某条功能分支的最新提交时，接着在这条分支上提交；HEAD 是 main 或历史提交时，从它新建 `opengamebox-feat/<需求前 20 个字>-<编号>` 分支。旧的 `draft/*` 分支照常列出和推送。方案区输入框下方显示「在 <哈希> 上继续」。 |
| 开始制作 | 按上一条确定分支，Agent 的结果作为一次提交。 |
| 在功能分支上指哪改哪 | 在被指定提交所在的分支上再提交一次。 |
| rebase | 把落后 main 的功能分支逐个提交重放到最新的 main 上，提交哈希随之改变。 |
| cherry-pick | 把任意一次不在 HEAD 历史里的改动拣选到 HEAD 上，作为一次新提交。 |
| revert | 在 HEAD 上新建一次提交，撤销 HEAD 历史里的某次改动。 |
| 合并到 main | 以 fast-forward 方式把 main 移到分支最新的提交。分支基于旧的 main 时显示「落后 main」，不能合并，需要 rebase 或基于新的 main 重新制作。 |
| 切换版本 | 检出任意提交来试玩，HEAD 标记当前正在玩的那个。 |

「版本」面板按 `git log --graph` 的样式展示：main 在左侧主线，功能分支从它的起点岔出，每行显示短哈希、HEAD/main/分支标签、提交说明、改动行数和时间。「日志」面板记录切换分支、提交、检出、合并等操作。rebase、cherry-pick、revert 在「版本」面板对应行的操作按钮里。

rebase、cherry-pick、revert 是不经过 AI 的确定性操作：Harness 在工作树里直接执行 git 命令，构建可试玩产物后推回主核心，不调用 Agent。发生冲突时才把冲突文件交给 Agent，在执行模式下解决，结果照常作为一次提交。

### 原子化布局

工作区按 Hyprland 的平铺方式组织，最多切成三个分区，每个分区顶部是一排标签页，一次只显示当前标签。没在显示的标签留在后台，不会卸载，所以切回试玩时游戏不会重载，终端输出也还在。
- **默认布局**：左侧分区放「方案、终端」，右侧分区放「试玩、文件、版本、日志」。
- **拖动标签**：拖到另一个分区的中间，就并进那个分区；拖到某个分区的上、下、左、右边缘，就从那一侧切出新分区，拖动时显示落点预览。已有三个分区时，边缘落点自动改成合并。分区里的最后一个标签被拖走后，这个分区会自动收起。
- **侧栏停靠**：把标签或分区拖到左侧栏，点图标展开或收起。拖动图标或展开后的标题栏可将组件放回工作区。主工作区至少保留一个标签。
- **其他操作**：拖动分区之间的分隔条调整大小，每个分区可以单独最大化。布局保存在浏览器本地，页头的「重置布局」恢复默认。手机把六个组件放在一个分区，文件树和对话列表从左上角打开。
- **跟随协作者**：点击头像开始跟随，按对话、消息、工具调用、文件版本和字符位置定位。再点同一头像、对方离线或切到手机布局时，恢复自己的布局和阅读位置。手机上保留共同编辑，不提供跟随入口。

### 推进顺序

| 步骤 | 可评审的结果 |
| --- | --- |
| 确认布局后做交互原型 | 用同一游戏走过「刚创建」「出方案」「试玩草稿」三种状态，核对桌面双栏和手机切换时的输入体验。 |
| 身份与插件接入后，串起真实方案和制作 | 两位作者能看到同一段对话和方案。确认方案后，本地或远程 Harness 通过 ACP 调用 Agent，返还对应版本的改动和可玩草稿。 |
| 接入版本和分享 | 作者在浏览器实际试出二段跳，合并到 main 并分享。下一次修改后，朋友打开原链接仍玩到分享时选中的版本。 |

Agent 交付后的行为已确定：制作结果先作为功能分支上的提交，作者试玩后点「合并到 main」才成为当前版本。分享绑定具体的提交。

### 项目协作接口草案

第三阶段把方案对话接到项目页。打开项目时从已有的 `GET /v1/projects/{id}` 读取游戏名和原始构想，详情拟增 `currentVersionId`。项目还没有当前版本时，该字段为 `null`。消息和制作任务各自读取，空列表返回 `[]`。既有项目的原始构想继续从 `description` 读取，只在页首展示一次。

下表路径接在 `/v1/projects/{id}` 后。HTTP JSON 沿用 Sonic 和 `status / message / data` 响应格式。表内接口均为拟议接口。

| 作者操作 | 接口 | 前后端约定 |
| --- | --- | --- |
| 选协作 Agent | `GET /v1/harnesses` | 返回已配置的 Harness，每项有 `id`、`name`、`online` 和它提供的 `agents`。可用的 Harness 与项目无关，所以这是全局接口。本地与远程使用同一选择器。 |
| 提需求、看方案 | `GET /messages`、`POST /messages` | 按消息 ID 升序读取。发言提交 `text` 和 `harnessId`，主核心让该 Harness 以只读方式出方案。消息返回 `id`、`author`、`text`、`createdAt`。Agent 的方案消息带 `replyToId` 指向原消息，并带 `plan.entries`，每项有 `content`、`priority`、`status`，与 ACP 的计划条目一致。`author.name` 用于署名，`author.kind` 取 `coauthor` 或 `agent`，身份分别来自作者的登录会话或回复消息的 Harness。 |
| 开始制作 | `POST /tasks`、`GET /tasks` | 确认一条 Agent 方案消息，提交该消息的 `messageId`、`harnessId` 和此刻看到的 `baseVersionId`。首版填 `null`。创建返回任务，刷新项目后可从列表读回该任务及结果。 |
| 试玩并查看改动 | `GET /versions/{versionId}` | 版本 ID 即提交哈希。返回版本的 `id`、`parents`、`branch`、`message`、`createdAt`、`changedFiles`、`playable` 和 `taskId`。可以试玩时，试玩地址固定为 `/play/{projectId}/{versionId}/`，指向这版游戏及其素材，只对项目成员和分享令牌持有者开放。发给玩家用发布链接 `/p/{token}/`，可以选择带不带金手指，可以更新到新版本或撤回。 |
| git 操作 | `POST /tasks` | 不经过方案，提交 `operation`（`rebase`、`cherry-pick` 或 `revert`）、`versionId` 和此刻的 HEAD `baseVersionId`。任务结果是新提交。 |
| 合并到 main | `PUT /current-version` | 提交 `versionId`。主核心仅在 main 是该提交的祖先时 fast-forward 移动 main，成功返回 `currentVersionId`。两位作者同时合并不同分支时，后一次因落后 main 得到 `409`，可以继续试玩自己的草稿。重复合并同一提交返回成功。 |
| 指哪改哪 | `POST /tasks` | 不经过方案，提交 `target`、`text`、`harnessId`。`target` 为 `{"kind":"screen","versionId":"…","x":60,"y":40}` 或 `{"kind":"file","versionId":"…","path":"src/player.ts"}`。新提交接在 `target.versionId` 所在的分支上。 |

**一次制作的往返。** 假设《雾岭邮差》的项目编号为 7，作者确认 Agent 在第 18 条消息里给出的二段跳方案，并从当前 main 的提交 `4c5d6e7` 开始制作。以下编号和数据仅为接口示例，完整的字段、错误码和 Harness 协议见[后端 Handoff](docs/backend-handoff.md)。

```http
POST /v1/projects/7/tasks
Content-Type: application/json

{"kind":"build","messageId":18,"baseVersionId":"4c5d6e7"}
```

```json
{"status":201,"message":"Created","data":{"id":24,"kind":"build","messageId":18,"harnessId":"local-dev","agentId":"claude","baseVersionId":"4c5d6e7","branch":"opengamebox-feat/断桥太宽-想加一个二段跳-2","state":"queued"}}
```

Harness 主动连接主核心，在自己所在的机器上通过 ACP 调用 Agent。出方案时以 `messageId` 关联来回发言。作者点「开始制作」后，主核心将任务编号和起始版本交给选定的 Harness。Harness 开始制作时任务进入 `running`。主核心保存完整的可试玩产物后，将任务置为 `succeeded`，同时填入 `resultVersionId`。制作失败时记录 `failed` 和 `errorMessage`，页面在原方案下显示原因。

页面通过项目的 `/events` WebSocket 接收已提交的变更通知。消息、任务、当前版本的通知分别让 TanStack Query 更新对应数据。再次打开项目时，页面通过上述 HTTP 接口读回消息和任务，凭任务的 `resultVersionId` 打开同一版试玩。

## Agent 接入（ACP）

Harness 是独立的 Go 进程（`cmd/harness`），可以和主核心在同一台机器上，也可以在别处。它主动连上主核心领取任务，在本机作为 ACP Client 拉起 Agent。可调用哪些 Agent，各自的启动命令、运行方式和权限策略，都写在 Harness 自己的配置里。作者看不到也改不了这些选项。Go 端优先评估 `coder/acp-go-sdk`，该库在 1.0 之前，接口可能变动。

| 环节 | 做法 |
| --- | --- |
| 先出方案 | 作者发言后，Harness 在该项目的 ACP 会话里把模式切到只读的规划模式（`session/set_mode`），再发 `session/prompt`。Agent 推送的 `plan` 条目和回复文字合成一条方案消息。规划阶段 Harness 拒绝所有写文件和执行命令的权限请求。 |
| git 操作 | rebase、cherry-pick、revert 由 Harness 直接执行 git 命令，不调用 Agent。没有冲突时直接构建并推回；有冲突时在执行模式下把冲突文件作为 `resource_link` 交给 Agent 解决。 |
| 指哪改哪 | Harness 不进规划模式，直接在执行模式下发 `session/prompt`。文件目标作为 `resource_link` 内容块，画面目标附上该提交的截图和坐标。提示词要求只改目标处。使用 `rules` 策略时，可以把写入限制在目标文件。 |
| 开始制作 | 作者确认后，Harness 按 `baseVersionId` 检出 Git 工作树，把模式切到执行模式，再请 Agent 按已确认的方案执行。执行中 Agent 推送的 `plan` 更新会替换方案每一步的状态。 |
| 实时进度 | `session/update` 的消息片段、工具调用和计划更新，经主核心的 `/events` 推给页面。工具调用进入试玩区的「日志」。 |
| 改动 | 一轮执行结束后，Harness 在工作树里提交到对应的功能分支，用 `git diff --numstat` 得出 `changedFiles`，把分支和可试玩产物推回主核心。不依赖 Agent 是否调用 `fs/write_text_file`。 |
| 权限 | 执行阶段的 `session/request_permission` 按该 Agent 配置的权限策略处理，见下文。规划阶段不论策略如何，一律拒绝写入和执行。 |
| 会话 | 每个项目对应一个 ACP 会话。Agent 支持 `session/load` 时恢复原会话，不支持时用主核心保存的消息重建上下文。 |
| Agent 自身认证 | Agent 需要的 API Key 等由部署者在 Harness 所在机器配置，与作者登录无关。 |

ACP 规定文件路径必须是绝对路径。ACP 会话的 `cwd` 指向本次任务的工作目录：隔离运行时是沙箱内的固定路径 `/workspace`，本机运行时是 Harness 在本机为任务创建的目录。

**运行方式。**

| 方式 | 配置值 | 做法 |
| --- | --- | --- |
| 隔离运行 | `sandbox: isolated` | 每次任务一个 gVisor 沙箱容器，用 `--runtime=runsc` 启动。容器以 `-i` 保持 stdin/stdout，Harness 在容器外通过这对管道收发 ACP 消息。容器只挂载本次任务的工作目录，网络只放行 Agent 调用模型服务所需的出站连接，任务结束后删除容器。宿主机不留下 Agent 安装的依赖、缓存或临时文件。预设 Agent 的凭据目录（如 `~/.codex`）以读写方式挂载，Agent 在其中写入的状态和令牌会留在宿主机。 |
| 本机运行 | `sandbox: local` | Harness 直接把 Agent 作为本机子进程拉起，`cwd` 指向任务目录。Agent 能用到本机的引擎、SDK 和 GPU，也能读写任务目录以外的地方，所以要配合权限策略使用。 |

gVisor 只支持 Linux 5.6+ 的 x86_64 和 ARM64。Linux 机器直接安装 `runsc`；Windows 和 macOS 上的 Harness 要用隔离运行，需要借助 WSL2 或 Linux 虚拟机。

**权限策略。** 每个 Agent 在 Harness 配置里选一种，两种运行方式都适用。

| 策略 | 配置值 | 做法 |
| --- | --- | --- |
| 转给作者 | `permission: ask` | Harness 把请求经主核心转到项目页。方案区出现一条权限请求，显示工具调用的类型、涉及的路径或命令，以及 Agent 给出的选项（如仅此一次允许、始终允许、拒绝）。作者选择后，原样回给 Agent。等待期间该任务停在这一步。 |
| 按规则 | `permission: rules` | 按配置的规则匹配工具调用的类型（ACP 的 `kind`，如 `read`、`edit`、`execute`），以及路径通配或命令前缀。命中允许规则就批准，否则拒绝，不打断作者。 |
| 全部允许 | `permission: allow` | 所有请求直接批准，由部署者自行承担风险。适合隔离运行。 |

```yaml
agents:
  claude:
    command: [claude-code-acp]
    sandbox: isolated
    permission: allow
  unity-local:
    command: [my-unity-agent, --acp]
    sandbox: local
    permission: rules
    rules:
      - { kind: edit, paths: ["{workspace}/**"] }
      - { kind: execute, commands: ["npm run build", "unity -batchmode"] }
```

`permission: ask` 需要对应的接口：主核心经 `/events` 推送待批准的请求，作者通过 `POST /v1/projects/{id}/permissions/{requestId}` 提交所选的 `optionId`。

## 插件系统

插件系统照搬 Cordis 的几个概念：插件、上下文、服务依赖和配置文件。Go 不能在运行时可靠地加载新代码，所以插件编译成 WebAssembly，由主核心用 Extism Go SDK 运行，底层运行时是纯 Go 的 wazero，不需要 CGO。插件可以用 Rust 编写，Rust 端使用 `extism-pdk`。

**配置。** 实例设置的 YAML 增加 `plugins` 一节，键是插件名，值是该插件的条目，写法对应 Cordis 的 `koishi.yml`。插件名前加 `~` 表示保留配置但不加载。主核心从 `pluginDir` 读取 `<插件名>.wasm`。

```yaml
listen: "0.0.0.0:8080"
pluginDir: /app/plugins
plugins:
  auth-local:
    config: {}
  auth-github:
    allowedHosts: [github.com, api.github.com]
    config: { clientId: "...", clientSecret: "..." }
  ~auth-oidc:
    allowedHosts: [id.example.com]
    config: { issuer: "https://id.example.com", clientId: "...", clientSecret: "..." }
```

`config` 作为 Extism 的插件配置交给插件，`allowedHosts` 是部署者授予该插件的出站 HTTP 白名单。插件名、配置和白名单都由部署者控制，修改后重启生效。

**插件契约。** 每个插件导出 `apply`。主核心启动时为每个插件建一个上下文并调用 `apply`，插件在其中调用宿主函数登记自己提供的东西。登记只在 `apply` 期间有效，这些记录都归该插件的上下文所有。

| 宿主函数 | 用途 |
| --- | --- |
| `ctx_inject` | 声明依赖的服务。当前宿主提供 `store` 和 `auth` 两个服务。依赖的服务不存在时，主核心报告启动错误。 |
| `ctx_route` | 登记一条路由：方法、路径和处理它的导出函数名。路由挂在 `/v1/plugins/<插件名>/` 下。主核心把请求编码为 JSON 交给该导出函数，按返回的 JSON 写出状态码、响应头和正文。 |
| `ctx_login_entry` | 登记一个登录入口，包括标题和类型。`password` 类型由创作室显示账号密码表单并提交到插件路由，`redirect` 类型由创作室跳转到插件路由。 |
| `store_get`、`store_put`、`store_delete` | 读写该插件独有的键值数据，存放在主核心数据库的 `plugin_data` 表中，按插件名隔离。 |
| `auth_sign_in` | 插件完成身份验证后，提交 `provider`、`subject` 和显示名，主核心据此找到或建立作者并签发会话 Cookie。 |

出站 HTTP 使用 Extism 自带的 `http_request`，受该插件的 `allowedHosts` 约束。

**主核心的登录部分。** `internal/auth` 拥有作者、外部身份和会话三张表，提供以下接口：
- `GET /v1/auth/entries`：列出已加载插件登记的登录入口。
- `GET /v1/auth/me`：返回当前作者。
- `POST /v1/auth/logout`：删除服务端会话。

每个外部身份暂时对应一个独立的作者，账号关联留待后续确认。创作室只展示 `entries` 返回的入口，所以停用一个登录插件并重启后，它的入口就会消失。

**首批插件。** 插件源码放在仓库的 `plugins/<插件名>/`，每个是一个 Rust crate，编译目标为 `wasm32-unknown-unknown`。

| 插件 | 做法 |
| --- | --- |
| `auth-local` | 账号和 Argon2id 密码哈希存在 `store` 里。登记 `POST /login` 和 `POST /register` 路由，以及一个 `password` 入口。 |
| `auth-github` | 登记 `GET /start` 和 `GET /callback`，走 OAuth 授权码流程，用 GitHub 用户 ID 作为 `subject`。 |
| `auth-oidc` | 按 `issuer` 读取发现文档，走授权码加 PKCE 流程，校验 ID Token 后以 `sub` 作为 `subject`。 |

**交付。** 容器镜像增加一个 Rust 构建阶段，编译 `plugins/` 下的所有插件并放进 `/app/plugins`。部署者自己的插件放进挂载的插件目录即可，不需要重新编译主核心。

**风险。** Extism Go SDK 的最新版本是 2025 年 3 月的 v1.7.1，迭代已放缓。它会带入 `observe-sdk` 和 OTLP/protobuf 依赖。Extism 的插件实例不能并发调用，同一插件的调用由主核心串行执行。登录请求量很小，这对它足够。

## Go 模块边界

| 位置 | 职责 |
| --- | --- |
| `cmd/studio` | 进程入口，读取启动环境变量，报告启动错误。 |
| `internal/studio` | 组装创作室，执行迁移，注册路由并启动 HTTP 服务。 |
| `internal/api` | 注册版本前缀，统一 JSON 编解码、响应格式和 HTTP 错误。 |
| `internal/database` | 根据连接地址打开 SQLite 或 PostgreSQL，提供 GORM 连接。 |
| `internal/settings` | 从数据库读取实例设置，首次启动时导入 YAML。 |
| `internal/projects` | 拥有项目模型及创建、列表和详情 API。 |
| `internal/plugin` | 按实例设置加载 `.wasm` 插件，提供上下文、服务依赖检查和宿主函数，把插件路由挂到 `/v1/plugins/<插件名>/`。 |
| `internal/auth` | 拥有作者、外部身份和会话，提供 `auth` 服务和 `/v1/auth` 接口。 |
| `internal/repo` | 管理每个项目的 bare Git 仓库，提供 smart HTTP、版本列表、合并到 main 和试玩产物。 |
| `internal/collab` | 拥有消息和任务，提供 `/events`，维护 Harness 连接并派发任务。 |
| `cmd/harness` | Harness 进程入口：连接主核心，管理工作树、沙箱和 ACP 会话。 |
| `plugins/` | Rust 编写的首批插件源码，每个插件一个 crate。 |
| `web/` | TanStack 浏览器应用，以及把编译产物嵌入 Go 程序的页面入口。 |

各业务包由 `internal/studio` 接入。

## 里程碑

第一阶段已在 Windows 主机和 Linux/amd64 容器上跑通。浏览器可以创建项目并进入详情，已核对桌面和 390 像素窄屏布局。替换容器后可从命名卷读回原 SQLite 项目，同一应用镜像在 PostgreSQL 18 上也完成了写入和读取。旧 SQLite 库首次启动后保留了项目，修改库中的 YAML 并重启后，应用按新的配置监听。

截至 2026-12-05 的进度：
- **第二、三阶段**：代码按[后端 Handoff](docs/backend-handoff.md) 已全部写完。2026-12-05 在一台 Debian 13 x86_64 服务器（Docker 26 + runsc release-20261130.0）上，用 Codex（codex-acp 2.12.1）和 2d 模板跑过下表场景：只出方案时不改文件，制作后能试玩并合并，落后 main 的分支合并返回 409，rebase、cherry-pick、revert 不调用 Agent，`ask` 策略下批准后任务继续，gVisor 隔离运行能出方案、制作和试玩，任务结束后不留容器和任务目录。本地账号的登录、退出，以及停用插件后入口消失也已通过。GitHub OAuth 和通用 OIDC 的真实登录还没验，需要部署者自己的 OAuth 应用。
- **第四阶段**：已完成选定版本的试玩链接、公开链接（cloudflared 或 ngrok）、`shareUrl`、项目成员和分享令牌，以及发布给玩家（可撤回、可更新版本、可选金手指）。第二种分享方式两个候选都已实现：能玩的版本可下载成品 zip，解压后用静态服务器即可游玩；任意版本可导出工程 zip，另一个创作室导入成新游戏接着做（[Handoff 15.24](docs/backend-handoff.md)）。2026-12-07 在 Windows 上用 MyGo 桌面端（主核心与 Harness 同进程、不配置公开链接，只保留 Agent 访问模型的网络）以 Codex 走完了创建 2D 游戏、出方案、确认制作和试玩。同日又在桌面端自己的窗口里（WebView2，从全新的用户数据目录开始）点完了首次向导（建管理员、登录方式、从「这台机器上已安装」添加 Codex、选「不公开」）、新建游戏、出方案、按方案制作、试玩、合并到 main 和发布。完全断网（Agent 用本机模型）还没验。

| 阶段 | 交付 | 验收场景 |
| --- | --- | --- |
| 1 · 创作室 | 单输入框、游戏目录和详情，使用 `/v1/projects` 接口及 GORM 双数据库。前端随 Go 程序打入容器，用 Compose 启动。 | 输入多行构想创建游戏，从目录选择详情再返回草稿。重建应用容器后可读回卷中项目。核对双数据库与 API 的成功和错误响应。 |
| 2 · 身份与插件 | Cordis 式的 WASM 插件加载，本地账号密码、GitHub OAuth、通用 OIDC 三个 Rust 登录插件。一个作者身份可用于项目协作。 | 三种登录方式都可完成登录，退出后对应会话结束。在 YAML 里停用其中一个插件并重启后，创作室只展示其余入口。 |
| 3 · 一起做游戏 | 先出方案再制作的流程、实时消息、一个实际的 ACP Agent、隔离和本机两种运行方式、三种权限策略、任务对应的工程版本和文件变更。先用一个可在浏览器试玩的小工程。 | 作者在浏览器提出“加二段跳”，Agent 回复分步方案且未改动文件。作者确认后，Harness 在 gVisor 沙箱里执行，提交改动，作者玩到修改后的版本，宿主机上除 Agent 凭据目录外没有残留。同一 Agent 改为本机运行并使用 `ask` 策略时，作者在方案区批准写入后任务继续。只出方案、不制作也可独立完成。 |
| 4 · 分发与客户端 | 选定版本的试玩链接、第二种分享方式。MyGo 桌面端接入同一创作室，并能独立单机运行。 | 朋友用浏览器打开选定版本。后续修改工程后旧分享仍指向原版本。核对同一项目在两个端的布局和操作。断开外网后，桌面端在本机完成创建游戏、出方案、制作和试玩。 |

## 后续逐项确认

1. 同一个人用多种方式登录时，账号如何关联留待确认。在此之前，每个外部身份对应一个独立作者。
2. 首个 Agent 和工程样板已确定：Agent 预设了 Codex（codex-acp）和 Claude Code，也能接入 DeepSeek Harness；样板为 threejs、2d、galgame 和 blank 四个模板。规划模式和执行模式由部署者在向导里按 Harness 探测到的模式填写，构建在 Harness 所在的机器上进行，工程以主核心保存的版本为准。Codex 已在 gVisor 里验证可用。
3. 分享方式候选为试玩链接、可下载成品、可继续编辑的工程。主核心位置的选择按项目还是按部署统一，随跨核心访问流程一起确认。
4. 平台方无需运营统一公网节点。本地和局域网可直接使用。异地访问可以使用部署者自己的 HTTP/WebSocket 入口。对 WebRTC 有要求的游戏单独确认信令和 TURN 来源。
5. 桌面端独立单机运行的前提：
   - MyGo 要求 Go 1.27.3 及以上，主核心和 Harness 先从 Go 1.26 升级到 1.27.4；MyGo 用 v0.10.0（v0.11 发布未满 7 天）。
   - 单机实例不配置 `tunnel`。默认的 Quick Tunnel 需要 `cloudflared`，缺少时主核心启动失败。
   - 数据目录、插件 `.wasm` 和项目模板改用桌面应用的用户数据目录和安装目录下的绝对路径，不依赖启动时的工作目录。
   - 本机需要 Git、Agent 的启动命令和模板构建用的 Node.js。主核心的 smart HTTP 和 Harness 都调用 `git`。
   - Windows 和 macOS 上的 Agent 只用 `sandbox: local`，gVisor 隔离运行只在 Linux 上可用。Windows 依赖系统自带的 WebView2。
   - Harness 与主核心在桌面程序的同一进程内运行（已确认）。

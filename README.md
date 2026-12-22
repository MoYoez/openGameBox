<div align="right">
  <span>[<a href="./README.md">简体中文</a>]</span>
</div>

<p align="center">
  <img src="cmd/desktop/resources/icon.png" alt="openGameBox" width="100">
  <h2 align="center">openGameBox Studio 🎮</h2>
  <p align="center">
    <img alt="latest release" src="https://img.shields.io/github/v/release/MoYoez/openGameBox?display_name=tag">
    <img alt="license" src="https://img.shields.io/github/license/MoYoez/openGameBox">
    <img alt="release workflow" src="https://img.shields.io/github/actions/workflow/status/MoYoez/openGameBox/release.yml?label=release">
  </p>
</p>

<p align="center">
  <img src="docs/media/idea-to-play.gif" alt="从一句构想到能玩的一版" width="720">
</p>

> 🌱 项目属于早期阶段，正在开发进程中。

✨ 可自托管的 AI 游戏创作室

🎗️ 把一句想法变成一版能玩的游戏。Agent 在你自己的电脑或服务器上运行，先出方案，再改工程、构建和试玩，满意后可以合并、发布或继续编辑。

> 🚀 [下载最新 Release](https://github.com/MoYoez/openGameBox/releases/latest)　|　📋 [查看开发计划](PLAN.md)

## 可以用来做什么？

### 🧠 从一句话到可玩版本

输入玩法构想，选择方案模式或 Agent 模式。Agent 会在工作区里修改工程并执行构建，完成后直接在浏览器里试玩这一版。

### 🎨 试玩中调整和指哪改哪

在 `opengamebox.yaml` 里声明游戏属性和金手指，试玩时可以直接调参数。也可以在画面里点选元素或圈出区域，把截图和说明交给 Agent。

<p align="center">
  <img src="docs/media/play-tuning.gif" alt="试玩里调参和指哪改哪" width="720">
</p>

### 🌿 版本、合并和发布

版本列表就是 Git 图。你可以比较提交、继续制作、rebase、cherry-pick、revert，再把确认好的版本快进合并到 `main`。发布链接绑定具体版本，工程和成品也可以分别导出。

<p align="center">
  <img src="docs/media/versions-publish.gif" alt="版本、合并和发布" width="720">
</p>

### 🛠 文件、终端和对话放在一起

文件树、终端、Agent 对话和试玩区共用一个工作区。文件操作会留下提交，终端输出可以直接带进对话，对话也可以从任意消息分支。

在桌面上，把组件标签拖到左侧栏就能停靠。点图标展开或收起，拖回分区即可移出。点击协作者头像，跟着对方看同一段对话、执行记录或代码。再点一次同一头像，就会回到自己的视图。手机上仍能共同编辑，不显示跟随入口。

文件标签上的黄色描边表示改动还没保存。切换文件不会清除标记，保存或撤销到原文后描边消失。

<p align="center">
  <img src="docs/media/files-terminal-branch.gif" alt="文件、终端和对话分支" width="720">
</p>

## 四个起点

仓库内置四个模板，适合快速走通从构想到试玩的完整流程，也可以直接作为新项目的工程骨架。

| 方向 | 模板 | 适合做什么 |
| --- | --- | --- |
| 3D | [3D 游戏](template/threejs/) | 场景、相机、光照、探索和动作玩法 |
| 2D | [2D 游戏](template/2d/) | 平台跳跃、键盘操作、碰撞和计分 |
| 互动叙事 | [WebGAL](template/galgame/) | 对话、立绘、音频和分支选项 |
| 空白工程 | [Blank](template/blank/) | 从一个全屏 canvas 开始搭建自己的玩法 |

## 工作原理

主核心保存项目，runner 负责制作。两者可以在同一台电脑上，也可以把主核心部署在服务器上，让自己的电脑跑 Agent。

```mermaid
flowchart TB
    author["作者：浏览器或桌面端"] <-->|提交需求、查看进度、试玩| core["Studio 主核心"]
    player["玩家：浏览器"] <-->|打开发布链接、加载游戏| core
    core --- db[("数据库<br/>对话、任务、发布记录")]
    core --- files[("项目文件<br/>Git 仓库、附件、试玩产物")]
    core <-->|"WebSocket：任务与进度<br/>Git / HTTP：代码与文件"| runner["runner（Harness）"]
    runner <-->|ACP| agent["编程 Agent，例如 dsh"]
    agent <-->|模型请求与回复| model["DeepSeek API"]
```

以「给角色加二段跳」为例：

1. 你在创作室选好起始版本和 Agent，发出制作请求。runner 主动连接主核心，主核心通过这条连接派发任务。
2. runner 从 Git 仓库检出这一版，给 Agent 一个独立的工作目录。Agent 调用模型、修改跳跃逻辑，创作室实时显示进度。
3. runner 提交改动，按 `opengamebox.yaml` 构建游戏。构建成功后，它推送任务分支，上传这次提交对应的试玩产物。你可以先试玩，再决定是否合并到 `main`。
4. 发布链接指向你选定的版本。玩家直接从主核心加载这一版，所以 runner 下线不会影响已经发布的游戏。

## 部署

### 1. 桌面端

桌面端适合在自己的电脑上完成从创作到试玩的完整流程。

1. 打开[最新 Release](https://github.com/MoYoez/openGameBox/releases/latest)，下载对应平台的安装包。
2. 安装并启动 openGameBox。
3. 首次向导里选择「这台电脑」。
4. 选择已登录的 Agent，完成管理员和公开链接设置。
5. 新建游戏，选一个模板，输入第一句玩法构想。

桌面端需要 Git、Node.js 24 和至少一个已登录的 Agent。Windows 电脑没有 Git 时，可以下载带 MinGit 的压缩包版本。

要更改运行位置，点头像 →「客户端设置」。可以调整本机端口和工作目录，或改为连接远程 Studio。保存后下次启动生效，不会切换当前项目或修改共享的 Agent 配置。

连接远程 Studio 时填写根地址，点「测试连接」核对实例。保存和启动时也会检查，普通网页返回 HTTP 200 不算连通。掉线后顶栏会提示重连，保留当前项目、未发送的消息和未保存的代码。连接恢复后会自动同步，无需刷新页面。

### 2. Windows 压缩包

适合不想安装桌面端，或要在局域网里运行浏览器版的情况。

1. 下载 `opengamebox-<版本>-windows-amd64.zip` 或 `opengamebox-<版本>-windows-amd64-mingit.zip`。
2. 解压后运行 `start-studio.cmd`。
3. 在运行 Studio 的电脑上打开本地地址 `http://127.0.0.1:8080`，按向导完成设置。

### 3. Docker

在仓库根目录运行。Compose 将主核心映射到宿主机的 `127.0.0.1:8080`，数据保存在 `studio-data` 卷里。容器里没有配置 Agent，制作时可以接入自己的电脑，也可以在服务器宿主机上启动 runner。

**使用发行镜像**：选择已发布 Studio 镜像的 `v*` 标签，使用该版本的 `compose.yaml` 和 `config/`。首次发布镜像前请按下面的源码方式部署。镜像支持 Linux amd64 和 arm64，不需要在服务器上编译。

```sh
export OPENGAMEBOX_IMAGE=ghcr.io/moyoez/opengamebox-studio:你的版本标签
docker compose pull studio
docker compose up -d --no-build
```

**从源码构建**：先确认 Compose 能用，`docker buildx version` 至少为 `0.17.0`。旧版 Buildx 可能在构建开始前就被 Compose 拒绝。

```sh
docker compose version
docker buildx version
unset OPENGAMEBOX_IMAGE
docker compose up --build -d
```

在宿主机上打开本地地址 `http://127.0.0.1:8080`，按向导创建管理员。`127.0.0.1` 总是指向当前设备，在其他机器上访问或注册 runner 时，请使用 `docker compose logs studio` 里的临时公开链接或服务器的可访问地址。

### Agent 准备

| Agent | 准备 |
| --- | --- |
| Codex | 先登录 Codex，保证 `~/.codex` 存在。ACP 适配器会在探测时由 `npx -y` 自动下载 |
| Claude Code | 先登录 Claude Code，保证 `~/.claude` 存在。ACP 适配器会在探测时由 `npx -y` 自动下载 |
| DeepSeek Harness | 安装 `dsh`，在 runner 上登录或设置 `DEEPSEEK_API_KEY`。选 DeepSeek 预设即可，启动命令是 `dsh --profile acp` |

「这台机器上已安装」只表示发现了程序。添加后点「保存并探测 Agent」。探测会启动 Agent，但不会发消息消耗生成额度，也不能判断余额。没有可用的 Agent 时可以暂时跳过，先创建游戏和试玩模板；AI 制作和新建终端需要可用的 Agent。

如果 DeepSeek 显示「部分模型不可用」，在对话框的模型菜单里选择仍可用的来源。例如，API Key 返回 401 时，已登录的 DeepSeek Account 仍可使用。新版 `dsh` 优先读 `$DSH_HOME/.credentials.yaml`（默认在 `~/.dsh`），已保存的旧 Key 会覆盖环境变量。请在 runner 上更新凭据，再到后台点「重新探测 Agent」。

## 角色

| 角色 | 是什么 | 在哪里运行 |
| --- | --- | --- |
| server | 主核心 `cmd/studio`：数据库、Git 仓库、试玩产物，给 runner 派任务 | 服务器或本机 |
| runner | `opengamebox-runner`（`cmd/runner`）：领任务，在这台机器上拉起 Agent、改代码、构建 | 任何装好 Git、Node.js 和 Agent 的机器 |
| client | 浏览器，或桌面端 | 作者的电脑 |

主核心自带一个 runner（配置里的 `localRunner`），第一次启动时自动注册。桌面端选「这台电脑」时，一个进程同时是 client、server 和 runner。

### 连接独立 runner

在目标机器上准备好 Git、Node.js 24 和所选 Agent。在向导或管理后台的「Agent」页点「用命令注册 Harness」，先选 runner 的位置：

- 主核心和 runner 在同一台机器：选择「主核心所在机器」。用 Docker 时确认端口是宿主机映射的端口。
- 主核心在服务器，runner 在你的电脑：选择「另一台机器」，确认自动填入的公开地址，或手动填写这台电脑能访问的地址。`127.0.0.1` 指向运行命令的电脑；`10.x.x.x` 等内网地址要求这台电脑能访问相应内网。runner 主动连接，不需要在电脑上开放端口。

选 **macOS / Linux** 或 **Windows (PowerShell)**，把页面上的一条命令复制到目标机器执行。脚本会识别 x64 或 ARM64，下载、解压到 `~/.opengamebox/bin`，注册并在前台启动。macOS 和 Linux 用 `curl`、`tar`，Actions 构建还需要 `unzip`；Windows 用 `curl.exe` 和 PowerShell 的 `Expand-Archive`。不需要 GitHub CLI，也不修改 `PATH`。

- 发行版从同标签的 [GitHub Release](https://github.com/MoYoez/openGameBox/releases) 拉取。分支构建（含 Nightly）取同一次 Actions 的产物，本地源码构建取 `main` 最近一次成功的手动 Release 构建。Actions 公开产物经 `nightly.link` 下载。
- 已安装独立 runner 的机器可选「使用 PATH 中已有的 runner」，跳过下载。只注册 DeepSeek Harness 时，选择该预设即可，命令会带上 `--agent deepseek`。
- 命令中的令牌只能成功注册一次，下载失败不会消耗令牌。管理后台生成的命令用于整个实例；也可在个人资料、组织或游戏设置里生成专用命令。注册后，地址和长期密钥保存在用户配置目录的 `opengamebox-runner/runner.yaml`。

以后启动无需再次注册。macOS / Linux 用 `~/.opengamebox/bin/opengamebox-runner run`，Windows PowerShell 用 `& "$HOME\.opengamebox\bin\opengamebox-runner.exe" run`。Quick Tunnel 重启后，可以在 `run` 后加 `--core https://新的地址` 临时连接。常驻服务请在 `runner.yaml` 中把 `core` 改为固定地址。

Linux 上可用 `service install` 代替前台运行。服务保留安装时的 `HOME` 和 `PATH`，不会自动保存当前终端的 Key。如果依赖 `DEEPSEEK_API_KEY` 或自定义 `DSH_HOME`，在 runner 本机准备环境文件（每行 `变量名=值`，权限 `0600`），再执行：

```sh
~/.opengamebox/bin/opengamebox-runner service install --env-file "$HOME/.config/opengamebox-runner/runner.env"
```

修改环境文件后重启服务，用户级用 `systemctl --user restart opengamebox-runner`，系统级去掉 `--user`。不要把 DeepSeek Key 填进 Studio、注册命令或仓库。

每个游戏还能指定自己的服务器：在「游戏设置」里填 SSH 主机、用户和工作目录（可以经跳板机，可以选目录），这个游戏的 Agent 和终端就由 runner 经 SSH 在那台服务器上运行，也可以在那里用 Docker 或 gVisor 隔离。

## Agent 运行方式

| `sandbox` | 说明 |
| --- | --- |
| `local` | 直接用 runner 所在机器上的 Git、Agent 和构建工具 |
| `docker` / `isolated` | 仅 Linux。在 `image` 指定的镜像里运行，`isolated` 用 gVisor 的 `runsc`；镜像不存在时 runner 自己构建。只差 runsc 时管理后台可以一键安装 |
| `remote` | 经 SSH 在指定服务器上运行 |

权限模式在输入框里按每一轮选：全部允许、按规则、自动审核（另起一个审核会话判断）、每次询问。

## 实例配置

应用只读一个环境变量 `OPENGAMEBOX_DATABASE_URL`，SQLite 写 `file:opengamebox.db`，PostgreSQL 写 `postgres://USER:PASSWORD@HOST:5432/DATABASE`。Compose 从 `config/database.env` 读取它。

其余设置由向导写进数据库（`settings` 表的 `studio` 行），之后在管理后台修改。初始值来自 `config/` 下对应的 YAML：主机开发用 `studio.yaml`，容器用 `container.yaml`，发行包用 `release.yaml`，桌面端用 `desktop.yaml`。

- **版本**：在「管理后台 → 实例设置」查看主核心的版本号、构建时间（UTC）和 Git 提交。「Agent」页显示每台在线 runner 自己上报的版本。Nightly 有单独标记，也会出现在启动日志里。
- **登录**：账号密码登录内置在主核心里，`registration` 决定是否开放注册；GitHub OAuth 和通用 OIDC 是 WASM 插件，在 `auth-github.config`、`auth-oidc.config` 里填 `clientId`、`clientSecret`（OIDC 另填 `issuer` 和 `allowedHosts`）。插件键名前加 `~` 表示停用。
- **成员与组织**：在「成员」按名称、邮箱或组织搜索，查看实例权限和组织角色。创建本地账号时可以直接入组。组织管理员也能从首页「我的组织 → 组织成员」添加已有账号、修改角色或移出成员。每个组织至少保留一位管理员。
- **公开链接**：选择 Cloudflare 匿名临时链接、自己的 cloudflared 或 ngrok 隧道。点工具或错误旁的「？」查看 npm、系统包管理器和官方安装方法。需要在主核心所在机器上安装，修改 PATH 后重启 Studio。
- **自有穿透**：已经用 frp、SakuraFRP 或反向代理转发 Studio 时，选「自己的隧道 → 自有穿透」，填写对外地址，如 `https://studio.example.com`。转发整个站点并支持 WebSocket。保存后，分享、发布和异地 runner 共用这个地址，Studio 不会再启动隧道程序。选择「不公开」不会替你关闭外部转发。
- **Figma 导入**：在 Agent 的适配器里完成 Figma 授权，再给这个 Agent 设 `imports: [figma]`。

## 从源码构建

需要 Git、Go 1.27.4、Node.js 24 和 Rust。前端会嵌进 Go 程序。

```powershell
npm --prefix web ci
npm --prefix web run build
rustup target add wasm32-unknown-unknown
cargo build --locked --manifest-path plugins/Cargo.toml --workspace --target wasm32-unknown-unknown --release
New-Item -ItemType Directory -Force plugins/dist | Out-Null
foreach ($name in 'github', 'oidc') {
    Copy-Item "plugins/target/wasm32-unknown-unknown/release/auth_${name}.wasm" "plugins/dist/auth-${name}.wasm"
}
go build -o opengamebox.exe ./cmd/studio
$env:OPENGAMEBOX_DATABASE_URL = 'file:opengamebox.db'
.\opengamebox.exe
```

macOS、Linux 上用 `go build -o opengamebox ./cmd/studio`，再 `OPENGAMEBOX_DATABASE_URL=file:opengamebox.db ./opengamebox`。

桌面端是 MyGo 应用，先构建网页和插件，再在 `cmd/desktop` 下：

```powershell
go tool mygo build -platform windows/amd64 -skip-installer .
```

边改边看时开两个终端。前端保存后窗口自动刷新，Go 保存后自动重新编译并重启：

```powershell
npm --prefix web run dev
```

```powershell
cd cmd/desktop
$env:MYGO_DEV_URL = 'http://127.0.0.1:5173'
go tool mygo dev
```

调试版与正式版共用数据目录，不能同时开；启动器里的端口要保持 47780。

产物在 `build/desktop/windows-amd64`；去掉 `-skip-installer` 会额外生成 NSIS 安装包。数据保存在用户数据目录（Windows 为 `%AppData%\openGameBox`），本机运行时只监听本地地址 `127.0.0.1:47780`，端口被占用时启动器会提示。

直接 `go build` 的版本号为 `dev`，没有写入构建时间时后台显示「未写入」。Docker 源码构建自动写入构建时间，可通过构建参数 `BUILD_VERSION`、`BUILD_TIME`（UTC，如 `2026-12-20T05:30:00Z`）、`BUILD_COMMIT` 指定版本信息。

推送 `v*` 标签后，GitHub Actions 构建 Windows 压缩包、桌面端和独立 runner，发布到 Release，再把 Studio 镜像推送到 GHCR。正式版同时更新 `latest`。版本号含 `nightly` 的标签会标为预发布，不覆盖 `latest`。

只想试用 Nightly 时，在 GitHub Actions 的 **Release** 工作流选一个分支，勾选 **Mark branch artifacts as Nightly**。版本号为 `nightly-日期.运行编号`，从这次运行的 Artifacts 下载，不打标签、不发布 Release 或镜像。

| 发行文件 | 说明 |
| --- | --- |
| `opengamebox-<版本>-windows-amd64-mingit.zip` | 附带 MinGit，电脑上没有 Git 时用 |
| `opengamebox-<版本>-windows-amd64.zip` | 使用系统的 Git |
| `opengamebox-setup-<版本>-<架构>.exe` | 桌面端 Windows 安装包，没有代码签名，SmartScreen 会提示 |
| `opengamebox-<版本>-<架构>.dmg` | 桌面端 macOS，只做了临时签名，需要在「隐私与安全性」里放行 |
| `opengamebox-<版本>-linux-<架构>.tar.gz` / `.deb` / `.rpm` | 桌面端 Linux，依赖 GTK 3、WebKitGTK 和 Git |
| `opengamebox-runner-windows-<架构>.zip` | 独立 runner，amd64 或 arm64 |
| `opengamebox-runner-linux-<架构>.tar.gz` / `opengamebox-runner-darwin-<架构>.tar.gz` | Linux 和 macOS 独立 runner，amd64 或 arm64 |

## 已知限制

- 一个人用多种方式登录时，每个外部身份算一个独立作者，还不能关联。
- GitHub OAuth 和通用 OIDC 还没用真实的 OAuth 应用验证过。
- 创作室工具（包括 `report_work` 提交门禁）在远程服务器上的容器里、以及 Windows、macOS 上 runner 的容器里还不能用，这两种方式下制作无法提交；本机和远程直接运行都可以。
- 让 Agent 自己从资源库挑素材时，它要从 runner 访问主核心地址；runner 在容器里、或游戏服务器开了「经 Harness 同步代码」时访问不到。作者指定的素材不受影响，由 runner 下载好再交给 Agent。
- 主核心断开时 runner 会退出，部署时交给 systemd 等进程管理器拉起。
- 桌面端已在不开公开链接、只保留 Agent 访问模型的网络下验收过；Agent 改用本机模型、完全断网的情况还没验过。

## 文档

- [后端接口说明](docs/backend-handoff.md)：数据模型、HTTP 接口、WebSocket 事件、Harness 协议和各功能的细节
- [开发计划](PLAN.md)：技术决定、阶段和验收记录

## 许可

openGameBox 以 [GPL-3.0](LICENSE) 发布。互动叙事模板内置的 WebGAL 引擎是 MPL-2.0，终端使用的 Nerd Fonts 图标字体是 MIT，许可证随文件附带。

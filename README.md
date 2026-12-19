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

<p align="center">
  <img src="docs/media/files-terminal-branch.gif" alt="文件、终端和对话分支" width="720">
</p>

## 四个起点

仓库内置四个模板，适合快速走通从构想到试玩的完整流程，也可以直接作为新项目的工程骨架。

| 方向 | 模板 | 适合做什么 |
| --- | --- | --- |
| 3D | [Three.js 3D](template/threejs/) | 场景、相机、光照、探索和动作玩法 |
| 2D | [2D 游戏](template/2d/) | 平台跳跃、键盘操作、碰撞和计分 |
| 互动叙事 | [WebGAL](template/galgame/) | 对话、立绘、音频和分支选项 |
| 空白工程 | [Blank](template/blank/) | 从一个全屏 canvas 开始搭建自己的玩法 |

## 部署

### 1. 桌面端

桌面端适合在自己的电脑上完成从创作到试玩的完整流程。

1. 打开[最新 Release](https://github.com/MoYoez/openGameBox/releases/latest)，下载对应平台的安装包。
2. 安装并启动 openGameBox。
3. 首次向导里选择「这台电脑」。
4. 选择已登录的 Agent，完成管理员和公开链接设置。
5. 新建游戏，选一个模板，输入第一句玩法构想。

桌面端需要 Git、Node.js 24 和至少一个已登录的 Agent。Windows 电脑没有 Git 时，可以下载带 MinGit 的压缩包版本。

### 2. Windows 压缩包

适合不想安装桌面端，或要在局域网里运行浏览器版的情况。

1. 下载 `opengamebox-<版本>-windows-amd64.zip` 或 `opengamebox-<版本>-windows-amd64-mingit.zip`。
2. 解压后运行 `start-studio.cmd`。
3. 打开 `http://127.0.0.1:8080`，按向导完成设置。

### 3. Docker

适合把主核心部署在服务器上。

```sh
docker compose up --build -d
```

然后打开 `http://127.0.0.1:8080`。容器负责主核心和 Git 仓库，制作游戏还需要另接一台安装 Git、Node.js 和 Agent 的 runner。

### Agent 准备

| Agent | 准备 |
| --- | --- |
| Codex | 先登录 Codex，保证 `~/.codex` 存在。ACP 适配器会在探测时由 `npx -y` 自动下载 |
| Claude Code | 先登录 Claude Code，保证 `~/.claude` 存在。ACP 适配器会在探测时由 `npx -y` 自动下载 |
| DeepSeek Harness | 安装并登录 `dsh`，在向导里添加自定义 Agent，启动命令使用 `dsh --profile acp`，方案格式选「JSON 步骤」 |

向导里的「这台机器上已安装」会列出检测到的 Agent，点一下即可添加。

## 角色

| 角色 | 是什么 | 在哪里运行 |
| --- | --- | --- |
| server | 主核心 `cmd/studio`：数据库、Git 仓库、试玩产物，给 runner 派任务 | 服务器或本机 |
| runner | `opengamebox-runner`（`cmd/runner`）：领任务，在这台机器上拉起 Agent、改代码、构建 | 任何装好 Git、Node.js 和 Agent 的机器 |
| client | 浏览器，或桌面端 | 作者的电脑 |

主核心自带一个 runner（配置里的 `localRunner`），第一次启动时自动注册。桌面端选「这台电脑」时，一个进程同时是 client、server 和 runner。

要加更多 runner，在管理后台点「用命令注册 Harness」，在那台机器上运行生成的命令：

```sh
opengamebox-runner register --core https://studio.example.com --token <令牌>
opengamebox-runner service install   # Linux 上交给 systemd 常驻；也可以直接 opengamebox-runner run
```

`register` 会预检 Git、Node.js、gVisor，检测已登录的 Codex、Claude Code 和 DeepSeek，领取长期密钥写进 `~/.config/opengamebox-runner/runner.yaml`。令牌只能用一次，也可以生成只服务某个作者、组织或项目的 runner。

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

- **登录**：本地账号默认启用；GitHub OAuth 和通用 OIDC 是 WASM 插件，在 `auth-github.config`、`auth-oidc.config` 里填 `clientId`、`clientSecret`（OIDC 另填 `issuer` 和 `allowedHosts`）。插件键名前加 `~` 表示停用。
- **公开链接**：Cloudflare 匿名临时链接（需要 `cloudflared`）、自己的 cloudflared 或 ngrok 隧道，或者不公开、只填一个 `shareUrl`。在管理后台随时切换，保存后立即生效。
- **Figma 导入**：在 Agent 的适配器里完成 Figma 授权，再给这个 Agent 设 `imports: [figma]`。

## 从源码构建

需要 Git、Go 1.27.4、Node.js 24 和 Rust。前端会嵌进 Go 程序。

```powershell
npm --prefix web ci
npm --prefix web run build
rustup target add wasm32-unknown-unknown
cargo build --locked --manifest-path plugins/Cargo.toml --workspace --target wasm32-unknown-unknown --release
New-Item -ItemType Directory -Force plugins/dist | Out-Null
foreach ($name in 'local', 'github', 'oidc') {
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

产物在 `build/desktop/windows-amd64`；去掉 `-skip-installer` 会额外生成 NSIS 安装包。数据保存在用户数据目录（Windows 为 `%AppData%\openGameBox`），本机运行时只监听 `127.0.0.1:47780`，端口被占用时启动器会提示。

推送 `v*` 标签后，GitHub Actions 构建 Windows 压缩包和三个平台的桌面端并发布到 Release。

| 发行文件 | 说明 |
| --- | --- |
| `opengamebox-<版本>-windows-amd64-mingit.zip` | 附带 MinGit，电脑上没有 Git 时用 |
| `opengamebox-<版本>-windows-amd64.zip` | 使用系统的 Git |
| `opengamebox-setup-<版本>-<架构>.exe` | 桌面端 Windows 安装包，没有代码签名，SmartScreen 会提示 |
| `opengamebox-<版本>-<架构>.dmg` | 桌面端 macOS，只做了临时签名，需要在「隐私与安全性」里放行 |
| `opengamebox-<版本>-linux-<架构>.tar.gz` / `.deb` / `.rpm` | 桌面端 Linux，依赖 GTK 3、WebKitGTK 和 Git |

## 已知限制

- 一个人用多种方式登录时，每个外部身份算一个独立作者，还不能关联。
- GitHub OAuth 和通用 OIDC 还没用真实的 OAuth 应用验证过。
- 创作室工具（包括 `report_work` 提交门禁）在远程服务器上的容器里、以及 Windows、macOS 上 runner 的容器里还不能用，这两种方式下制作无法提交；本机和远程直接运行都可以。
- 让 Agent 自己从资源库挑素材时，它要从 runner 访问主核心地址；runner 在容器里、或游戏服务器开了「经 Harness 同步代码」时访问不到。作者指定的素材不受影响，由 runner 下载好再交给 Agent。
- 主核心启动时公开链接起不来（例如 trycloudflare 限流）会直接退出，可以先在配置里关掉公开链接。
- 主核心断开时 runner 会退出，部署时交给 systemd 等进程管理器拉起。
- 桌面端已在不开公开链接、只保留 Agent 访问模型的网络下验收过；Agent 改用本机模型、完全断网的情况还没验过。

## 文档

- [后端接口说明](docs/backend-handoff.md)：数据模型、HTTP 接口、WebSocket 事件、Harness 协议和各功能的细节
- [开发计划](PLAN.md)：技术决定、阶段和验收记录

## 许可

openGameBox 以 [GPL-3.0](LICENSE) 发布。互动叙事模板内置的 WebGAL 引擎是 MPL-2.0，终端使用的 Nerd Fonts 图标字体是 MIT，许可证随文件附带。

# openGameBox Studio

可自托管的游戏创作室。作者可以向 Agent 提出游戏构想、确认制作方案、试玩某个 Git 提交，再把草稿合并到当前版本。[开发计划](PLAN.md)

## 使用容器

在项目根目录启动创作室，然后打开 `http://127.0.0.1:8080`。

```sh
docker compose up --build -d
```

容器内监听 `0.0.0.0:8080`，Compose 将端口发布到宿主机的回环地址。镜像包含 Git、初始游戏模板和三个登录插件。默认启用本地账号登录。SQLite、项目仓库、截图和试玩产物都保存在命名卷 `studio-data`，使用 PostgreSQL 时该卷仍用于工程文件。

## 在主机上开发

在项目根目录使用 Git、Go 1.27.4、Node.js 24 和 Rust 构建。Go 会把编译后的浏览器界面嵌入程序。Windows PowerShell 下运行以下命令。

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

在 macOS 或 Linux 下，用 `go build -o opengamebox ./cmd/studio` 构建，然后运行 `OPENGAMEBOX_DATABASE_URL=file:opengamebox.db ./opengamebox`。

## 发行包

推送 `v*` 标签后，GitHub Actions 构建两个 Windows x64 压缩包和三个平台的桌面端，并发布到 Release，手动运行工作流时只上传为构建产物。桌面端的版本号取自标签。

| 压缩包 | 适用 |
| --- | --- |
| `opengamebox-<版本>-windows-amd64-mingit.zip` | 电脑上没有 Git。包内附带 MinGit 2.56.1，启动脚本把它放在 PATH 最前面。 |
| `opengamebox-<版本>-windows-amd64.zip` | 电脑上已安装 Git，使用系统的 Git。 |
| `opengamebox-setup-<版本>-<架构>.exe` | 桌面端 Windows 安装包（amd64、arm64），没有代码签名，SmartScreen 会提示。 |
| `opengamebox-<版本>-<架构>.dmg` | 桌面端 macOS 磁盘映像（arm64、amd64），只做了临时签名，其他 Mac 上 Gatekeeper 会拦截，需要在「隐私与安全性」里放行。 |
| `opengamebox-<版本>-linux-<架构>.tar.gz`、`.deb`、`.rpm` | 桌面端 Linux 包（amd64、arm64），依赖 GTK 3、WebKitGTK 和 Git。 |

解压后先运行 `start-studio.cmd`，打开 `http://127.0.0.1:8080` 完成向导，再运行 `start-harness.cmd` 连接本机 Harness。数据保存在解压目录的 `data`。发行包的初始配置来自 `config/release.yaml`，默认不开启公开链接。

## 桌面端

桌面端是一个 MyGo 应用（`cmd/desktop`）。第一次启动时显示启动器（MyGo 原生界面），选择创作室在哪里运行：「这台电脑」在本进程里运行主核心和 Harness，窗口打开本机回环地址上的创作室，不依赖服务器，端口可自选；「远程服务器」填写已部署的创作室地址，窗口直接打开它，Agent 由服务器那边的 Harness 运行。选择记在用户数据目录的 `launcher.json`，之后启动直接按它运行；本机启动失败时（如端口被占用）重新打开启动器并显示原因。要更改，在 Windows 任务栏图标上右键选「更改运行位置」，或带 `--choose` 参数启动。先按上一节构建网页和插件，再在 `cmd/desktop` 下构建：

```powershell
go tool mygo build -platform windows/amd64 -skip-installer .
```

产物在 `build/desktop/windows-amd64`，模板、插件 `.wasm` 和初始配置 `desktop.yaml` 放在可执行文件旁边。数据库和项目仓库保存在用户数据目录（Windows 为 `%AppData%\openGameBox`）。Harness 的工作目录在启动器里选，默认 `%LocalAppData%\openGameBox\harness\desktop`；每个游戏还可以在页头的「游戏设置」里另选目录，或改到服务器上运行：填好 SSH 主机、用户和工作目录后，这个游戏的 Agent 和终端由本机 Harness 经 SSH 在服务器上运行，需要先在设置里生成部署密钥并把公钥加到服务器。本机运行时创作室只监听 127.0.0.1，默认端口 47780；端口被占用时启动器显示原因，换一个端口再启动即可。首次打开按向导创建管理员、登记 Agent；Agent 只能用 `sandbox: local`。本机需要 Git、Agent 的启动命令和 Node.js。去掉 `-skip-installer` 会额外生成 NSIS 安装包。

窗口隐藏系统标题栏，创作室顶栏充当标题栏，可拖动窗口，窗口按钮画在顶栏两端；页面画好后才显示窗口。再次启动会把已打开的窗口切到前台。新窗口打开的创作室页面（如试玩某一版）在应用内新窗口显示，其他链接交给默认浏览器。主核心或 Harness 意外停止时弹出错误对话框后退出；关闭主窗口即退出应用。应用图标是 `cmd/desktop/resources/icon.png`。

## 实例配置

Figma 导入使用 Agent 自己的官方 MCP 连接。先在适配器中完成授权，再在实例 YAML 对应的 Agent 下设置 `imports: [figma]`。

应用只读取一个环境变量 `OPENGAMEBOX_DATABASE_URL`。Compose 从 `config/database.env` 提供它。保留现有 SQLite 数据时指向原数据库文件。使用已有 PostgreSQL 数据库时，在该文件中替换连接地址，再运行 `docker compose up -d`。

```dotenv
OPENGAMEBOX_DATABASE_URL=postgres://USER:PASSWORD@HOST:5432/DATABASE
```

首次启动时，浏览器里的向导会创建管理员，并将登录方式、Harness、Agent 和公开链接设置写入数据库。实例 YAML 存在 `settings` 表的 `studio` 行，向导状态存在 `setup` 行。容器的初始配置来自 `config/container.yaml`，主机开发使用 `config/studio.yaml`。升级时会补齐旧库缺少的配置，有作者的旧实例由最早的作者担任管理员。

插件键名前的 `~` 表示停用。启用 GitHub OAuth 时，在 `auth-github.config` 配置 `clientId`、`clientSecret`，回调路径为 `/v1/plugins/auth-github/callback`。OIDC 插件另需 `issuer`，并在 `allowedHosts` 列出发现文档、令牌和 JWKS 端点的主机，回调路径为 `/v1/plugins/auth-oidc/callback`。反向代理使用的公开回调地址可以直接填写在插件的 `config.redirectUri`。

新实例默认使用 Cloudflare Quick Tunnel。Studio 容器内置 `cloudflared`，主机开发时需将它加入 PATH，或在初始配置中移除 `tunnel` 以仅本地运行。向导可以关闭公开链接，也可以使用自有隧道。Cloudflare 需要 Tunnel Token 和对外域名，ngrok 需要 Authtoken，域名可留空，由主核心从本机 ngrok 管理接口读取分配的地址。选择 ngrok 时，部署环境需提供其可执行文件。高级设置支持自定义启动命令。登录插件设置在主核心重启后生效，隧道设置保存后立即生效：主核心停掉原来的隧道再启动新的，启动失败时返回原因（如这台机器没装 `cloudflared`）。创作室在本机地址上运行时，分享和发布对话框会提示换成公开链接，可选临时链接、ngrok 或自有内网穿透（如 SakuraFRP、frp）的对外地址。

## 连接 DeepSeek Harness

在向导的 Agent 步骤登记 Harness，然后在 Agent 所在机器运行下面的命令。将地址换成机器可访问的创作室地址。也可通过 `OPENGAMEBOX_HARNESS_CONFIG` 指向包含 `core`、`id`、`workDir` 的 YAML。

```powershell
go run ./cmd/harness --core http://127.0.0.1:8080 --id local-dev
```

在同一步添加自定义 Agent，启动命令填 `dsh --profile acp`，方案格式选「JSON 步骤」（YAML 中为 `planFormat: json`），再点「保存并探测 Agent」。Harness 会通过 ACP 建立会话并上报实际支持的模式。DeepSeek Harness 0.2.1-rc.2 的模式可留空。模型凭据由 DeepSeek Harness 管理。规划要求模型返回 `{"steps":["第一步","第二步"]}`，作者确认这些步骤后才开始制作。支持原生 ACP 方案的适配器请选择「ACP 步骤」并填写其上报的规划、执行模式。[DeepSeek ACP 协议说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md)

`local` 使用 Harness 主机上的 Git、Agent 和项目构建工具。Linux 上的 `isolated` 使用 Docker 或 Podman 和 gVisor 的 `runsc`，在 `image` 指定的镜像中提供 ACP 命令及构建工具。规划时工作树以只读方式挂载。`runtime` 默认 `runsc`，`mounts` 用于挂载 Agent 配置，预设的凭据目录以读写方式挂载，`env` 向 Agent 传入环境变量。`network` 列出需要放行的域名，由部署者在防火墙或容器网络中配置。项目模板的构建命令使用 Node.js。

## 项目 HTTP API

项目接口使用 `/v1` 前缀，Go 端通过 ByteDance Sonic 读写 JSON。响应包含 `status`、`message`、`data`，出错时 `data` 为 `null`。项目和协作接口需要会话 Cookie。已有构建的 `/play/{projectId}/{versionId}/` 供项目成员试玩，发给玩家用发布链接 `/p/{token}/`。本地开发可用表单请求注册并保存 Cookie。

```sh
curl -c cookies.txt --data-urlencode 'username=alice' --data-urlencode 'password=your-password' http://127.0.0.1:8080/v1/plugins/auth-local/register
curl -b cookies.txt http://127.0.0.1:8080/v1/auth/me
```

| 请求 | 用途 | 成功状态 |
| --- | --- | --- |
| `GET /v1/projects` | 读取游戏列表，空库返回空数组 | 200 |
| `POST /v1/projects` | 创建游戏。JSON 对象中的 `name` 必填，`description` 可选 | 201 |
| `GET /v1/projects/{id}` | 读取单个游戏详情 | 200 |

查询不存在的游戏会返回 HTTP 404。消息、制作任务、权限请求、版本合并、项目 WebSocket 和 Harness 各帧的字段见[后端接口说明](docs/backend-handoff.md)。

```json
{"status":404,"message":"未找到该游戏。","data":null}
```

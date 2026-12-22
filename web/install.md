---
name: opengamebox-setup
description: 帮用户装好 openGameBox 需要的东西，并连接一个能做游戏的 AI。适用于安装 Node.js、Bun、cloudflared 或 ngrok，安装和登录 Codex、Claude Code、DeepSeek Harness、CodeBuddy、Kimi Code、Qwen Code、Qoder，填写 ACP 启动命令，以及排查「暂时用不了」「找不到命令」「401」等提示。
---

# 配置 openGameBox

openGameBox 是一个和 AI 一起做游戏的软件，界面叫「创作室」。它自己不带 AI，而是在电脑上启动一个 AI 编程工具，通过 ACP（Agent Client Protocol）和它通信。只能聊天的网页或 App 接不进来，比如豆包。

提示里的 runner，就是在这台电脑上启动 AI 的 openGameBox 程序。

## 怎么帮用户

用户可能完全不懂编程。

- **你能在电脑上运行命令**：自己检查、安装、确认。先告诉用户缺什么、准备装什么，用户同意后再装。已经装好的不要重装。
- **你只能聊天**：每次只说一步，说清在哪里点、输入什么、看到什么算成功，等用户回复再说下一步。
- 登录由用户自己完成。不要索要密码、验证码或 API Key。
- 命令照抄，不要自己编。这里没写的，去查官方说明，不确定就直说。
- 只做用户要的部分。比如只要装 cloudflared，就只看第 5 步。

所有东西都要装在运行 openGameBox 的那台电脑上。它跑在 Docker 里时，要装在容器里。

Windows 用「命令提示符」（按 Win 键，搜 cmd），不要用 PowerShell，它可能提示禁止运行脚本。必须用 PowerShell 时，把 `npm`、`npx` 写成 `npm.cmd`、`npx.cmd`。Mac 用「终端」。

## 1. 检查 Node.js 和 Bun

```
node --version
```

需要 24.22.3 以上的 24 版，或 26.13.1 以上的版本。没有这个命令，或版本不够，就装最新的 LTS 版：

- Windows：`winget install --id OpenJS.NodeJS.LTS -e`。没有 winget 时，到 https://nodejs.org/zh-cn/download 下载安装包，一路点「下一步」。
- Mac：到 https://nodejs.org/zh-cn/download 下载安装包。装过 Homebrew 的也可以用 `brew install node`。
- Linux：按 https://nodejs.org/zh-cn/download 上的命令安装。

装完打开一个**新的**窗口，`node --version` 和 `npx --version` 都显示版本号，就是装好了。

再检查 Bun，AI 做游戏时优先用它打包：

```
bun --version
```

没有就运行 `npm install -g bun`，装完在新窗口里再检查一次。暂时装不上也能继续，AI 会改用 npm。

## 2. 选一个 AI

先问用户有哪个账号，再选一个。都没有时，国内用户推荐 CodeBuddy。

装好就能自动识别的：

| AI | 账号 | 安装 | 登录 |
|---|---|---|---|
| Codex | ChatGPT | `npm install -g @openai/codex` | `codex login` |
| Claude Code | Claude | `npm install -g @anthropic-ai/claude-code` | 运行 `claude`，按提示登录 |
| DeepSeek Harness | DeepSeek 账号或 API Key | `npm install -g @deepseek-ai/dsh` | 运行 `dsh`，按提示登录 |

要自己填启动命令的，不用单独安装，第一次运行会自动下载：

| AI | 登录命令 | ACP 启动命令 |
|---|---|---|
| CodeBuddy（腾讯，WorkBuddy 的命令行版） | `npx -y @tencent-ai/codebuddy-code` | `npx -y @tencent-ai/codebuddy-code --acp` |
| Kimi Code（月之暗面） | `npx -y @moonshot-ai/kimi-code` | `npx -y @moonshot-ai/kimi-code acp` |
| Qwen Code（通义千问） | `npx -y @qwen-code/qwen-code` | `npx -y @qwen-code/qwen-code --acp` |
| Qoder CLI（阿里） | `npx -y @qoder-ai/qodercli` | `npx -y @qoder-ai/qodercli --acp` |

其他工具的启动命令在 https://agentclientprotocol.com/get-started/registry 里查。

## 3. 登录

请用户自己打开一个新窗口，运行登录命令，按提示完成登录。能正常对话，就是登录好了，可以关掉窗口。

CodeBuddy 会让你选登录方式，国内用户选「Log in via Chinese Site」，可以用微信登录。

## 4. 在 openGameBox 里启用

1. 关掉 openGameBox，再重新打开。新装的程序要重新打开才能找到。
2. 打开「AI 助手」设置（专业模式叫「Agent」）。第一次使用时，它是欢迎页里的一步；之后在「管理后台」里。
3. 自动识别的 AI 会出现在「这台电脑上已安装」后面，点一下启用。
4. 其他 AI 点「添加其他 AI（ACP）」，填两项：
   - 名称：随便起
   - ACP 启动命令：照抄上面的整行，不加引号，程序路径里不能有空格

   专业模式点「添加 Agent」，Agent 选「自定义」，还要填 ID：小写字母、数字或短横线。
5. 点「重新检查」（专业模式叫「保存并探测 Agent」）。第一次要下载，可能等几分钟。

显示「已就绪」就是成功了。不用写 JSON、改配置文件、填网址或端口。

## 5. 公开链接工具（可选）

只有要把游戏发给别人玩时才需要。装一个就够，推荐 cloudflared，不用注册，也不需要 Node.js。

| 系统 | cloudflared | ngrok |
|---|---|---|
| Windows | `winget install --id Cloudflare.cloudflared` | `winget install ngrok -s msstore` |
| Mac | `brew install cloudflared` | `brew install ngrok` |
| Linux | 按 https://pkg.cloudflare.com/ 添加软件源后安装 | `sudo snap install ngrok` |

不能用上面的命令时，从官网下载：[cloudflared](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/)、[ngrok](https://ngrok.com/download)。

打开新窗口，`cloudflared --version` 或 `ngrok version` 显示版本号，就是装好了。然后重新打开 openGameBox。

## 常见问题

- **executable file not found、找不到命令**：没装好，或装完没有重新打开 openGameBox。在新窗口里运行同一个命令，能运行就重新打开 openGameBox，不能运行就回到第 1 步。
- **一直显示暂时用不了**：先单独运行一次登录命令，确认能正常对话，再重新检查。
- **DeepSeek 401**：DeepSeek 不认这个登录或 API Key，要换一个有效的。登录信息在用户目录的 `.dsh/.credentials.yaml` 里，也可能来自环境变量 `DEEPSEEK_API_KEY`。改了环境变量要重新打开 openGameBox。显示「已就绪」时，其他模型仍然能用，可以不管。官方说明：https://github.com/deepseek-ai/deepseek-harness
- **下载很慢或失败**：`npm config set registry https://registry.npmmirror.com` 可以换成国内镜像。先征得用户同意。

import type { ReactNode } from 'react'
import '@material/web/ripple/ripple.js'
import { ExternalLink } from 'lucide-react'
import { AskAI } from './AskAI'
import { CommandInput } from './controls'
import type { SetupAgent } from './api'
import type { agentStatus } from './SetupAgents'
import { say, useSimple } from './simple'

// knownAgents are Agents whose ACP commands come from the ACP registry; install.md lists the same ones.
// Running login once in a terminal signs in.
const knownAgents = [
  { name: 'CodeBuddy', alias: 'CodeBuddy（腾讯，WorkBuddy 的命令行版）', login: 'npx -y @tencent-ai/codebuddy-code', acp: '--acp' },
  { name: 'Kimi Code', alias: 'Kimi Code（月之暗面）', login: 'npx -y @moonshot-ai/kimi-code', acp: 'acp' },
  { name: 'Qwen Code', alias: 'Qwen Code（通义千问）', login: 'npx -y @qwen-code/qwen-code', acp: '--acp' },
  { name: 'Qoder', alias: 'Qoder CLI（阿里）', login: 'npx -y @qoder-ai/qodercli', acp: '--acp' },
].map(item => ({ ...item, command: `${item.login} ${item.acp}` }))

// signedOut is what the runner's message says of an Agent that needs a login first.
const signedOut = '还没有登录'

// AgentNotes tells what is wrong with an Agent. Simple mode says what to do and folds the original message away.
export function AgentNotes({ agent, status, platform }: { agent: SetupAgent; status: ReturnType<typeof agentStatus>; platform?: string }) {
  const simple = useSimple()
  const known = knownAgents.find(item => item.command === agent.command.join(' '))
  const reason = status.error ?? status.warning
  if (!reason) return null
  const task = `openGameBox 连接 ${agent.name} 时${status.error ? '检查没有通过' : '有一部分模型用不了'}，请帮我排查。启动命令是 ${agent.command.join(' ')}，系统是 ${platform}，提示是「${reason}」`
  return <div className="agent-note">
    {!simple ? <p className={status.error ? 'error' : 'runner-note'}>{reason}{status.warning && '可在对话框中选择其他可用模型。'}</p>
      : status.error?.includes(signedOut) ? <p>{agent.name} 还没有登录。{known ? <>在命令提示符（Mac 是终端）里运行 <code>{known.login}</code>，按提示登录</> : '请先打开它登录'}，再重新检查一次。</p>
      : status.error ? <p>{agent.name} 暂时用不了。{agent.preset === 'custom' && '请检查启动命令有没有填对，'}请确认它已经登录、能正常打开，再重新检查一次。</p>
        : <p>{agent.name} 可以正常使用。只是它里面有一个登录或 API Key 失效了，对应的模型暂时选不了。不影响的话可以不管；想恢复，就在 {agent.name} 里重新登录或换一个 Key。</p>}
    <div className="agent-help">
      <AskAI label="交给 AI 排查" task={task} />
      {simple && <details className="advanced"><summary>原始提示</summary><p>{reason}</p></details>}
    </div>
  </div>
}

// AcpFields asks for a custom Agent's name and command, and fills them in for the known ones.
export function AcpFields({ agent, failed, field: Field, onChange }: { agent: SetupAgent; failed: boolean; field: (props: { label: string; children: ReactNode }) => ReactNode; onChange: (agent: SetupAgent) => void }) {
  const known = knownAgents.find(item => item.command === agent.command.join(' '))
  return <div className="setting-fields acp-fields">
    <div className="known-agents"><span>常见的，点一下自动填好</span>{knownAgents.map(item => <button key={item.name} type="button" className="tool-button" data-tip={item.alias}
      onClick={() => onChange({ ...agent, name: item.name, command: item.command.split(' ') })}><md-ripple aria-hidden="true" />{item.name}</button>)}</div>
    <Field label="名称"><input required value={agent.name} placeholder="给它起个名字" onChange={event => onChange({ ...agent, name: event.target.value })} /></Field>
    <Field label="ACP 启动命令"><CommandInput required value={agent.command} placeholder="npx -y 工具名 --acp" onChange={command => onChange({ ...agent, command })} /></Field>
    <p className="faint">{known ? <>需要先装 Node.js，装完重新打开 openGameBox。第一次用要先登录：在命令提示符（Mac 是终端）里运行 <code>{known.login}</code>，按提示登录。</>
      : '在这个 AI 的使用说明里搜「ACP」，把启动命令粘贴过来。只能聊天、没有这条命令的 AI 接不进来。'}</p>
    {!failed && <AskAI label="让 AI 帮我配置" task={`我想在 openGameBox 里接入${known ? ` ${known.name}` : '一个 AI'}，请帮我装好、登录，再告诉我怎么填。`} />}
  </div>
}

const installable = [
  { name: 'Codex', url: 'https://openai.com/codex/', note: '用 ChatGPT 账号登录，电脑上还要装 Node.js' },
  { name: 'Claude Code', url: 'https://claude.com/product/claude-code', note: '用 Claude 账号登录，电脑上还要装 Node.js' },
  { name: 'DeepSeek Harness', url: 'https://github.com/deepseek-ai/deepseek-harness', note: '用 DeepSeek 账号或 API Key 登录' },
]

// NoAgents explains what to install when the machine has none of the Agents Studio recognizes.
export function NoAgents({ platform }: { platform?: string }) {
  return <div className="no-agents">
    <b>{say('这台机器上没有找到 Agent', '这台电脑上还没有找到能做游戏的 AI')}</b>
    <p>豆包这类聊天应用只能对话，不能直接帮你做游戏。需要装下面任意一个，登录后{say('重启 runner', '重新打开 openGameBox')}，它就会出现在这里：</p>
    <ul>{installable.map(item => <li key={item.name}>
      <a href={item.url} target="_blank" rel="noreferrer">{item.name}<ExternalLink size={13} /></a><span>{item.note}</span>
    </li>)}</ul>
    <p>用 {knownAgents.map(item => item.name).join('、')} 也可以，点下面的「{say('添加 Agent', '添加其他 AI（ACP）')}」。</p>
    <AskAI label="让 AI 帮我装好" task={`我想用 openGameBox 做游戏，但电脑上还没有它能用的 AI，系统是 ${platform}。请帮我选一个合适的，装好它需要的东西，再教我登录和启用。`} />
  </div>
}

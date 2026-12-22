import { useId, useState } from 'react'
import '@material/web/ripple/ripple.js'
import { useQuery } from '@tanstack/react-query'
import { Download, ExternalLink, Sparkles, X } from 'lucide-react'
import { CopyLine } from './controls'

const guidePath = '/install.md'
const frontmatter = /^---[\s\S]*?---\s*/

async function setupGuide() {
  const response = await fetch(guidePath)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.text()
}

const chats = [
  { name: '豆包', url: 'https://www.doubao.com/chat/' },
  { name: 'Kimi', url: 'https://www.kimi.com/' },
  { name: '千问', url: 'https://www.qianwen.com/' },
  { name: 'DeepSeek', url: 'https://chat.deepseek.com/' },
  { name: 'ChatGPT', url: 'https://chatgpt.com/' },
]

// AskAI hands a task to an AI along with the setup Skill. One that can use the computer reads the Skill from
// the studio and does the work; one that can only chat gets the whole text and teaches it step by step.
export function AskAI({ label, task }: { label: string; task: string }) {
  const id = useId()
  const guide = useQuery({ queryKey: ['setup-guide'], queryFn: setupGuide, staleTime: Infinity })
  const [copied, setCopied] = useState('')
  const teach = async (chat: typeof chats[number]) => {
    await navigator.clipboard.writeText(`${task}\n你只能聊天，请照下面的说明一步步教我。\n\n${guide.data!.replace(frontmatter, '')}`)
    setCopied(chat.name)
    window.open(chat.url, '_blank', 'noreferrer')
  }
  return <>
    <button type="button" className="tool-button ask-ai" aria-haspopup="dialog" popoverTarget={id}>
      <md-ripple aria-hidden="true" /><Sparkles size={14} />{label}
    </button>
    <div id={id} popover="auto" role="dialog" aria-label={label} className="tunnel-help ask-dialog popover-surface">
      <div className="menu-head">
        <h2>{label}</h2>
        <button type="button" className="icon-button" aria-label="关闭" data-tip="关闭" popoverTarget={id} popoverTargetAction="hide">
          <md-ripple aria-hidden="true" /><X size={18} />
        </button>
      </div>
      <div className="install-body">
        <b>能操作电脑的 AI</b>
        <p>比如 WorkBuddy、Codex、Claude Code。把这句话发给它，它会检查电脑，把缺的装好。登录要你自己来。</p>
        <CopyLine text={`请先读 ${location.origin}${guidePath}，再照着做：${task}`} />
        <p>它要和 openGameBox 在同一台电脑上。还没有的话，可以先装 <a href="https://www.workbuddy.cn/" target="_blank" rel="noreferrer">WorkBuddy <ExternalLink size={13} /></a></p>
        <h3>只能聊天的 AI</h3>
        <p>点一下，会复制教程并打开网页。粘贴发送，它会一步步教你。</p>
        <div className="known-agents">{chats.map(chat => <button key={chat.name} type="button" className="tool-button" disabled={!guide.data} onClick={() => teach(chat)}>
          <md-ripple aria-hidden="true" />{chat.name}
        </button>)}</div>
        {copied && <p role="status">教程已复制，去{copied}里粘贴发送。</p>}
        {guide.isError && <p className="error" role="alert">教程没有读取成功：{guide.error.message}</p>}
        <h3>Skill 文件</h3>
        <p>你的 AI 支持 Skill 的话，可以把这份教程装进去。</p>
        <a className="tool-button" href={guidePath} download="SKILL.md"><md-ripple aria-hidden="true" /><Download size={14} />下载 SKILL.md</a>
      </div>
    </div>
  </>
}

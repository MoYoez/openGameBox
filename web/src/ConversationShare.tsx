import { useId, useState } from 'react'
import '@material/web/ripple/ripple.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import { Check, Copy, Globe, Link2, Share2, Trash2 } from 'lucide-react'
import { loopback, privateNetwork } from './address'
import { conversationSharesKey, getSharedConversation, listConversationShares, shareConversation, unshareConversation } from './api'
import { Markdown } from './Markdown'
import { placeBelow } from './popover'

const linkNote = (address: string) => loopback(address) ? '（本地地址，仅本机可用）' : privateNetwork(address) ? '（内网地址，外网可能无法访问）' : ''

// ConversationShareButton shares a conversation: a link inside the project for its members, and public
// read-only links anyone can open without an account, each of which can be revoked.
export function ConversationShareButton({ projectId, conversation, base }: { projectId: string; conversation: number; base: string }) {
  const id = useId()
  const client = useQueryClient()
  const [copied, setCopied] = useState<string>()
  const [open, setOpen] = useState(false)
  const shares = useQuery({ queryKey: conversationSharesKey(projectId, conversation), queryFn: () => listConversationShares(projectId, conversation), enabled: open })
  const refresh = () => client.invalidateQueries({ queryKey: conversationSharesKey(projectId, conversation) })
  const create = useMutation({ mutationFn: () => shareConversation(projectId, conversation), onSuccess: refresh })
  const revoke = useMutation({ mutationFn: (token: string) => unshareConversation(projectId, conversation, token), onSuccess: refresh })
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => { setCopied(text); setTimeout(() => setCopied(undefined), 1500) })
  const inside = `${location.origin}/projects/${projectId}?conversation=${conversation}`
  return <>
    <button type="button" className="icon-action small" popoverTarget={id} aria-label="分享对话" data-tip="分享这段对话"><md-ripple aria-hidden="true" /><Share2 size={15} /></button>
    <div id={id} className="conversation-share popover-surface" popover="auto" onToggle={event => { const shown = (event as unknown as ToggleEvent).newState === 'open'; setOpen(shown); if (shown) placeBelow(event.currentTarget) }}>
      <p className="more-group-label">项目内链接<span className="runner-note">{linkNote(inside)}</span></p>
      <p className="faint">项目成员打开后直接看到这段对话。</p>
      <span className="share-field"><code className="mono">{inside}</code>
        <button type="button" className="icon-action small" aria-label="复制项目内链接" data-tip={copied === inside ? '已复制' : '复制'} onClick={() => copy(inside)}>
          <md-ripple aria-hidden="true" />{copied === inside ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </span>
      <p className="more-group-label">公开只读链接<span className="runner-note">{linkNote(base)}</span></p>
      <p className="faint">不需要账号就能看这段对话的全部消息，看不到项目的其他内容。</p>
      {shares.data?.map(share => {
        const link = `${base}/c/${share.token}`
        return <span key={share.token} className="share-field"><code className="mono">{link}</code>
          <button type="button" className="icon-action small" aria-label="复制公开链接" data-tip={copied === link ? '已复制' : '复制'} onClick={() => copy(link)}>
            <md-ripple aria-hidden="true" />{copied === link ? <Check size={14} /> : <Copy size={14} />}
          </button>
          <button type="button" className="icon-action small" aria-label="作废" data-tip="作废这个链接" onClick={() => revoke.mutate(share.token)}><md-ripple aria-hidden="true" /><Trash2 size={14} /></button>
        </span>
      })}
      <button type="button" className="tool-button" disabled={create.isPending} onClick={() => create.mutate()}><md-ripple aria-hidden="true" /><Link2 size={14} />生成公开链接</button>
      {(create.isError || revoke.isError || shares.isError) && <p className="error">{(create.error ?? revoke.error ?? shares.error)!.message}</p>}
    </div>
  </>
}

// SharedConversation is the public page of a conversation link: the conversation's messages, to read.
export function SharedConversation() {
  const { token } = useParams({ from: '/c/$token' })
  const shared = useQuery({ queryKey: ['conversation-share', token], queryFn: () => getSharedConversation(token) })
  if (shared.isPending) return <p className="page-note" role="status">正在打开对话…</p>
  if (shared.isError) return <p className="page-note error" role="alert">{shared.error.message}</p>
  const { game, title, messages } = shared.data
  return <section className="shared-conversation" aria-labelledby="shared-title">
    <p className="faint"><Globe size={13} /> {game}</p>
    <h1 id="shared-title">{title || '对话'}</h1>
    <ol>{messages.filter(item => item.text.trim() || item.parts?.some(part => part.trim())).map(item => <li key={item.id} className={'entry ' + (item.author.kind === 'coauthor' ? 'you' : 'agent')}>
      <span className="who">{item.author.name}</span>
      {(item.parts?.length ? item.parts : [item.text]).filter(part => part.trim()).map((part, index) => <Markdown key={index} className="bubble" text={part} />)}
    </li>)}</ol>
  </section>
}

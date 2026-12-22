import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import type { RefObject } from 'react'
import '@material/web/button/filled-button.js'
import '@material/web/ripple/ripple.js'
import { MessageSquareText, Pencil } from 'lucide-react'
import type { Message } from './api'
import { CodeEditor } from './Editor'
import { Markdown } from './Markdown'
import { useSay } from './simple'

type Plan = NonNullable<Message['plan']>
const priorityLabel = { high: '高', medium: '中', low: '低' } as const
const indent = (text: string) => text.split('\n').map(line => '   ' + line).join('\n')

export function planDocument(plan: Plan) {
  if (plan.document) return plan.document
  const parts = ['# 方案']
  if (plan.summary) parts.push(...(/^#/.test(plan.summary.trim()) ? [plan.summary] : ['## 思路', plan.summary]))
  parts.push('## 步骤', plan.entries.map((entry, index) => [
    `${index + 1}. **${entry.content}**（优先级：${priorityLabel[entry.priority]}）`,
    entry.detail ? indent(entry.detail) : '',
    entry.files?.length ? indent('涉及文件：' + entry.files.map(path => '`' + path + '`').join('、')) : '',
  ].filter(Boolean).join('\n\n')).join('\n\n'))
  if (plan.risks?.length) parts.push('## 风险', plan.risks.map(item => '- ' + item).join('\n'))
  if (plan.acceptance?.length) parts.push('## 验收标准', plan.acceptance.map(item => '- ' + item).join('\n'))
  return parts.join('\n\n')
}

interface PlanReviewProps {
  dialog: RefObject<HTMLDialogElement | null>
  message?: number
  plan?: Plan
  agent: string
  pending: boolean
  error?: string
  onRun: (document?: string) => void
  // onSave keeps an edit without running it.
  onSave: (document: string) => Promise<unknown>
  onFeedback: (text: string) => void
}

export function PlanReview({ dialog, message, plan, agent, pending, error, onRun, onSave, onFeedback }: PlanReviewProps) {
  const say = useSay()
  const [draft, setDraft] = useState<string>()
  const save = useMutation({ mutationFn: onSave, onSuccess: () => setDraft(undefined) })
  const [feedback, setFeedback] = useState('')
  const document = plan ? planDocument(plan) : ''
  const close = () => { setDraft(undefined); dialog.current!.close() }

  return <dialog ref={dialog} data-atom="plan" className="profile-dialog plan-dialog" aria-labelledby="plan-title" onClose={() => setDraft(undefined)}
    onClick={event => { if (event.target === event.currentTarget) close() }}>
    {plan && <div className="plan-sheet">
      <div className="menu-head">
        <h2 id="plan-title">审阅方案</h2>
        <span className="faint">{agent} 给出 {plan.entries.length} 步{plan.editedBy ? '，已由作者修改' : ''}</span>
        {draft === undefined && <button type="button" className="icon-action small" aria-label="修改方案" data-tip="直接修改这份方案" onClick={() => setDraft(document)}>
          <md-ripple aria-hidden="true" /><Pencil size={15} />
        </button>}
        <button type="button" className="icon-button" aria-label="关闭" onClick={close}><md-ripple aria-hidden="true" /><span className="cross" /></button>
      </div>
      <div className="plan-document" data-area={`plan:${message}`}>
        {draft === undefined ? <Markdown anchor={`plan:${message}`} text={document} /> : <CodeEditor path="plan.md" value={draft} readOnly={false} onChange={setDraft} />}
      </div>
      {(error || save.isError) && <p className="error">{error ?? save.error?.message}</p>}
      {draft === undefined ? <>
        <p className="plan-question">按这个方案开始制作吗？</p>
        <div className="plan-feedback">
          <MessageSquareText size={15} />
          <input className="inline-input" value={feedback} placeholder={say('还想调整？写下意见让 Agent 重新出方案', '还想调整？写下意见让 AI 重新出方案')}
            onChange={event => setFeedback(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && feedback.trim()) { onFeedback(feedback.trim()); setFeedback(''); close() } }} />
          <button type="button" className="tool-button" disabled={!feedback.trim()} onClick={() => { onFeedback(feedback.trim()); setFeedback(''); close() }}>
            <md-ripple aria-hidden="true" />{say('让 Agent 改', '让 AI 改')}
          </button>
        </div>
        <div className="login-actions">
          <button type="button" className="tool-button" onClick={close}><md-ripple aria-hidden="true" />稍后再说</button>
          <md-filled-button type="button" disabled={pending} onClick={() => onRun()}>按这个方案执行</md-filled-button>
        </div>
      </> : <div className="login-actions">
        <button type="button" className="tool-button" onClick={() => setDraft(undefined)}><md-ripple aria-hidden="true" />放弃修改</button>
        <button type="button" className="tool-button" disabled={save.isPending || draft === document} data-tip="只保存，不开始制作，之后还能接着改"
          onClick={() => save.mutate(draft)}><md-ripple aria-hidden="true" />{save.isPending ? '保存中…' : '保存'}</button>
        <md-filled-button type="button" disabled={pending || draft === document} onClick={() => onRun(draft)}>按修改后的方案执行</md-filled-button>
      </div>}
    </div>}
  </dialog>
}

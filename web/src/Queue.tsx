import { useState } from 'react'
import '@material/web/ripple/ripple.js'
import { GripVertical, ListTodo, Paperclip, Pause, PencilOff, Play, Send, X } from 'lucide-react'
import type { Attachment, ChatMode } from './api'
import type { Picked } from './pick'
import { useSay } from './simple'

export interface Queued {
  id: number
  conversation: number
  after?: number
  text: string
  attachments: Attachment[]
  picked: Picked[]
  mode: ChatMode
}

interface QueueProps {
  items: Queued[]
  paused: boolean
  busy: boolean
  pending: boolean
  editing?: number
  onPause: () => void
  onSendNext?: () => void
  onEdit: (item: Queued) => void
  onCancelEdit: () => void
  onRemove: (id: number) => void
  onMove: (from: number, to: number) => void
}

// QueueList stacks the messages waiting for the current turn. Drag to reorder, click to edit one in the input and save it back in place.
export function QueueList({ items, paused, busy, pending, editing, onPause, onSendNext, onEdit, onCancelEdit, onRemove, onMove }: QueueProps) {
  const say = useSay()
  const [dragging, setDragging] = useState<number>()
  const [over, setOver] = useState<number>()
  const end = () => { setDragging(undefined); setOver(undefined) }
  return <section className="queue" data-paused={paused || undefined}>
    <header className="queue-head">
      <ListTodo size={14} /><b>待发 {items.length} 条</b>
      <span className="faint">{!onSendNext ? say('请选择可用的 Agent 和模型', '请先选择可用的 AI') : !busy ? say('Agent 空闲，点发送开始', 'AI 空闲，点发送开始') : paused ? '已暂停，这一轮结束后不会自动发出' : '这一轮结束后依次发出'}</span>
      {busy ? <button type="button" className="queue-toggle" onClick={onPause}>
        <md-ripple aria-hidden="true" />{paused ? <><Play size={12} />继续</> : <><Pause size={12} />暂停</>}
      </button> : <button type="button" className="queue-toggle" data-primary disabled={!onSendNext || pending || editing !== undefined} onClick={onSendNext}>
        <md-ripple aria-hidden="true" /><Send size={12} />{pending ? '发送中…' : '发送第 1 条'}
      </button>}
    </header>
    <ol className="queue-list" inert={pending}>{items.map((item, index) => {
      const extra = item.attachments.length + item.picked.length
      return <li key={item.id} draggable data-next={index === 0 || undefined} data-editing={editing === item.id || undefined} data-dragging={dragging === item.id || undefined}
        data-over={over === item.id && dragging !== item.id || undefined}
        onDragStart={event => { setDragging(item.id); event.dataTransfer.effectAllowed = 'move' }}
        onDragOver={event => { event.preventDefault(); setOver(item.id) }}
        onDragEnd={end}
        onDrop={event => { event.preventDefault(); if (dragging !== undefined && dragging !== item.id) onMove(dragging, item.id); end() }}>
        <GripVertical size={14} className="queue-grip" aria-hidden="true" />
        <span className="queue-index">{index + 1}</span>
        <button type="button" className="queue-text" data-tip={editing === item.id ? '正在输入框里修改，点发送键保存' : '在输入框里修改，保存后回到原位'} onClick={() => onEdit(item)}>{item.text || '只有附件'}</button>
        {extra > 0 && <span className="queue-attach" data-tip={`${extra} 个附件`}><Paperclip size={12} />{extra}</span>}
        {editing === item.id && <button type="button" className="icon-action small" aria-label="取消修改" data-tip="取消修改，保留原来的内容" onClick={onCancelEdit}>
          <md-ripple aria-hidden="true" /><PencilOff size={14} />
        </button>}
        <button type="button" className="icon-action small" aria-label="撤回" data-tip="撤回这条消息" onClick={() => onRemove(item.id)}>
          <md-ripple aria-hidden="true" /><X size={14} />
        </button>
      </li>
    })}</ol>
  </section>
}

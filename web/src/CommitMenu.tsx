import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import '@material/web/ripple/ripple.js'
import { MessageSquarePlus } from 'lucide-react'
import { useSay } from './simple'

export interface CommitAction {
  label: string
  detail?: string
  icon: ReactNode
  run: () => void
}

interface CommitMenuProps {
  at: { x: number; y: number }
  title: string
  actions: CommitAction[]
  onNote: (note: string) => void
  onClose: () => void
}

// CommitMenu is a version's right-click menu. Its last entry turns into a note the author hands to the Agent.
export function CommitMenu({ at, title, actions, onNote, onClose }: CommitMenuProps) {
  const menu = useRef<HTMLDivElement>(null)
  const say = useSay()
  const [note, setNote] = useState<string>()
  useEffect(() => {
    const element = menu.current!
    element.showPopover()
    element.style.left = `${Math.min(at.x, innerWidth - element.offsetWidth - 8)}px`
    element.style.top = `${Math.min(at.y, innerHeight - element.offsetHeight - 8)}px`
    const toggle = (event: Event) => { if ((event as ToggleEvent).newState === 'closed') onClose() }
    element.addEventListener('toggle', toggle)
    return () => element.removeEventListener('toggle', toggle)
  }, [])
  const run = (action: () => void) => { menu.current!.hidePopover(); action() }

  return <div ref={menu} popover="auto" className="commit-menu popover-surface" role="menu" aria-label={title}>
    <p className="commit-menu-title mono">{title}</p>
    {note === undefined ? <>
      {actions.map(action => <button key={action.label} type="button" role="menuitem" className="menu-row" onClick={() => run(action.run)}>
        <md-ripple aria-hidden="true" />{action.icon}<span>{action.label}</span>{action.detail && <small>{action.detail}</small>}
      </button>)}
      <button type="button" role="menuitem" className="menu-row" onClick={() => setNote('')}>
        <md-ripple aria-hidden="true" /><MessageSquarePlus size={15} /><span>{say('加备注给 Agent', '对这一版提意见')}</span><small>放进输入框一起处理</small>
      </button>
    </> : <form className="commit-note" onSubmit={event => { event.preventDefault(); run(() => onNote(note.trim())) }}>
      <textarea autoFocus rows={3} value={note} placeholder="这个版本哪里要改？比如：跳跃手感比上一版差，恢复成这里的数值" onChange={event => setNote(event.target.value)} />
      <div className="commit-note-actions">
        <button type="button" className="tool-button" onClick={() => setNote(undefined)}><md-ripple aria-hidden="true" />返回</button>
        <button type="submit" className="tool-button primary" disabled={!note.trim()}><md-ripple aria-hidden="true" />放进输入框</button>
      </div>
    </form>}
  </div>
}

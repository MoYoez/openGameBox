import { useEffect, useId, useRef } from 'react'
import type { TargetNote } from './api'
import { ImagePreview } from './ImagePreview'
import { ObjectCode, TargetSummary, targetDetail } from './pick'
import { useSimple } from './simple'

// TargetView is a sent target: a chip that opens a read-only card with the screenshot, the target and the comment.
export function TargetView({ note, index, anchor }: { note: TargetNote; index: number; anchor: string }) {
  const id = useId()
  const chip = useRef<HTMLButtonElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const target = note.target!
  const simple = useSimple()
  useEffect(() => {
    const element = card.current!
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState !== 'open') return
      const box = chip.current!.getBoundingClientRect()
      element.style.left = `${Math.max(8, Math.min(box.right - element.offsetWidth, innerWidth - element.offsetWidth - 8))}px`
      const top = box.top - element.offsetHeight - 8
      element.style.top = `${Math.max(8, Math.min(top < 8 ? box.bottom + 8 : top, innerHeight - element.offsetHeight - 8))}px`
    }
    element.addEventListener('toggle', toggle)
    return () => element.removeEventListener('toggle', toggle)
  }, [])
  return <span className="attachment-chip target-chip" data-kind="target">
    <button ref={chip} type="button" className="chip-open" data-anchor={anchor} popoverTarget={id} data-tip="查看批注">
      <span className="chip-thumb-wrap">
        {note.screenshotUrl ? <img className="chip-shot" src={note.screenshotUrl} alt="" /> : <span className="chip-icon"><TargetSummary target={target} compact /></span>}
        <b className="chip-badge">{index + 1}</b>
      </span>
      {target.kind === 'file' && <><span className="chip-file mono">{target.path.split('/').at(-1)}</span><small className="chip-scope">只改这个文件</small></>}
      {(note.comment || target.kind !== 'file') && <span className="chip-comment" data-empty={!note.comment || undefined}>{note.comment || '没有批注'}</span>}
    </button>
    <div ref={card} id={id} data-preview={anchor} data-anchor={`card:${anchor}`} className="target-card popover-surface" popover="auto">
      {note.screenshotUrl && <ImagePreview src={note.screenshotUrl} alt="目标截图" className="card-shot" />}
      <p className="target-card-head"><b className="chip-badge">{index + 1}</b><span>{targetDetail(target)}</span></p>
      {!simple && <>
        {target.kind === 'element' && <pre className="target-code">{target.element.selector}{'\n'}{target.element.html}</pre>}
        {target.kind === 'object3d' && <ObjectCode object={target.object} />}
        {target.kind === 'region' && <ul className="target-elements">{target.elements.map(element => <li key={element.selector} className="mono">{element.selector}</li>)}</ul>}
      </>}
      {target.kind === 'file' && <p className="mono target-code">{target.path}</p>}
      {note.comment && <p className="target-comment">{note.comment}</p>}
    </div>
  </span>
}

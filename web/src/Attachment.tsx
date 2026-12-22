import { useEffect, useId, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import '@material/web/ripple/ripple.js'
import { ExternalLink, FileText } from 'lucide-react'
import { fileContent } from './api'
import type { Attachment, ImportSourceId, StoredAttachment } from './api'
import { CodeEditor } from './Editor'
import { useSay, useSimple } from './simple'

const sourceLabel: Record<ImportSourceId, string> = { figma: 'Figma' }

const imageSource = (item: Attachment | StoredAttachment) =>
  item.kind !== 'image' ? '' : 'data' in item ? `data:${item.mime};base64,${item.data}` : item.url

const labelOf = (item: Attachment | StoredAttachment) =>
  item.kind === 'image' || item.kind === 'upload' ? item.name : item.kind === 'skill' || item.kind === 'asset' ? item.name : item.kind === 'file' ? item.path.split('/').at(-1)! : `${sourceLabel[item.source]} ${item.title}`

function FilePreview({ projectId, versionId, path }: { projectId: string; versionId: string; path: string }) {
  const content = useQuery({ queryKey: ['projects', projectId, 'file', versionId, path], queryFn: () => fileContent(projectId, versionId, path) })
  return content.isPending ? <p className="faint">正在读取…</p> : content.isError ? <p className="error">{content.error.message}</p>
    : <div className="attachment-code"><CodeEditor path={path} value={content.data} readOnly /></div>
}

export function AttachmentChip({ item, projectId, anchor, onRemove }: { item: Attachment | StoredAttachment; projectId: string; anchor?: string; onRemove?: () => void }) {
  const id = useId()
  const chip = useRef<HTMLButtonElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const simple = useSimple()
  const say = useSay()
  useEffect(() => {
    const element = card.current!
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState !== 'open') return
      const box = chip.current!.getBoundingClientRect()
      element.style.left = `${Math.max(8, Math.min(box.left, innerWidth - element.offsetWidth - 8))}px`
      const top = box.top - element.offsetHeight - 8
      element.style.top = `${Math.max(8, Math.min(top < 8 ? box.bottom + 8 : top, innerHeight - element.offsetHeight - 8))}px`
    }
    element.addEventListener('toggle', toggle)
    return () => element.removeEventListener('toggle', toggle)
  }, [])

  return <span className="attachment-chip" data-kind={item.kind}>
    <button ref={chip} type="button" className="chip-open" data-anchor={anchor} popoverTarget={id} data-tip="预览">
      {item.kind === 'image' && <img src={imageSource(item)} alt="" />}
      {item.kind === 'skill' && <b className="mono">/{item.id}</b>}
      {(item.kind === 'file' || item.kind === 'upload') && <FileText size={13} />}
      <span>{labelOf(item)}</span>
    </button>
    {onRemove && <button type="button" className="icon-button" aria-label="移除" onClick={onRemove}><md-ripple aria-hidden="true" /><span className="cross" /></button>}
    <div ref={card} id={id} data-preview={anchor} data-anchor={anchor && `card:${anchor}`} className="target-card attachment-card popover-surface" popover="auto">
      {item.kind === 'image' && <img className="attachment-image" src={imageSource(item)} alt={item.name} />}
      {item.kind === 'file' && <>
        <p className="target-card-head"><FileText size={14} /><span className="mono">{item.path}</span>{!simple && <span className="mono hash">{item.versionId.slice(0, 7)}</span>}</p>
        <FilePreview projectId={projectId} versionId={item.versionId} path={item.path} />
      </>}
      {item.kind === 'skill' && <p className="target-card-head"><b className="mono">/{item.id}</b>{item.name}</p>}
      {item.kind === 'link' && <>
        <p className="target-card-head">{sourceLabel[item.source]}</p>
        <p><b>{item.title}</b></p>
        <a className="file-link attachment-url" href={item.url} target="_blank" rel="noreferrer"><ExternalLink size={13} />{item.url}</a>
        <p className="faint">{say(`发送后由 Agent 通过 ${sourceLabel[item.source]} MCP 读取。`, '发送后由 AI 读取。')}</p>
      </>}
      {item.kind === 'image' && <p className="faint">{item.name}</p>}
      {item.kind === 'upload' && <p className="target-card-head"><FileText size={14} /><span>{item.name}</span>{'url' in item && <a className="file-link" href={item.url} download>下载</a>}</p>}
    </div>
  </span>
}

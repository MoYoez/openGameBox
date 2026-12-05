import { useContext, useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import '@material/web/ripple/ripple.js'
import { ChevronRight, Crosshair, Pencil, Save, FileText, FolderTree, MessageSquarePlus, MessagesSquare, PanelLeftClose, Pin, PinOff, Trash2 } from 'lucide-react'
import { fileContent, listFiles, saveFile } from './api'
import { CodeEditor } from './Editor'
import { LiveContext, ReadOnlyContext } from './LiveContext'
import type { SharedDoc } from './live'
import type { Conversation } from './api'

interface Folder {
  folders: Map<string, Folder>
  files: string[]
}

function tree(paths: string[]) {
  const root: Folder = { folders: new Map(), files: [] }
  for (const path of paths) {
    const parts = path.split('/')
    let node = root
    for (const part of parts.slice(0, -1)) {
      if (!node.folders.has(part)) node.folders.set(part, { folders: new Map(), files: [] })
      node = node.folders.get(part)!
    }
    node.files.push(path)
  }
  return root
}

function FolderView({ folder, depth, open, onOpen }: { folder: Folder; depth: number; open?: string; onOpen: (path: string) => void }) {
  return <>
    {[...folder.folders].sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) => <details key={name}>
      <summary className="tree-row" style={{ paddingLeft: 8 + depth * 14 }}><ChevronRight size={14} className="tree-caret" />{name}</summary>
      <FolderView folder={child} depth={depth + 1} open={open} onOpen={onOpen} />
    </details>)}
    {[...folder.files].sort().map(path => <button key={path} type="button" className="tree-row file" aria-current={open === path || undefined}
      style={{ paddingLeft: 22 + depth * 14 }} onClick={() => onOpen(path)}>
      <md-ripple aria-hidden="true" /><FileText size={14} />{path.split('/').at(-1)}
    </button>)}
  </>
}

interface SidebarProps {
  projectId: string
  versionId: string
  openFile?: string
  onOpenFile: (path: string) => void
  conversations: Conversation[]
  conversation?: number
  onConversation: (id: number) => void
  onNewConversation: () => void
  working: Set<number>
  onPin: (conversation: number, pinned: boolean) => Promise<unknown>
  onDelete: (conversation: number) => Promise<unknown>
}

// ConversationRow selects a conversation; its actions pin it, or delete it after a second click.
function ConversationRow({ item, current, working, onSelect, onPin, onDelete }: {
  item: Conversation
  current: boolean
  working: boolean
  onSelect: () => void
  onPin: (pinned: boolean) => Promise<unknown>
  onDelete: () => Promise<unknown>
}) {
  const [confirming, setConfirming] = useState(false)
  const remove = useMutation({ mutationFn: onDelete })
  return <div className="conversation-row" aria-current={current || undefined} onMouseLeave={() => setConfirming(false)}>
    <button type="button" className="tree-row conversation" aria-current={current || undefined} onClick={onSelect}>
      <md-ripple aria-hidden="true" />
      {item.pinned && <Pin size={12} className="conversation-pin" />}
      <span>{item.title || '新对话'}</span>
      {working && <span className="working-dots" aria-label="正在工作"><i /><i /><i /></span>}
    </button>
    <div className="conversation-actions">
      <button type="button" className="icon-action small" aria-label={item.pinned ? '取消置顶' : '置顶'} data-tip={item.pinned ? '取消置顶' : '置顶'}
        onClick={() => onPin(!item.pinned)}><md-ripple aria-hidden="true" />{item.pinned ? <PinOff size={14} /> : <Pin size={14} />}</button>
      {confirming
        ? <button type="button" className="conversation-delete" disabled={remove.isPending} onClick={() => remove.mutate()}>确认删除</button>
        : <button type="button" className="icon-action small" aria-label="删除" data-tip={working ? '还有任务在进行，先停止再删除' : '删除对话，做出的版本会保留'}
          disabled={working} onClick={() => setConfirming(true)}><md-ripple aria-hidden="true" /><Trash2 size={14} /></button>}
    </div>
    {remove.isError && <p className="error conversation-error">{remove.error.message}</p>}
  </div>
}

export function Sidebar({ projectId, versionId, openFile, onOpenFile, conversations, conversation, onConversation, onNewConversation, working, onPin, onDelete }: SidebarProps) {
  const [section, setSection] = useState<'files' | 'conversations'>()
  const files = useQuery({ queryKey: ['projects', projectId, 'files', versionId], queryFn: () => listFiles(projectId, versionId), enabled: section === 'files' })
  const toggle = (next: 'files' | 'conversations') => setSection(section === next ? undefined : next)

  return <aside className="sidebar" data-open={section !== undefined || undefined}>
    <nav className="sidebar-rail" aria-label="工作区">
      <button type="button" className="icon-action" aria-pressed={section === 'files'} aria-label="文件" data-tip="文件" onClick={() => toggle('files')}>
        <md-ripple aria-hidden="true" /><FolderTree size={18} />
      </button>
      <button type="button" className="icon-action" aria-pressed={section === 'conversations'} aria-label="对话" data-tip="对话" onClick={() => toggle('conversations')}>
        <md-ripple aria-hidden="true" /><MessagesSquare size={18} />
      </button>
    </nav>
    {section && <div className="sidebar-panel">
      <div className="sidebar-head">
        <h2>{section === 'files' ? '文件' : '对话'}</h2>
        {section === 'files' && <span className="mono hash">{versionId.slice(0, 7)}</span>}
        {section === 'conversations' && <button type="button" className="icon-action small" aria-label="新对话" data-tip="新对话" onClick={onNewConversation}>
          <md-ripple aria-hidden="true" /><MessageSquarePlus size={16} />
        </button>}
        <button type="button" className="icon-action small" aria-label="收起" data-tip="收起侧边栏" onClick={() => setSection(undefined)}>
          <md-ripple aria-hidden="true" /><PanelLeftClose size={16} />
        </button>
      </div>
      <div className="sidebar-body">
        {section === 'files' && (files.isPending ? <p className="faint">正在读取文件…</p>
          : files.isError ? <p className="error">{files.error.message}</p>
            : <FolderView folder={tree(files.data)} depth={0} open={openFile} onOpen={onOpenFile} />)}
        {section === 'conversations' && conversations.map(item => <ConversationRow key={item.id} item={item} current={item.id === conversation}
          working={working.has(item.id)} onSelect={() => onConversation(item.id)} onPin={pinned => onPin(item.id, pinned)} onDelete={() => onDelete(item.id)} />)}
      </div>
    </div>}
  </aside>
}

export function FileView({ projectId, versionId, path, onTarget, onSaved, onClose }: {
  projectId: string
  versionId: string
  path?: string
  onTarget: (path: string) => void
  onSaved: (versionId: string, path: string) => void
  onClose: () => void
}) {
  const client = useQueryClient()
  const live = useContext(LiveContext)
  const readOnly = useContext(ReadOnlyContext)
  const [asking, setAsking] = useState(false)
  const [editing, setEditing] = useState(false)
  const [message, setMessage] = useState('')
  const content = useQuery({ queryKey: ['projects', projectId, 'file', versionId, path], queryFn: () => fileContent(projectId, versionId, path!), enabled: !!path })
  // The open file is shared with everyone looking at it: they see each other's edits and cursors as they happen.
  const [shared, setShared] = useState<SharedDoc>()
  const [text, setText] = useState<string>()
  const key = `${versionId}:${path}`
  const ready = content.data !== undefined
  useEffect(() => {
    if (!live || !path || !ready) return
    const doc = live.openDoc(key, () => Promise.resolve(content.data!), data => {
      setEditing(false)
      onSaved((data as { versionId: string }).versionId, path)
    })
    const sync = () => setText(doc.text.toString())
    doc.text.observe(sync)
    setShared(doc)
    return () => {
      doc.text.unobserve(sync)
      doc.close()
      setShared(undefined)
      setText(undefined)
    }
  }, [live, key, ready])
  const save = useMutation({
    mutationFn: () => saveFile(projectId, versionId, path!, text!, message.trim() || `编辑 ${path}`),
    onSuccess: result => {
      setEditing(false)
      setMessage('')
      client.invalidateQueries({ queryKey: ['projects', projectId, 'versions'] })
      live?.send({ type: 'doc.saved', doc: key, data: { versionId: result.versionId } })
      onSaved(result.versionId, path!)
    },
  })
  if (!path) return null
  const changed = text !== undefined && text !== content.data
  return <div className="file-view">
    <div className="file-head">
      <span className="file-path"><span className="mono">{path}</span><span className="mono version-chip" data-tip="所在提交">{versionId.slice(0, 7)}</span></span>
      {readOnly ? null : !editing ? <button type="button" className="icon-action small" aria-label="编辑" data-tip={changed ? '有人改过还没保存，点这里一起编辑' : '编辑这个文件，其他人能实时看到'} disabled={!shared}
        onClick={() => setEditing(true)}><md-ripple aria-hidden="true" /><Pencil size={15} /></button>
        : <span className="file-save">
          <input className="inline-input" value={message} placeholder={`编辑 ${path.split('/').at(-1)}`} aria-label="提交说明" onChange={event => setMessage(event.target.value)} />
          <button type="button" className="file-link faint" onClick={() => setEditing(false)}>只看</button>
          <button type="button" className="icon-action small primary" aria-label="保存" data-tip="保存为一次提交，所有人一起切到新版本" disabled={save.isPending || !changed}
            onClick={() => save.mutate()}><md-ripple aria-hidden="true" /><Save size={14} /></button>
        </span>}
      {asking ? <span className="ask">
        把这个文件加为修改目标？
        <button type="button" className="file-link" onClick={() => { onTarget(path); setAsking(false) }}>添加</button>
        <button type="button" className="file-link faint" onClick={() => setAsking(false)}>取消</button>
      </span> : <button type="button" className="icon-action small" aria-label="只改这个文件" data-tip="只改这个文件" onClick={() => setAsking(true)}>
        <md-ripple aria-hidden="true" /><Crosshair size={16} />
      </button>}
      <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}><md-ripple aria-hidden="true" /><span className="cross" /></button>
    </div>
    {save.isError && <p className="error file-error">{save.error.message}</p>}
    {content.isPending || !shared ? <p className="faint">正在读取…</p> : content.isError ? <p className="error">{content.error.message}</p>
      : <CodeEditor key={key} path={path} value={text ?? ''} readOnly={!editing} shared={shared} onSave={() => { if (changed) save.mutate() }} />}
  </div>
}

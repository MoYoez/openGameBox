import { useContext, useEffect, useEffectEvent, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import '@material/web/ripple/ripple.js'
import { ChevronRight, ClipboardPaste, Copy, Crosshair, Eye, Link2, Pencil, Save, Scissors, FileText, FilePlus, FolderPlus, FolderTree, MessageSquarePlus, MessagesSquare, PanelLeftClose, Pin, PinOff, SquareTerminal, Trash2, Upload } from 'lucide-react'
import { changeFiles, dragAttachment, fileContent, listFiles, rawFileUrl, saveFile } from './api'
import type { FileOperation } from './api'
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

// A folder that only holds this file still shows in the tree; Git keeps no empty folders.
const keepFile = '.gitkeep'

interface TreeProps {
  folder: Folder
  at: string
  depth: number
  versionId: string
  open?: string
  onOpen: (path: string) => void
  onMenu: (event: ReactMouseEvent, path: string, folder: boolean) => void
  onKey: (event: ReactKeyboardEvent, path: string, folder: boolean) => void
}

// FolderView lists a folder; files drag onto the composer as attachments, and a right click opens their actions.
function FolderView({ folder, at, depth, versionId, open, onOpen, onMenu, onKey }: TreeProps) {
  return <>
    {[...folder.folders].sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) => <details key={name}>
      <summary className="tree-row" style={{ paddingLeft: 8 + depth * 14 }} onContextMenu={event => onMenu(event, at + name, true)} onKeyDown={event => onKey(event, at + name, true)}>
        <ChevronRight size={14} className="tree-caret" />{name}
      </summary>
      <FolderView folder={child} at={at + name + '/'} depth={depth + 1} versionId={versionId} open={open} onOpen={onOpen} onMenu={onMenu} onKey={onKey} />
    </details>)}
    {[...folder.files].filter(path => path.split('/').at(-1) !== keepFile).sort().map(path => <button key={path} type="button" className="tree-row file"
      aria-current={open === path || undefined} style={{ paddingLeft: 22 + depth * 14 }} draggable
      onDragStart={event => dragAttachment(event, { kind: 'file', versionId, path })} onClick={() => onOpen(path)} onContextMenu={event => onMenu(event, path, false)} onKeyDown={event => onKey(event, path, false)}>
      <md-ripple aria-hidden="true" /><FileText size={14} />{path.split('/').at(-1)}
    </button>)}
  </>
}

// base64 encodes an uploaded file for the change it becomes.
async function base64(file: File) {
  let text = ''
  for (const byte of new Uint8Array(await file.arrayBuffer())) text += String.fromCharCode(byte)
  return btoa(text)
}

export interface TreeAction {
  label: string
  icon: ReactNode
  run: () => void
}

// TreeMenu is a file or folder's right-click menu.
export function TreeMenu({ at, title, actions, onClose }: { at: { x: number; y: number }; title: string; actions: TreeAction[]; onClose: () => void }) {
  const menu = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = menu.current!
    element.showPopover()
    element.style.left = `${Math.min(at.x, innerWidth - element.offsetWidth - 8)}px`
    element.style.top = `${Math.min(at.y, innerHeight - element.offsetHeight - 8)}px`
    const toggle = (event: Event) => { if ((event as ToggleEvent).newState === 'closed') onClose() }
    element.addEventListener('toggle', toggle)
    return () => element.removeEventListener('toggle', toggle)
  }, [])
  return <div ref={menu} popover="auto" className="more-menu popover-surface" role="menu" aria-label={title}>
    <p className="more-group-label mono">{title}</p>
    {actions.map(action => <button key={action.label} type="button" role="menuitem" className="menu-row" onClick={() => { menu.current!.hidePopover(); action.run() }}>
      <md-ripple aria-hidden="true" />{action.icon}<span>{action.label}</span>
    </button>)}
  </div>
}

// FileTree is the version's files with what the author can do to them: new files and folders, uploads,
// deletions and the executable bit. Each action is one commit on top of the version, and onChanged shows it.
function FileTree({ projectId, versionId, files, open, onOpen, onChanged }: {
  projectId: string
  versionId: string
  files: string[]
  open?: string
  onOpen: (path: string) => void
  onChanged: (versionId: string) => void
}) {
  const [menu, setMenu] = useState<{ x: number; y: number; path: string; folder: boolean }>()
  // naming is the inline name row: a new file or folder in at, or a new name for the file or folder renaming.
  const [naming, setNaming] = useState<{ kind: 'file' | 'folder' | 'rename'; at: string; name: string; renaming?: string }>()
  // clipboard is what copy or cut picked, pasted into a folder later.
  const [clipboard, setClipboard] = useState<{ path: string; cut: boolean }>()
  const [uploadTo, setUploadTo] = useState('')
  const upload = useRef<HTMLInputElement>(null)
  const change = useMutation({
    mutationFn: (input: { changes: FileOperation[]; message: string }) => changeFiles(projectId, versionId, input.changes, input.message),
    onSuccess: result => { setNaming(undefined); onChanged(result.versionId) },
  })
  const inside = (at: string) => at ? at + '/' : ''
  const name = (kind: 'file' | 'folder', at: string) => { change.reset(); setNaming({ kind, at, name: '' }) }
  const pickUpload = (at: string) => { setUploadTo(at); upload.current!.click() }
  const commit = (operation: FileOperation, message: string) => change.mutate({ changes: [operation], message })
  const parent = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
  const base = (path: string) => path.split('/').at(-1)!
  // paste puts what the clipboard holds into folder; a copy into its own folder gets a new name.
  function paste(folder: string) {
    const { path, cut } = clipboard!
    let to = inside(folder) + base(path)
    if (to === path && !cut) {
      const dot = base(path).lastIndexOf('.')
      to = dot > 0 ? to.slice(0, to.length - base(path).length + dot) + ' 副本' + base(path).slice(dot) : to + ' 副本'
    }
    if (to === path) return
    commit({ op: cut ? 'move' : 'copy', path, to }, `${cut ? '移动' : '复制'} ${path} 到 ${to}`)
    if (cut) setClipboard(undefined)
  }
  const shared = (path: string): TreeAction[] => [
    { label: '重命名', icon: <Pencil size={15} />, run: () => { change.reset(); setNaming({ kind: 'rename', at: parent(path), name: base(path), renaming: path }) } },
    { label: '复制', icon: <Copy size={15} />, run: () => setClipboard({ path, cut: false }) },
    { label: '剪切', icon: <Scissors size={15} />, run: () => setClipboard({ path, cut: true }) },
    { label: '复制路径', icon: <Link2 size={15} />, run: () => navigator.clipboard.writeText(path) },
  ]
  // The usual keys work on the focused file or folder: F2 renames, Delete deletes, Ctrl+C, Ctrl+X and Ctrl+V copy, cut and paste.
  function key(event: ReactKeyboardEvent, path: string, folder: boolean) {
    const command = event.ctrlKey || event.metaKey
    const run = (action: () => void) => { event.preventDefault(); action() }
    if (event.key === 'F2') run(() => shared(path)[0].run())
    else if (event.key === 'Delete') run(() => commit({ op: 'delete', path }, folder ? `删除 ${path}/` : `删除 ${path}`))
    else if (command && event.key === 'c') run(() => setClipboard({ path, cut: false }))
    else if (command && event.key === 'x') run(() => setClipboard({ path, cut: true }))
    else if (command && event.key === 'v' && clipboard) run(() => paste(folder ? path : parent(path)))
  }
  const pasting = (folder: string): TreeAction[] => clipboard ? [{ label: `粘贴 ${base(clipboard.path)}`, icon: <ClipboardPaste size={15} />, run: () => paste(folder) }] : []
  const actions: TreeAction[] = !menu ? [] : menu.folder ? [
    { label: '新建文件', icon: <FilePlus size={15} />, run: () => name('file', menu.path) },
    { label: '新建文件夹', icon: <FolderPlus size={15} />, run: () => name('folder', menu.path) },
    { label: '上传文件到这里', icon: <Upload size={15} />, run: () => pickUpload(menu.path) },
    ...pasting(menu.path),
    ...shared(menu.path),
    { label: '删除文件夹', icon: <Trash2 size={15} />, run: () => commit({ op: 'delete', path: menu.path }, `删除 ${menu.path}/`) },
  ] : [
    ...shared(menu.path),
    { label: '设为可执行', icon: <SquareTerminal size={15} />, run: () => commit({ op: 'mode', path: menu.path, executable: true }, `把 ${menu.path} 设为可执行`) },
    { label: '取消可执行', icon: <SquareTerminal size={15} />, run: () => commit({ op: 'mode', path: menu.path, executable: false }, `取消 ${menu.path} 的可执行权限`) },
    { label: '删除文件', icon: <Trash2 size={15} />, run: () => commit({ op: 'delete', path: menu.path }, `删除 ${menu.path}`) },
  ]
  async function uploaded(list: File[]) {
    const changes = await Promise.all(list.map(async (file): Promise<FileOperation> => ({ op: 'put', path: inside(uploadTo) + file.name, data: await base64(file) })))
    change.mutate({ changes, message: `上传 ${list.map(file => file.name).join('、')}${uploadTo ? ` 到 ${uploadTo}/` : ''}` })
  }
  function created() {
    const path = inside(naming!.at) + naming!.name.trim().replace(/^\/+|\/+$/g, '')
    if (naming!.kind === 'rename') {
      if (path === naming!.renaming) setNaming(undefined)
      else commit({ op: 'move', path: naming!.renaming!, to: path }, `把 ${naming!.renaming} 改名为 ${path}`)
    } else if (naming!.kind === 'file') commit({ op: 'put', path, data: '' }, `新建 ${path}`)
    else commit({ op: 'put', path: path + '/' + keepFile, data: '' }, `新建文件夹 ${path}/`)
  }
  return <>
    <div className="tree-tools">
      <button type="button" className="icon-action small" aria-label="新建文件" data-tip="新建文件" onClick={() => name('file', '')}><md-ripple aria-hidden="true" /><FilePlus size={15} /></button>
      <button type="button" className="icon-action small" aria-label="新建文件夹" data-tip="新建文件夹" onClick={() => name('folder', '')}><md-ripple aria-hidden="true" /><FolderPlus size={15} /></button>
      <button type="button" className="icon-action small" aria-label="上传文件" data-tip="上传文件" onClick={() => pickUpload('')}><md-ripple aria-hidden="true" /><Upload size={15} /></button>
      {clipboard && <button type="button" className="icon-action small" aria-label="粘贴到根目录" data-tip={`粘贴 ${base(clipboard.path)} 到根目录`} onClick={() => paste('')}>
        <md-ripple aria-hidden="true" /><ClipboardPaste size={15} />
      </button>}
      <span className="faint">{clipboard ? `已${clipboard.cut ? '剪切' : '复制'} ${base(clipboard.path)}，右键文件夹粘贴` : '右键文件或文件夹有更多操作'}</span>
    </div>
    <input ref={upload} type="file" multiple hidden onChange={event => { const list = [...event.target.files!]; event.target.value = ''; uploaded(list) }} />
    {naming && <form className="tree-new" onSubmit={event => { event.preventDefault(); created() }}>
      {naming.kind === 'rename' ? <Pencil size={14} /> : naming.kind === 'file' ? <FilePlus size={14} /> : <FolderPlus size={14} />}
      {naming.at && <span className="faint mono">{inside(naming.at)}</span>}
      <input autoFocus required value={naming.name} aria-label={naming.kind === 'rename' ? '新名字' : naming.kind === 'file' ? '文件名' : '文件夹名'}
        placeholder={naming.kind === 'rename' ? '新名字' : naming.kind === 'file' ? '文件名，例如 level.ts' : '文件夹名'}
        onKeyDown={event => { if (event.key === 'Escape') setNaming(undefined) }} onChange={event => setNaming({ ...naming, name: event.target.value })} />
    </form>}
    {change.isPending && <p className="faint">正在提交…</p>}
    {change.isError && <p className="error">{change.error.message}</p>}
    <FolderView folder={tree(files)} at="" depth={0} versionId={versionId} open={open} onOpen={onOpen}
      onMenu={(event, path, folder) => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY, path, folder }) }} onKey={key} />
    {menu && <TreeMenu at={menu} title={menu.folder ? menu.path + '/' : menu.path} actions={actions} onClose={() => setMenu(undefined)} />}
  </>
}

interface SidebarProps {
  projectId: string
  versionId: string
  openFile?: string
  onOpenFile: (path: string) => void
  // onFilesChanged shows the version a file tree action committed.
  onFilesChanged: (versionId: string) => void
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

export function Sidebar({ projectId, versionId, openFile, onOpenFile, onFilesChanged, conversations, conversation, onConversation, onNewConversation, working, onPin, onDelete }: SidebarProps) {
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
            : <FileTree projectId={projectId} versionId={versionId} files={files.data} open={openFile} onOpen={onOpenFile} onChanged={onFilesChanged} />)}
        {section === 'conversations' && conversations.map(item => <ConversationRow key={item.id} item={item} current={item.id === conversation}
          working={working.has(item.id)} onSelect={() => onConversation(item.id)} onPin={pinned => onPin(item.id, pinned)} onDelete={() => onDelete(item.id)} />)}
      </div>
    </div>}
  </aside>
}

// mediaKinds are the files the pane shows or plays instead of reading as text, by extension.
const mediaKinds: Record<string, 'image' | 'audio' | 'video'> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image', avif: 'image', bmp: 'image', ico: 'image',
  mp3: 'audio', ogg: 'audio', wav: 'audio', m4a: 'audio', aac: 'audio', flac: 'audio', opus: 'audio',
  mp4: 'video', webm: 'video', mov: 'video',
}

export function FileView({ projectId, versionId, path, active, onTarget, onSaved, onDirty, onClose }: {
  projectId: string
  versionId: string
  path: string
  active: boolean
  onTarget: (path: string) => void
  onSaved: (versionId: string) => void
  onDirty: (dirty: boolean) => void
  onClose: () => void
}) {
  const client = useQueryClient()
  const live = useContext(LiveContext)
  const readOnly = useContext(ReadOnlyContext)
  const [asking, setAsking] = useState(false)
  const [editing, setEditing] = useState(false)
  const [message, setMessage] = useState('')
  const media = mediaKinds[path.split('.').at(-1)!.toLowerCase()]
  const content = useQuery({ queryKey: ['projects', projectId, 'file', versionId, path], queryFn: () => fileContent(projectId, versionId, path), enabled: !media })
  // The open file is shared with everyone looking at it: they see each other's edits and cursors as they happen.
  const [shared, setShared] = useState<SharedDoc>()
  const [text, setText] = useState<string>()
  const key = `${versionId}:${path}`
  const ready = content.data !== undefined
  const savedByPeer = useEffectEvent((data: unknown) => onSaved((data as { versionId: string }).versionId))
  useEffect(() => {
    if (!live || !ready) return
    const doc = live.openDoc(key, content.data!, readOnly, savedByPeer)
    const sync = () => setText(doc.text.toString())
    doc.text.observe(sync)
    setShared(doc)
    return () => {
      doc.text.unobserve(sync)
      doc.close()
      setShared(undefined)
      setText(undefined)
    }
  }, [live, key, ready, readOnly])
  const save = useMutation({
    mutationFn: () => saveFile(projectId, versionId, path, text!, message.trim() || `编辑 ${path}`),
    onSuccess: result => {
      setEditing(false)
      setMessage('')
      client.invalidateQueries({ queryKey: ['projects', projectId, 'versions'] })
      live?.send({ type: 'doc.saved', doc: key, data: { versionId: result.versionId } })
      onSaved(result.versionId)
    },
  })
  const changed = text !== undefined && text !== content.data
  const reportDirty = useEffectEvent(onDirty)
  useEffect(() => { reportDirty(changed) }, [changed])
  if (media && !active) return null
  return <div className="file-view" hidden={!active}>
    <div className="file-head">
      <span className="file-path"><span className="mono">{path}</span><span className="mono version-chip" data-tip="所在提交">{versionId.slice(0, 7)}</span></span>
      {readOnly || media ? null : !editing ? <button type="button" className="icon-action small" aria-label="编辑" data-tip={changed ? '有人改过还没保存，点这里一起编辑' : '编辑这个文件，其他人能实时看到'} disabled={!shared}
        onClick={() => setEditing(true)}><md-ripple aria-hidden="true" /><Pencil size={15} /></button>
        : <span className="file-save">
          <label className="commit-note-field">
            <span>提交说明</span>
            <input className="inline-input" value={message} placeholder="这次改了什么（可不填）" data-tip={`不填时写成「编辑 ${path}」`} onChange={event => setMessage(event.target.value)} />
          </label>
          <button type="button" className="icon-action small" aria-label="退出编辑" data-tip="退出编辑，没保存的改动留在共享草稿里" onClick={() => setEditing(false)}>
            <md-ripple aria-hidden="true" /><Eye size={15} />
          </button>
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
      <button type="button" className="icon-button" aria-label="关闭" data-tip="关闭文件" onClick={onClose}><md-ripple aria-hidden="true" /><span className="cross" /></button>
    </div>
    {save.isError && <p className="error file-error">{save.error.message}</p>}
    {media ? <div className="file-media">
      {media === 'image' ? <img src={rawFileUrl(projectId, versionId, path)} alt={path} />
        : media === 'audio' ? <audio controls src={rawFileUrl(projectId, versionId, path)} />
          : <video controls src={rawFileUrl(projectId, versionId, path)} />}
      <a className="file-link" href={rawFileUrl(projectId, versionId, path)} download={path.split('/').at(-1)}>下载</a>
    </div> : content.isError ? <div className="file-media">
      <p className="faint">{content.error.message}</p>
      <a className="file-link" href={rawFileUrl(projectId, versionId, path)} download={path.split('/').at(-1)}>下载这个文件</a>
    </div> : content.isPending || !shared ? <p className="faint">正在读取…</p>
      : <CodeEditor key={key} path={path} value={text ?? ''} readOnly={!editing} shared={shared} onSave={() => { if (editing && changed && !save.isPending) save.mutate() }} />}
  </div>
}

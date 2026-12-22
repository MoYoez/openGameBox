import { useEffect, useId, useRef, useState } from 'react'
import type { ClipboardEvent, DragEvent, FormEvent, ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import '@material/web/button/filled-button.js'
import '@material/web/ripple/ripple.js'
import { sendKey, submitOnSendKey } from './GameIdea'
import { assetFile, assetsKey, attachmentDrag, dragAttachment, listAssets, listFiles, uploadAsset } from './api'
import type { AssetScope, Attachment, ChatMode, CustomSkill, ImportSourceId, Skill } from './api'
import { Choice } from './controls'
import { scopeLabel } from './Skills'
import { Bot, Check, ListChecks, Music, Plus, SendHorizontal, Square } from 'lucide-react'

export const assetScopeLabel: Record<AssetScope, string> = { personal: '个人', project: '项目', org: '组织' }
import { ObjectCode, TargetSummary, targetDetail } from './pick'
import { ImagePreview } from './ImagePreview'
import { AttachmentChip } from './Attachment'
import { ContextMeter } from './ContextMeter'
import type { ContextUsage } from './api'
import { Slider } from './Slider'
import type { Picked } from './pick'
import { say, useSimple } from './simple'

const imageLimit = 5 * 1024 * 1024

interface ImportSource {
  id: ImportSourceId
  label: string
  placeholder: string
  pattern: RegExp
  title: (url: URL) => string
}

export const importSources: Record<ImportSourceId, ImportSource> = {
  figma: {
    id: 'figma',
    label: 'Figma',
    placeholder: 'https://www.figma.com/design/…?node-id=…',
    pattern: /^https:\/\/(www\.)?figma\.com\/(design|file|proto)\/[^/]+/,
    title: url => {
      const name = decodeURIComponent(url.pathname.split('/')[3] ?? '设计稿').replace(/-/g, ' ')
      const node = url.searchParams.get('node-id')
      return node ? `${name} · 节点 ${node.replace('-', ':')}` : name
    },
  },
}
const modeLabel = (mode: ChatMode) => mode === 'agent' ? say('Agent', '直接制作') : say('计划', '先出方案')
const modeIcon: Record<ChatMode, ReactNode> = { agent: <Bot size={16} />, plan: <ListChecks size={16} /> }
const modeHint = (mode: ChatMode) => mode === 'agent' ? say('直接对话，需要改动时 Agent 会动手修改', '直接对话，需要改动时 AI 会动手修改')
  : say('Agent 先给出方案，确认后再制作', 'AI 先给出方案，你确认后再制作')
const placeholder = (mode: ChatMode) => mode === 'agent' ? '问点什么，或说说想改什么'
  : say('说说想改什么，Agent 会先给出方案', '说说想改什么，AI 会先给出方案')

const readImage = (file: File) => new Promise<Attachment>((resolve, reject) => {
  if (file.size > imageLimit) {
    reject(new Error(`图片「${file.name}」超过 5 MB。`))
    return
  }
  const reader = new FileReader()
  reader.onload = () => resolve({ kind: 'image', name: file.name, mime: file.type, data: (reader.result as string).split(',')[1] })
  reader.readAsDataURL(file)
})

const chipKey = (item: Attachment) =>
  item.kind === 'image' || item.kind === 'upload' ? `${item.kind}:${item.name}:${item.data.length}` : item.kind === 'skill' || item.kind === 'asset' ? `${item.kind}:${item.id}`
    : item.kind === 'file' ? `file:${item.versionId}:${item.path}` : `link:${item.url}`

interface TargetChipProps {
  item: Picked
  index: number
  open: boolean
  onOpened: () => void
  onComment: (comment: string) => void
  onRemove: () => void
}

function TargetChip({ item, index, open, onOpened, onComment, onRemove }: TargetChipProps) {
  const id = useId()
  const simple = useSimple()
  const chip = useRef<HTMLButtonElement>(null)
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = card.current!
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState !== 'open') return
      const box = chip.current!.getBoundingClientRect()
      element.style.left = `${Math.min(box.left, innerWidth - element.offsetWidth - 8)}px`
      element.style.top = `${Math.max(8, box.top - element.offsetHeight - 8)}px`
      element.querySelector('textarea')!.focus()
    }
    element.addEventListener('toggle', toggle)
    return () => element.removeEventListener('toggle', toggle)
  }, [])
  useEffect(() => {
    if (!open) return
    card.current!.showPopover()
    onOpened()
  }, [open])
  const { target } = item
  const shot = item.screenshot && `data:image/png;base64,${item.screenshot}`
  return <span className="attachment-chip target-chip" data-kind="target">
    <span className="chip-thumb-wrap">
      {shot ? <ImagePreview src={shot} alt="目标截图" className="chip-thumb" /> : <span className="chip-icon"><TargetSummary target={target} compact /></span>}
      <b className="chip-badge">{index + 1}</b>
    </span>
    <button ref={chip} type="button" className="chip-open" popoverTarget={id} data-tip={`${targetDetail(target)}，点击批注`}>
      {target.kind === 'file' && <><span className="chip-file mono">{target.path.split('/').at(-1)}</span><small className="chip-scope">只改这个文件</small></>}
      <span className="chip-comment" data-empty={!item.comment || undefined}>{item.comment || '写批注'}</span>
    </button>
    <button type="button" className="icon-button" aria-label="移除" onClick={onRemove}><md-ripple aria-hidden="true" /><span className="cross" /></button>
    <div ref={card} id={id} className="target-card popover-surface" popover="auto">
      {shot && <ImagePreview src={shot} alt="目标截图" className="card-shot" />}
      <p className="target-card-head"><b className="chip-badge">{index + 1}</b><span>{targetDetail(target)}</span></p>
      {!simple && <>
        {target.kind === 'element' && <pre className="target-code">{target.element.selector}{'\n'}{target.element.html}</pre>}
        {target.kind === 'object3d' && <ObjectCode object={target.object} />}
        {target.kind === 'region' && <ul className="target-elements">{target.elements.map(element => <li key={element.selector} className="mono">{element.selector}</li>)}</ul>}
      </>}
      {target.kind === 'file' && <p className="mono target-code">{target.path}</p>}
      <textarea value={item.comment} rows={3} placeholder="这一处要怎么改？" onChange={event => onComment(event.target.value)} />
    </div>
  </span>
}


export interface SlashCommand {
  name: string
  description: string
  run: () => void
}

interface ComposerProps {
  header?: ReactNode
  usage?: ContextUsage | null
  inject: Attachment[]
  onInjected: () => void
  projectId: string
  versionId: string
  mode: ChatMode
  onMode: (mode: ChatMode) => void
  picked: Picked[]
  opening?: number
  onOpened: () => void
  onComment: (id: number, comment: string) => void
  onRemovePicked: (id: number) => void
  onStartPick: () => void
  commands: SlashCommand[]
  customSkills: CustomSkill[]
  onManageSkills: () => void
  skills: Skill[]
  imports: ImportSourceId[]
  agentPicker: ReactNode
  ready: boolean
  // blocker says what is still missing before a message can be sent.
  blocker?: string
  // starting sends the text left in the input as soon as an Agent is ready: a game made from an idea on the home page.
  starting: boolean
  onStarted: () => void
  pending: boolean
  error?: string
  onSend: (text: string, attachments: Attachment[]) => Promise<unknown>
  // busy: the Agent is working in this conversation, so sending queues and the stop button shows.
  busy: boolean
  // editing: the input holds a waiting message, so sending saves it back into the queue.
  editing: boolean
  onStop: () => void
  // conversation keys the unsent text, so each conversation keeps its own draft.
  conversation: number
  // draft puts text back into the input: it replaces the input, or is appended to it.
  draft?: ComposerDraft
  onDraftApplied: () => void
}

export interface ComposerDraft {
  id: number
  text: string
  attachments?: Attachment[]
  append?: boolean
}

// startKey holds the ID of a new game whose idea waits in its input to be sent.
export const startKey = 'opengamebox.start'
// draftKey names where a conversation's unsent text is kept between visits.
export const draftKey = (projectId: string, conversation: number) => `opengamebox.draft.${projectId}.${conversation}`

export function Composer(props: ComposerProps) {
  const { header, usage, inject, onInjected, commands, customSkills, onManageSkills, projectId, versionId, mode, onMode, picked, opening, onOpened, onComment, onRemovePicked, onStartPick, skills, imports, agentPicker, ready, blocker, starting, onStarted, pending, error, onSend, busy, editing, onStop, draft, onDraftApplied, conversation } = props
  const sources = imports.map(source => importSources[source])
  const stored = draftKey(projectId, conversation)
  const [text, setText] = useState(() => localStorage.getItem(stored) ?? '')
  useEffect(() => {
    if (text) localStorage.setItem(stored, text)
    else localStorage.removeItem(stored)
  }, [text])
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!starting || !ready) return
    onStarted()
    input.current!.form!.requestSubmit()
  }, [starting, ready])
  useEffect(() => {
    if (!draft) return
    if (draft.append) setText(current => current.trim() ? current.trimEnd() + '\n\n' + draft.text : draft.text)
    else {
      setText(draft.text)
      setAttachments(draft.attachments ?? [])
    }
    input.current!.focus()
    onDraftApplied()
  }, [draft])
  const [problem, setProblem] = useState<string>()
  const [panel, setPanel] = useState<'root' | 'files' | 'assets' | ImportSource>('root')
  const [assetScope, setAssetScope] = useState<AssetScope>('project')
  const library = useQuery({ queryKey: assetsKey(projectId), queryFn: () => listAssets(projectId), enabled: panel === 'assets' })
  const assetUpload = useRef<HTMLInputElement>(null)
  const client = useQueryClient()
  const addAsset = useMutation({ mutationFn: (file: File) => uploadAsset(projectId, file, assetScope), onSuccess: () => client.invalidateQueries({ queryKey: assetsKey(projectId) }) })
  const [query, setQuery] = useState('')
  const [link, setLink] = useState('')
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  const files = useQuery({ queryKey: ['projects', projectId, 'files', versionId], queryFn: () => listFiles(projectId, versionId), enabled: panel === 'files' })
  const effective: ChatMode = picked.length ? 'agent' : mode
  const simple = useSimple()
  const addLabel = say('添加 Skill、图片、元素或链接', '添加图片、文件、游戏元素或链接')
  const noted = picked.some(item => item.comment.trim())

  useEffect(() => {
    const element = menu.current!
    const toggle = (event: Event) => {
      if ((event as ToggleEvent).newState !== 'open') {
        setPanel('root')
        return
      }
      const box = trigger.current!.getBoundingClientRect()
      element.style.left = `${Math.min(box.left, innerWidth - element.offsetWidth - 8)}px`
      element.style.top = `${Math.max(8, box.top - element.offsetHeight - 8)}px`
    }
    element.addEventListener('toggle', toggle)
    return () => element.removeEventListener('toggle', toggle)
  }, [])
  useEffect(() => {
    if (!menu.current!.matches(':popover-open')) return
    const box = trigger.current!.getBoundingClientRect()
    menu.current!.style.top = `${Math.max(8, box.top - menu.current!.offsetHeight - 8)}px`
  }, [panel, files.data])

  useEffect(() => {
    if (!inject.length) return
    for (const item of inject) add(item)
    onInjected()
  }, [inject])
  const [slashAt, setSlashAt] = useState(0)
  const slashMenu = useRef<HTMLUListElement>(null)
  // The highlighted command stays in view while the arrow keys move through a list taller than its menu.
  useEffect(() => {
    slashMenu.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [slashAt])
  const slash = /^\/(\S*)$/.exec(text)?.[1]
  // Later entries win a name: Agent skills, then built-in commands, then the author's account skills, then project skills.
  const named = new Map<string, SlashCommand & { badge?: string }>()
  for (const skill of skills) named.set(skill.id, { name: skill.id, description: skill.name, badge: 'Skill', run: () => add({ kind: 'skill', id: skill.id, name: skill.name }) })
  for (const command of commands) named.set(command.name, command)
  for (const scope of ['account', 'project'] as const) for (const skill of customSkills.filter(item => item.scope === scope)) {
    named.set(skill.name, { name: skill.name, description: skill.description || skill.prompt, badge: scopeLabel[scope], run: () => setText(skill.prompt) })
  }
  const suggestions = slash === undefined ? [] : [...named.values()].filter(item => item.name.startsWith(slash))
  function runSlash(item: SlashCommand) {
    setText('')
    item.run()
  }
  function slashKey(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (slash !== undefined && suggestions.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setSlashAt((slashAt + (event.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        runSlash(suggestions[slashAt])
        return
      }
      if (event.key === 'Escape') {
        setText('')
        return
      }
    }
    submitOnSendKey(event)
  }
  const add = (item: Attachment) => setAttachments(list => list.some(entry => chipKey(entry) === chipKey(item)) ? list : [...list, item])
  const close = () => menu.current!.hidePopover()

  async function addImages(list: File[]) {
    setProblem(undefined)
    for (const file of list.filter(item => item.type.startsWith('image/'))) {
      await readImage(file).then(add, (failure: Error) => setProblem(failure.message))
    }
  }
  function addLink(source: ImportSource, url: string) {
    setProblem(undefined)
    add({ kind: 'link', source: source.id, url, title: source.title(new URL(url)) })
  }
  function paste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const images = [...event.clipboardData.files]
    if (images.length) {
      event.preventDefault()
      addImages(images)
      return
    }
    const pasted = event.clipboardData.getData('text').trim()
    const source = sources.find(item => item.pattern.test(pasted))
    if (source) {
      event.preventDefault()
      addLink(source, pasted)
    }
  }
  function drop(event: DragEvent<HTMLFormElement>) {
    const dragged = event.dataTransfer.getData(attachmentDrag)
    if (dragged) {
      event.preventDefault()
      add(JSON.parse(dragged))
      return
    }
    if (!event.dataTransfer.files.length) return
    event.preventDefault()
    addImages([...event.dataTransfer.files])
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const message = text.trim()
    const command = suggestions.find(item => '/' + item.name === message)
    if (command) {
      runSlash(command)
      return
    }
    // Saving a waiting message back into the queue needs no Agent.
    if ((!message && !noted) || (!ready && !editing) || pending) return
    // The box empties at once and gets the words back if sending fails; the error shows below it.
    setText('')
    setAttachments([])
    await onSend(message, attachments).catch(() => {
      setText(message)
      setAttachments(attachments)
    })
  }
  function submitLink(source: ImportSource) {
    if (!source.pattern.test(link.trim())) {
      setProblem(`这不是有效的 ${source.label} 链接。`)
      return
    }
    close()
    addLink(source, link.trim())
    setLink('')
  }

  const shownFiles = (files.data ?? []).filter(path => path.toLowerCase().includes(query.toLowerCase()))

  return <form className="composer talk-composer" onSubmit={submit} onDragOver={event => event.preventDefault()} onDrop={drop}>
    {header}
    {(picked.length > 0 || attachments.length > 0) && <div className="attachments">
      {picked.map((item, index) => <TargetChip key={item.id} item={item} index={index} open={opening === item.id} onOpened={onOpened}
        onComment={comment => onComment(item.id, comment)} onRemove={() => onRemovePicked(item.id)} />)}
      {attachments.map(item => <AttachmentChip key={chipKey(item)} item={item} projectId={projectId} onRemove={() => setAttachments(list => list.filter(entry => entry !== item))} />)}
    </div>}
    <textarea ref={input} value={text} rows={3} aria-label={say('发给 Agent 的消息', '发给 AI 的消息')} readOnly={pending}
      placeholder={picked.length ? '整体还想补充什么？可以不填，发送后按批注直接修改' : placeholder(effective)}
      onChange={event => { setText(event.target.value); setSlashAt(0); if (starting) onStarted() }} onKeyDown={slashKey} onPaste={paste} />
    {slash !== undefined && suggestions.length > 0 && <ul ref={slashMenu} className="slash-menu popover-surface" role="listbox" aria-label="指令">
      {suggestions.map((item, index) => <li key={item.name} role="option" aria-selected={index === slashAt}
        onMouseDown={event => { event.preventDefault(); runSlash(item) }} onMouseEnter={() => setSlashAt(index)}>
        <b className="mono">/{item.name}</b><span>{item.description}</span>{item.badge && <small>{item.badge}</small>}
      </li>)}
    </ul>}
    {(error || problem) && <p className="composer-error error">{problem ?? error}</p>}
    {blocker && <p className="composer-error runner-note" role="status">{blocker}</p>}
    <div className="composer-footer">
      <button ref={trigger} type="button" className="icon-action attach-button" popoverTarget="attach-menu"
        aria-label={addLabel} data-tip={addLabel}>
        <md-ripple aria-hidden="true" /><Plus size={18} />
      </button>
      <Slider className="mode-switch" active={effective} role="radiogroup" aria-label="对话模式">
        {(Object.keys(modeIcon) as ChatMode[]).map(item => <button key={item} type="button" role="radio" aria-checked={effective === item}
          disabled={picked.length > 0} aria-label={modeLabel(item)} data-tip={`${modeLabel(item)}：${modeHint(item)}`} onClick={() => onMode(item)}>
          <md-ripple aria-hidden="true" />{modeIcon[item]}
        </button>)}
      </Slider>
      <div className="composer-agent">
        {usage && !simple && <ContextMeter usage={usage} />}
        {agentPicker}
      </div>
      {busy && <button type="button" className="icon-action stop-button" aria-label="停止" data-tip="停止这一轮，待发消息先暂停" onClick={onStop}>
        <md-ripple aria-hidden="true" /><Square size={13} fill="currentColor" />
      </button>}
      <button type="submit" className="icon-action primary send-button" disabled={(!text.trim() && !noted) || (!ready && !editing) || pending}
        aria-label={editing ? '保存修改' : busy ? '加入待发' : '发送'} data-tip={pending ? '发送中…' : (editing ? '保存修改，放回待发原位' : busy ? '加入待发' : '发送') + (sendKey() === 'enter' ? '（Enter）' : '（Ctrl + Enter）')}>
        <md-ripple aria-hidden="true" />{editing ? <Check size={18} /> : <SendHorizontal size={18} />}
      </button>
    </div>
    <input ref={upload} type="file" accept="image/*" multiple hidden onChange={event => { addImages([...event.target.files!]); event.target.value = '' }} />
    <div ref={menu} id="attach-menu" className="attach-menu popover-surface" popover="auto">
      {panel === 'root' && <>
        <p className="picker-group-label">{say('Skill', '常用指令')}</p>
        {skills.map(skill => <button key={skill.id} type="button" className="attach-item" onClick={() => { add({ kind: 'skill', id: skill.id, name: skill.name }); close() }}>
          <md-ripple aria-hidden="true" /><b className="mono">/{skill.id}</b><span>{skill.name}</span><small>{skill.description}</small>
        </button>)}
        {customSkills.map(skill => <button key={skill.id} type="button" className="attach-item" onClick={() => { setText(skill.prompt); close() }}>
          <md-ripple aria-hidden="true" /><b className="mono">/{skill.name}</b><span>{skill.description || skill.prompt}</span><small>{scopeLabel[skill.scope]}</small>
        </button>)}
        <button type="button" className="attach-item" onClick={() => { close(); onManageSkills() }}>
          <md-ripple aria-hidden="true" /><b>{say('管理 Skill', '管理常用指令')}</b><span>{say('新建或修改本项目和我的账号里的 Skill', '把常用的要求存下来，下次直接选')}</span>
        </button>
        <p className="picker-group-label">素材</p>
        <button type="button" className="attach-item" onClick={() => { close(); upload.current!.click() }}>
          <md-ripple aria-hidden="true" /><b>图片</b><span>上传，也可以直接粘贴或拖进输入框</span>
        </button>
        <button type="button" className="attach-item" onClick={() => { close(); onStartPick() }}>
          <md-ripple aria-hidden="true" /><b>游戏元素</b><span>在试玩画面里点选元素或圈出区域</span>
        </button>
        <button type="button" className="attach-item" onClick={() => setPanel('assets')}>
          <md-ripple aria-hidden="true" /><b>资源库</b><span>个人、项目和组织的图片与声音</span>
        </button>
        <button type="button" className="attach-item" onClick={() => setPanel('files')}>
          <md-ripple aria-hidden="true" /><b>{say('工程文件', '游戏文件')}</b><span>{say(`从 ${versionId.slice(0, 7)} 里选文件`, '从当前版本里选文件')}</span>
        </button>
        {sources.length > 0 && <p className="picker-group-label">导入自</p>}
        {sources.map(item => <button key={item.id} type="button" className="attach-item" onClick={() => { setLink(''); setPanel(item) }}>
          <md-ripple aria-hidden="true" /><b>{item.label}</b><span>{say(`粘贴链接，Agent 会通过 ${item.label} MCP 读取`, '粘贴链接，AI 会自动读取')}</span>
        </button>)}
      </>}
      {panel === 'assets' && <>
        <button type="button" className="attach-back" onClick={() => setPanel('root')}><md-ripple aria-hidden="true" />‹ 资源库</button>
        <div className="asset-upload">
          <Choice label="存到" value={assetScope} onChange={setAssetScope} options={[{ value: 'personal', label: '个人' }, { value: 'project', label: '项目' }, { value: 'org', label: '组织' }]} />
          <button type="button" className="tool-button" disabled={addAsset.isPending} onClick={() => assetUpload.current!.click()}>
            <md-ripple aria-hidden="true" />{addAsset.isPending ? '正在上传…' : '上传'}
          </button>
          <input ref={assetUpload} type="file" accept="image/*,audio/*" hidden onChange={event => { addAsset.mutate(event.target.files![0]); event.target.value = '' }} />
        </div>
        {addAsset.isError && <p className="attach-empty error">{addAsset.error.message}</p>}
        <div className="attach-files">
          {library.isPending && <p className="attach-empty">正在读取…</p>}
          {library.isError && <p className="attach-empty error">{library.error.message}</p>}
          {library.data?.length === 0 && <p className="attach-empty">资源库还是空的</p>}
          {library.data?.map(asset => <button key={asset.id} type="button" className="attach-item" draggable
            onDragStart={event => dragAttachment(event, { kind: 'asset', id: String(asset.id), name: asset.name })} onClick={() => { add({ kind: 'asset', id: String(asset.id), name: asset.name }); close() }}>
            <md-ripple aria-hidden="true" />{asset.kind === 'image' ? <img className="asset-thumb" src={assetFile(asset.id)} alt="" /> : <Music size={16} />}
            <b>{asset.name}</b><small>{assetScopeLabel[asset.scope]}</small>
          </button>)}
        </div>
      </>}
      {panel === 'files' && <>
        <button type="button" className="attach-back" onClick={() => setPanel('root')}><md-ripple aria-hidden="true" />‹ {say('工程文件', '游戏文件')}</button>
        <input className="attach-search" value={query} autoFocus placeholder="搜索文件" onChange={event => setQuery(event.target.value)} />
        <div className="attach-files">
          {files.isPending && <p className="attach-empty">正在读取…</p>}
          {files.isError && <p className="attach-empty error">{files.error.message}</p>}
          {shownFiles.map(path => <button key={path} type="button" className="attach-item mono" draggable
            onDragStart={event => dragAttachment(event, { kind: 'file', versionId, path })} onClick={() => { add({ kind: 'file', versionId, path }); close() }}>
            <md-ripple aria-hidden="true" />{path}
          </button>)}
        </div>
      </>}
      {typeof panel === 'object' && <div className="attach-link">
        <button type="button" className="attach-back" onClick={() => setPanel('root')}><md-ripple aria-hidden="true" />‹ 从 {panel.label} 导入</button>
        <input className="attach-search" value={link} autoFocus placeholder={panel.placeholder} onChange={event => setLink(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); submitLink(panel) } }} />
        <md-filled-button className="action-button" disabled={!link.trim()} onClick={() => submitLink(panel)}>添加</md-filled-button>
      </div>}
    </div>
  </form>
}

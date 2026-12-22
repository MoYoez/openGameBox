import { BookHeart, Box, ChevronDown, Dices, FilePlus2, FolderInput, Gamepad2, Plus, Sparkles } from 'lucide-react'
import { AttachmentChip } from './Attachment'
import { draftKey, importSources, startKey } from './Composer'
import { GameLibrary } from './GameLibrary'
import type { Attachment } from './api'
import type { ClipboardEvent, ReactNode } from 'react'
import { listConversations, listTemplates, templatesKey } from './api'
import { say, useSimple } from './simple'
import { useContext, useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import '@material/web/button/filled-button.js'
import { DraftContext } from './StudioShell'
import { createProject, importProject, projectsKey } from './projects'

// Ideas the dice offers, each with the template it suits. The first line becomes the game's name.
const randomIdeas: { template: string; text: string }[] = [
  { template: 'threejs', text: '雾灯塔\n夜里驾船穿过浓雾，靠灯塔的光束找到回港的航线。' },
  { template: 'threejs', text: '空中花园\n在漂浮的岛屿间搭桥，把种子送到每一座岛上。' },
  { template: '2d', text: '云端邮差\n在云海上跳台送信，收齐信件后赶到邮局。' },
  { template: '2d', text: '夜市小猫\n小猫穿过夜市的屋檐，躲开巡逻的狗，偷到最后一串鱼丸。' },
  { template: 'galgame', text: '樱花站台\n末班电车前的十分钟，选择要不要把那封信交出去。' },
  { template: 'galgame', text: '旧书店的委托\n帮客人找一本不存在的书，每个选择都会改变书的结局。' },
  { template: 'blank', text: '一笔画\n用一笔连起屏幕上所有的星星，不能重复经过同一条线。' },
]

export type SendKey = 'enter' | 'ctrl-enter'
const sendKeyName = 'opengamebox.sendKey'
export const sendKey = () => (localStorage.getItem(sendKeyName) as SendKey | null) ?? 'enter'
export const setSendKey = (value: SendKey) => localStorage.setItem(sendKeyName, value)

export function submitOnSendKey(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
  const modified = event.ctrlKey || event.metaKey
  if (sendKey() === 'enter' ? !modified && !event.shiftKey : modified) {
    event.preventDefault()
    event.currentTarget.form?.requestSubmit()
    return
  }
  if (sendKey() === 'enter' && modified) {
    event.preventDefault()
    const area = event.currentTarget
    area.setRangeText('\n', area.selectionStart, area.selectionEnd, 'end')
    area.dispatchEvent(new Event('input', { bubbles: true }))
  }
}

const templateIcon: Record<string, ReactNode> = {
  threejs: <Box size={14} />, '2d': <Gamepad2 size={14} />, galgame: <BookHeart size={14} />, blank: <FilePlus2 size={14} />,
}

const greetings: [number, string[]][] = [
  [5, ['夜深了，还在构思吗？', '深夜的灵感最珍贵']],
  [11, ['早上好，今天做点什么？', '新的一天，来点新玩法']],
  [14, ['中午好，想到什么好点子了？', '午后适合做个小游戏']],
  [18, ['下午好，来做个游戏吧', '下午茶时间，聊聊你的想法']],
  [23, ['晚上好，今天想做什么游戏？', '夜晚适合讲一个故事']],
  [24, ['夜深了，还在构思吗？', '深夜的灵感最珍贵']],
]

function greeting() {
  const hour = new Date().getHours()
  const words = greetings.find(([until]) => hour < until)![1]
  return words[new Date().getDate() % words.length]
}

export function GameIdea() {
  const [idea, setIdea] = useContext(DraftContext)!
  const editor = useRef<HTMLTextAreaElement>(null)
  const navigate = useNavigate()
  const client = useQueryClient()
  const simple = useSimple()
  const templates = useQuery({ queryKey: templatesKey, queryFn: listTemplates })
  const [template, setTemplate] = useState<string>()
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const upload = useRef<HTMLInputElement>(null)
  const addFiles = (files: File[]) => files.forEach(file => {
    const reader = new FileReader()
    reader.onload = () => setAttachments(list => [...list, { kind: file.type.startsWith('image/') ? 'image' : 'upload', name: file.name, mime: file.type || 'application/octet-stream', data: (reader.result as string).split(',')[1] }])
    reader.readAsDataURL(file)
  })
  function paste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (event.clipboardData.files.length) {
      event.preventDefault()
      addFiles([...event.clipboardData.files])
      return
    }
    const text = event.clipboardData.getData('text').trim()
    if (importSources.figma.pattern.test(text)) {
      event.preventDefault()
      setAttachments(list => [...list, { kind: 'link', source: 'figma', url: text, title: importSources.figma.title(new URL(text)) }])
    }
  }
  const chosen = template ?? (simple ? '2d' : templates.data?.[0]?.id)
  const imported = useRef<HTMLInputElement>(null)
  const importGame = useMutation({
    mutationFn: importProject,
    onSuccess: async project => {
      await client.invalidateQueries({ queryKey: projectsKey, exact: true })
      await navigate({ to: '/projects/$projectId', params: { projectId: String(project.id) } })
    },
  })
  const create = useMutation({
    mutationFn: createProject,
    onSuccess: async project => {
      const projectId = String(project.id)
      client.setQueryData(['projects', projectId], project)
      await client.invalidateQueries({ queryKey: projectsKey, exact: true })
      if (simple) {
        const [conversation] = await listConversations(projectId)
        localStorage.setItem(draftKey(projectId, conversation.id), idea.trim())
        sessionStorage.setItem(startKey, projectId)
      }
      setIdea('')
      setAttachments([])
      await navigate({ to: '/projects/$projectId', params: { projectId } })
    },
  })

  useEffect(() => {
    if (!location.hash && window.matchMedia('(pointer: fine)').matches) editor.current?.focus({ preventScroll: true })
  }, [])

  const canCreate = idea.trim().length > 0 && !create.isPending
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canCreate) return
    const [title, ...notes] = idea.trim().split('\n')
    // In simple mode the whole idea is the first message to the AI, which also gives the game a short name.
    create.mutate({ name: title.trim(), description: simple ? '' : notes.join('\n').trim(), template: chosen!, attachments })
  }

  const importButton = <button type="button" className="tool-button" disabled={importGame.isPending} onClick={() => imported.current!.click()}>
    <md-ripple aria-hidden="true" /><FolderInput size={15} />{importGame.isPending ? '正在导入…' : '导入工程'}
  </button>

  return <section className="idea-view" aria-labelledby="idea-heading">
    <div className="idea-hero">
    <h1 id="idea-heading" className="greeting"><label htmlFor="game-idea">{greeting()}</label></h1>
    <form className="composer" onSubmit={submit}>
      <textarea id="game-idea" ref={editor} value={idea} required rows={3}
        placeholder={say('第一行写游戏名，第二行写玩法。\n可以粘贴图片或 Figma 链接。', '说说想做什么游戏，AI 马上开始做。\n比如：小猫接住天上掉下来的鱼干，漏掉三个就输了。')}
        readOnly={create.isPending} onChange={event => setIdea(event.target.value)} onKeyDown={submitOnSendKey} onPaste={paste} />
      {attachments.length > 0 && <div className="attachments">{attachments.map((item, index) => <AttachmentChip key={index} item={item} projectId=""
        onRemove={() => setAttachments(list => list.filter((_, at) => at !== index))} />)}</div>}
      <div className="composer-footer">
        <button type="button" className="icon-action attach-button" aria-label="添加图片或文件" data-tip="添加图片或文件" onClick={() => upload.current!.click()}>
          <md-ripple aria-hidden="true" /><Plus size={18} />
        </button>
        <button type="button" className="icon-action attach-button" aria-label="随机想法" data-tip="随机想法" disabled={create.isPending} onClick={() => {
          const pick = randomIdeas[Math.floor(Math.random() * randomIdeas.length)]
          setIdea(pick.text)
          if (templates.data?.some(item => item.id === pick.template)) setTemplate(pick.template)
          editor.current!.focus()
        }}>
          <md-ripple aria-hidden="true" /><Dices size={18} />
        </button>
        <input ref={upload} type="file" multiple hidden onChange={event => { addFiles([...event.target.files!]); event.target.value = '' }} />
        <md-filled-button className="create-button" type="submit" disabled={!canCreate} >
          {create.isPending ? '创建中…' : say('创建游戏', '开始制作')}
        </md-filled-button>
      </div>
    </form>
    {create.isError && <p className="error composer-error" role="alert">{create.error.message}</p>}
    <div className="import-row">
      <span className="template-heading">从模板开始</span>
      {importButton}
      <span className="faint">从别的创作室导出的工程 zip，导入后成为一个新游戏接着做</span>
      <input ref={imported} type="file" accept=".zip,application/zip" hidden onChange={event => { const file = event.target.files![0]; event.target.value = ''; importGame.mutate(file) }} />
    </div>
    {importGame.isError && <p className="error composer-error" role="alert">{importGame.error.message}</p>}
    {templates.data && <div className="template-grid" role="radiogroup" aria-label="从模板开始">
      {templates.data.map(item => <button key={item.id} type="button" role="radio" data-tip={item.description} aria-checked={item.id === chosen} className="template-card" onClick={() => setTemplate(item.id)}>
        <md-ripple aria-hidden="true" />
        <img className="template-preview" src={`/v1/templates/${item.id}/preview`} alt="" loading="lazy" />
        {item.license && !simple && <small className="template-license">{item.license}</small>}
        <span className="template-label"><span className="template-icon">{templateIcon[item.id] ?? <Sparkles size={14} />}</span><b>{item.name}</b></span>
      </button>)}
    </div>}
    <Link to="/" hash="games" className="library-guide">
      <span>向下查看更多</span>
      <ChevronDown size={22} strokeWidth={1.75} aria-hidden="true" />
    </Link>
    </div>
    <GameLibrary importButton={importButton} />
  </section>
}

export const defaultThinkingWords = [
  '琢磨中…', '捣鼓中…', '酝酿中…', '推敲中…', '盘算中…', '神游中…', '咕嘟咕嘟…', '凭感觉写…',
  '搓代码中…', '进入心流…', '理顺思路…', '揪 bug 中…', '炼丹中…', '施法中…', '调和像素…', '灵感加载中…',
]

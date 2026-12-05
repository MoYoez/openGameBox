import { BookHeart, Box, Building2, FilePlus2, Gamepad2, Plus, Sparkles } from 'lucide-react'
import { AttachmentChip } from './Attachment'
import { importSources } from './Composer'
import type { Attachment, Org } from './api'
import type { ClipboardEvent, ReactNode } from 'react'
import { listOrgs, listTemplates, orgsKey, templatesKey } from './api'
import { useContext, useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import '@material/web/button/filled-button.js'
import { DraftContext } from './StudioShell'
import { createProject, listProjects, projectsKey } from './projects'
import type { Project } from './projects'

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

// groups lists the author's own projects first, then each org's projects under the org's name.
function groups(games: Project[], orgs: Org[]) {
  const byOrg = orgs.map(org => ({ id: 'org-' + org.id, name: org.name, games: games.filter(game => game.orgId === org.id) }))
  const own = games.filter(game => !orgs.some(org => org.id === game.orgId))
  return [{ id: 'own', name: byOrg.some(group => group.games.length) ? '我的项目' : '', games: own }, ...byOrg].filter(group => group.games.length)
}

export function GameIdea() {
  const [idea, setIdea] = useContext(DraftContext)!
  const editor = useRef<HTMLTextAreaElement>(null)
  const navigate = useNavigate()
  const client = useQueryClient()
  const templates = useQuery({ queryKey: templatesKey, queryFn: listTemplates })
  const games = useQuery({ queryKey: projectsKey, queryFn: listProjects })
  const orgs = useQuery({ queryKey: orgsKey, queryFn: listOrgs })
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
  const chosen = template ?? templates.data?.[0]?.id
  const create = useMutation({
    mutationFn: createProject,
    onSuccess: async project => {
      const projectId = String(project.id)
      client.setQueryData(['projects', projectId], project)
      await client.invalidateQueries({ queryKey: projectsKey, exact: true })
      setIdea('')
      setAttachments([])
      await navigate({ to: '/projects/$projectId', params: { projectId } })
    },
  })

  useEffect(() => {
    if (window.matchMedia('(pointer: fine)').matches) editor.current?.focus({ preventScroll: true })
  }, [])

  const canCreate = idea.trim().length > 0 && !create.isPending
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canCreate) return
    const [title, ...notes] = idea.trim().split('\n')
    create.mutate({ name: title.trim(), description: notes.join('\n').trim(), template: chosen!, attachments })
  }

  return <section className="idea-view" aria-labelledby="idea-heading">
    <div className="idea-hero">
    <h1 id="idea-heading" className="greeting"><label htmlFor="game-idea">{greeting()}</label></h1>
    <form className="composer" onSubmit={submit}>
      <textarea id="game-idea" ref={editor} value={idea} required rows={3}
        placeholder={'说出你的想法，比如在云海上开一家会飞的旅店……\n第一行会作为游戏名；可以直接粘贴图片、Figma 链接，或用左下角添加文件'}
        readOnly={create.isPending} onChange={event => setIdea(event.target.value)} onKeyDown={submitOnSendKey} onPaste={paste} />
      {attachments.length > 0 && <div className="attachments">{attachments.map((item, index) => <AttachmentChip key={index} item={item} projectId=""
        onRemove={() => setAttachments(list => list.filter((_, at) => at !== index))} />)}</div>}
      <div className="composer-footer">
        <button type="button" className="icon-action attach-button" aria-label="添加图片或文件" data-tip="添加图片或文件" onClick={() => upload.current!.click()}>
          <md-ripple aria-hidden="true" /><Plus size={18} />
        </button>
        <input ref={upload} type="file" multiple hidden onChange={event => { addFiles([...event.target.files!]); event.target.value = '' }} />
        <md-filled-button className="create-button" type="submit" disabled={!canCreate} >
          {create.isPending ? '创建中…' : '创建游戏'}
        </md-filled-button>
      </div>
    </form>
    {create.isError && <p className="error composer-error" role="alert">{create.error.message}</p>}
    {templates.data && <div className="template-grid" role="radiogroup" aria-label="从模板开始">
      {templates.data.map(item => <button key={item.id} type="button" role="radio" data-tip={item.description} aria-checked={item.id === chosen} className="template-card" onClick={() => setTemplate(item.id)}>
        <md-ripple aria-hidden="true" />
        <img className="template-preview" src={`/v1/templates/${item.id}/preview`} alt="" loading="lazy" />
        <span className="template-label"><span className="template-icon">{templateIcon[item.id] ?? <Sparkles size={14} />}</span><b>{item.name}</b></span>
      </button>)}
    </div>}
    </div>
    <section className="game-list" aria-labelledby="games-heading">
      <h2 id="games-heading">我的游戏{games.data && <span className="count">{games.data.length}</span>}</h2>
      {games.isPending ? <p className="faint">正在读取…</p> : games.isError ? <p className="error">{games.error.message}</p>
        : games.data.length === 0 ? <p className="faint">还没有游戏，从上面选个模板开始吧。</p>
          : groups(games.data, orgs.data ?? []).map(group => <div key={group.id} className="game-group">
            {group.name && <h3 className="game-group-title"><Building2 size={14} />{group.name}<span className="count">{group.games.length}</span></h3>}
            <ul>{group.games.map(game => <li key={game.id}>
              <Link className="game-row" to="/projects/$projectId" params={{ projectId: String(game.id) }}>
                <md-ripple aria-hidden="true" />
                <b>{game.name}</b>
                <span className="faint">{game.description}</span>
                <time className="faint">{new Date(game.updatedAt ?? game.createdAt).toLocaleDateString('zh-CN')}</time>
              </Link>
            </li>)}</ul>
          </div>)}
    </section>
  </section>
}

export const defaultThinkingWords = ['浇水中', '咕嘟咕嘟', '想象中~', '搅拌中', '酝酿中', '施肥中', '编织中', '等待下一个魔法']

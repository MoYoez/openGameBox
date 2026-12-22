import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useBlocker, useParams } from '@tanstack/react-router'
import '@material/web/button/filled-button.js'
import '@material/web/ripple/ripple.js'
import {
  ApiError, answerPermission, answerQuestion, postInspection, eventsUrl, tunnelQuery, killTerminal, resizeTerminal, listTerminals, startTerminal, terminalOutput, terminalsKey, getVersions, harnessesKey, listHarnesses, listMessages, listTasks, meKey,
  branchConversation, buildUrl, changeFiles, exportUrl, mergeVersion, messagesKey, stopTask, savePlanDocument, accessKey, getAccess, gameConfigKey, getGameConfig, shareToken, compactConversation, conversationsKey, pinConversation, deleteConversation, createConversation, listConversations, playUrl, postMessage, postTask, tasksKey, versionsKey,
} from './api'
import type {
  AgentChoice, Attachment, Author, ChatMode, Commit, Conversation, PlanEntry, SystemEvent, Terminal, TerminalSize, ToolCallRecord, FileChange, GitOperation, Message, ProjectEvent, Question, StreamUpdate, Task, TaskInput, TaskState,
} from './api'
import { buildGraph } from './graph'
import type { Row } from './graph'
import { PickLayer, TargetBox, TargetSummary, targetBox, targetDetail, targetLabel } from './pick'
import type { PickResult, Picked } from './pick'
import { Check, ChevronRight, Download, History, MessageSquarePlus, FileCode, FolderOutput, Pencil, X, LoaderCircle, RotateCcwSquare, ShieldCheck, Cherry, Crosshair, FoldVertical, GitCommitHorizontal, Wrench, Gamepad2, GitBranch, GitMerge, GitPullRequestArrow, LayoutDashboard, ListTodo, Maximize, RotateCw, ScrollText, SquareTerminal, Undo2, Bot, Copy, FileDiff, ExternalLink, Share2, Rocket, Settings2 } from 'lucide-react'
import { AttachmentChip } from './Attachment'
import { ChangesDialog } from './Changes'
import { Composer, draftKey, startKey } from './Composer'
import { defaultThinkingWords } from './GameIdea'
import { getSetup, listSkills, permissionLabel, permissionModes, setupKey, skillsKey } from './api'
import type { FileOperation, PermissionMode, SetupState } from './api'
import { activate, defaultLayout, layoutKey, loadWorkspace } from './layout'
import { say, useSimple } from './simple'
import type { AtomId, WorkspaceState } from './layout'
import { useMedia, Workspace } from './Workspace'
import type { AtomView } from './Workspace'
import { Picker } from './Picker'
import { AgentMenu } from './AgentMenu'
import { MoreMenu } from './MoreMenu'
import { ConversationShareButton } from './ConversationShare'
import { QueueList } from './Queue'
import type { Queued } from './Queue'
import { SelectionMenu } from './SelectionMenu'
import { LiveCursors, PeerBar, useLive, usePeers, useView } from './Presence'
import { applyScroll, readScroll } from './anchors'
import { LiveContext, ReadOnlyContext } from './LiveContext'
import { ShareDialog } from './ShareDialog'
import type { LiveView, ScrollPoint } from './live'
import type { ComposerDraft } from './Composer'
import { SkillDialog } from './Skills'
import { publicAddress, shareHint } from './address'
import { GamePanel } from './GamePanel'
import { CommitMenu } from './CommitMenu'
import type { CommitAction } from './CommitMenu'
import { TargetView } from './TargetView'
import { DeviceScreen, devices } from './Device'
import type { DeviceId } from './Device'
import { Rail } from './Rail'
import { Markdown } from './Markdown'
import { PlanReview } from './PlanReview'
import { FileView, Sidebar, TreeMenu } from './Sidebar'
import type { TreeAction } from './Sidebar'
import { TerminalPane } from './terminal'
import { PublishDialog } from './PublishDialog'
import { getProject, projectsKey, updateProject } from './projects'
import { GameSettings } from './GameSettings'
import type { Project } from './projects'

const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
const stateLabel: Record<TaskState, string> = { queued: '排队中', running: '制作中', succeeded: '已完成', failed: '失败', stopped: '已停止' }
const day = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const plainOperation: Record<GitOperation, string> = { rebase: '同步正式版的更新', 'cherry-pick': '用到当前版本', revert: '撤销修改' }
const operationLabel = (operation: GitOperation) => say(`git ${operation}`, plainOperation[operation])
const short = (id: string) => id.slice(0, 7)

const agentKey = 'opengamebox.agent'
const agentOptionsKey = 'opengamebox.agent-options'
const permissionKey = 'opengamebox.permission'
// The version being looked at and the task whose result opens when it is done, so both outlive a reload.
const headKey = (id: string) => `opengamebox.head.${id}`
const followKey = (id: string) => `opengamebox.follow.${id}`
const keep = (key: string, value?: string) => value === undefined ? localStorage.removeItem(key) : localStorage.setItem(key, value)
const reconnectDelay = 3000
const followSlack = 48
// overflowMessage starts the error of a turn that ran out of context, as the core writes it.
const overflowMessage = '上下文用完了'
// pendingMessageId marks the author's message shown while it is being sent; it sorts after every stored one.
const pendingMessageId = Number.MAX_SAFE_INTEGER
// notifyKey remembers that the author answered whether to be notified when an Agent finishes.
const notifyKey = 'opengamebox.notify.asked'
// Turns an author waits on; their end is worth a notification while the page is in the background.
const notifiedKinds = new Set(['build', 'target', 'plan', 'discuss'])
// inspectionWait is how long, in ms, the page waits for the game to answer a look inside.
const inspectionWait = 10000
const overflowed = (task?: Task) => task?.state === 'failed' && !!task.errorMessage?.startsWith(overflowMessage)
const continuePrompt = '上一轮做到一半时上下文用完了，已做的改动已经保存在当前版本里。先看看现在的工程状态，再接着把方案里还没完成的步骤做完，不要重做已经完成的部分。'
const publishPrompt = '看看这个游戏适合发布到哪种托管，先不要改文件：只有 HTML、JS 和资源文件、不需要后端的，推荐合适的免费静态托管（比如 Cloudflare Pages、GitHub Pages、Netlify）并写出发布步骤；需要后端、联机或存档服务的，说明需要什么样的托管和要准备什么。'
const pollPeriod = 5000
const deviceKey = 'opengamebox.device'
const permissionDetail = (mode: PermissionMode) => ({
  ask: say('改文件、运行命令前都先问你', '每次动手前都先问你'),
  review: say('Agent 先自行审核，拿不准的再问你', 'AI 先自己判断，拿不准的再问你'),
  rules: '按后台规则自动批准，其余拒绝',
  allow: '全部自动批准',
})[mode]
const optionLabel: Record<string, string> = { model: '模型', thought_level: '推理强度', speed: '快速模式' }
// A turn that has not picked a permission mode runs with automatic review, when the Agent allows it.
const defaultPermission = 'review'

// The JSON report that ends a turn which changed the project is for the Harness, not the author.
const reportBlock = /\n*```json\s*\{[^`]*"branch"[^`]*\}\s*```\s*$/
const withoutReport = (text: string) => text.replace(reportBlock, '')
// Each part of an Agent-mode reply is its own bubble; the report ends the last one.
const bubbles = (entry: Message) => {
  const parts = entry.parts?.length ? entry.parts : [entry.text]
  return parts.map((part, index) => index === parts.length - 1 ? withoutReport(part) : part).filter(part => part.trim())
}

const modeKey = 'opengamebox.chat-mode'

interface LogLine {
  at: Date
  text: string
}


export function GameDetails() {
  const { projectId } = useParams({ from: '/projects/$projectId' })
  const game = useQuery({ queryKey: ['projects', projectId], queryFn: () => getProject(projectId) })

  if (game.isPending) return <p className="page-note" role="status">正在打开游戏…</p>
  // A failed background refresh must not unmount the workspace and discard its open documents.
  if (game.isError && (game.isLoadingError || (game.error instanceof ApiError && game.error.status < 500))) {
    return <p className="page-note error" role="alert">{game.error.message}</p>
  }
  return <ProjectStudio key={projectId} game={game.data} />
}

function Time({ at, format = clock }: { at: Date | string; format?: Intl.DateTimeFormat }) {
  const date = new Date(at)
  return <time className="mono" dateTime={date.toISOString()}>{format.format(date)}</time>
}

function Dots() {
  return <span className="dots" aria-hidden="true"><i /><i /><i /></span>
}

function ChangeSummary({ changes }: { changes: FileChange[] }) {
  if (useSimple()) return <span className="faint">改动 {changes.length} 个文件</span>
  const added = changes.reduce((sum, change) => sum + change.added, 0)
  const removed = changes.reduce((sum, change) => sum + change.removed, 0)
  return <span className="diff">{changes.length} 个文件 <ins>+{added}</ins> <del>−{removed}</del></span>
}


// toolStatus names how a tool call ended; a call still running gets no log line of its own.
const toolStatus: Record<string, string> = { completed: '完成', failed: '失败' }

// streamLine is the log line of an Agent's update, or nothing for the updates only the page uses, such as text,
// thoughts and context usage. title is the tool's name as it was announced, for an update that leaves it out.
function streamLine(taskId: number, update: StreamUpdate, title?: string) {
  switch (update.sessionUpdate) {
    case 'tool_call':
      return `#${taskId} 调用 ${update.title}`
    case 'tool_call_update':
      return update.status && toolStatus[update.status] ? `#${taskId} ${toolStatus[update.status]} ${update.title ?? title ?? '工具调用'}` : undefined
    case 'plan':
      return `#${taskId} 方案进度 ${update.entries!.filter(entry => entry.status === 'completed').length}/${update.entries!.length}`
    default:
      return undefined
  }
}

const upsert = <T extends { id: number }>(list: T[] | undefined, item: T) =>
  list && (list.some(entry => entry.id === item.id) ? list.map(entry => entry.id === item.id ? item : entry) : [...list, item])

function Graph({ row, top }: { row: Row; top: boolean }) {
  const { lane, above, below, commit } = row
  // Keep the node beside the first line; a wrapped row extends only the vertical tracks.
  return <svg className="graph" aria-hidden="true">
    <line x1="8" x2="8" y1={top ? 0 : lane === 0 ? 17 : 34} y2={lane === 1 || commit.parents.length ? '100%' : 17} />
    {above && <line x1="20" x2="20" y1="0" y2="17" />}
    {lane === 1 && (below ? <line x1="20" x2="20" y1="17" y2="100%" /> : <path d="M20 17 C20 28, 8 24, 8 34" />)}
    <circle cx={lane === 0 ? 8 : 20} cy="17" r="4" />
  </svg>
}

function PermissionCard({ task, onAnswer, pending }: { task: Task; onAnswer: (optionId: string) => void; pending: boolean }) {
  const simple = useSimple()
  const { toolCall, options } = task.permission!
  const command = toolCall.rawInput?.command
  return <div className="permission" role="group" aria-label="权限请求">
    <p className="permission-title">{say('Agent 请求权限', 'AI 需要你的同意')} {!simple && <span className="mono faint">#{task.id}</span>}</p>
    <p>{toolCall.title ?? '执行一项操作'}{toolCall.kind && !simple && <span className="ref">{toolCall.kind}</span>}</p>
    {task.permission!.reason && <p className="permission-reason">自动审核未通过：{task.permission!.reason}</p>}
    {toolCall.locations?.map(location => <p key={location.path} className="mono permission-detail">{location.path}{location.line ? `:${location.line}` : ''}</p>)}
    {command && <p className="mono permission-detail">$ {Array.isArray(command) ? command.join(' ') : command}</p>}
    <div className="permission-actions">
      {options.map(option => <button key={option.optionId} type="button" disabled={pending}
        className={'tool-button' + (option.kind.startsWith('allow') ? ' allow' : '')} onClick={() => onAnswer(option.optionId)}>
        <md-ripple aria-hidden="true" />{option.name}
      </button>)}
    </div>
  </div>
}

// QuestionCard takes the author's answer to each question: options, their own words, or both.
function QuestionCard({ questions, pending, onAnswer }: { questions: Question['questions']; pending: boolean; onAnswer: (answers: string[]) => void }) {
  const [picks, setPicks] = useState<string[][]>(() => questions.map(() => []))
  const [texts, setTexts] = useState<string[]>(() => questions.map(() => ''))
  const answers = questions.map((_, index) => [...picks[index], texts[index].trim()].filter(Boolean).join('；'))
  const toggle = (index: number, label: string) => setPicks(all => all.map((list, at) => at !== index ? list
    : list.includes(label) ? list.filter(item => item !== label) : questions[index].multiple ? [...list, label] : [label]))
  return <form className="permission ask" aria-label={say('Agent 的问题', 'AI 的问题')} onSubmit={event => { event.preventDefault(); onAnswer(answers) }}>
    <p className="permission-title">{say('Agent 想问你', 'AI 想问你')}</p>
    {questions.map((item, index) => <div key={index} className="ask-item" role={item.multiple ? 'group' : 'radiogroup'} aria-label={item.question}>
      <p><b>{item.question}</b>{item.multiple && <span className="faint">可以多选</span>}</p>
      {item.options.map(option => <button key={option.label} type="button" className="ask-option" role={item.multiple ? 'checkbox' : 'radio'}
        aria-checked={picks[index].includes(option.label)} disabled={pending} onClick={() => toggle(index, option.label)}>
        <md-ripple aria-hidden="true" /><span>{option.label}</span>{option.description && <small>{option.description}</small>}
      </button>)}
      <input value={texts[index]} disabled={pending} aria-label="自己写" placeholder={item.options.length ? '或者自己写' : '写下你的回答'}
        onChange={event => setTexts(all => all.map((text, at) => at === index ? event.target.value : text))} />
    </div>)}
    <div className="permission-actions">
      <button type="submit" className="tool-button allow" disabled={pending || !answers.some(Boolean)}><md-ripple aria-hidden="true" />回答</button>
      <button type="button" className="tool-button" disabled={pending} onClick={() => onAnswer(questions.map(() => ''))}><md-ripple aria-hidden="true" />{say('由 Agent 决定', '让 AI 决定')}</button>
    </div>
  </form>
}

const eventText = (event: SystemEvent) => event.kind === 'branch' ? `新开分支 ${event.branch}`
  : event.kind === 'commit' ? `${event.branch} 提交了 ${event.versionId!.slice(0, 7)}`
    : event.kind === 'merge' ? say(`${event.versionId!.slice(0, 7)} 合并到 main`, '已设为正式版')
      : say(`git ${event.operation} ${event.subjectId!.slice(0, 7)}`, operationLabel(event.operation!))

// timeline puts each summary where its compaction cut the conversation: after the messages it covers and
// their replies, so a compaction in the middle of a turn shows there and the turn goes on below it.
function timeline(messages: Message[]) {
  const summaries = messages.filter(item => item.event?.kind === 'summary')
  const placed = new Set<Message>()
  const out: Message[] = []
  for (const item of messages) {
    if (item.event?.kind === 'summary') continue
    for (const summary of summaries) {
      const until = summary.event!.coversUntil!
      if (!placed.has(summary) && item.id > until && (item.replyToId === null || item.replyToId > until)) {
        placed.add(summary)
        out.push(summary)
      }
    }
    out.push(item)
  }
  return [...out, ...summaries.filter(summary => !placed.has(summary))]
}

const reviewable = (message: Message) => message.plan?.state === 'ready' && message.plan.entries.length > 0

interface RunCardProps {
  message: number
  expanded: LiveView['expanded']
  onShowAll: () => void
  summary?: string
  onReview?: () => void
  plan: PlanEntry[]
  calls: (ToolCallRecord & { anchor: string })[]
  task?: Task
  result?: Commit
  waiting: boolean
  onCheckout: (id: string) => void
  onOpenFile: (versionId: string, path: string) => void
  // continued tells that the core went on by itself after this turn ran out of context; otherwise onContinue does.
  continued: boolean
  onContinue?: () => void
}

const toolVerb: Record<string, string> = { read: '阅读', edit: '修改', delete: '删除', move: '移动', search: '搜索', execute: '运行', think: '思考', fetch: '获取' }
// Tool kinds that change the project. An Agent-mode turn may only talk, so it counts as making the game once it changes a file.
// A game on a server runs its terminals there, where the Harness offers the sandbox shells.
const serverShells = [{ id: 'bash', name: 'Bash' }, { id: 'sh', name: 'sh' }]
const changeKinds = new Set(['edit', 'delete', 'move'])
const simpleSteps: Record<string, string> = {
  read: '正在看现在的游戏', search: '正在看现在的游戏', glob: '正在看现在的游戏', grep: '正在看现在的游戏',
  execute: '正在试运行，检查有没有问题', fetch: '正在查资料', think: '正在想怎么做',
}
// simpleStep says in everyday words what the AI is at. Some Agents give no tool kind, only the tool's name as the title.
function simpleStep(calls: ToolCallRecord[]) {
  const writes = (call: ToolCallRecord) => changeKinds.has(call.kind ?? '') || call.title === 'write' || call.title === 'edit'
  const last = calls.at(-1)
  if (!last) return '正在想怎么做'
  const written = calls.filter(writes).length
  const step = writes(last) ? '正在写游戏' : last.title.includes('report_work') ? '快好了，正在收尾' : last.command ? written ? simpleSteps.execute : simpleSteps.read : simpleSteps[last.kind ?? ''] ?? simpleSteps[last.title] ?? '正在制作'
  return written ? `${step}，已经改了 ${written} 处` : step
}
const making = (task: Task) => task.kind !== 'build' || task.toolCalls.some(call => changeKinds.has(call.kind ?? ''))

function duration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

const thinkingPeriod = 2600

export function Thinking({ step }: { step?: string }) {
  const setup = useQueryClient().getQueryData<SetupState>(setupKey)
  const [words] = useState(() => setup?.settings.thinkingWords?.length ? setup.settings.thinkingWords : defaultThinkingWords)
  const [at, setAt] = useState(() => Math.floor(Math.random() * words.length))
  useEffect(() => {
    const timer = setInterval(() => setAt(index => (index + 1) % words.length), thinkingPeriod)
    return () => clearInterval(timer)
  }, [words])
  return <span className="thinking">
    <span className="thinking-cube" aria-hidden="true">{Array.from({ length: 9 }, (_, index) => <i key={index} />)}</span>
    <span key={at} className="thinking-word">{words[at]}</span>
    {step && <span className="run-step">{step}</span>}
  </span>
}

function useNow(active: boolean) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

function PlanStream({ text }: { text: string }) {
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => { box.current!.scrollTop = box.current!.scrollHeight }, [text])
  return <pre ref={box} className="plan-stream mono">{text}</pre>
}

const ansiCodes = /\x1b\[[0-9;?]*[ -/]*[@-~]/g
const readResult = /^<path>([\s\S]*?)<\/path>\s*<type>[\s\S]*?<\/type>\s*<content>\n?([\s\S]*?)(?:<\/content>)?\s*$/

// ToolOutput lays out a file the Agent read as numbered lines and colours diffs. Other output stays as text.
function ToolOutput({ text, anchor }: { text: string; anchor: string }) {
  const file = readResult.exec(text)
  if (file) {
    const lines = file[2].split('\n').map(line => /^(\d+): ?(.*)$/.exec(line) ?? line)
    return <div className="tool-file">
      <p className="tool-file-path mono">{file[1]}</p>
      <div className="tool-file-body mono" data-area={anchor} data-anchor={anchor}>{lines.map((line, index) => typeof line === 'string'
        ? line && <p key={index} className="tool-file-note">{line}</p>
        : <p key={index}><span className="line-no">{line[1]}</span><span>{line[2]}</span></p>)}</div>
    </div>
  }
  const clean = text.replace(ansiCodes, '')
  const diff = /^(diff --git|@@ )/m.test(clean)
  return <pre className="tool-output mono" data-area={anchor} data-anchor={anchor}>{diff ? clean.split('\n').map((line, index) => <span key={index}
    data-diff={line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'del' : line.startsWith('@@') ? 'hunk' : undefined}>{line}{'\n'}</span>) : clean}</pre>
}

function toolArgs(input: string): [string, string][] {
  const value: unknown = JSON.parse(input)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return [['', typeof value === 'string' ? value : input]]
  return Object.entries(value).map(([key, item]) => [key, typeof item === 'string' ? item : JSON.stringify(item)])
}

function ToolCall({ call, open }: { call: ToolCallRecord & { anchor: string }; open: boolean }) {
  const args = call.input ? toolArgs(call.input) : []
  const paths = call.locations?.map(item => item.line ? `${item.path}:${item.line}` : item.path) ?? []
  const brief = call.command ?? (args.length > 0 ? args.map(([, value]) => value).join('  ') : paths[0])
  if (!brief && !call.output) return <span className="tool-title" data-anchor={call.anchor}>{call.title}</span>
  return <details className="tool-call" data-anchor={call.anchor} open={open}>
    <summary><span className="tool-title">{call.title}</span>{brief && <span className="tool-brief mono">{brief}</span>}</summary>
    <div className="tool-body">
      {call.command && <pre className="tool-command mono" data-area={`cmd:${call.anchor}`} data-anchor={`cmd:${call.anchor}`}>{call.command}</pre>}
      {args.length > 0 && <dl className="tool-args" data-anchor={`args:${call.anchor}`}>{args.map(([key, value]) => <Fragment key={key}><dt>{key}</dt><dd className="mono">{value}</dd></Fragment>)}</dl>}
      {paths.length > 0 && <p className="tool-paths mono">{paths.join('\n')}</p>}
      {call.output && <ToolOutput text={call.output} anchor={`out:${call.anchor}`} />}
    </div>
  </details>
}

// A long run shows only its latest tool calls; the earlier ones open on request.
const toolTail = 3
const toolActive = (call: ToolCallRecord) => call.status === 'in_progress' || call.status === 'pending'

// AuthorText shows lines quoted with > as a quote block above the author's own words.
function AuthorText({ text, at, message }: { text: string; at: string; message: number }) {
  const lines = text.split('\n')
  const quoted = lines.filter(line => line.startsWith('>')).map(line => line.replace(/^(>\s?)+/, ''))
  const own = lines.filter(line => !line.startsWith('>')).join('\n').trim()
  return <div className="author-text" data-anchor={`author:${message}`} data-tip={clock.format(new Date(at))}>
    {quoted.length > 0 && <blockquote>{quoted.join('\n')}</blockquote>}
    {own && <p>{own}</p>}
  </div>
}

function ToolRow({ call, open }: { call: ToolCallRecord & { anchor: string }; open: boolean }) {
  return <li data-status={call.status}>
    {call.status === 'failed' ? <X size={12} /> : toolActive(call) ? <LoaderCircle size={12} className="spin tool-spin" /> : <span className="tool-dot" />}
    <ToolCall call={call} open={open} />
  </li>
}

function RunCard({ message, expanded, onShowAll, summary, onReview, plan, calls, task, result, waiting, onCheckout, onOpenFile, continued, onContinue }: RunCardProps) {
  const simple = useSimple()
  const folded = !expanded[`all:${message}`] && calls.length > toolTail + 1
  const active = calls.filter(toolActive).at(-1)
  const working = task?.state === 'running' || task?.state === 'queued'
  const now = useNow(working)
  const elapsed = task ? duration((working ? now : Date.parse(task.updatedAt)) - Date.parse(task.createdAt)) : undefined
  const current = plan.find(item => item.status === 'in_progress')
  const lastCall = calls.at(-1)
  // A turn the core went on with after compaction reads as handled; one left for the author says why it stopped.
  const state = overflowed(task) ? continued ? 'handled' : 'overflow' : task?.state ?? (waiting ? 'waiting' : 'planning')
  const text = state === 'succeeded' ? '已完成' : state === 'handled' ? '已处理' : state === 'overflow' ? say('上下文用完了', '对话太长了') : state === 'failed' ? '制作失败' : state === 'stopped' ? '已停止'
    : state === 'running' ? `正在${toolVerb[lastCall?.kind ?? ''] ?? '处理'}` : state === 'queued' ? '排队中' : waiting ? `方案共 ${plan.length} 步，等你确认` : '正在整理方案'
  return <><details className="run" data-anchor={`run:${message}`} data-state={state} open={expanded[`run:${message}`] ?? waiting}>
    <summary>
      <ChevronRight size={14} className="run-caret" />
      <span className="run-text">{task?.question ? '等你回答' : state === 'running' || state === 'planning' ? <Thinking step={current?.content ?? (state === 'planning' ? '整理方案' : simple ? simpleStep(calls) : undefined)} /> : text}</span>
      {elapsed && <span className="run-time">{elapsed}</span>}
      {result && <ChangeSummary changes={result.changedFiles} />}
    </summary>
    {state === 'overflow' && onContinue && <div className="run-continue">
      <span>{say('上下文用完了', '对话太长了')}，{result ? '已经做的改动保存好了' : '这一轮还没有改动'}，对话正在整理成摘要。</span>
      <button type="button" className="tool-button" onClick={onContinue}><md-ripple aria-hidden="true" /><RotateCw size={14} />{say('压缩后继续', '整理后继续')}</button>
    </div>}
    <div className="run-body">
      {plan.length > 0 && !working && <ol className="steps">{plan.map((item, index) => <li key={item.content} data-status={item.status}>
        <span className="step-node">{index + 1}</span>
        {item.detail || item.files?.length ? <details className="step-detail" data-anchor={`step:${message}:${index}`} open={!!expanded[`step:${message}:${index}`]}>
          <summary><span>{item.content}</span>{item.priority === 'high' && <span className="chip" data-priority="high">重要</span>}</summary>
          {item.detail && <Markdown anchor={`detail:${message}:${index}`} text={item.detail} />}
          {item.files && item.files.length > 0 && <div className="run-result">{item.files.map(path => <button key={path} type="button" className="file-chip" data-tip="查看文件"
            onClick={() => onOpenFile(task?.baseVersionId ?? '', path)}><span className="mono">{path}</span></button>)}</div>}
        </details> : <><span>{item.content}</span>{item.priority === 'high' && <span className="chip" data-priority="high">重要</span>}</>}
      </li>)}</ol>}
      {(summary || plan.length > 0) && onReview && <button type="button" className="file-link review-link" onClick={onReview}>查看完整方案</button>}
      {calls.length > 0 && !simple && <details className="tool-group" data-anchor={`tools:${message}`} open={!!expanded[`tools:${message}`]}>
        <summary><Wrench size={12} />{calls.length} 次工具调用
          {active && <><LoaderCircle size={12} className="spin" /><span className="tool-now">正在{toolVerb[active.kind ?? ''] ?? '处理'}：{active.title}</span></>}</summary>
        <ul className="steps tools">
          {folded && <li className="tool-more"><button type="button" className="file-link" data-anchor={`more:${message}`} onClick={onShowAll}>⋯ 展开前面的 {calls.length - toolTail} 次</button></li>}
          {(folded ? calls.slice(-toolTail) : calls).map(call => <ToolRow key={call.anchor} call={call} open={!!expanded[call.anchor]} />)}
        </ul>
      </details>}
      {result && <div className="run-result" data-anchor={`result:${message}`}>
        {plan.length > 0 && <span className="run-done">完成 {plan.filter(item => item.status === 'completed').length}/{plan.length} 步，改了 {result.changedFiles.length} 个文件</span>}
        {simple ? <button type="button" className="file-link" onClick={() => onCheckout(result.id)}>打开这一版</button>
          : <button type="button" className="file-link mono" data-tip="检出这一版" onClick={() => onCheckout(result.id)}>{task!.branch} {result.id.slice(0, 7)}</button>}
        {result.changedFiles.map(change => <button key={change.path} type="button" className="file-chip" data-anchor={`changed:${message}:${change.path}`} data-tip="查看文件" onClick={() => onOpenFile(result.id, change.path)}>
          <span className="mono">{change.path.split('/').at(-1)}</span>{!simple && <span className="diff"><ins>+{change.added}</ins> <del>−{change.removed}</del></span>}
        </button>)}
      </div>}
    </div>
  </details>
  {simple && state === 'running' && !task!.question && <p className="run-hint">一般要几分钟，做好后会自动打开。可以先去忙别的。</p>}</>
}

function SystemRow({ message, open, at, event, count }: { message: number; open: boolean; at: string; event: SystemEvent; count: number }) {
  const simple = useSimple()
  if (event.kind === 'summary') return <li className="entry system summary">
    <details data-anchor={`summary:${message}`} open={open}>
      <summary><span className="compact-line"><FoldVertical size={13} />{count ? `以上 ${count} 条消息已整理成摘要` : '接着上一段对话的摘要继续'}<span className="compact-open">查看摘要</span></span></summary>
      <dl>
        <dt>目标</dt><dd>{event.summary!.goal}</dd>
        {(['decisions', 'done', 'open', 'files'] as const).map(key => event.summary![key].length > 0 && <div key={key}>
          <dt>{{ decisions: '决定', done: '已完成', open: '待处理', files: '相关文件' }[key]}</dt>
          <dd><ul>{event.summary![key].map(item => <li key={item}>{item}</li>)}</ul></dd>
        </div>)}
      </dl>
    </details>
  </li>
  return <li className="entry system" data-anchor={`message:${message}`}><span className="system-line">{simple ? <History size={13} /> : <GitCommitHorizontal size={13} />}{eventText(event)}<Time at={at} /></span></li>
}

interface OpenFile {
  versionId: string
  path: string
  dirty?: boolean
}

function ProjectStudio({ game }: { game: Project }) {
  const id = String(game.id)
  const client = useQueryClient()
  // A visitor opening a share link has no account.
  const me = client.getQueryData<Author | null>(meKey) ?? null
  const versions = useQuery({ queryKey: versionsKey(id), queryFn: () => getVersions(id) })
  const conversations = useQuery({ queryKey: conversationsKey(id), queryFn: () => listConversations(id) })
  // Following changes what we render, not our own open documents, drafts or preferences.
  const narrow = useMedia('(max-width: 600px)')
  const live = useLive(id)
  const others = usePeers(live)
  const [followPeer, setFollowPeer] = useState<number>()
  const watched = useView(live, narrow ? undefined : followPeer)
  const localScroll = useRef<ScrollPoint[]>([])
  // A link with ?conversation= opens that conversation.
  const [chosenConversation, setConversation] = useState<number | undefined>(() => Number(new URLSearchParams(location.search).get('conversation')) || undefined)
  // The files open in the file pane, one tab each, and the one shown.
  const [openFiles, setOpenFiles] = useState<OpenFile[]>([])
  const [activeFile, setActiveFile] = useState<string>()
  const fileTabs: OpenFile[] = watched?.files ?? openFiles
  const openFile = fileTabs.find(item => item.path === (watched ? watched.file : activeFile))
  const isShown = (item: OpenFile) => item.path === openFile?.path && item.versionId === openFile.versionId
  // Reuse the shared document when both authors are viewing the same revision.
  const mountedFiles = openFile && !openFiles.some(isShown) ? [...openFiles, openFile] : openFiles
  const canCloseFile = (file: OpenFile) => !file.dirty || viewer || window.confirm(`「${file.path}」有未保存的改动，确定关闭这个草稿吗？`)
  const showFile = (file: OpenFile) => {
    const opened = openFiles.find(item => item.path === file.path)
    if (!opened) setOpenFiles(list => [...list, file])
    else if (opened.versionId !== file.versionId) {
      if (!canCloseFile(opened)) return
      setOpenFiles(list => list.map(item => item.path === file.path ? file : item))
    }
    setActiveFile(file.path)
  }
  // A file tab has the file's own actions: double-click renames it, a right click opens the rest.
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; path: string }>()
  const [renamingTab, setRenamingTab] = useState<{ path: string; name: string }>()
  const tabChange = useMutation({
    mutationFn: (input: { file: OpenFile; operation: FileOperation; message: string }) =>
      changeFiles(id, input.file.versionId, [input.operation], input.message),
    onSuccess: (result, { file, operation }) => {
      setRenamingTab(undefined)
      setHead(result.versionId)
      record(`文件改动 → ${short(result.versionId)}`)
      if (operation.op === 'copy') return showFile({ versionId: result.versionId, path: operation.to })
      setOpenFiles(list => operation.op === 'delete' ? list.filter(item => item.path !== file.path)
        : list.map(item => item.path === file.path ? { versionId: result.versionId, path: operation.op === 'move' ? operation.to : item.path } : item))
      if (operation.op === 'delete' && activeFile === file.path) setActiveFile(openFiles.find(item => item.path !== file.path)?.path)
      if (operation.op === 'move' && activeFile === file.path) setActiveFile(operation.to)
    },
  })
  function renameTab() {
    const file = openFiles.find(item => item.path === renamingTab!.path)!
    const folder = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/') + 1) : ''
    const to = folder + renamingTab!.name.trim()
    if (!renamingTab!.name.trim() || to === file.path) return setRenamingTab(undefined)
    if (!canCloseFile(file)) return setRenamingTab(undefined)
    tabChange.mutate({ file, operation: { op: 'move', path: file.path, to }, message: `把 ${file.path} 改名为 ${to}` })
  }
  function tabActions(path: string): TreeAction[] {
    const file = openFiles.find(item => item.path === path)!
    const name = path.split('/').at(-1)!
    const dot = name.lastIndexOf('.')
    const copy = path.slice(0, path.length - name.length) + (dot > 0 ? name.slice(0, dot) + ' 副本' + name.slice(dot) : name + ' 副本')
    const run = (operation: FileOperation, message: string) => () => {
      if (operation.op === 'copy' || canCloseFile(file)) tabChange.mutate({ file, operation, message })
    }
    return [
      { label: '重命名', icon: <Pencil size={15} />, run: () => setRenamingTab({ path, name }) },
      { label: '复制一份', icon: <Copy size={15} />, run: run({ op: 'copy', path, to: copy }, `复制 ${path} 到 ${copy}`) },
      { label: '复制路径', icon: <Copy size={15} />, run: () => navigator.clipboard.writeText(path) },
      ...simple ? [] : [
        { label: '设为可执行', icon: <SquareTerminal size={15} />, run: run({ op: 'mode', path, executable: true }, `把 ${path} 设为可执行`) },
        { label: '取消可执行', icon: <SquareTerminal size={15} />, run: run({ op: 'mode', path, executable: false }, `取消 ${path} 的可执行权限`) },
      ],
      { label: '删除文件', icon: <X size={15} />, run: run({ op: 'delete', path }, `删除 ${path}`) },
    ]
  }
  const closeFile = (path: string) => {
    const at = openFiles.findIndex(item => item.path === path)
    if (!canCloseFile(openFiles[at])) return
    const rest = openFiles.filter(item => item.path !== path)
    setOpenFiles(rest)
    if (activeFile === path) setActiveFile(rest[Math.min(at, rest.length - 1)]?.path)
  }
  const [hiddenChanges, setHiddenChanges] = useState<string>()
  const [inject, setInject] = useState<Attachment[]>([])
  const [changeFile, setChangeFile] = useState<string>()
  const changesDialog = useRef<HTMLDialogElement>(null)
  const planDialog = useRef<HTMLDialogElement>(null)
  const [localPlan, setReviewing] = useState<number>()
  const reviewing = watched ? watched.plan : localPlan
  const seenPlans = useRef<Set<number>>(undefined)
  const localConversation = chosenConversation ?? conversations.data?.[0]?.id
  const conversation = watched?.conversation ?? localConversation
  // Switching conversations keeps the workspace up: the talk is empty until the other conversation loads.
  const messages = useQuery({ queryKey: messagesKey(id, conversation!), queryFn: () => listMessages(id, conversation!), enabled: conversation !== undefined, placeholderData: previous => previous && [] })
  const tasks = useQuery({ queryKey: tasksKey(id), queryFn: () => listTasks(id) })
  const harnesses = useQuery({ queryKey: [...harnessesKey, id], queryFn: () => listHarnesses(id) })
  const [mode, setMode] = useState<ChatMode>(() => (localStorage.getItem(modeKey) as ChatMode | null) ?? 'agent')
  const tunnel = useQuery(tunnelQuery)
  const setupState = useQuery({ queryKey: setupKey, queryFn: getSetup })
  const disconnected = window.openGameBoxRemote && (setupState.isError || setupState.isPaused)
  const shareBase = publicAddress(tunnel.data, setupState.data?.settings) || location.origin
  const shareWarning = shareHint(shareBase)
  const customSkills = useQuery({ queryKey: skillsKey(id), queryFn: () => listSkills(id) })
  const skillDialog = useRef<HTMLDialogElement>(null)
  const terminals = useQuery({ queryKey: terminalsKey(id), queryFn: () => listTerminals(id) })
  const [outputs, setOutputs] = useState<Record<number, string>>({})
  const [activeTerminal, setActiveTerminal] = useState<number>()
  const [typingError, setTypingError] = useState<string>()
  const events = useRef<WebSocket>(null)
  const [connection, setConnection] = useState<'connecting' | 'open' | 'closed'>('connecting')
  const [logs, setLogs] = useState<LogLine[]>([])
  const [head, setHead] = useState(() => localStorage.getItem(headKey(id)) ?? undefined)
  const [follow, setFollow] = useState(() => Number(localStorage.getItem(followKey(id))) || undefined)
  useEffect(() => keep(followKey(id), follow?.toString()), [follow])
  // The current version needs no keeping: it is what shows without one.
  useEffect(() => keep(headKey(id), head === versions.data?.currentVersionId ? undefined : head), [head, versions.data?.currentVersionId])
  const [picked, setPicked] = useState<Picked[]>([])
  const [queued, setQueued] = useState<Queued[]>([])
  const [paused, setPaused] = useState(false)
  const [editingQueued, setEditingQueued] = useState<number>()
  const [draft, setDraft] = useState<ComposerDraft>()
  const [starting, setStarting] = useState(() => sessionStorage.getItem(startKey) === id)
  const started = () => {
    sessionStorage.removeItem(startKey)
    setStarting(false)
  }
  const headRef = useRef('')
  const [opening, setOpening] = useState<number>()
  const [picking, setPicking] = useState(false)
  const [commitMenu, setCommitMenu] = useState<{ x: number; y: number; commit: Commit }>()
  const [localDevice, setDevice] = useState<DeviceId>(() => (localStorage.getItem(deviceKey) as DeviceId | null) ?? 'fit')
  const [localLandscape, setLandscape] = useState(false)
  const device = watched?.device ?? localDevice
  const landscape = watched?.landscape ?? localLandscape
  const [choice, setChoice] = useState<AgentChoice | null>(() => JSON.parse(localStorage.getItem(agentKey) ?? 'null'))
  const [optionChoice, setOptionChoice] = useState<Record<string, Record<string, string>>>(() => JSON.parse(localStorage.getItem(agentOptionsKey) ?? '{}'))
  const [permissionChoice, setPermissionChoice] = useState<Record<string, PermissionMode>>(() => JSON.parse(localStorage.getItem(permissionKey) ?? '{}'))
  const [run, setRun] = useState(0)
  const [editing, setEditing] = useState(false)
  const [title, setTitle] = useState(game.name)
  const simple = useSimple()
  const [workspace, setWorkspace] = useState(() => loadWorkspace(simple))
  // Each mode keeps its own layout, so a change of mode brings back the one last used there.
  const [layoutMode, setLayoutMode] = useState(simple)
  if (layoutMode !== simple) {
    setLayoutMode(simple)
    setWorkspace(loadWorkspace(simple))
  }
  const talkLog = useRef<HTMLOListElement>(null)
  const logList = useRef<HTMLOListElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLIFrameElement>(null)
  // inspectGame asks the game in this page's play panel what it is doing, for an Agent; a page without
  // the game playing stays quiet and another page answers, or the core tells the Agent none did.
  function inspectGame(requestId: string) {
    const game = frame.current?.contentWindow
    if (!game) return
    const answer = (event: MessageEvent) => {
      if (event.source !== game || event.data?.source !== 'opengamebox-game' || event.data.type !== 'inspection' || event.data.id !== requestId) return
      removeEventListener('message', answer)
      postInspection(id, requestId, { versionId: headRef.current, ...event.data.inspection }).catch(() => {})
    }
    addEventListener('message', answer)
    setTimeout(() => removeEventListener('message', answer), inspectionWait)
    game.postMessage({ source: 'opengamebox-studio', type: 'inspect', id: requestId }, '*')
  }
  const access = useQuery({ queryKey: accessKey(id), queryFn: () => getAccess(id) })
  // The shown version's recommended size, which the play stage lays the game out at.
  const selectedVersion = watched?.versionId ?? head
  const shownVersion = versions.data && (selectedVersion && versions.data.commits.some(commit => commit.id === selectedVersion) ? selectedVersion : versions.data.currentVersionId)
  // An author looking at main follows it when it moves, after a merge by anyone; a branch being looked at stays.
  const lastMain = useRef<string>(undefined)
  useEffect(() => {
    const now = versions.data?.currentVersionId
    if (!now) return
    if (lastMain.current && head === lastMain.current) setHead(now)
    lastMain.current = now
  }, [versions.data?.currentVersionId])
  const gameConfig = useQuery({ queryKey: gameConfigKey(id, shownVersion!), queryFn: () => getGameConfig(id, shownVersion!), enabled: shownVersion !== undefined })
  const viewport = gameConfig.data?.viewport ?? null
  const viewer = access.data?.role === 'viewer'
  const unsaved = !viewer && openFiles.some(file => file.dirty)
  useBlocker({
    disabled: !unsaved,
    shouldBlockFn: () => !window.confirm('还有文件未保存，确定离开这个项目吗？'),
  })
  const shareDialog = useRef<HTMLDialogElement>(null)
  const settingsDialog = useRef<HTMLDialogElement>(null)
  const publishDialog = useRef<HTMLDialogElement>(null)
  const { sidebar } = watched ?? workspace
  const [overlay, setOverlay] = useState<LiveView['overlay']>()
  const [preview, setPreview] = useState<string>()
  const [localExpanded, setExpanded] = useState<LiveView['expanded']>({})
  const expanded = watched?.expanded ?? localExpanded
  const shownTerminal = watched ? watched.terminal : activeTerminal
  const expand = (key: string, open: boolean) => setExpanded(items => items[key] === open ? items : { ...items, [key]: open })
  function followAuthor(peer?: number) {
    if (peer === undefined) {
      document.querySelector<HTMLDialogElement>('dialog[data-atom][open]')?.close()
      document.querySelector<HTMLElement>('[data-preview]:popover-open')?.hidePopover()
      setOverlay(undefined)
      setPreview(undefined)
    } else if (followPeer === undefined) localScroll.current = readScroll()
    setFollowPeer(peer)
  }
  const canFollow = !narrow && others.some(peer => peer.id === followPeer)
  useLayoutEffect(() => {
    if (followPeer !== undefined && !canFollow) followAuthor()
    if (followPeer === undefined) {
      localScroll.current.forEach(applyScroll)
      localScroll.current = []
    }
  }, [canFollow, followPeer])
  useEffect(() => { setChangeFile(undefined) }, [head])
  useEffect(() => {
    if (!live || !shownVersion || conversation === undefined || followPeer !== undefined) return
    live.setPresence({ scroll: readScroll(), view: {
      ...workspace, versionId: shownVersion, conversation, expanded, overlay, preview,
      files: openFiles.map(({ path, versionId }) => ({ path, versionId })), file: activeFile,
      terminal: shownTerminal, device, landscape,
      plan: overlay === 'plan' ? reviewing : undefined, changeFile: overlay === 'changes' ? changeFile : undefined,
    } })
  }, [live, followPeer, workspace, shownVersion, conversation, expanded, overlay, preview, openFiles, activeFile, shownTerminal, device, landscape, reviewing, changeFile])
  // Native details, dialogs and sent attachments all emit toggle, including keyboard activation.
  useEffect(() => {
    const toggle = (event: Event) => {
      const element = event.target as HTMLElement
      if (element instanceof HTMLDetailsElement && element.dataset.anchor && followPeer === undefined) expand(element.dataset.anchor, element.open)
      if (element instanceof HTMLDialogElement && element.dataset.atom) {
        setOverlay(document.querySelector<HTMLElement>('dialog[data-atom][open]')?.dataset.atom as LiveView['overlay'])
      }
      if (element.dataset.preview) setPreview(document.querySelector<HTMLElement>('[data-preview]:popover-open')?.dataset.preview)
    }
    document.addEventListener('toggle', toggle, true)
    return () => document.removeEventListener('toggle', toggle, true)
  }, [followPeer])

  useLayoutEffect(() => {
    if (!watched || !talkLog.current) return
    for (const dialog of document.querySelectorAll<HTMLDialogElement>('dialog[data-atom]')) {
      if (dialog.dataset.atom !== watched.overlay) {
        if (dialog.open) dialog.close()
      } else {
        if (watched.overlay === 'plan' && !messages.data?.some(item => item.id === watched.plan)) continue
        if (!dialog.open) dialog.showModal()
      }
    }
    const card = document.querySelector<HTMLElement>('[data-preview]:popover-open')
    if (card && card.dataset.preview !== watched.preview) card.hidePopover()
    if (watched.preview && card?.dataset.preview !== watched.preview) {
      document.querySelector<HTMLElement>(`[data-preview="${CSS.escape(watched.preview)}"]`)?.showPopover()
    }
  }, [watched, messages.data, tasks.data, gameConfig.data])

  // Acting on content takes over there; clicking the followed avatar returns to our view.
  function leaveFollow(target: EventTarget | null) {
    if (!watched || !(target instanceof Element) || target.closest('.peer-bar')) return
    localScroll.current = []
    setFollowPeer(undefined)
    setConversation(watched.conversation)
    setExpanded(watched.expanded)
    setActiveTerminal(watched.terminal)
    setHead(watched.versionId)
    setDevice(watched.device)
    setLandscape(watched.landscape)
    if (watched.overlay === 'plan') setReviewing(watched.plan)
    if (watched.overlay === 'changes') setChangeFile(watched.changeFile)
    const pane = target.closest<HTMLElement>('.pane')
    if (pane) focus(pane.dataset.atom as AtomId)
    if (openFile && target.closest('.file-view')) showFile(openFile)
    if (target.closest('.sidebar-panel')) setWorkspace(state => ({ ...state, sidebar, browsing: true }))
  }
  function changeWorkspace(next: WorkspaceState) {
    if (!watched) return setWorkspace(next)
    setFollowPeer(undefined)
    const local = activate(workspace, next.atom)
    if (next.browsing || (watched.sidebar && !next.sidebar)) {
      local.sidebar = next.sidebar
      local.browsing = next.browsing
    }
    if (next.maximized !== watched.maximized) local.maximized = next.maximized
    setWorkspace(local)
  }
  // The game runs in its own document, so its pointer is read there, as a fraction of the game screen.
  function watchGame(element: HTMLIFrameElement) {
    const game = element.contentWindow!
    game.addEventListener('pointerdown', () => { setFollowPeer(undefined); focus('play') })
    game.addEventListener('pointermove', event => live?.setPresence({ pointer: { atom: 'game', x: event.clientX / game.innerWidth, y: event.clientY / game.innerHeight } }))
    game.addEventListener('pointerleave', () => live?.setPresence({ pointer: null }))
  }

  const record = (line: string) => setLogs(lines => [...lines, { at: new Date(), text: line }])
  const putTask = (task: Task) => client.setQueryData<Task[]>(tasksKey(id), list => upsert(list, task))
  const putMessage = (message: Message) => client.setQueryData<Message[]>(messagesKey(id, message.conversationId), list => list && upsert(list, message))
  const putConversation = (item: Conversation) => client.setQueryData<Conversation[]>(conversationsKey(id), list =>
    [item, ...(list ?? []).filter(entry => entry.id !== item.id)].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt)))

  // Live updates come over the project WebSocket. While it is down the page polls, keeps
  // reconnecting, and reloads everything once it is back, so nothing missed stays stale.
  useEffect(() => {
    let socket: WebSocket
    let retry = 0
    let poll = 0
    let reconnecting = false
    let done = false
    const checkRemote = () => {
      if (window.openGameBoxRemote) client.refetchQueries({ queryKey: setupKey, exact: true }, { cancelRefetch: false })
    }
    const refresh = () => {
      client.invalidateQueries({ queryKey: ['projects', id] })
    }
    const connect = () => {
      socket = new WebSocket(eventsUrl(id))
      events.current = socket
      socket.onopen = () => {
        setConnection('open')
        clearInterval(poll)
        poll = 0
        if (reconnecting) {
          reconnecting = false
          checkRemote()
          refresh()
          client.invalidateQueries({ queryKey: [...harnessesKey, id] })
        }
      }
      socket.onclose = () => {
        if (done) return
        setConnection('closed')
        if (!reconnecting) checkRemote()
        reconnecting = true
        if (!poll) poll = setInterval(refresh, pollPeriod)
        retry = setTimeout(connect, reconnectDelay)
      }
      socket.onmessage = receive
    }
    const receive = (event: MessageEvent) => {
      const update = JSON.parse(event.data) as ProjectEvent
      switch (update.type) {
        case 'message.created':
        case 'message.updated':
          putMessage(update.data)
          break
        // A chunk applies only on top of the one before it; a gap reloads the conversation, which carries the text so far.
        case 'message.appended': {
          const { id: messageId, conversationId, seq, text, part, parts } = update.data
          const key = messagesKey(id, conversationId)
          const list = client.getQueryData<Message[]>(key)
          if (!list) break
          const message = list.find(item => item.id === messageId)
          if (message && seq <= message.streamed) break
          if (!message || seq !== message.streamed + 1) {
            client.invalidateQueries({ queryKey: key }, { cancelRefetch: false })
            break
          }
          const nextParts = [...message.parts ?? []]
          if (parts > nextParts.length) nextParts.push('')
          if (parts) nextParts[nextParts.length - 1] += part
          putMessage({ ...message, text: message.text + text, parts: nextParts, streamed: seq })
          break
        }
        case 'task.created':
        case 'task.updated': {
          const before = client.getQueryData<Task[]>(tasksKey(id))?.find(item => item.id === update.data.id)
          const ended = (before?.state === 'running' || before?.state === 'queued') && (update.data.state === 'succeeded' || update.data.state === 'failed')
          if (ended && notifiedKinds.has(update.data.kind) && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
            new Notification(`${game.name}：${say('Agent', 'AI')} ${update.data.state === 'succeeded' ? '完成了这一轮' : '这一轮没有完成'}`, { body: update.data.errorMessage || '回到创作室看看结果' })
          }
          if (update.data.question && !before?.question && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
            new Notification(`${game.name}：${say('Agent', 'AI')} 有问题想问你`, { body: update.data.question.questions[0].question })
          }
          putTask(update.data)
          break
        }
        case 'task.stream': {
          const change = update.data.update
          const announced = client.getQueryData<Task[]>(tasksKey(id))?.find(item => item.id === update.data.taskId)?.toolCalls.find(call => call.toolCallId === change.toolCallId)?.title
          const line = streamLine(update.data.taskId, change, announced)
          if (line) record(line)
          if (change.sessionUpdate === 'tool_call' || change.sessionUpdate === 'tool_call_update') {
            client.setQueryData<Task[]>(tasksKey(id), list => list?.map(item => item.id !== update.data.taskId ? item : {
              ...item,
              toolCalls: item.toolCalls.some(call => call.toolCallId === change.toolCallId)
                ? item.toolCalls.map(call => call.toolCallId === change.toolCallId ? { ...call, title: change.title ?? call.title, status: change.status ?? call.status } : call)
                : [...item.toolCalls, { toolCallId: change.toolCallId!, title: change.title ?? '', kind: change.kind, status: change.status ?? 'pending' }],
            }))
          }
          break
        }
        case 'conversation.created':
        case 'conversation.updated':
          putConversation(update.data)
          break
        case 'conversation.deleted':
          client.setQueryData<Conversation[]>(conversationsKey(id), list => list?.filter(entry => entry.id !== update.data.id))
          break
        case 'terminal.created':
          setOutputs(all => update.data.id in all ? all : { ...all, [update.data.id]: '' })
          client.setQueryData<Terminal[]>(terminalsKey(id), list => upsert(list, update.data))
          break
        case 'terminal.updated':
          client.setQueryData<Terminal[]>(terminalsKey(id), list => upsert(list, update.data))
          break
        case 'terminal.rejected':
          setTypingError(update.data.message)
          break
        case 'terminal.output': {
          const { terminalId, data } = update.data
          setOutputs(all => terminalId in all ? { ...all, [terminalId]: all[terminalId] + data } : all)
          break
        }
        case 'project.updated':
          client.setQueryData(['projects', id], update.data)
          break
        case 'versions.changed':
        case 'main.updated':
          client.invalidateQueries({ queryKey: versionsKey(id) })
          break
        case 'harnesses.changed':
          client.invalidateQueries({ queryKey: harnessesKey })
          break
        case 'game.inspect':
          inspectGame(update.data.requestId)
          break
        case 'view.switch':
          if (update.data.authorId === me?.id) {
            setHead(update.data.versionId)
            record(`Agent 切到 ${short(update.data.versionId)}`)
          }
          break
      }
    }
    connect()
    return () => {
      done = true
      clearTimeout(retry)
      clearInterval(poll)
      socket.close()
    }
  }, [id])
  // The log follows new output only while the author is at the bottom; scrolling up to read leaves it in place.
  const following = useRef(true)
  useEffect(() => {
    if (following.current && !watched) talkLog.current?.lastElementChild?.scrollIntoView({ block: 'nearest' })
  }, [messages.data, tasks.data])
  useEffect(() => {
    logList.current?.lastElementChild?.scrollIntoView({ block: 'nearest' })
  }, [logs])
  useEffect(() => {
    localStorage.setItem(layoutKey(simple), JSON.stringify(workspace.layout))
  }, [workspace.layout])
  useEffect(() => {
    if (!messages.data || !tasks.data || watched) return
    const ready = messages.data.filter(item => reviewable(item) && !tasks.data.some(task => task.messageId === item.id && task.kind === 'build'))
    if (!seenPlans.current) {
      seenPlans.current = new Set(ready.map(item => item.id))
      return
    }
    const fresh = ready.find(item => !seenPlans.current!.has(item.id))
    if (!fresh) return
    seenPlans.current.add(fresh.id)
    setReviewing(fresh.id)
    planDialog.current?.showModal()
  }, [messages.data, tasks.data])
  useEffect(() => {
    if (shownTerminal === undefined || shownTerminal in outputs) return
    terminalOutput(id, shownTerminal).then(result => setOutputs(all => ({ [shownTerminal]: result.output, ...all })))
  }, [shownTerminal])

  const graph = versions.data && buildGraph(versions.data.commits, versions.data.currentVersionId)
  const followed = tasks.data?.find(task => task.id === follow)
  useEffect(() => {
    if (followed?.state === 'succeeded' && graph?.byId.has(followed.resultVersionId!)) {
      setHead(followed.resultVersionId)
      setFollow(undefined)
      record(`git checkout ${short(followed.resultVersionId!)}`)
    }
  }, [followed?.state, versions.data])

  const agents = harnesses.data?.flatMap(harness => harness.agents.map(agent => ({ harness, agent }))) ?? []
  const online = agents.filter(({ harness }) => harness.online)
  const active = online.find(({ harness, agent }) => harness.id === choice?.harnessId && agent.id === choice.agentId) ?? online[0]
  const activeKey = active && `${active.harness.id}/${active.agent.id}`
  const authorOptions = active?.agent.options.filter(option => option.category && option.category in optionLabel) ?? []
  const model = authorOptions.find(option => option.category === 'model')
  const effort = authorOptions.find(option => option.category === 'thought_level')
  const speed = authorOptions.find(option => option.category === 'speed')
  const picks = Object.fromEntries(authorOptions.map(option => {
    const saved = optionChoice[activeKey!]?.[option.id]
    return [option.id, option.values.some(item => item.value === saved) ? saved : option.current]
  }))
  // The admin's setting is the most permissive mode an author may pick for this Agent.
  const allowedModes = active ? permissionModes.slice(0, permissionModes.indexOf(active.agent.permission) + 1) : []
  const savedMode = permissionChoice[activeKey!]
  const permissionMode = savedMode && allowedModes.includes(savedMode) ? savedMode : allowedModes.includes(defaultPermission) ? defaultPermission : active?.agent.permission
  const agent: AgentChoice | undefined = active && { harnessId: active.harness.id, agentId: active.agent.id, options: picks, permissionMode, plain: simple }
  const canSend = !disconnected && !!agent && (!model || !!picks[model.id])
  const blocker = canSend || disconnected || harnesses.isPending ? undefined
    : agent ? say('先选择模型再发送。', `还差一步：点下面的「请选择模型」，选一个就${starting ? '开始制作' : '能发送'}。之后随时可以换。`)
      : harnesses.data?.some(item => item.probing) ? say('正在探测 Agent，完成后就能发送。', '正在检查 AI 能不能用，一般十几秒就好。')
        : say('没有可用的 Agent，请先在「管理后台」里添加。', '还没有能用的 AI，请先到「管理后台」的「AI 助手」里添加一个。')

  // After the first message the author is asked once whether to be notified when an Agent finishes.
  const [askNotify, setAskNotify] = useState(false)
  const answerNotify = (enable: boolean) => {
    localStorage.setItem(notifyKey, '1')
    setAskNotify(false)
    if (enable) Notification.requestPermission()
  }
  const send = useMutation({
    mutationFn: (input: { text: string; attachments: Attachment[]; base: string; picked: Picked[]; mode?: ChatMode; queuedId?: number }): Promise<{ task: Task; message?: Message; reply?: Message }> => input.picked.length
      ? postTask(id, {
        kind: 'target', conversationId: conversation!, text: input.text, attachments: input.attachments, ...agent!,
        baseVersionId: input.queuedId === undefined ? undefined : input.base,
        targets: input.picked.map(item => ({ target: item.target, comment: item.comment.trim(), screenshot: item.screenshot })),
      })
        .then(task => ({ task }))
      : postMessage(id, { conversationId: conversation!, text: input.text, mode: input.mode ?? mode, attachments: input.attachments, baseVersionId: input.base, ...agent! }),
    // The author's words show at once; the stored message replaces them when the core answers.
    onMutate: input => {
      const shown: Message = { id: pendingMessageId, conversationId: conversation!, event: null, author: { kind: 'coauthor', name: me!.name, authorId: me!.id }, replyToId: null,
        text: input.text, parts: null, mode: input.mode ?? mode, attachments: [], targets: [], plan: null, createdAt: new Date().toISOString(), streamed: 0 }
      putMessage(shown)
      return shown
    },
    onSettled: (_result, _error, _input, shown) => {
      if (shown) client.setQueryData<Message[]>(messagesKey(id, shown.conversationId), list => list?.filter(item => item.id !== pendingMessageId))
    },
    onSuccess: (result, input) => {
      setQueued(list => list.filter(item => item.id !== input.queuedId).map(item =>
        item.conversation === result.task.conversationId ? { ...item, after: result.task.id } : item))
      if ('Notification' in window && Notification.permission === 'default' && !localStorage.getItem(notifyKey)) setAskNotify(true)
      if (result.message) {
        putMessage(result.message)
        putMessage(result.reply!)
      } else {
        client.invalidateQueries({ queryKey: messagesKey(id, result.task.conversationId!) })
        setFollow(result.task.id)
      }
      // The socket may already have reported the running or finished task.
      if (!client.getQueryData<Task[]>(tasksKey(id))?.some(task => task.id === result.task.id)) putTask(result.task)
      if (result.task.kind === 'build') setFollow(result.task.id)
      setPicked(list => list === input.picked ? [] : list)
    },
  })
  const task = useMutation({
    mutationFn: (input: TaskInput) => postTask(id, input),
    onSuccess: created => {
      putTask(created)
      setFollow(created.id)
      record(created.kind === 'git' ? `git ${created.operation} ${short(created.subjectId!)} → ${created.branch}` : `#${created.id} 开始制作 → ${created.branch}`)
    },
  })
  const merge = useMutation({
    mutationFn: (versionId: string) => mergeVersion(id, versionId),
    onSuccess: (result, versionId) => {
      client.invalidateQueries({ queryKey: versionsKey(id) })
      record(`git merge --ff-only ${short(versionId)} → main ${short(result.currentVersionId)}`)
    },
  })
  const renameGame = useMutation({
    mutationFn: (name: string) => updateProject(id, { name }),
    onSuccess: project => {
      client.setQueryData(['projects', id], project)
      client.invalidateQueries({ queryKey: projectsKey, exact: true })
    },
  })
  const startConversation = useMutation({
    mutationFn: (carry: boolean) => createConversation(id, carry && messages.data?.some(message => message.event?.kind === 'summary') ? conversation! : null),
    onSuccess: item => {
      putConversation(item)
      setConversation(item.id)
      focus('talk')
      record(`新对话 #${item.id}`)
    },
  })
  const compact = useMutation({
    mutationFn: () => compactConversation(id, conversation!),
    onSuccess: item => { putTask(item); record(`压缩上下文 #${item.id}`) },
  })
  const runCommand = useMutation({
    mutationFn: ({ shell, size }: { shell: string; size: TerminalSize }) => startTerminal(id, { versionId: headId, shell, size, ...agent! }),
    onSuccess: terminal => {
      client.setQueryData<Terminal[]>(terminalsKey(id), list => upsert(list, terminal))
      setOutputs(all => terminal.id in all ? all : { ...all, [terminal.id]: '' })
      setActiveTerminal(terminal.id)
      record(`新建终端 #${terminal.id}（${terminal.shell}）`)
    },
  })
  // Keystrokes ride the project WebSocket, which keeps them in order without a request per key.
  const type = (terminalId: number, data: string) => {
    const socket = events.current
    if (socket?.readyState !== WebSocket.OPEN) {
      setTypingError('与创作室的连接断开了，这次按键没有发出去。')
      return
    }
    setTypingError(undefined)
    socket.send(JSON.stringify({ type: 'terminal.input', data: { terminalId, data } }))
  }
  const resize = useMutation({ mutationFn: ({ terminalId, size }: { terminalId: number; size: TerminalSize }) => resizeTerminal(id, terminalId, size) })
  const kill = useMutation({
    mutationFn: (terminalId: number) => killTerminal(id, terminalId),
    onSuccess: terminal => client.setQueryData<Terminal[]>(terminalsKey(id), list => upsert(list, terminal)),
  })
  const answer = useMutation({
    mutationFn: (input: { requestId: string; optionId: string }) => answerPermission(id, input.requestId, input.optionId),
    onSuccess: putTask,
  })
  const reply = useMutation({
    mutationFn: (input: { requestId: string; answers: string[] }) => answerQuestion(id, input.requestId, input.answers),
    onSuccess: putTask,
  })

  // A queued message starts from the version the previous turn produced, so it is posted only once that turn ends.
  const running = tasks.data?.filter(item => item.conversationId === conversation && item.kind !== 'title' && (item.state === 'queued' || item.state === 'running')) ?? []
  const busy = running.length > 0
  const waiting = queued.filter(item => item.conversation === conversation)
  const previous = tasks.data?.find(task => task.id === waiting[0]?.after)
  const editingId = waiting.some(item => item.id === editingQueued) ? editingQueued : undefined
  // Leaving a conversation drops the edit of its waiting message, which keeps what it had: the input is
  // rebuilt on return from the stored text alone, without the message's attachments.
  const lastConversation = useRef(localConversation)
  useEffect(() => {
    if (editingQueued !== undefined) {
      localStorage.removeItem(draftKey(id, lastConversation.current!))
      setEditingQueued(undefined)
      setPicked([])
    }
    lastConversation.current = localConversation
  }, [localConversation])
  function enqueue(text: string, attachments: Attachment[], targets: Picked[]) {
    setQueued(list => [...list, { id: Date.now(), conversation: conversation!, text, attachments, picked: targets, mode, after: running.at(-1)?.id }])
  }
  const stop = useMutation({
    mutationFn: (taskId: number) => stopTask(id, taskId),
    onSuccess: putTask,
  })
  function stopTurn() {
    setPaused(true)
    for (const item of tasks.data!.filter(task => task.conversationId === conversation && (task.state === 'queued' || task.state === 'running'))) stop.mutate(item.id)
  }
  function moveQueued(from: number, to: number) {
    setQueued(list => {
      const next = [...list]
      const start = next.findIndex(item => item.id === from)
      const [item] = next.splice(start, 1)
      const target = next.findIndex(entry => entry.id === to)
      next.splice(start <= target ? target + 1 : target, 0, item)
      return next
    })
  }
  // editQueued puts a waiting message into the input; sending it there saves it back in its place.
  function editQueued(item: Queued) {
    setEditingQueued(item.id)
    setPicked(item.picked)
    chooseMode(item.mode)
    setDraft({ id: Date.now(), text: item.text, attachments: item.attachments })
  }
  function saveQueued(text: string, attachments: Attachment[]) {
    setQueued(list => list.map(entry => entry.id === editingId ? { ...entry, text, attachments, picked, mode } : entry))
    setEditingQueued(undefined)
    setPicked([])
  }
  function cancelEdit() {
    setEditingQueued(undefined)
    setPicked([])
    setDraft({ id: Date.now(), text: '', attachments: [] })
  }
  function removeQueued(itemId: number) {
    if (itemId === editingId) cancelEdit()
    setQueued(list => list.filter(entry => entry.id !== itemId))
  }
  function sendQueued() {
    const item = waiting[0]
    const base = previous ? previous.resultVersionId ?? previous.baseVersionId : headRef.current
    send.mutate({ text: item.text, attachments: item.attachments, base, picked: item.picked, mode: item.mode, queuedId: item.id })
  }
  // A task ends before its version reaches the graph. Use its result directly, once per turn.
  const sentAfter = useRef(new Set<number>())
  useEffect(() => {
    if (watched || !canSend || busy || paused || send.isPending || editingId !== undefined || previous?.state !== 'succeeded' || sentAfter.current.has(previous.id)) return
    sentAfter.current.add(previous.id)
    sendQueued()
  }, [followPeer, canSend, busy, paused, send.isPending, editingId, previous?.id, previous?.state])
  // branch starts a conversation that copies this one up to a message and goes another way from there.
  const [copiedMessage, setCopiedMessage] = useState<number>()
  const branch = useMutation({ mutationFn: (message: number) => branchConversation(id, message), onSuccess: conv => { putConversation(conv); setConversation(conv.id) } })
  if (versions.isPending || conversations.isPending || messages.isPending || tasks.isPending || terminals.isPending) return <p className="page-note" role="status">正在读取项目…</p>
  if (versions.isLoadingError || conversations.isLoadingError || messages.isLoadingError || tasks.isLoadingError || terminals.isLoadingError) {
    return <p className="page-note error" role="alert">{(versions.error ?? conversations.error ?? messages.error ?? tasks.error ?? terminals.error)!.message}</p>
  }

  const { byId, tips, behind, history } = graph!
  // Without the branch graph the history reads as a plain list, latest first.
  const rows = simple ? [...graph!.rows].sort((a, b) => b.commit.createdAt.localeCompare(a.commit.createdAt)) : graph!.rows
  const main = versions.data.currentVersionId
  const headId = shownVersion!
  // A plan runs on from where this conversation's work got to: the tip of the branch its latest change was made on.
  const progressTip = tasks.data.filter(item => item.conversationId === conversation && item.branch && (item.kind === 'build' || item.kind === 'target')).reverse()
    .map(item => versions.data.commits.find(commit => commit.branch === item.branch && tips.has(commit.id))?.id).find(Boolean)
  const lastRebuild = tasks.data.filter(item => item.kind === 'rebuild' && item.subjectId === headId).at(-1)
  const rebuilding = lastRebuild?.state === 'queued' || lastRebuild?.state === 'running'
  headRef.current = headId
  const current = byId.get(headId)!
  const headLine = history(headId)
  const mainLine = history(main)
  const branchChanges = [...[...headLine].filter(commitId => !mainLine.has(commitId)).flatMap(commitId => byId.get(commitId)!.changedFiles)
    .reduce((all, change) => all.set(change.path, { path: change.path, added: (all.get(change.path)?.added ?? 0) + change.added, removed: (all.get(change.path)?.removed ?? 0) + change.removed }), new Map<string, FileChange>()).values()]
  const mergeable = current.branch !== null && tips.has(current.id) && !behind(current)
  const building = !watched && followed && (followed.state === 'queued' || followed.state === 'running') && making(followed) ? followed : undefined
  const failedFollow = !watched && followed?.state === 'failed' && making(followed) ? followed : undefined
  const taskFor = (message: Message) => tasks.data.find(item => item.messageId === message.id && (item.kind === 'build' || item.kind === 'target'))
  // todo is the plan being made in this conversation; its steps sit above the composer.
  const todo = [...messages.data].reverse().find(item => !!item.plan?.entries.length && (taskFor(item)?.state === 'running' || taskFor(item)?.state === 'queued'))
  const replyTaskFor = (message: Message) => tasks.data.find(item => item.messageId === message.id && (item.kind === 'plan' || item.kind === 'discuss'))
  const looseRequests = tasks.data.filter(item => item.permission && item.messageId === null)
  const activeGit = tasks.data.filter(item => item.kind === 'git' && (item.state === 'queued' || item.state === 'running' || item.id === failedFollow?.id))

  const refs = (commit: Commit) => <>
    {commit.id === main && <span className="ref">{say('main', '正式版')}</span>}
    {commit.branch && tips.has(commit.id) && <span className="ref draft">{say(commit.branch, '草稿')}</span>}
  </>
  const savedAt = [game.updatedAt, ...messages.data.map(item => item.createdAt), ...tasks.data.map(item => item.updatedAt),
    ...versions.data.commits.map(item => item.createdAt)].reduce((latest, at) => at > latest ? at : latest)

  function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = title.trim()
    if (name && name !== game.name) renameGame.mutate(name)
    setEditing(false)
  }
  function checkout(versionId: string) {
    setHead(versionId)
    setFollow(undefined)
    setPicking(false)
    record(`git checkout ${short(versionId)}`)
  }
  function chooseAgent(value: string) {
    const [harnessId, agentId] = value.split('/')
    setChoice({ harnessId, agentId })
    localStorage.setItem(agentKey, JSON.stringify({ harnessId, agentId }))
  }
  function choosePermission(value: string) {
    const next = { ...permissionChoice, [activeKey!]: value as PermissionMode }
    setPermissionChoice(next)
    localStorage.setItem(permissionKey, JSON.stringify(next))
  }
  function chooseOption(id: string, value: string) {
    const next = { ...optionChoice, [activeKey!]: { ...optionChoice[activeKey!], [id]: value } }
    setOptionChoice(next)
    localStorage.setItem(agentOptionsKey, JSON.stringify(next))
  }
  function chooseDevice(next: DeviceId) {
    setDevice(next)
    localStorage.setItem(deviceKey, next)
  }
  function chooseMode(next: ChatMode) {
    setMode(next)
    localStorage.setItem(modeKey, next)
  }
  function addPicked(next: PickResult) {
    const item = { ...next, id: Date.now(), comment: '' }
    setPicked(list => [...list, item])
    setOpening(item.id)
    focus('talk')
    record(`指定目标 ${targetLabel(next.target)}${next.screenshot ? '，已截图' : ''}`)
  }
  function pick(next: PickResult) {
    setPicking(false)
    addPicked(next)
  }
  function pickFile(versionId: string, path: string) {
    addPicked({ target: { kind: 'file', versionId, path } })
  }
  // A file opens in its own pane, next to the conversation, so the author reads and edits it while talking.
  // turnAgent names who answered: the Agent, and the model its turn ran on when the Agent offers a choice of models.
  function turnAgent(message?: Message) {
    if (!message) return say('Agent', 'AI')
    const turn = tasks.data!.find(item => item.messageId === message.id)
    const agent = harnesses.data?.find(item => item.id === message.author.harnessId)?.agents.find(item => item.id === message.author.agentId)
    const model = agent?.options.find(option => option.category === 'model')
    const chosen = model && turn?.options?.[model.id]
    const name = chosen && model.values.find(value => value.value === chosen)?.name
    return name ? `${message.author.name}（${name}）` : message.author.name
  }
  function openFileAt(versionId: string, path: string) {
    showFile({ versionId, path })
    focus('file')
  }
  function gitTask(operation: GitOperation, subject: Commit) {
    task.mutate({ kind: 'git', conversationId: conversation!, operation, subjectId: subject.id, baseVersionId: headId, ...agent! })
  }
  function handToAgent(text: string) {
    focus('talk')
    setDraft({ id: Date.now(), text, append: true })
  }
  // commitActions lists what the right-click menu offers for a version, under the same conditions as its buttons.
  function commitActions(commit: Commit): CommitAction[] {
    const tip = !!commit.branch && tips.has(commit.id)
    const usable = commit.parents.length > 0 && commit.playable && !!agent && !task.isPending
    const actions: CommitAction[] = []
    if (!commit.playable && agent) actions.push({ label: say('重新构建', '重新生成'), detail: say('补上试玩产物', '生成后就能试玩'), icon: <RotateCw size={15} />, run: () => task.mutate({ kind: 'rebuild', conversationId: conversation!, subjectId: commit.id, ...agent! }) })
    if (commit.playable) actions.push({ label: '试玩这个版本', icon: <Gamepad2 size={15} />, run: () => { checkout(commit.id); focus('play') } })
    if (commit.id !== main) actions.push({ label: say('查看相对 main 的改动', '查看和正式版的区别'), icon: <FileDiff size={15} />, run: () => { checkout(commit.id); changesDialog.current!.showModal() } })
    if (tip && !behind(commit) && !building) actions.push({ label: say('合并到 main', '设为正式版'), detail: say('满意了就合并', '满意了就用这一版'), icon: simple ? <Check size={15} /> : <GitMerge size={15} />, run: () => merge.mutate(commit.id) })
    if (tip && behind(commit) && usable) actions.push({ label: say('rebase 到 main', plainOperation.rebase), detail: say('先接上 main 的新改动', '之后才能设为正式版'), icon: <GitPullRequestArrow size={15} />, run: () => gitTask('rebase', commit) })
    if (tip && behind(commit)) actions.push({
      label: say('让 Agent 解决与 main 的冲突', '让 AI 处理和正式版的冲突'), icon: <Bot size={15} />,
      run: () => handToAgent(`把分支 ${commit.branch}（最新提交 ${short(commit.id)}）接到最新的 main 上。遇到冲突时按两边各自的意图合并，保留双方的改动，改完运行一次构建确认能通过。`),
    })
    if (usable && current.playable && !headLine.has(commit.id)) actions.push({ label: say('cherry-pick 到 HEAD', '把这次修改用到当前版本'), detail: say(short(headId), ''), icon: <Cherry size={15} />, run: () => gitTask('cherry-pick', commit) })
    if (usable && current.playable && headLine.has(commit.id)) actions.push({ label: say('在 HEAD 上 revert', '撤销这次修改'), detail: say(short(headId), '之后的修改会保留'), icon: <Undo2 size={15} />, run: () => gitTask('revert', commit) })
    if (commit.playable) actions.push({ label: '下载这一版的成品', detail: say('zip，解压即玩', '压缩包'), icon: <Download size={15} />, run: () => { location.href = buildUrl(id, commit.id) } })
    actions.push({ label: '导出这一版的工程', detail: say('zip，可在别的创作室导入', '可在别的创作室导入'), icon: <FolderOutput size={15} />, run: () => { location.href = exportUrl(id, commit.id) } })
    if (!simple) actions.push({ label: '复制提交号', icon: <Copy size={15} />, run: () => navigator.clipboard.writeText(commit.id) })
    return actions
  }
  function focus(atom: AtomId) {
    setWorkspace(state => activate(state, atom))
  }


  const atoms: Record<AtomId, AtomView> = {
    file: {
      title: openFile ? openFile.path.split('/').at(-1)! : '文件',
      tip: openFile ? openFile.path : '文件',
      icon: <FileCode size={16} />,
      extra: fileTabs.length > 0 && <div className="file-tabs" role="tablist" aria-label="打开的文件">
        {fileTabs.map(item => <div key={item.path} role="tab" data-anchor={`file-tab:${item.versionId}:${item.path}`} aria-selected={isShown(item)} className="file-tab"
          data-dirty={item.dirty || undefined}
          data-tip={`${item.path}${item.dirty ? '（未保存）' : ''}${viewer || watched ? '' : '，双击改名，右键更多操作'}`}
          onContextMenu={viewer || watched ? undefined : event => { event.preventDefault(); setTabMenu({ x: event.clientX, y: event.clientY, path: item.path }) }}>
          {renamingTab?.path === item.path
            ? <form className="file-tab-rename" onSubmit={event => { event.preventDefault(); if (!tabChange.isPending) renameTab() }}>
              <input autoFocus value={renamingTab.name} aria-label="新文件名" readOnly={tabChange.isPending} onBlur={event => { if (document.hasFocus()) event.currentTarget.form!.requestSubmit() }}
                onKeyDown={event => { if (event.key === 'Escape') setRenamingTab(undefined) }} onChange={event => setRenamingTab({ ...renamingTab, name: event.target.value })} />
            </form>
            : <button type="button" className="file-tab-name" aria-description={item.dirty ? '未保存' : undefined} onClick={() => showFile(item)}
              onDoubleClick={viewer ? undefined : () => { tabChange.reset(); setRenamingTab({ path: item.path, name: item.path.split('/').at(-1)! }) }}>{item.path.split('/').at(-1)}</button>}
          {!watched && <button type="button" className="icon-action small" aria-label={`关闭 ${item.path}`} data-tip="关闭文件" onClick={() => closeFile(item.path)}><md-ripple aria-hidden="true" /><X size={12} /></button>}
        </div>)}
      </div>,
      body: <>
        {mountedFiles.map(file => <FileView key={file.versionId + file.path} projectId={id} versionId={file.versionId} path={file.path}
          active={isShown(file)} onClose={watched ? undefined : () => closeFile(file.path)} onTarget={path => pickFile(file.versionId, path)}
          onDirty={dirty => {
            if (dirty !== !!file.dirty) setOpenFiles(list => list.map(item => item === file ? { ...item, dirty } : item))
          }}
          onSaved={versionId => {
            setOpenFiles(list => list.map(item => item.path === file.path && item.versionId === file.versionId ? { path: item.path, versionId } : item))
            if (activeFile === file.path && openFiles.includes(file)) setHead(versionId)
            record(`编辑 ${file.path} → ${short(versionId)}`)
          }} />)}
        {!openFile && <p className="empty pane-empty">在左边的文件树里点一个文件，它会在这里打开。</p>}
      </>,
      tools: <>
        {tabChange.isError && <span className="error file-tab-error">{tabChange.error.message}</span>}
        {tabMenu && <TreeMenu at={tabMenu} title={tabMenu.path} actions={tabActions(tabMenu.path)} onClose={() => setTabMenu(undefined)} />}
      </>,
    },
    talk: {
      title: say('方案', '对话'),
      icon: <ListTodo size={16} />,
      extra: <><b className="pane-title">{conversations.data.find(item => item.id === conversation)?.title || '新对话'}</b>
</>,
      tip: `${say('方案', '对话')}（${messages.data.length} 条消息）`,
      body: <>
        <div className="talk-wrap"><Rail list={talkLog} version={messages.data.length} />
        <SelectionMenu onQuote={text => setDraft({ id: Date.now(), text, append: true })}
          onQueue={text => enqueue(text, [], [])} />
        <ol className="talk-log" ref={talkLog} data-area={`talk:${conversation}`} data-selectable
          onWheel={event => { if (event.deltaY < 0) following.current = false }}
          onScroll={event => {
            const list = event.currentTarget
            if (!watched) following.current = list.scrollHeight - list.scrollTop - list.clientHeight < followSlack
          }}>
          {(game.description || (!messages.data.length && !starting)) && <li className="entry idea" data-anchor={`idea:${conversation}`}>
            <Time at={game.createdAt} />
            <span className="who">构想</span>
            <div className="entry-body">{game.description ? <p>{game.description}</p> : <p className="empty">还没有玩法构想，在下方说说想做什么。</p>}</div>
          </li>}
          {timeline(messages.data).map(entry => {
            const covered = entry.id <= Math.max(0, ...messages.data.map(item => item.event?.kind === 'summary' ? item.event.coversUntil! : 0))
            if (entry.author.kind === 'system' && (entry.event!.kind === 'branch' || entry.event!.kind === 'commit' || entry.event!.kind === 'continue')) return null
            if (entry.author.kind === 'system') return <SystemRow key={entry.id} message={entry.id} open={!!expanded[`summary:${entry.id}`]} at={entry.createdAt} event={entry.event!} count={messages.data.filter(item => item.id <= (entry.event!.coversUntil ?? 0)).length} />
            const built = taskFor(entry)
            const replyTask = replyTaskFor(entry)
            const question = (built ?? replyTask)?.question
            const calls = tasks.data.filter(item => item.messageId === entry.id).flatMap(item =>
              item.toolCalls.map(call => ({ ...call, anchor: `call:${item.id}:${call.toolCallId}` })))
            // A reply still being written has no actions yet; copying takes the text as its bubbles show it.
            const writing = tasks.data.some(item => item.messageId === entry.id && (item.state === 'queued' || item.state === 'running'))
            const copyText = entry.author.kind === 'agent' ? bubbles(entry).join('\n\n') : entry.text
            // A summarized message still being worked on, or waiting for the author, is not dimmed with the rest.
            const ongoing = built?.state === 'running' || built?.state === 'queued' || (reviewable(entry) && !built)
            return <li key={entry.id} data-anchor={`message:${entry.id}`} className={'entry ' + (entry.author.kind === 'agent' ? 'agent' : 'you') + (covered && !ongoing ? ' covered' : '')}>
              <div className="entry-meta">
                <span className="who" title={entry.author.name}>{entry.author.kind === 'coauthor' && entry.author.authorId === me?.id ? '你' : entry.author.name}</span>
                {(entry.mode === 'discuss' || entry.mode === 'execute') && <span className="mode-tag">{entry.mode === 'discuss' ? '讨论' : '执行'}</span>}
                <Time at={entry.createdAt} />
              </div>
              <div className="entry-body">
              {entry.author.kind === 'coauthor' ? <>
                {entry.text && <AuthorText message={entry.id} text={entry.text} at={entry.createdAt} />}
                {entry.targets.length + entry.attachments.length > 0 && <div className="attachments sent">
                  {entry.targets.map((note, index) => <TargetView key={index} anchor={`target:${entry.id}:${index}`} note={note} index={index} />)}
                  {entry.attachments.map((item, index) => <AttachmentChip key={index} anchor={`attachment:${entry.id}:${index}`} item={item} projectId={id} />)}
                </div>}
              </> : <>
                {(entry.plan?.entries.length || calls.length > 0 || built || replyTask?.state === 'stopped') && <RunCard
                  message={entry.id} expanded={expanded} onShowAll={() => expand(`all:${entry.id}`, true)}
                  summary={entry.plan?.summary} onReview={entry.plan ? () => { setReviewing(entry.id); planDialog.current!.showModal() } : undefined} plan={entry.plan?.entries ?? []} calls={calls} task={built ?? (entry.plan?.state === 'ready' ? undefined : replyTask)}
                  result={built?.resultVersionId ? byId.get(built.resultVersionId) : undefined} waiting={reviewable(entry) && !built}
                  onCheckout={checkout} onOpenFile={openFileAt}
                  continued={messages.data.some(item => item.event?.kind === 'continue' && item.event.resumes === built?.id)}
                  onContinue={overflowed(built) && !busy && canSend ? () => {
                    if (progressTip) checkout(progressTip)
                    send.mutate({ text: continuePrompt, attachments: [], base: progressTip ?? headId, picked: [], mode: 'agent' })
                  } : undefined} />}
                {!entry.plan && !entry.text && !calls.length && (replyTask?.state === 'queued' || replyTask?.state === 'running') && <p className="entry-note"><Thinking step={simple ? simpleStep([]) : undefined} /></p>}
                {entry.plan?.state === 'planning' && !entry.plan.entries.length && calls.length === 0 && !built && <p className="entry-note"><Thinking step="整理方案" /></p>}
                {(entry.text || entry.parts?.some(part => part.trim())) && (entry.plan?.state === 'planning' ? <PlanStream text={entry.text} /> : bubbles(entry).map((part, index) => <Markdown key={index} className="bubble" anchor={`reply:${entry.id}:${index}`} text={part} />))}
                {!entry.plan && replyTask?.state === 'failed' && <p className="error">回复失败：{replyTask.errorMessage}</p>}
                {entry.plan?.state === 'failed' && replyTask?.state !== 'stopped' && <p className="error">出方案失败：{replyTask?.errorMessage}</p>}
                {reviewable(entry) && !built && <div className="plan-actions">
                  <button type="button" className="tool-button" onClick={() => { setReviewing(entry.id); planDialog.current!.showModal() }}>
                    <md-ripple aria-hidden="true" />审阅方案
                  </button>
                  <span className="entry-note">确认后开始制作，也可以修改方案</span>
                </div>}
                {built?.state === 'failed' && !overflowed(built) && <p className="error">{built.errorMessage}</p>}
                {built?.permission && <PermissionCard task={built} pending={answer.isPending}
                  onAnswer={optionId => answer.mutate({ requestId: built.permission!.requestId, optionId })} />}
                {question && <QuestionCard key={question.requestId} questions={question.questions} pending={reply.isPending || viewer}
                  onAnswer={answers => reply.mutate({ requestId: question.requestId, answers })} />}
                {question && reply.isError && <p className="error">{reply.error.message}</p>}
              </>}
              </div>
              {entry.id !== pendingMessageId && !writing && <div className="entry-actions" data-anchor={`actions:${entry.id}`}>
                {copyText && <button type="button" className="icon-action small" aria-label="复制" data-tip={copiedMessage === entry.id ? '已复制' : '复制这条消息'}
                  onClick={() => navigator.clipboard.writeText(copyText).then(() => { setCopiedMessage(entry.id); setTimeout(() => setCopiedMessage(undefined), 1500) })}>
                  <md-ripple aria-hidden="true" />{copiedMessage === entry.id ? <Check size={13} /> : <Copy size={13} />}
                </button>}
                {!viewer && <>
                  <button type="button" className="icon-action small" aria-label={say('从这里分支', '从这里另开对话')} data-tip={say('从这里分支：新对话带着到这条为止的消息，原对话不变', '从这里另开对话，带上到这条为止的消息，原对话不变')}
                    disabled={branch.isPending} onClick={() => branch.mutate(entry.id)}><md-ripple aria-hidden="true" />{simple ? <MessageSquarePlus size={13} /> : <GitBranch size={13} />}</button>
                  <ConversationShareButton projectId={id} conversation={conversation!} base={shareBase} />
                </>}
              </div>}
            </li>
          })}
          {looseRequests.map(item => <li key={`permission-${item.id}`} data-anchor={`permission:${item.id}`} className="entry agent">
            <Time at={item.updatedAt} />
            <span className="who">{operationLabel(item.operation!)}</span>
            <div className="entry-body"><PermissionCard task={item} pending={answer.isPending}
              onAnswer={optionId => answer.mutate({ requestId: item.permission!.requestId, optionId })} /></div>
          </li>)}
        </ol></div>
        {viewer && <p className="viewer-note">你现在是只读，可以看对话、版本、文件和试玩，不能修改。{shareToken() ? '登录后用协作链接打开，就能一起改。' : '想一起改，请项目管理员把你设为编辑。'}</p>}
        <SkillDialog dialog={skillDialog} projectId={id} />
        {todo && <section className="todo-panel" aria-label={say('Todo', '任务清单')}>
          <p className="todo-head"><ListTodo size={14} /><b>{say('Todo', '任务清单')}</b><span className="faint">{todo.plan!.entries.filter(item => item.status === 'completed').length}/{todo.plan!.entries.length}</span></p>
          <ol className="steps">{todo.plan!.entries.map((item, index) => <li key={item.content} data-status={item.status}>
            <span className="step-node">{index + 1}</span><span>{item.content}</span>
          </li>)}</ol>
        </section>}
        {askNotify && <p className="notify-ask" role="status">
          <span>{say('Agent', 'AI ')}做完时用系统通知提醒你？切到别的窗口时也能知道。</span>
          <button type="button" className="tool-button" onClick={() => answerNotify(true)}><md-ripple aria-hidden="true" />开启</button>
          <button type="button" className="file-link faint" onClick={() => answerNotify(false)}>不用了</button>
        </p>}
        <Composer key={localConversation} conversation={localConversation!} customSkills={customSkills.data ?? []} onManageSkills={() => skillDialog.current!.showModal()}
          usage={conversations.data.find(item => item.id === conversation)?.usage} inject={inject} onInjected={() => setInject([])} commands={[
          { name: 'clear', description: say('清空上下文，开一个全新的对话', '开一个全新的对话'), run: () => startConversation.mutate(false) },
          { name: 'new', description: '新对话，带上当前对话的摘要继续', run: () => startConversation.mutate(true) },
          { name: 'compact', description: say('压缩上下文，把较早的消息整理成摘要', '把较早的消息整理成摘要'), run: () => compact.mutate() },
          { name: 'agent', description: say('切到 Agent 模式', '切到直接制作'), run: () => chooseMode('agent') },
          { name: 'plan', description: say('切到计划模式', '切到先出方案'), run: () => chooseMode('plan') },
          { name: 'pick', description: '指哪改哪：在试玩画面里选元素、3D 对象或圈区域', run: () => { focus('play'); setPicking(true) } },
          { name: 'changes', description: say('查看当前分支相对 main 的改动', '查看当前版本和正式版的区别'), run: () => changesDialog.current!.showModal() },
          { name: 'play', description: '回到试玩画面并重新载入', run: () => { focus('play'); setRun(run + 1) } },
          { name: 'history', description: say('查看版本记录', '查看历史记录'), run: () => focus('history') },
          ...simple ? [] : [{ name: 'terminal', description: '打开终端', run: () => focus('terminal') }],
          ...mergeable && !building ? [{ name: 'merge', description: say(`把 ${short(headId)} 合并到 main`, '把当前版本设为正式版'), run: () => merge.mutate(headId) }] : [],
          { name: 'publish', description: '让 AI 判断这个游戏适合发布到哪种托管', run: () => setDraft({ id: Date.now(), text: publishPrompt }) },
          { name: 'share', description: '发布给别人玩，可以选择带不带金手指', run: () => publishDialog.current!.showModal() },
        ]}
          header={<>{waiting.length > 0 && <QueueList items={waiting} paused={paused} busy={busy} pending={send.isPending} onPause={() => setPaused(!paused)} onSendNext={canSend ? sendQueued : undefined}
            editing={editingId} onEdit={editQueued} onCancelEdit={cancelEdit} onRemove={removeQueued} onMove={moveQueued} />}
          {branchChanges.length > 0 && hiddenChanges !== headId && <div className="change-bar">
          <Pencil size={14} /><span className="change-count">{branchChanges.length} 个文件已修改 {!simple && <span className="diff"><ins>+{branchChanges.reduce((sum, change) => sum + change.added, 0)}</ins> <del>−{branchChanges.reduce((sum, change) => sum + change.removed, 0)}</del></span>}</span>
          <button type="button" className="file-link" onClick={() => changesDialog.current!.showModal()}>查看改动</button>
          <button type="button" className="icon-action small" aria-label="隐藏" data-tip="隐藏" onClick={() => setHiddenChanges(headId)}><md-ripple aria-hidden="true" /><X size={14} /></button>
          </div>}</>}
          projectId={id} versionId={picked[0]?.target.versionId ?? headId} mode={mode} onMode={chooseMode}
          picked={picked} opening={opening} onOpened={() => setOpening(undefined)}
          onComment={(itemId, comment) => setPicked(list => list.map(item => item.id === itemId ? { ...item, comment } : item))}
          onRemovePicked={itemId => setPicked(list => list.filter(item => item.id !== itemId))}
          onStartPick={() => { focus('play'); setPicking(true) }}
          skills={active?.agent.skills ?? []} imports={active?.agent.imports ?? []} ready={canSend} blocker={blocker ?? (running.some(item => item.question) ? say('Agent 在等上面问题的回答，回答后才会继续。', 'AI 在等你回答上面的问题，回答后才会继续。') : undefined)} starting={starting} onStarted={started} pending={send.isPending}
          error={send.isError ? send.error.message : undefined}
          busy={busy} editing={editingId !== undefined} onStop={stopTurn} draft={draft} onDraftApplied={() => setDraft(undefined)}
          onSend={async (message, attachments) => {
            if (editingId !== undefined) return saveQueued(message, attachments)
            following.current = true
            if (!busy) return send.mutateAsync({ text: message, attachments, base: headId, picked })
            enqueue(message, attachments, picked)
            setPicked([])
          }}
          agentPicker={<>
            {active && <Picker label="权限" className="permission-picker" value={permissionMode!} onChange={choosePermission}
              groups={[{ label: '权限', options: permissionModes.map(mode => ({
                value: mode, label: permissionLabel[mode], disabled: !allowedModes.includes(mode),
                detail: allowedModes.includes(mode) ? permissionDetail(mode) : '后台未开放这个权限',
              })) }]}>
              <span data-tip={`权限：${permissionLabel[permissionMode!]}`}><ShieldCheck size={15} /></span>
            </Picker>}
            <AgentMenu harnesses={harnesses.data ?? []} agentKey={activeKey} model={model} effort={effort} speed={speed} picks={picks} pending={harnesses.isPending}
              onAgent={chooseAgent} onOption={chooseOption} />
          </>} />
      </>,
    },
    play: {
      title: '试玩',
      icon: <Gamepad2 size={16} />,
      extra: <Picker label="切换版本" className="version-picker" value={headId} onChange={checkout} groups={[{
        options: rows.map(({ commit }) => ({
          value: commit.id, detail: commit.playable ? commit.message : `还不能玩，${commit.message}`,
          label: <>{simple ? <Time at={commit.createdAt} format={day} /> : <span className="mono hash">{short(commit.id)}</span>}{refs(commit)}</>,
        })),
      }]}>
        {simple ? refs(current) : <>
          <span className="mono hash">{short(headId)}</span>
          {current.branch && tips.has(current.id) && <span className="ref draft">{current.branch}</span>}
        </>}
        <small>{current.message}</small>
      </Picker>,
      tools: <>
        <Picker label="试玩设备" className="device-picker overflowable" value={device} onChange={value => chooseDevice(value as DeviceId)}
          groups={[{ label: '试玩设备', options: (Object.keys(devices) as DeviceId[]).map(key => ({
            value: key, label: <>{devices[key].icon}{devices[key].name}</>, detail: devices[key].width ? `${devices[key].width}×${devices[key].height}` : viewport ? `按游戏推荐的 ${viewport.width}×${viewport.height} 等比缩放` : '游戏没有推荐尺寸，铺满试玩区',
          })) }]}>
          <span data-tip={`试玩设备：${devices[device].name}`}>{devices[device].icon}</span>
        </Picker>
        {(device === 'tablet' || device === 'phone') && <button type="button" className="icon-action overflowable" aria-pressed={landscape} aria-label="横屏"
          data-tip={landscape ? '切回竖屏' : '切到横屏'} onClick={() => setLandscape(!landscape)}><md-ripple aria-hidden="true" /><RotateCcwSquare size={18} /></button>}
        {current.playable && <GamePanel key={headId} projectId={id} versionId={headId} frame={frame} disabled={!!building}
          onHandOff={text => { focus('talk'); setDraft({ id: Date.now(), text, append: true }) }} />}
        <button type="button" className="icon-action" aria-pressed={picking} disabled={!current.playable || !!building}
          aria-label="指哪改哪" data-tip="指哪改哪：点选元素、3D 对象或圈出区域" onClick={() => setPicking(!picking)}><md-ripple aria-hidden="true" /><Crosshair size={18} /></button>
        <button type="button" className="icon-action" disabled={!current.playable || !!building} aria-label="重载" data-tip="重新载入"
          onClick={() => { setRun(run + 1); record(`重新载入 ${short(headId)}`) }}><md-ripple aria-hidden="true" /><RotateCw size={18} /></button>
        <button type="button" className="icon-action overflowable" disabled={!current.playable || !!building} aria-label="全屏" data-tip="全屏试玩"
          onClick={() => stage.current!.requestFullscreen()}><md-ripple aria-hidden="true" /><Maximize size={18} /></button>
        {current.playable && <a className="icon-action overflowable" href={playUrl(id, headId)} target="_blank" rel="noopener" aria-label="新页面打开" data-tip="在新页面打开这一版">
          <md-ripple aria-hidden="true" /><ExternalLink size={18} />
        </a>}
        <button type="button" className="icon-action overflowable" aria-label="发布" data-tip={shareWarning ? '发布给别人玩。' + shareWarning : '发布给别人玩'}
          onClick={() => publishDialog.current!.showModal()}>
          <md-ripple aria-hidden="true" /><Rocket size={18} />
        </button>
        <MoreMenu groups={[
          { label: '试玩设备', items: [
            ...(Object.keys(devices) as DeviceId[]).map(key => ({ label: devices[key].name, icon: devices[key].icon, checked: key === device, run: () => chooseDevice(key) })),
            ...(device === 'tablet' || device === 'phone' ? [{ label: landscape ? '切回竖屏' : '切到横屏', icon: <RotateCcwSquare size={15} />, run: () => setLandscape(!landscape) }] : []),
          ] },
          { items: [
            { label: '全屏试玩', icon: <Maximize size={15} />, disabled: !current.playable || !!building, run: () => stage.current!.requestFullscreen() },
            { label: '在新页面打开这一版', icon: <ExternalLink size={15} />, disabled: !current.playable, run: () => open(playUrl(id, headId), '_blank', 'noopener') },
            { label: '发布给别人玩', icon: <Rocket size={15} />, run: () => publishDialog.current!.showModal() },
          ] },
        ]} />
        <button type="button" className="icon-action primary merge-button" disabled={!mergeable || merge.isPending || !!building} onClick={() => merge.mutate(headId)}
          aria-label={say('合并到 main', '设为正式版')} data-tip={behind(current) ? say('落后 main，暂时不能合并。先在版本列表右键这个提交选 rebase：把 main 上别人的新改动接到这条分支前面，有冲突时交给 Agent 解决，然后再合并', '正式版后来又更新了，暂时不能替换。先在历史记录里右键这一版，选「同步正式版的更新」')
            : current.branch && !tips.has(current.id) ? say('只能合并分支上最新的一版', '这份草稿有更新的一版，请用最新的一版') : say('合并到 main', '设为正式版')}>
          <md-ripple aria-hidden="true" />{simple ? <Check size={18} /> : <GitMerge size={18} />}
        </button>
      </>,
      body: <>
        {merge.isError && <p className="banner error" role="alert">
          {merge.error.message}
          <button type="button" className="tool-button" onClick={() => merge.reset()}><md-ripple aria-hidden="true" />知道了</button>
        </p>}
        <div ref={stage} className="play-stage" data-status={building ? 'building' : 'done'} data-picking={picking || undefined}>
          {building ? simple ? <p>{stateLabel[building.state]}<Dots /></p> : <p className="mono">#{building.id} {stateLabel[building.state]} → {building.branch}<Dots /></p>
            : failedFollow ? simple ? <p>没有做成：{failedFollow.errorMessage}</p> : <p className="mono">#{failedFollow.id} 失败：{failedFollow.errorMessage}</p>
              : current.playable ? <DeviceScreen device={device} landscape={landscape} viewport={viewport}>
                <iframe key={`${headId}-${run}`} ref={frame} onLoad={event => watchGame(event.currentTarget)} className="play-frame" src={playUrl(id, headId)} title={`试玩 ${short(headId)}`} />
                {picking && <PickLayer frame={frame} versionId={headId} onPick={pick} onCancel={() => { setPicking(false); live?.setPresence({ region: null }) }}
                  onRegion={region => live?.setPresence({ region: region ?? null })} />}
                {!picking && picked.map((item, index) => item.target.versionId === headId && targetBox(item.target)
                  && <TargetBox key={item.id} box={targetBox(item.target)!} label={String(index + 1)} />)}
              </DeviceScreen>
                : <div className="play-missing">
                  <p>{rebuilding ? say('正在重新构建这一版…', '正在重新生成这一版…') : say('这一版还没有可试玩的产物，可能是上次构建或上传失败了。', '这一版还不能试玩，可能是上次没有生成成功。')}</p>
                  {rebuilding ? <Dots /> : <button type="button" className="tool-button" disabled={!agent || task.isPending}
                    data-tip={say('照 opengamebox.yaml 的构建命令重新构建，不经过 Agent，也不产生新提交', '再生成一次试玩内容，游戏不会改变')}
                    onClick={() => task.mutate({ kind: 'rebuild', conversationId: conversation!, subjectId: headId, ...agent! })}>
                    <md-ripple aria-hidden="true" /><RotateCw size={15} />{say('重新构建', '重新生成')}
                  </button>}
                  {task.isError && task.variables?.kind === 'rebuild' && <p className="error">{task.error.message}</p>}
                  {lastRebuild?.state === 'failed' && <p className="error">{say('上次重新构建失败', '上次重新生成失败')}：{lastRebuild.errorMessage}</p>}
                </div>}
        </div>
      </>,
    },
    history: {
      title: say('版本', '历史记录'),
      icon: simple ? <History size={16} /> : <GitBranch size={16} />,
      tip: say(`版本（${versions.data.commits.length} 个提交）`, `历史记录（${versions.data.commits.length} 条）`),
      body: <>
        {(activeGit.length > 0 || task.isError) && <ul className="task-strip">
          {activeGit.map(item => <li key={item.id}>
            {simple ? <span>{operationLabel(item.operation!)}</span> : <span className="mono">{operationLabel(item.operation!)} {short(item.subjectId!)}</span>}
            <span className="badge" data-status={item.state}>{stateLabel[item.state]}</span>
            {item.errorMessage && <span className="error">{item.errorMessage}</span>}
          </li>)}
          {task.isError && task.variables?.kind === 'git' && <li><span className="error">{task.error.message}</span></li>}
        </ul>}
        <ol className="git-log" data-area="history" data-plain={simple || undefined}>{rows.map((row, index) => {
          const { commit } = row
          const tip = tips.has(commit.id)
          const usable = commit.parents.length > 0 && commit.playable && !!agent && !task.isPending
          return <li key={commit.id} data-anchor={`commit:${commit.id}`} onContextMenu={event => { event.preventDefault(); setCommitMenu({ x: event.clientX, y: event.clientY, commit }) }}>
            <button type="button" className="log-row" data-selected={commit.id === headId || undefined}
              onClick={() => checkout(commit.id)}>
              <md-ripple aria-hidden="true" />
              {!simple && <Graph row={row} top={index > 0} />}
              <span className="log-refs" data-anchor={`refs:${commit.id}`}>
                {!simple && <span className="mono hash">{short(commit.id)}</span>}
                {commit.id === headId && <span className="ref head">{say('HEAD', '正在看')}</span>}
                {commit.id === main && <span className="ref">{say('main', '正式版')}</span>}
                {commit.branch && tip && <span className="ref draft" data-tip={simple ? undefined : commit.branch}>{say(commit.branch, '草稿')}</span>}
                {commit.branch && tip && behind(commit) && <span className="ref stale">{say('落后 main', '正式版有更新')}</span>}
              </span>
              <span className="log-message" data-anchor={`commit-message:${commit.id}`}>{commit.message}</span>
              <span className="log-meta" data-anchor={`commit-meta:${commit.id}`}>
                {commit.changedFiles.length > 0 && <ChangeSummary changes={commit.changedFiles} />}
                <Time at={commit.createdAt} format={simple ? day : clock} />
              </span>
            </button>
            <div className="log-actions">
              {commit.branch && tip && behind(commit) && usable && <button type="button" className="icon-action small" aria-label={say('rebase', plainOperation.rebase)}
                data-tip={say('rebase 到 main', plainOperation.rebase)} onClick={() => gitTask('rebase', commit)}><md-ripple aria-hidden="true" /><GitPullRequestArrow size={16} /></button>}
              {usable && current.playable && !headLine.has(commit.id) && <button type="button" className="icon-action small" aria-label={say('cherry-pick', '把这次修改用到当前版本')}
                data-tip={say(`cherry-pick 到 HEAD（${short(headId)}）`, '把这次修改用到当前版本')} onClick={() => gitTask('cherry-pick', commit)}><md-ripple aria-hidden="true" /><Cherry size={16} /></button>}
              {usable && current.playable && headLine.has(commit.id) && <button type="button" className="icon-action small" aria-label={say('revert', '撤销这次修改')}
                data-tip={say(`在 HEAD（${short(headId)}）上 revert`, '撤销这次修改，之后的修改会保留')} onClick={() => gitTask('revert', commit)}><md-ripple aria-hidden="true" /><Undo2 size={16} /></button>}
            </div>
          </li>
        })}</ol>
        {commitMenu && <CommitMenu key={commitMenu.commit.id + commitMenu.x} at={commitMenu} title={say(`${short(commitMenu.commit.id)} ${commitMenu.commit.message}`, commitMenu.commit.message)}
          actions={commitActions(commitMenu.commit)} onClose={() => setCommitMenu(undefined)}
          onNote={note => handToAgent(`关于版本 ${short(commitMenu.commit.id)}（${commitMenu.commit.message}）：${note}`)} />}
      </>,
    },
    terminal: {
      title: '终端',
      icon: <SquareTerminal size={16} />,
      tip: `终端（${terminals.data.filter(item => item.state === 'running').length} 个运行中）`,
      dot: terminals.data.some(item => item.state === 'running'),
      body: <TerminalPane terminals={terminals.data} outputs={outputs} active={shownTerminal} following={!!watched}
        onQuote={text => { setDraft({ id: Date.now(), text: '```\n' + text + '\n```', append: true }); focus('talk') }}
        blocked={!agent ? '没有在线的 Agent，无法新建终端。' : !current.playable ? '这一版还没有试玩构建，构建完成后才能在它的工作目录里开终端。' : runCommand.isPending ? '正在新建终端…' : undefined}
        shells={game.server ? serverShells : harnesses.data?.find(item => item.id === agent?.harnessId)?.agents.find(item => item.id === agent?.agentId)?.shells ?? []}
        error={typingError ?? (runCommand.error ?? resize.error ?? kill.error)?.message}
        onSelect={setActiveTerminal} onOpen={(shell, size) => runCommand.mutate({ shell, size })} onInput={type}
        onResize={(terminalId, size) => resize.mutate({ terminalId, size })}
        onClose={terminalId => kill.mutate(terminalId)} />,
    },
    logs: {
      title: '日志',
      icon: <ScrollText size={16} />,
      tip: `日志（${logs.length} 条）`,
      body: <ol className="log-lines" ref={logList} data-selectable>
        {logs.length === 0 && <li className="faint">打开项目后的操作和 Agent 的工具调用会显示在这里。</li>}
        {logs.map((line, index) => <li key={index}><Time at={line.at} />{line.text}</li>)}
      </ol>,
    },
  }


  return <LiveContext.Provider value={live}><ReadOnlyContext.Provider value={viewer}><section className="project-view"
    data-viewer={viewer || undefined} data-following={followPeer} data-other-conversation={conversation !== localConversation || undefined}
    onClickCapture={event => leaveFollow(event.target)}
    onWheelCapture={event => leaveFollow(event.target)}
    onTouchMoveCapture={event => leaveFollow(event.target)}
    onKeyDownCapture={event => {
      if (['Escape', 'PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(event.key)) leaveFollow(event.target)
    }}>
    <PlanReview dialog={planDialog} message={reviewing} plan={messages.data.find(item => item.id === reviewing)?.plan ?? undefined}
      agent={turnAgent(messages.data.find(item => item.id === reviewing))} pending={task.isPending}
      error={task.isError && task.variables?.kind === 'build' ? task.error.message : undefined}
      onRun={document => task.mutate({ kind: 'build', messageId: reviewing!, baseVersionId: progressTip ?? headId, document }, { onSuccess: () => { planDialog.current!.close(); if (progressTip) checkout(progressTip) } })}
      onSave={document => savePlanDocument(id, reviewing!, document).then(putMessage)}
      onFeedback={text => send.mutate({ text, attachments: [], base: headId, picked: [], mode: 'plan' })} />
    <ChangesDialog dialog={changesDialog} projectId={id} base={main} head={headId} open={overlay === 'changes'}
      selected={watched ? watched.changeFile : changeFile} onSelect={setChangeFile} expanded={expanded} onExpand={key => expand(key, true)}
      title={`${branchChanges.length} 个文件已修改`}
      onAttach={paths => setInject(paths.map(path => ({ kind: 'file', versionId: headId, path })))} onTarget={path => pickFile(headId, path)} />
    <ShareDialog dialog={shareDialog} projectId={id} base={shareBase} />
    <GameSettings key={`${game.workDir}|${JSON.stringify(game.server)}`} dialog={settingsDialog} game={game} readOnly={viewer} admin={access.data?.role === 'admin'} />
    <PublishDialog dialog={publishDialog} projectId={id} name={game.name} versionId={headId} playable={current.playable} admin={access.data?.role === 'admin'} base={shareBase} />
    {live && <LiveCursors live={live} frame={frame} following={followPeer} overlay={overlay} preview={preview} />}
    <header className="project-head" data-atom="header">
      {editing ? <form className="title-form" onSubmit={rename}>
        <input className="title-input" value={title} autoFocus aria-label="游戏名" maxLength={80}
          onChange={event => setTitle(event.target.value)} onBlur={event => event.currentTarget.form!.requestSubmit()}
          onKeyDown={event => { if (event.key === 'Escape') { setTitle(game.name); setEditing(false) } }} />
      </form> : <h1><button type="button" className="title-button" data-tip="点击修改游戏名" onClick={() => { setTitle(game.name); setEditing(true) }}>
        <md-ripple aria-hidden="true" />{game.name}
      </button></h1>}
      {!simple && <span className="mono faint">#{game.id}</span>}
      {live && !narrow && <PeerBar live={live} following={followPeer} onFollow={followAuthor} />}
      <span className="live" data-live={disconnected ? 'closed' : connection} role="status">
        {renameGame.isPending ? '正在保存…' : renameGame.isError ? `改名失败：${renameGame.error.message}`
          : disconnected ? <>上次保存于<Time at={savedAt} /></>
          : connection === 'open' ? unsaved ? '有文件未保存' : <>已保存<Time at={savedAt} /></> : connection === 'connecting' ? '正在连接…' : <>连接已断开，正在重连，上次保存于<Time at={savedAt} /></>}
      </span>
      {!simple && <button type="button" className="icon-action share-button" aria-label="游戏设置" data-tip="游戏设置" onClick={() => settingsDialog.current!.showModal()}>
        <md-ripple aria-hidden="true" /><Settings2 size={18} />
      </button>}
      <button type="button" className="icon-action share-button" aria-label="分享" data-tip={viewer ? '成员' : '分享与成员'} onClick={() => shareDialog.current!.showModal()}>
        <md-ripple aria-hidden="true" /><Share2 size={18} />
      </button>
      {!simple && <span className="head-version">main <span key={main} className="mono">{short(main)}</span></span>}
      <button type="button" className="icon-action reset-layout" aria-label="重置布局" data-tip="重置布局"
        onClick={() => setWorkspace({ layout: defaultLayout(simple), atom: 'talk' })}><md-ripple aria-hidden="true" /><LayoutDashboard size={18} /></button>
    </header>
    <Workspace atoms={atoms} state={watched ?? workspace} narrow={narrow} following={!!watched} onChange={changeWorkspace}>
      {(sidebar === 'files' || sidebar === 'conversations') && <Sidebar section={sidebar} expanded={expanded} onClose={() => setWorkspace({ ...workspace, sidebar: undefined, browsing: false })}
        projectId={id} versionId={headId} openFile={openFile?.path} onOpenFile={path => openFileAt(headId, path)}
        onFilesChanged={versionId => { setHead(versionId); record(`文件改动 → ${short(versionId)}`) }}
        conversations={conversations.data} conversation={conversation} onConversation={item => { setConversation(item); focus('talk') }} onNewConversation={() => startConversation.mutate(true)}
        working={new Set(tasks.data.filter(item => item.kind !== 'title' && (item.state === 'queued' || item.state === 'running')).flatMap(item => item.conversationId === null ? [] : [item.conversationId]))}
        onPin={(item, pinned) => pinConversation(id, item, pinned).then(putConversation)}
        onDelete={item => deleteConversation(id, item).then(() => {
          client.setQueryData<Conversation[]>(conversationsKey(id), list => list?.filter(entry => entry.id !== item))
          if (item === conversation) setConversation(conversations.data.find(entry => entry.id !== item)!.id)
        })} />}
    </Workspace>
  </section></ReadOnlyContext.Provider></LiveContext.Provider>
}

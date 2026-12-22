import type { Project } from './projects'
import { say } from './simple'

interface ApiResponse<T> {
  status: number
  message: string
  data: T
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

// A visitor without an account reads a shared project with the link's token.
const shareKey = 'opengamebox.share'
export const shareToken = () => sessionStorage.getItem(shareKey)
export const keepShareToken = (token: string) => sessionStorage.setItem(shareKey, token)
export const withShare = (url: string) => shareToken() ? url + (url.includes('?') ? '&' : '?') + 'share=' + shareToken() : url

export async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const token = shareToken()
  const response = await fetch(url, token ? { ...options, headers: { ...options?.headers, 'X-Share-Token': token } } : options)
  const result: ApiResponse<T> = await response.json()
  if (!response.ok) throw new ApiError(response.status, result.message)
  return result.data
}

export const sendJSON = (method: string, body: unknown): RequestInit =>
  ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export interface Author {
  id: number
  admin: boolean
  uuid: string
  name: string
  email: string | null
  avatarUrl: string | null
  identities: { provider: string; subject: string }[]
}

export interface AuthEntry {
  plugin: string
  id: string
  label: string
  kind: 'password' | 'redirect'
  url: string
  registerUrl?: string
  passwordUrl?: string
  createUrl?: string
}

export const meKey = ['auth', 'me'] as const
export const getMe = () => request<Author>('/v1/auth/me').catch(error => {
  if (error instanceof ApiError && error.status === 401) return null
  throw error
})
export const listEntries = () => request<AuthEntry[]>('/v1/auth/entries')
export const logout = () => request<null>('/v1/auth/logout', { method: 'POST' })
export type Sandbox = 'local' | 'docker' | 'isolated' | 'remote'
export type AgentPreset = 'codex' | 'claude-code' | 'deepseek' | 'custom'

// Remote is an SSH destination where the Harness runs Agents. workDir may start with ~/. relay has the
// Harness carry the repository to and from the server over SSH, for servers that cannot reach the studio.
// A host an SSH connection passes through; without a password it logs in with the deploy key.
export interface Hop { host: string; port: number; user: string; password?: string }
export interface Remote {
  host: string; port: number; user: string; workDir: string; relay?: boolean
  password?: string
  jumps?: Hop[]
  // sandbox is how the Agent runs on the server: absent runs it directly, docker or isolated (gVisor) in image.
  sandbox?: 'docker' | 'isolated'
  image?: string
}

export interface SetupAgent {
  id: string
  name: string
  preset: AgentPreset
  command: string[]
  sandbox: Sandbox
  remote?: Remote
  permission: PermissionMode
  planFormat?: 'acp' | 'json'
  modes: { plan: string; execute: string }
  options?: Record<string, string>
}

export type PermissionMode = 'ask' | 'review' | 'rules' | 'allow'
export const permissionModes: PermissionMode[] = ['ask', 'review', 'rules', 'allow']
export const permissionLabel: Record<PermissionMode, string> = { ask: '每次询问', review: '自动审核', rules: '按规则', allow: '全部允许' }

export interface SetupHarness {
  id: string
  name: string
  agents: SetupAgent[]
}

export interface OwnTunnel {
  provider: 'cloudflared' | 'ngrok'
  token: string
  tokenSet?: boolean
  domain: string
  command?: string[]
}

export interface SetupSettings {
  registration: boolean
  // localRunner is the Harness the studio runs itself, which the settings cannot remove.
  localRunner: string
  plugins: Record<string, { enabled: boolean; config: Record<string, string | boolean> }>
  harnesses: SetupHarness[]
  tunnel: { provider: 'quick' } | OwnTunnel | null
  thinkingWords?: string[]
  shareUrl?: string
}

export interface BuildInfo {
  version: string
  nightly: boolean
  buildTime?: string
  commit?: string
}

export interface SetupState {
  completed: boolean
  hasAdmin: boolean
  localCore: string
  build?: BuildInfo
  settings: SetupSettings
}

export const setupKey = ['setup'] as const
const studioCheckTimeout = 5000
export async function getSetup() {
  const state = await request<SetupState>('/v1/setup', window.openGameBoxRemote
    ? { cache: 'no-store', signal: AbortSignal.timeout(studioCheckTimeout) } : undefined)
  if (typeof state?.completed !== 'boolean' || typeof state.hasAdmin !== 'boolean' || !state.localCore ||
      !Array.isArray(state.settings?.harnesses) || !state.settings.plugins) {
    throw new Error('这个地址没有返回有效的 openGameBox Studio 实例信息。')
  }
  return state
}
export const createAdmin = (body: { name: string; email: string; password: string }) => request<Author>('/v1/setup/admin', sendJSON('POST', body))
export const saveSetup = (settings: SetupSettings, probe = false) => request<SetupState>(probe ? '/v1/setup?probe=1' : '/v1/setup', sendJSON('PUT', settings))
// getDeployKey is the public key the Harness logs in to servers with; the first call creates the key.
export const getDeployKey = () => request<{ publicKey: string }>('/v1/deploy-key')
export const createDeployKey = () => request<{ publicKey: string }>('/v1/setup/deploy-key', { method: 'POST' })
export const createHarnessToken = () => request<{ token: string }>('/v1/setup/harness-tokens', { method: 'POST' })
// createScopedToken issues a token for a runner that serves only the author, an org or a project.
export const createScopedToken = (path: string) => request<{ token: string }>(path, { method: 'POST' })
export const installGVisor = (harnessId: string) => request<null>(`/v1/setup/harnesses/${encodeURIComponent(harnessId)}/gvisor`, { method: 'POST' })
export const finishSetup = () => request<SetupState>('/v1/setup/complete', { method: 'POST' })
export const authorsKey = ['authors'] as const
export interface ListedAuthor extends Author {
  memberships?: { orgId: number; name: string; role: ProjectRole }[]
}
export const listAuthors = () => request<ListedAuthor[]>('/v1/authors')
export const updateMe = (body: { name: string; email: string }) => request<Author>('/v1/auth/me', sendJSON('PATCH', body))
export const uploadAvatar = (mime: string, data: string) => request<Author>('/v1/auth/me/avatar', sendJSON('PUT', { mime, data }))

async function submitForm(url: string, fields: Record<string, string>) {
  const response = await fetch(url, { method: 'POST', body: new URLSearchParams(fields) })
  if (!response.ok) throw new ApiError(response.status, (await response.json() as ApiResponse<null>).message)
}
export const changePassword = (url: string, current: string, next: string) => submitForm(url, { current, next })
export const createUser = (url: string, name: string, email: string, password: string) => submitForm(url, { name, email, password })

export async function submitPassword(url: string, fields: Record<string, string>) {
  const response = await fetch(url, { method: 'POST', body: new URLSearchParams(fields) })
  if (!response.ok) throw new ApiError(response.status, (await response.json() as ApiResponse<null>).message)
}

export interface Skill {
  id: string
  name: string
  description: string
}

export interface Harness {
  id: string
  name: string
  online: boolean
  build?: BuildInfo
  probing?: boolean
  probeErrors?: Record<string, string>
  agents: { id: string; name: string; skills: Skill[]; imports: ImportSourceId[]; modes?: { id: string; name: string }[]; shells?: { id: string; name: string }[]; options: AgentOption[]; modelWarning?: string; permission: PermissionMode }[]
  sandboxes?: Sandbox[]
  // installed lists the Agent presets whose programs the Harness found on its machine.
  installed?: AgentPreset[]
  shells?: { id: string; name: string }[]
  platform?: string
  gvisor: GVisorStatus
  // registered tells whether a runner holds this Harness's key.
  registered: boolean
  // scope limits the runner to an org, a project or one author (personal); absent serves everyone.
  scope?: { kind: 'org' | 'project' | 'personal'; id: number }
}

export function harnessStatus(harness: Harness) {
  if (!harness.registered) return say('未注册', '未连接')
  if (!harness.online) return say('已注册，离线', '未连接')
  if (harness.probing) return say('探测中', '检查中')
  return harness.agents.length ? '已就绪' : say('在线，暂无可用 Agent', '暂无可用的 AI')
}

// GVisorStatus is the gVisor precheck of a Harness machine and the state of its one-click install.
export interface GVisorStatus {
  checks: { id: string; name: string; ok: boolean; detail: string }[]
  installable: boolean
  installing: boolean
  error: string
}

export interface AgentOption {
  id: string
  name: string
  category?: string
  current: string
  values: { value: string; name: string; group?: string; description?: string }[]
}

export type ImportSourceId = 'figma'

export const harnessesKey = ['harnesses'] as const
// With a project, only the runners that serve the current author on it.
export const listHarnesses = (projectId?: string) => request<Harness[]>('/v1/harnesses' + (projectId ? '?projectId=' + projectId : ''))

export interface MessageAuthor {
  kind: 'coauthor' | 'agent' | 'system'
  name: string
  authorId?: number
  harnessId?: string
  agentId?: string
}

export type StepStatus = 'pending' | 'in_progress' | 'completed'

export interface PlanEntry {
  content: string
  priority: 'high' | 'medium' | 'low'
  status: StepStatus
  detail?: string
  files?: string[]
}

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export interface ElementInfo {
  selector: string
  tag: string
  text: string
  html: string
  box: Box
  // Where a canvas was clicked, in percent of the game screen.
  point?: { x: number; y: number }
}

// A place in the game's code. built marks one in the build, which has no source map.
export interface SourceLine { path: string; line: number; column: number; code: string; built?: boolean }
export interface ObjectNode { name: string; type: string; created: SourceLine[]; added: SourceLine[] }
export type Point3 = [number, number, number]

// A Three.js object picked in the play page; chain runs from it up to the scene's child.
export interface Object3DInfo {
  name: string
  type: string
  geometry: string
  parameters: Record<string, number>
  color?: string
  texture?: string
  model?: string
  instance?: number
  position: Point3
  point: Point3
  box: Box
  chain: ObjectNode[]
}

export type Target =
  | { kind: 'element'; versionId: string; element: ElementInfo }
  | { kind: 'object3d'; versionId: string; object: Object3DInfo }
  | { kind: 'region'; versionId: string; region: Box; elements: ElementInfo[] }
  | { kind: 'file'; versionId: string; path: string }

export interface TargetNote {
  target: Target
  comment: string
  screenshotUrl?: string
}

export type ChatMode = 'agent' | 'plan'

// An asset of the library: an image or sound kept for one author, one project or one org.
export type AssetScope = 'personal' | 'project' | 'org'
export interface Asset { id: number; kind: 'image' | 'audio'; name: string; mime: string; size: number; scope: AssetScope; scopeId: number; createdBy: number }
export const assetsKey = (projectId: string) => ['projects', projectId, 'assets'] as const
export const assetFile = (id: number) => `/v1/assets/${id}/file`
export const listAssets = (projectId: string) => request<Asset[]>(`/v1/projects/${projectId}/assets`)
// buildUrl downloads a playable version's build as a zip that plays from any static file server.
export const buildUrl = (id: string, versionId: string) => project(id) + `/versions/${versionId}/build`
// exportUrl downloads a version's files as a zip, for another studio to import and go on making.
export const exportUrl = (id: string, versionId: string) => project(id) + `/versions/${versionId}/export`
export const uploadAsset = (projectId: string, file: File, scope: AssetScope) => {
  const form = new FormData()
  form.append('file', file)
  form.append('scope', scope)
  return request<Asset>(`/v1/projects/${projectId}/assets`, { method: 'POST', body: form })
}
export const saveAssetFromVersion = (projectId: string, versionId: string, path: string, scope: AssetScope) =>
  request<Asset>(`/v1/projects/${projectId}/assets/from-version`, sendJSON('POST', { versionId, path, scope }))

export type Attachment =
  | { kind: 'image'; name: string; mime: string; data: string }
  | { kind: 'upload'; name: string; mime: string; data: string }
  | { kind: 'skill'; id: string; name: string }
  | { kind: 'file'; versionId: string; path: string }
  | { kind: 'link'; source: ImportSourceId; url: string; title: string }
  | { kind: 'asset'; id: string; name: string }

export type StoredAttachment =
  | { kind: 'image'; name: string; url: string }
  | { kind: 'upload'; name: string; url: string }
  | Exclude<Attachment, { kind: 'image' | 'upload' }>

export interface SystemEvent {
  kind: 'branch' | 'commit' | 'merge' | 'git' | 'summary' | 'continue'
  branch?: string
  versionId?: string
  subjectId?: string
  operation?: GitOperation
  summary?: { goal: string; decisions: string[]; done: string[]; open: string[]; files: string[] }
  coversUntil?: number
  // resumes is the task a continue event picks up after it ran out of context.
  resumes?: number
}

export interface ToolCallRecord {
  toolCallId: string
  title: string
  kind?: string
  status: 'pending' | 'in_progress' | 'completed' | 'failed'
  locations?: { path: string; line?: number }[]
  command?: string
  input?: string
  output?: string
}

export interface ContextUsage {
  used: number
  limit: number
  input?: number
  cachedInput?: number
  cacheExpiresAt?: string
}

export interface Conversation {
  id: number
  title: string
  pinned: boolean
  usage?: ContextUsage | null
  seedId: number | null
  createdAt: string
  updatedAt: string
}

export interface Message {
  id: number
  conversationId: number
  event: SystemEvent | null
  author: MessageAuthor
  replyToId: number | null
  text: string
  // parts is an Agent-mode reply split where the Agent called tools; null or empty for other messages.
  parts: string[] | null
  mode: ChatMode | 'discuss' | 'execute' | null
  attachments: StoredAttachment[]
  targets: TargetNote[]
  plan: { state: 'planning' | 'ready' | 'failed'; summary?: string; entries: PlanEntry[]; risks?: string[]; acceptance?: string[]; document?: string; editedBy?: number } | null
  createdAt: string
  // streamed counts the chunks the running task has streamed into the message; message.appended carries the next one as seq.
  streamed: number
}

export type TaskState = 'queued' | 'running' | 'succeeded' | 'failed' | 'stopped'
export type GitOperation = 'rebase' | 'cherry-pick' | 'revert'

export interface PermissionOption {
  optionId: string
  name: string
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
}

export interface ToolCall {
  title?: string
  kind?: string
  locations?: { path: string; line?: number }[]
  rawInput?: { command?: string | string[] }
}

// Question is what the Agent asks the author before it goes on.
export interface Question {
  requestId: string
  questions: { question: string; multiple?: boolean; options: { label: string; description?: string }[] }[]
}

export interface Task {
  id: number
  kind: 'discuss' | 'plan' | 'build' | 'target' | 'git' | 'compact' | 'title' | 'rebuild'
  conversationId: number | null
  toolCalls: ToolCallRecord[]
  // options are the model and reasoning choices the turn ran with, by option ID.
  options: Record<string, string> | null
  harnessId: string
  agentId: string
  messageId: number | null
  operation?: GitOperation
  subjectId?: string
  baseVersionId: string
  branch: string
  state: TaskState
  resultVersionId?: string
  errorMessage?: string
  permission: { requestId: string; toolCall: ToolCall; options: PermissionOption[]; reason?: string } | null
  question: Question | null
  createdAt: string
  updatedAt: string
}

export interface FileChange {
  path: string
  added: number
  removed: number
}

export interface Commit {
  id: string
  parents: string[]
  branch: string | null
  message: string
  createdAt: string
  changedFiles: FileChange[]
  playable: boolean
  taskId: number | null
}

export interface Versions {
  currentVersionId: string
  commits: Commit[]
}

export interface AgentChoice {
  harnessId: string
  agentId: string
  options?: Record<string, string>
  permissionMode?: PermissionMode
  // plain asks the Agent to answer in everyday words, for authors in simple mode.
  plain?: boolean
}

export type TaskInput =
  | { kind: 'build'; messageId: number; baseVersionId: string; document?: string }
  | ({ kind: 'target'; conversationId: number; baseVersionId?: string; text: string; targets: { target: Target; comment: string; screenshot?: string }[]; attachments: Attachment[] } & AgentChoice)
  | ({ kind: 'git'; conversationId: number; operation: GitOperation; subjectId: string; baseVersionId: string } & AgentChoice)
  | ({ kind: 'rebuild'; conversationId: number; subjectId: string } & AgentChoice)

const project = (id: string) => '/v1/projects/' + encodeURIComponent(id)
export const messagesKey = (id: string, conversation: number) => ['projects', id, 'messages', conversation] as const
export const conversationsKey = (id: string) => ['projects', id, 'conversations'] as const
export const tasksKey = (id: string) => ['projects', id, 'tasks'] as const
export const versionsKey = (id: string) => ['projects', id, 'versions'] as const

export const listMessages = (id: string, conversation: number) => request<Message[]>(project(id) + '/messages?conversation=' + conversation)
export const listConversations = (id: string) => request<Conversation[]>(project(id) + '/conversations')
export const createConversation = (id: string, seedId: number | null) => request<Conversation>(project(id) + '/conversations', sendJSON('POST', { seedId }))
export interface GameProperty { key: string; name: string; min: number; max: number; step: number; default: number }
export interface GameCheat { id: string; name: string; kind: 'toggle' | 'action' }
// GameViewport is the size a game is made for, when its author recommends one.
export interface GameViewport { width: number; height: number }
export const gameConfigKey = (id: string, version: string) => ['projects', id, 'game-config', version] as const
export const getGameConfig = (id: string, version: string) =>
  request<{ properties: GameProperty[]; cheats: GameCheat[]; viewport: GameViewport | null }>(project(id) + '/versions/' + version + '/game-config')

export type SkillScope = 'project' | 'account'
export interface CustomSkill {
  id: number
  scope: SkillScope
  name: string
  description: string
  prompt: string
}
export const skillsKey = (id: string) => ['projects', id, 'skills'] as const
export const listSkills = (id: string) => request<CustomSkill[]>(project(id) + '/skills')
export const saveSkill = (id: string, skill: Omit<CustomSkill, 'id'> & { id?: number }) =>
  request<CustomSkill>(project(id) + '/skills' + (skill.id ? '/' + skill.id : ''), sendJSON(skill.id ? 'PUT' : 'POST', skill))
export const deleteSkill = (id: string, skillId: number) => request<CustomSkill>(project(id) + '/skills/' + skillId, { method: 'DELETE' })
export const pinConversation = (id: string, conversation: number, pinned: boolean) =>
  request<Conversation>(project(id) + '/conversations/' + conversation + '/pinned', sendJSON('PUT', { pinned }))
export const deleteConversation = (id: string, conversation: number) =>
  request<Conversation>(project(id) + '/conversations/' + conversation, { method: 'DELETE' })
export const compactConversation = (id: string, conversation: number) => request<Task>(project(id) + '/conversations/' + conversation + '/compact', { method: 'POST' })
export const postMessage = (id: string, body: { conversationId: number; text: string; mode: ChatMode; attachments: Attachment[]; baseVersionId: string } & AgentChoice) =>
  request<{ message: Message; reply: Message; task: Task }>(project(id) + '/messages', sendJSON('POST', body))
export const listTasks = (id: string) => request<Task[]>(project(id) + '/tasks')
export const postTask = (id: string, body: TaskInput) => request<Task>(project(id) + '/tasks', sendJSON('POST', body))
export type ProjectRole = 'viewer' | 'editor' | 'admin'
export interface ProjectMember { id: number; name: string; uuid: string; role: ProjectRole }
export interface ShareLink { token: string; role: 'viewer' | 'editor'; createdAt: string }
export interface ProjectAccess { role: ProjectRole; members: ProjectMember[]; links: ShareLink[] }
export const accessKey = (id: string) => ['projects', id, 'access'] as const
export const getAccess = (id: string) => request<ProjectAccess>(project(id) + '/access')
export const setMemberRole = (id: string, author: number, role: ProjectRole) => request<ProjectAccess>(project(id) + '/members/' + author, sendJSON('PUT', { role }))
export const removeMember = (id: string, author: number) => request<ProjectAccess>(project(id) + '/members/' + author, { method: 'DELETE' })
export const createShareLink = (id: string, role: ShareLink['role']) => request<ShareLink>(project(id) + '/shares', sendJSON('POST', { role }))
export const removeShareLink = (id: string, token: string) => request<null>(project(id) + '/shares/' + token, { method: 'DELETE' })
export const openShareLink = (token: string) => request<{ projectId: number; role: ShareLink['role']; signedIn: boolean }>('/v1/shares/' + token, { method: 'POST' })
export interface Org { id: number; name: string; role: ProjectRole; members: number }
export const orgsKey = ['orgs'] as const
export const orgMembersKey = (org: number) => ['orgs', org, 'members'] as const
export const listOrgs = () => request<Org[]>('/v1/orgs')
export const createOrg = (name: string) => request<Org>('/v1/orgs', sendJSON('POST', { name }))
export const renameOrg = (org: number, name: string) => request<Org>('/v1/orgs/' + org, sendJSON('PATCH', { name }))
export const deleteOrg = (org: number) => request<null>('/v1/orgs/' + org, { method: 'DELETE' })
export const listOrgMembers = (org: number) => request<ProjectMember[]>('/v1/orgs/' + org + '/members')
export const setOrgMember = (org: number, author: number, role: ProjectRole) => request<ProjectMember[]>('/v1/orgs/' + org + '/members/' + author, sendJSON('PUT', { role }))
export const removeOrgMember = (org: number, author: number) => request<ProjectMember[]>('/v1/orgs/' + org + '/members/' + author, { method: 'DELETE' })
export const setProjectOrg = (id: string, orgId: number | null) => request<Project>(project(id) + '/org', sendJSON('PUT', { orgId }))
export const setAuthorAdmin = (author: number, admin: boolean) => request<ListedAuthor[]>('/v1/authors/' + author + '/admin', sendJSON('PUT', { admin }))
export const deleteAuthor = (author: number) => request<ListedAuthor[]>('/v1/authors/' + author, { method: 'DELETE' })
export const savePlanDocument = (id: string, messageId: number, document: string) =>
  request<Message>(project(id) + '/messages/' + messageId + '/plan-document', sendJSON('PUT', { document }))
export const stopTask = (id: string, taskId: number) => request<Task>(project(id) + '/tasks/' + taskId + '/stop', { method: 'POST' })
// answers holds one text for each question, empty where the choice is left to the Agent.
export const answerQuestion = (id: string, requestId: string, answers: string[]) =>
  request<Task>(project(id) + '/questions/' + encodeURIComponent(requestId), sendJSON('POST', { answers }))
export const answerPermission = (id: string, requestId: string, optionId: string) =>
  request<Task>(project(id) + '/permissions/' + encodeURIComponent(requestId), sendJSON('POST', { optionId }))
// postInspection answers the core's look inside the game this page plays, for an Agent's inspect_game.
export const postInspection = (id: string, requestId: string, inspection: object) =>
  request<null>(project(id) + '/game-inspections/' + encodeURIComponent(requestId), sendJSON('POST', inspection))
export const getVersions = (id: string) => request<Versions>(project(id) + '/versions')
export const mergeVersion = (id: string, versionId: string) =>
  request<{ currentVersionId: string }>(project(id) + '/current-version', sendJSON('PUT', { versionId }))
export interface Terminal {
  id: number
  source: 'author' | 'agent'
  taskId: number | null
  versionId: string
  harnessId: string
  agentId: string
  command: string
  shell: string
  state: 'running' | 'exited'
  exitCode: number | null
  createdAt: string
}

export const terminalsKey = (id: string) => ['projects', id, 'terminals'] as const
export const listTerminals = (id: string) => request<Terminal[]>(project(id) + '/terminals')
export interface TerminalSize { cols: number; rows: number }
export const resizeTerminal = (id: string, terminalId: number, size: TerminalSize) =>
  request<null>(project(id) + `/terminals/${terminalId}/resize`, sendJSON('POST', size))
export const startTerminal = (id: string, body: { versionId: string; shell: string; size: TerminalSize } & AgentChoice) =>
  request<Terminal>(project(id) + '/terminals', sendJSON('POST', body))
export const terminalOutput = (id: string, terminalId: number) => request<{ output: string }>(project(id) + `/terminals/${terminalId}/output`)
export const killTerminal = (id: string, terminalId: number) => request<Terminal>(project(id) + `/terminals/${terminalId}/kill`, { method: 'POST' })
// attachmentDrag carries an attachment, a project file or a library asset, dragged onto the composer.
export const attachmentDrag = 'application/x-opengamebox-attachment'
export const dragAttachment = (event: { dataTransfer: DataTransfer }, item: Attachment) => {
  event.dataTransfer.setData(attachmentDrag, JSON.stringify(item))
  event.dataTransfer.effectAllowed = 'copy'
}
// changeFiles commits what the author does in the file tree on top of a version: put (data is base64), delete, mode.
export type FileOperation = { op: 'put'; path: string; data: string } | { op: 'delete'; path: string } | { op: 'mode'; path: string; executable: boolean }
  | { op: 'move' | 'copy'; path: string; to: string }
export const changeFiles = (id: string, versionId: string, changes: FileOperation[], message: string) =>
  request<{ versionId: string; branch: string }>(project(id) + `/versions/${versionId}/changes`, sendJSON('POST', { changes, message }))
export const listFiles = (id: string, versionId: string) => request<string[]>(project(id) + `/versions/${versionId}/files`)
// TunnelState is the instance's public link: its address while it runs, otherwise what the core says
// about it. The core answers 503 while the link is starting and 502, with the reason, when it is not running.
export interface TunnelState { state: 'running' | 'starting' | 'stopped'; publicUrl?: string; note?: string }
const getTunnel = (): Promise<TunnelState | null> => request<{ publicUrl: string }>('/v1/tunnel').then(link => ({ state: 'running' as const, publicUrl: link.publicUrl }), error => {
  if (error instanceof ApiError && error.status === 404) return null
  if (error instanceof ApiError && error.status === 503) return { state: 'starting' as const, note: error.message }
  if (error instanceof ApiError && error.status === 502) return { state: 'stopped' as const, note: error.message }
  throw error
})
// tunnelPoll is how often, in ms, a page asks again for the address of a public link that is still starting.
const tunnelPoll = 2000
export const tunnelQuery = {
  queryKey: ['tunnel'],
  queryFn: getTunnel,
  refetchInterval: (query: { state: { data?: TunnelState | null } }) => query.state.data?.state === 'starting' ? tunnelPoll : false,
}
export const reconnectTunnel = () => request<null>('/v1/setup/tunnel', { method: 'POST' })
// rawFileUrl serves a file as it is, for the images, sounds and videos the file pane shows and plays.
export const rawFileUrl = (id: string, versionId: string, path: string) => project(id) + `/versions/${versionId}/raw/${path.split('/').map(encodeURIComponent).join('/')}`
export const fileContent = (id: string, versionId: string, path: string) =>
  request<{ content: string }>(project(id) + `/versions/${versionId}/files/${path.split('/').map(encodeURIComponent).join('/')}`).then(result => result.content)
export const saveFile = (id: string, versionId: string, path: string, content: string, message: string) =>
  request<{ versionId: string; branch: string }>(project(id) + `/versions/${versionId}/files/${path.split('/').map(encodeURIComponent).join('/')}`, sendJSON('PUT', { content, message }))
export interface FileDiff {
  path: string
  added: number
  removed: number
  patch: string
}

export const compare = (id: string, base: string, head: string) =>
  request<{ files: FileDiff[] }>(project(id) + `/compare?base=${base}&head=${head}`)
export interface ProjectTemplate {
  id: string
  name: string
  description: string
  // license credits the engine the template is built on, as in WebGAL（MPL-2.0）.
  license?: string
}
export const templatesKey = ['templates'] as const
export const listTemplates = () => request<ProjectTemplate[]>('/v1/templates')
// Builds open only for members; a share-link visitor passes the link's token, which the core keeps in a cookie for the game's files.
export const playUrl = (id: string, versionId: string) => withShare(`/play/${encodeURIComponent(id)}/${versionId}/`)
export interface Publication { token: string; versionId: string; cheats: boolean; createdAt: string; updatedAt: string }
export const publicationsKey = (id: string) => ['projects', id, 'publications'] as const
export const listPublications = (id: string) => request<Publication[]>(project(id) + '/publications')
export const createPublication = (id: string, body: { versionId: string; cheats: boolean }) => request<Publication>(project(id) + '/publications', sendJSON('POST', body))
export const updatePublication = (id: string, token: string, body: { versionId: string; cheats: boolean }) =>
  request<Publication>(project(id) + '/publications/' + token, sendJSON('PUT', body))
export const removePublication = (id: string, token: string) => request<null>(project(id) + '/publications/' + token, { method: 'DELETE' })
export const eventsUrl = (id: string) =>
  withShare(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${project(id)}/events`)

export interface StreamUpdate {
  sessionUpdate: string
  title?: string
  toolCallId?: string
  kind?: string
  status?: ToolCallRecord['status']
  entries?: PlanEntry[]
}

export type ProjectEvent =
  | { type: 'message.created' | 'message.updated'; data: Message }
  | { type: 'task.created' | 'task.updated'; data: Task }
  | { type: 'conversation.created' | 'conversation.updated'; data: Conversation }
  | { type: 'conversation.deleted'; data: { id: number } }
  | { type: 'task.stream'; data: { taskId: number; update: StreamUpdate } }
  | { type: 'message.appended'; data: { id: number; conversationId: number; seq: number; text: string; part: string; parts: number } }
  | { type: 'project.updated'; data: Project }
  | { type: 'terminal.created' | 'terminal.updated'; data: Terminal }
  | { type: 'terminal.output'; data: { terminalId: number; data: string } }
  | { type: 'terminal.rejected'; data: { terminalId: number; message: string } }
  | { type: 'versions.changed'; data: Record<string, never> }
  | { type: 'harnesses.changed'; data: Record<string, never> }
  | { type: 'game.inspect'; data: { requestId: string } }
  | { type: 'view.switch'; data: { versionId: string; authorId: number } }
  | { type: 'main.updated'; data: { currentVersionId: string } }

// branchConversation starts a conversation that copies the conversation up to the message, and goes its own way from there.
export const branchConversation = (id: string, messageId: number) =>
  request<Conversation>(project(id) + '/conversations', sendJSON('POST', { branchFrom: messageId }))
// ConversationShare is a public read-only link to one conversation.
export interface ConversationShare { token: string; conversationId: number; createdBy: number; createdAt: string }
export const conversationSharesKey = (id: string, conversation: number) => ['projects', id, 'conversations', conversation, 'shares'] as const
export const listConversationShares = (id: string, conversation: number) => request<ConversationShare[]>(project(id) + `/conversations/${conversation}/shares`)
export const shareConversation = (id: string, conversation: number) => request<ConversationShare>(project(id) + `/conversations/${conversation}/shares`, { method: 'POST' })
export const unshareConversation = (id: string, conversation: number, token: string) =>
  request<null>(project(id) + `/conversations/${conversation}/shares/${encodeURIComponent(token)}`, { method: 'DELETE' })
// getSharedConversation reads a public conversation link; no account is needed.
export const getSharedConversation = (token: string) =>
  request<{ game: string; title: string; messages: Message[] }>('/v1/conversation-shares/' + encodeURIComponent(token))
// listDirectories lists the folders in a path on a Harness's machine, or on the server given, through that Harness.
export const listDirectories = (id: string, input: { harnessId: string; path: string; server?: Remote }) =>
  request<{ path: string; dirs: string[]; error?: string }>(project(id) + '/directories', sendJSON('POST', input))

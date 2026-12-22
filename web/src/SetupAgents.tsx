import { useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import '@material/web/ripple/ripple.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, ChevronDown, Download, Info, KeyRound, Plus, Server, SquareTerminal, Trash2, X } from 'lucide-react'
import { createDeployKey, createHarnessToken, getSetup, harnessesKey, installGVisor, setupKey, tunnelQuery } from './api'
import { BuildDetails } from './BuildDetails'
import { AcpFields, AgentNotes, NoAgents } from './AgentNotes'
import { Choice, CommandInput, CopyLine } from './controls'
import { Picker } from './Picker'
import { RemoteAccess } from './RemoteAccess'
import { coreOrigin, loopback, privateNetwork, publicAddress } from './address'
import { TunnelPrompt } from './TunnelPrompt'
import type { AgentPreset, GVisorStatus, Harness, Sandbox, SetupAgent, SetupHarness } from './api'
import { say, useSimple } from './simple'

const presets: Record<AgentPreset, { label: string; command: string[] }> = {
  codex: { label: 'Codex', command: ['npx', '-y', '@agentclientprotocol/codex-acp@2.12.1'] },
  'claude-code': { label: 'Claude Code', command: ['npx', '-y', '@agentclientprotocol/claude-agent-acp@0.113.0'] },
  deepseek: { label: 'DeepSeek Harness', command: ['dsh', '--profile', 'acp'] },
  custom: { label: '自定义', command: [] },
}
const sandboxLabel = { local: '本机', docker: 'Docker', isolated: 'gVisor', remote: '远程' } as const

// The planning and execution modes the pinned adapters report; DeepSeek reports none and plans in JSON.
const presetModes: Record<AgentPreset, SetupAgent['modes']> = {
  codex: { plan: 'read-only', execute: 'agent' },
  'claude-code': { plan: 'plan', execute: 'auto' },
  deepseek: { plan: '', execute: '' },
  custom: { plan: '', execute: '' },
}

// A new Agent opens every permission mode, so each turn picks its own in the composer.
const newAgent = (preset: AgentPreset): SetupAgent => ({
  id: preset === 'custom' ? '' : preset, name: presets[preset].label, preset, command: presets[preset].command,
  sandbox: 'local', permission: 'allow', modes: presetModes[preset],
})

// Simple mode adds a custom Agent by its command alone. With JSON plans it needs no modes picked.
// ids are the Agents of the Harness, saved or not, so a new one does not show the state of a removed one.
const simpleAgent = (ids: string[]): SetupAgent => {
  let number = 1
  while (ids.includes(`acp-${number}`)) number++
  return { ...newAgent('custom'), id: `acp-${number}`, name: '', planFormat: 'json' }
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="setting-row"><span className="setting-label">{label}</span>{children}</div>
}

function DeployKey() {
  const key = useMutation({ mutationFn: createDeployKey })
  return <div className="deploy-key">
    <p className="faint">远程服务器用 SSH 密钥授权。生成部署密钥后，把公钥加到远程用户的 <code>~/.ssh/authorized_keys</code>，并在那台机器上装好 git 和 Agent。私钥只保存在主核心。</p>
    {key.data ? <CopyLine text={key.data.publicKey} /> : <button type="button" className="tool-button" disabled={key.isPending} onClick={() => key.mutate()}>
      <md-ripple aria-hidden="true" /><KeyRound size={14} />{key.isPending ? '正在生成…' : '生成部署密钥'}
    </button>}
    {key.isError && <p className="error">{key.error.message}</p>}
  </div>
}

export function agentStatus(harness: Harness | undefined, id: string) {
  const live = harness?.agents.find(item => item.id === id)
  const error = harness?.probeErrors?.[id]
  const ready = !!harness?.online && !harness.probing && !!live
  const warning = live?.modelWarning
  const label = !harness ? '正在读取' : !harness.registered ? say('等待注册', '未连接') : !harness.online ? say('等待 runner 启动', '未连接')
    : harness.probing ? say('探测中', '检查中') : error ? say('探测失败', '暂时用不了') : warning ? say('部分模型不可用', '已就绪') : ready ? '已就绪' : say('尚未探测', '保存后检查')
  const dot = error ? 'failed' : warning ? say('warning', 'open') : ready ? 'open' : undefined
  return { live, ready, label, error, warning, dot }
}

function AgentCard({ agent, status, platform, harnessId, sandboxes, gvisor, onChange, onRemove }: {
  agent: SetupAgent
  status: ReturnType<typeof agentStatus>
  platform?: string
  harnessId: string
  sandboxes: Sandbox[]
  gvisor?: GVisorStatus
  onChange: (agent: SetupAgent) => void
  onRemove: () => void
}) {
  const simple = useSimple()
  const { live } = status
  const modes = live?.modes ?? []
  const [open, setOpen] = useState(agent.preset === 'custom' && !agent.modes.plan)
  const modeOptions = modes.map(mode => ({ value: mode.id, label: mode.name }))
  const missing = useRef<HTMLDialogElement>(null)
  const [wanted, setWanted] = useState<'docker' | 'isolated'>('docker')
  // A sandbox this machine cannot run yet opens the list of what it still needs instead.
  const choose = (sandbox: Sandbox) => {
    if ((sandbox === 'docker' || sandbox === 'isolated') && !sandboxes.includes(sandbox)) {
      setWanted(sandbox)
      missing.current!.showModal()
      return
    }
    onChange({ ...agent, sandbox, remote: sandbox === 'remote' ? agent.remote ?? { host: '', port: 22, user: '', workDir: '~/opengamebox' } : undefined })
  }
  const notes = <AgentNotes agent={agent} status={status} platform={platform} />
  if (simple) return <>
    <div className="agent-row">
      <Bot size={16} /><b>{agent.name || '其他 AI'}</b>
      <span className="live-dot" data-live={status.dot}>{status.label}</span>
      <button type="button" className="icon-action small" aria-label="移除" data-tip="移除，不会卸载软件" onClick={onRemove}>
        <md-ripple aria-hidden="true" /><Trash2 size={14} />
      </button>
    </div>
    {agent.preset === 'custom' && !live && <AcpFields agent={agent} failed={!!status.error} field={Field} onChange={onChange} />}
    {notes}
  </>
  return <><details className="agent-card" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <Bot size={16} /><b>{agent.name || '未命名 Agent'}</b>
      <span className="chip">{sandboxLabel[agent.sandbox]}</span>
      <span className="live-dot" data-live={status.dot}>{status.label}</span>
      <button type="button" className="icon-action small" aria-label="删除 Agent" data-tip="删除 Agent" onClick={event => { event.preventDefault(); onRemove() }}>
        <md-ripple aria-hidden="true" /><Trash2 size={14} />
      </button>
      <ChevronDown size={14} className="run-caret" />
    </summary>
    <div className="agent-body">
      <Row label="Agent"><Choice label="Agent" value={agent.preset} onChange={preset => onChange({ ...newAgent(preset), sandbox: preset === 'custom' ? 'local' : agent.sandbox })}
        options={(Object.keys(presets) as AgentPreset[]).map(key => ({ value: key, label: presets[key].label }))} /></Row>
      {agent.preset === 'custom' && <div className="setup-row">
        <Field label="ID"><input value={agent.id} required pattern="[a-z0-9\-]+" onChange={event => onChange({ ...agent, id: event.target.value })} /></Field>
        <Field label="ACP 启动命令"><CommandInput required value={agent.command} placeholder="npx -y your-acp-adapter"
          onChange={command => onChange({ ...agent, command })} /></Field>
      </div>}
      <Row label="名称"><input className="inline-input" value={agent.name} required onChange={event => onChange({ ...agent, name: event.target.value })} /></Row>
      <Row label="运行环境"><Choice label="运行环境" value={agent.sandbox} onChange={choose} options={[
        { value: 'local', label: '本机' },
        { value: 'docker', label: 'Docker', disabled: agent.preset === 'custom', tip: agent.preset === 'custom' ? '自定义命令在本机运行' : sandboxes.includes('docker') ? '在普通容器里运行' : '这台机器还缺 Docker 或 Podman，点开看要补齐什么' },
        { value: 'isolated', label: 'gVisor', disabled: agent.preset === 'custom', tip: agent.preset === 'custom' ? '自定义命令在本机运行' : sandboxes.includes('isolated') ? '在 gVisor 容器里运行，隔离更强' : '这台机器还不能用 gVisor，点开看要补齐什么' },
        { value: 'remote', label: '远程服务器', tip: '通过 SSH 在另一台服务器上运行' },
      ]} /></Row>
      {agent.sandbox === 'remote' && agent.remote && <div className="setting-fields remote-fields">
        <div className="setup-row">
          <Field label="主机"><input required value={agent.remote.host} placeholder="build.example.com" onChange={event => onChange({ ...agent, remote: { ...agent.remote!, host: event.target.value } })} /></Field>
          <Field label="端口"><input required type="number" value={agent.remote.port} onChange={event => onChange({ ...agent, remote: { ...agent.remote!, port: Number(event.target.value) } })} /></Field>
          <Field label="用户"><input required value={agent.remote.user} placeholder="deploy" onChange={event => onChange({ ...agent, remote: { ...agent.remote!, user: event.target.value } })} /></Field>
        </div>
        <Field label="工作目录"><input required className="mono" value={agent.remote.workDir} onChange={event => onChange({ ...agent, remote: { ...agent.remote!, workDir: event.target.value } })} /></Field>
        <RemoteAccess remote={agent.remote} onChange={remote => onChange({ ...agent, remote })} />
        <DeployKey />
      </div>}
      {agent.preset === 'custom' && <Row label="方案格式"><Choice label="方案格式" value={agent.planFormat ?? 'acp'} options={[{ value: 'acp', label: 'ACP 步骤' }, { value: 'json', label: 'JSON 步骤' }]} onChange={planFormat => onChange({ ...agent, planFormat })} /></Row>}
      {agent.preset === 'custom' && (modes.length > 0 ? <>
        <Row label="规划模式"><Choice label="规划模式" value={agent.modes.plan} options={modeOptions} onChange={plan => onChange({ ...agent, modes: { ...agent.modes, plan } })} /></Row>
        <Row label="执行模式"><Choice label="执行模式" value={agent.modes.execute} options={modeOptions} onChange={execute => onChange({ ...agent, modes: { ...agent.modes, execute } })} /></Row>
      </> : <Row label="模式"><span className="faint">{live ? '该 Agent 没有上报可切换的模式。' : '保存并探测后，可以选择这个 Agent 提供的模式。'}</span></Row>)}
    </div>
    <SandboxDialog dialog={missing} sandbox={wanted} harnessId={harnessId} gvisor={gvisor} />
  </details>
    {notes}
  </>
}

export function HarnessStep({ harnesses, live, localRunner, showBuild, action, onChange }: {
  harnesses: SetupHarness[]
  live: Harness[]
  localRunner: string
  showBuild?: boolean
  action?: ReactNode
  onChange: (harnesses: SetupHarness[]) => void
}) {
  const simple = useSimple()
  const update = (index: number, value: SetupHarness) => onChange(harnesses.map((item, at) => at === index ? value : item))
  return <>
    <h2>{say('Agent 与 Harness', 'AI 助手')}</h2>
    <div className="harness-intro">
      <p className="faint">{say('在 Agent 所在的机器上注册并启动 runner。连接后，只有通过探测的 Agent 才能接收制作任务。', '挑一个帮你做游戏的 AI，显示「已就绪」就能用了。')}</p>
      {action}
    </div>
    {harnesses.map((harness, index) => {
      const status = live.find(item => item.id === harness.id)
      // Agents installed on the Harness's machine that this Harness does not run yet.
      const found = (status?.installed ?? []).filter(preset => !harness.agents.some(agent => agent.preset === preset))
      return <section key={index} className="harness-card">
        <header>
          <Server size={16} />
          {simple ? <b>{harness.id === localRunner ? '创作室所在的电脑' : harness.name}</b>
            : <input className="inline-input title" value={harness.name} required placeholder="Harness 名称" aria-label="Harness 名称"
              onChange={event => update(index, { ...harness, name: event.target.value })} />}
          {status?.scope && <span className="chip">{scopeLabel[status.scope.kind]}</span>}
          {simple ? <span className="live-dot" data-live={status?.online ? 'open' : undefined}>{!status ? '正在读取' : status.online ? '已连接' : '未连接'}</span>
            : <span className="live-dot" data-live={status?.online ? 'open' : undefined}>{status?.online ? status.platform : status?.registered ? '已注册，离线' : status ? '未注册' : '正在读取'}</span>}
          {harness.id !== localRunner && !simple && <button type="button" className="icon-action small" aria-label="删除 Harness" data-tip="删除 Harness" onClick={() => onChange(harnesses.filter((_, at) => at !== index))}>
            <md-ripple aria-hidden="true" /><Trash2 size={14} />
          </button>}
        </header>
        {showBuild && !simple && status?.build && <BuildDetails build={status.build} />}
        {status && !status.online && (simple ? <p className="faint">这台电脑没有连接。重新连接需要切换到专业模式。</p> : status.registered
          ? <RunnerStart />
          : <RegisterCommand id={harness.id} harnesses={harnesses} onChange={onChange} />)}
        {status?.online && !harness.agents.length && (found.length
          ? <p className="register-hint faint">{say('还没有启用 Agent，制作任务和终端暂时不能用。', '还没有启用 AI。不启用也能继续，只是暂时不能让 AI 帮你做游戏。')}</p>
          : <NoAgents platform={status.platform} />)}
        {harness.agents.map((agent, at) => <AgentCard key={at} agent={agent} status={agentStatus(status, agent.id)} platform={status?.platform} harnessId={harness.id} sandboxes={status?.sandboxes ?? ['local']} gvisor={status?.gvisor}
          onChange={value => update(index, { ...harness, agents: harness.agents.map((item, i) => i === at ? value : item) })}
          onRemove={() => update(index, { ...harness, agents: harness.agents.filter((_, i) => i !== at) })} />)}
        <div className="found-agents">
          {found.length > 0 && <div><span>{say('这台机器上已安装', '这台电脑上已安装，点一下启用')}</span>{found.map(preset => <button key={preset} type="button" className="tool-button" data-tip={`添加 ${presets[preset].label}`}
            onClick={() => update(index, { ...harness, agents: [...harness.agents, newAgent(preset)] })}>
            <md-ripple aria-hidden="true" /><Plus size={14} />{presets[preset].label}
          </button>)}</div>}
          <button type="button" className="add-button" onClick={() => update(index, { ...harness, agents: [...harness.agents, simple ? simpleAgent([...harness.agents, ...status?.agents ?? []].map(agent => agent.id).concat(Object.keys(status?.probeErrors ?? {}))) : newAgent('codex')] })}>
            <md-ripple aria-hidden="true" /><Plus size={16} />{say('添加 Agent', '添加其他 AI（ACP）')}
          </button>
        </div>
      </section>
    })}
    {harnesses.length === 0 && <p>{say('还没有注册 runner，Agent 没有地方运行。', '还没有连接能运行 AI 的电脑，所以暂时不能让 AI 做游戏。可以现在连接一台，也可以先跳过，之后到「管理后台」里添加。')}</p>}
    {(!simple || harnesses.length === 0) && <RegisterCommand harnesses={harnesses} onChange={onChange} />}
  </>
}

// SandboxDialog says what the machine of a Harness still needs for Docker or gVisor. gVisor can be
// installed from here when only runsc is missing; Docker or Podman the deployer installs on the machine.
function SandboxDialog({ dialog, sandbox, harnessId, gvisor }: { dialog: RefObject<HTMLDialogElement | null>; sandbox: 'docker' | 'isolated'; harnessId: string; gvisor?: GVisorStatus }) {
  const client = useQueryClient()
  const install = useMutation({ mutationFn: () => installGVisor(harnessId), onSuccess: () => client.invalidateQueries({ queryKey: harnessesKey }) })
  const close = () => dialog.current!.close()
  const error = install.error?.message ?? gvisor?.error
  return <dialog ref={dialog} className="profile-dialog share-dialog" aria-labelledby={`sandbox-${harnessId}`} onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="menu-head">
      <h2 id={`sandbox-${harnessId}`}>{sandbox === 'docker' ? '这台机器还不能用 Docker' : '这台机器还不能用 gVisor'}</h2>
      <button type="button" className="icon-action" aria-label="关闭" onClick={close}><md-ripple aria-hidden="true" /><span className="cross" /></button>
    </div>
    <div className="share-body">
      {sandbox === 'docker'
        ? <p className="faint share-note">在这台 Harness 的机器上安装 Docker 或 Podman，确认 <code>docker info</code> 或 <code>podman info</code> 能正常执行，再重启 runner。</p>
        : <>
          <p className="faint share-note">要用 gVisor，这台机器还需要补齐：</p>
          <ul className="gvisor-checks">
            {(gvisor?.checks ?? []).filter(check => !check.ok).map(check => <li key={check.id}><X size={14} /><b>{check.name}</b><span>{check.detail}</span></li>)}
          </ul>
          {gvisor?.installing && <p className="faint">正在下载 gVisor 并安装到 /usr/local/bin，完成后会重新探测 Agent。</p>}
          {gvisor?.installable && <div className="gvisor-install">
            <button type="button" className="tool-button" disabled={install.isPending} onClick={() => install.mutate()}>
              <md-ripple aria-hidden="true" /><Download size={14} />一键安装 gVisor
            </button>
            <span className="faint">需要用 root 运行 runner，或给它的用户配置免密码 sudo。用 Docker 时会顺带登记 runsc 并重新加载 Docker。</span>
          </div>}
          {error && <p className="error">{error}</p>}
        </>}
    </div>
  </dialog>
}

// How often the studio is asked whether the machine has registered yet.
const registrationPoll = 2000

const runnerShells = [
  { value: 'sh', label: 'macOS / Linux' }, { value: 'ps1', label: 'Windows (PowerShell)' },
]
const runnerPresets = [
  { value: '', label: '自动检测' },
  ...(['deepseek', 'codex', 'claude-code'] as const).map(value => ({ value, label: presets[value].label })),
]
const runnerRepo = 'MoYoez/openGameBox'
const releaseTag = import.meta.env.VITE_RELEASE_TAG
const runner = 'opengamebox-runner'
const localRunnerHint = '这是本地地址，指向运行命令的机器。只有 runner 和主核心在同一台机器上时才能用。'
const privateRunnerHint = '这是内网地址，异地 runner 需要先接入该内网，或改用公开链接。'

interface RunnerArtifact {
  name: string
  expired: boolean
  workflow_run: { head_branch: string; head_sha: string }
}

async function github<T>(path: string): Promise<T> {
  const response = await fetch(`https://api.github.com/repos/${runnerRepo}/${path}`)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

async function runnerDownloads() {
  if (releaseTag) {
    const tag = encodeURIComponent(releaseTag)
    const { assets } = await github<{ assets: { name: string }[] }>(`releases/tags/${tag}`)
    return { source: `Release ${releaseTag}`, build: `--release ${tag}`, files: assets.map(({ name }) => ({ name, expired: false })) }
  }

  // Branch builds ship the runner from their own run. Local builds use the latest successful main build.
  let runId: string | number = import.meta.env.VITE_RUNNER_RUN_ID
  if (!runId) {
    const { workflow_runs } = await github<{ workflow_runs: { id: number }[] }>(
      'actions/workflows/release.yml/runs?branch=main&event=workflow_dispatch&status=success&per_page=1')
    if (!workflow_runs.length) throw new Error('main 分支还没有成功的 Release 构建。')
    runId = workflow_runs[0].id
  }
  const { artifacts } = await github<{ artifacts: RunnerArtifact[] }>(`actions/runs/${runId}/artifacts`)
  if (!artifacts.length) throw new Error('本次 Actions 构建没有产物。')
  const run = artifacts[0].workflow_run
  return { source: `${run.head_branch} ${run.head_sha.slice(0, 8)}`, build: `--run ${runId}`, files: artifacts }
}

function packageError(shell: string, downloads: Awaited<ReturnType<typeof runnerDownloads>>) {
  for (const os of shell === 'sh' ? ['darwin', 'linux'] : ['windows']) {
    for (const arch of ['amd64', 'arm64']) {
      const target = `${os}-${arch}`
      const name = releaseTag ? `${runner}-${target}.${os === 'windows' ? 'zip' : 'tar.gz'}` : `runner-${target}`
      const file = downloads.files.find(item => item.name === name)
      if (!file) return `GitHub ${downloads.source} 未提供 ${name}。`
      if (file.expired) return `GitHub Actions 上的 ${name} 已过期。`
    }
  }
}

// Only the runner receives the one-time token. The script and package URLs are public.
function connectCommand(shell: string, core: string, token: string, preset: string, id?: string, build?: string) {
  const quote = (value: string) => `'${value.replaceAll("'", shell === 'sh' ? "'\\''" : "''")}'`
  const flags = `--core ${quote(core)} --token ${quote(token)}${id ? ` --id ${quote(id)}` : preset ? ` --agent ${preset}` : ''}`
  if (!build) return shell === 'sh' ? `${runner} register ${flags} && ${runner} run`
    : `${runner} register ${flags}; if ($LASTEXITCODE -eq 0) { ${runner} run }`
  const script = quote(`${core}/install.${shell}`)
  return shell === 'sh' ? `curl -fsSL ${script} | sh -s -- ${build} ${flags}`
    : `& ([scriptblock]::Create((curl.exe -fsSL ${script} | Out-String))) ${build} ${flags}`
}

function RunnerStart() {
  const { data } = useQuery(tunnelQuery)
  const setup = useQuery({ queryKey: setupKey, queryFn: getSetup })
  const address = coreOrigin(publicAddress(data, setup.data?.settings) ?? '')
  const [shell, setShell] = useState('sh')
  const program = shell === 'sh' ? `~/.opengamebox/bin/${runner}` : shell === 'ps1' ? `& "$HOME\\.opengamebox\\bin\\${runner}.exe"` : runner
  return <div className="register-command">
    <span className="faint">已注册，在 runner 所在的机器上启动：</span>
    <Choice label="启动方式" value={shell} onChange={setShell} options={[...runnerShells, { value: 'path', label: '已在 PATH' }]} />
    <CopyLine text={`${program} run`} />
    {address && <>
      <span className="faint">如果公开地址变了，这次启动改用新地址，无需重新注册：</span>
      {loopback(address) && <span className="runner-note">{localRunnerHint}</span>}
      {privateNetwork(address) && <span className="runner-note">{privateRunnerHint}</span>}
      <CopyLine text={`${program} run --core ${address}`} />
    </>}
  </div>
}

function RunnerInstructions({ token, hint, id }: { token: string; hint: string; id?: string }) {
  const setup = useQuery({ queryKey: setupKey, queryFn: getSetup })
  const tunnel = useQuery(tunnelQuery)
  const [shell, setShell] = useState('sh')
  const [installed, setInstalled] = useState(false)
  const downloads = useQuery({ queryKey: ['runner-downloads'], queryFn: runnerDownloads, staleTime: Infinity, enabled: !installed })
  const [preset, setPreset] = useState('')
  const [where, setWhere] = useState<'same' | 'other'>(loopback(location.origin) ? 'same' : 'other')
  const [address, setAddress] = useState<string>()
  const published = publicAddress(tunnel.data, setup.data?.settings)
  const remote = published || (!loopback(location.origin) && !location.hostname.endsWith('.trycloudflare.com') ? location.origin : '')
  const value = address ?? (where === 'same' ? setup.data?.localCore : remote) ?? ''
  const core = coreOrigin(value)
  const local = loopback(core || value)
  const valid = core && (where === 'same' || !local)
  const unavailable = downloads.isError ? `无法读取 GitHub 构建：${downloads.error.message}` : downloads.data && packageError(shell, downloads.data)
  return <>
    <b>连接机器</b>
    <div className="runner-options">
      <Choice label="runner 位置" value={where} onChange={value => { setWhere(value); setAddress(undefined) }} options={[
        { value: 'same', label: '主核心所在机器' }, { value: 'other', label: '另一台机器' },
      ]} />
      {!id && <Picker label="注册 Agent" value={preset} groups={[{ options: runnerPresets }]} onChange={setPreset}>
        {runnerPresets.find(item => item.value === preset)!.label}
      </Picker>}
    </div>
    <input className="inline-input" aria-label="runner 连接地址" placeholder="https://studio.example.com"
      value={value} onChange={event => setAddress(event.target.value)} />
    {local && <span className="runner-note" role="status">{localRunnerHint}</span>}
    {privateNetwork(core) && <span className="runner-note" role="status">{privateRunnerHint}</span>}
    {where === 'same' && <span className="faint">Docker 端口有映射时，请填宿主机上的实际地址。</span>}
    {where === 'other' && published && !loopback(published) && core !== published &&
      <button type="button" className="tool-button" onClick={() => setAddress(published)}>使用公开链接</button>}
    {where === 'other' && !valid && (!published || loopback(published)) && (setup.data?.completed
      ? <TunnelPrompt title="这台机器还没有公开链接" purpose="要在别的机器上注册 runner" />
      : <span className="runner-note">{tunnel.data?.note ?? '可先到下一步开启公开链接，再回来注册。'}</span>)}
    {!core && <span className="runner-note">请填写 runner 能访问的 HTTP 或 HTTPS 地址，包含端口，不带路径。</span>}
    {core.endsWith('.trycloudflare.com') && <span className="runner-note">这是临时地址。隧道重启后用 run --core 指定新地址，常驻服务建议使用固定地址。</span>}
    {preset === 'deepseek' && <span className="faint">在 runner 上安装 dsh，并在本机登录或设置 DEEPSEEK_API_KEY。不要把 Key 填进注册命令。</span>}
    {valid && <>
      <div className="runner-options runner-platform">
        <span>在目标机器上运行</span>
        <Choice label="runner 平台" value={shell} onChange={setShell} options={runnerShells} />
      </div>
      {!installed && downloads.isPending ? <span className="faint" role="status">正在读取 GitHub 构建…</span>
        : !installed && unavailable ? <span className="error" role="alert">{unavailable}</span>
        : <>
          <CopyLine key={`${shell}:${installed}:${core}:${preset}`} text={connectCommand(shell, core, token, preset, id, installed ? undefined : downloads.data!.build)} />
          <span className="runner-scope"><Info size={14} />{hint}</span>
          {!installed && <span className="faint">自动识别 x64 或 ARM64，从 GitHub 下载 <code>{downloads.data!.source}</code>，安装到 <code>~/.opengamebox/bin</code> 并在前台启动。请先准备 Git、Node.js 24 和 Agent{shell === 'sh' && (releaseTag ? '，以及 tar' : '，以及 tar 和 unzip')}。</span>}
        </>}
      <button type="button" className="file-link" onClick={() => setInstalled(!installed)}>
        {installed ? '改为自动安装 runner' : '使用 PATH 中已有的 runner'}
      </button>
    </>}
  </>
}

// RegisterPrompt says what a registered machine will work for, next to the button that issues its command.
function RegisterPrompt({ title, note, pending, onIssue }: { title?: string; note: string; pending: boolean; onIssue: () => void }) {
  return <div className="register-prompt">
    <div>{title && <b>{title}</b>}<small>{note}</small></div>
    <button type="button" className="tool-button" disabled={pending} onClick={onIssue}>
      <md-ripple aria-hidden="true" /><SquareTerminal size={16} />{pending ? '正在生成…' : '生成注册命令'}
    </button>
  </div>
}

// ScopedRunner gives a one-time command that registers a runner for the author, an org or a project.
export function ScopedRunner({ title, note, hint, issue }: { title?: string; note: string; hint: string; issue: () => Promise<{ token: string }> }) {
  const token = useMutation({ mutationFn: issue })
  return <div className="register-command">
    {token.data ? <RunnerInstructions token={token.data.token} hint={hint} />
      : <RegisterPrompt title={title} note={note} pending={token.isPending} onIssue={() => token.mutate()} />}
    {token.isError && <p className="error">{token.error.message}</p>}
  </div>
}

const scopeLabel = { org: '组织专用', project: '项目专用', personal: '个人' } as const

// Merge the freshly registered Harness into the form, preserving edits to other entries.
function RegisterCommand({ id, harnesses, onChange }: { id?: string; harnesses: SetupHarness[]; onChange: (harnesses: SetupHarness[]) => void }) {
  const client = useQueryClient()
  const issue = useMutation({ mutationFn: async () => {
    const known = (await getSetup()).settings.harnesses.map(item => item.id)
    return { token: (await createHarnessToken()).token, known }
  } })
  const setup = useQuery({ queryKey: [...setupKey, 'registration', issue.data?.token], queryFn: getSetup, enabled: issue.isSuccess && !id, refetchInterval: registrationPoll })
  useEffect(() => {
    const fresh = setup.data?.settings.harnesses.filter(item => !issue.data!.known.includes(item.id)) ?? []
    if (fresh.length === 0) return
    onChange([...harnesses.map(item => fresh.find(added => added.id === item.id) ?? item), ...fresh.filter(added => !harnesses.some(item => item.id === added.id))])
    client.setQueryData(setupKey, setup.data)
    client.invalidateQueries({ queryKey: harnessesKey })
    issue.reset()
  }, [setup.data])
  return <div className="register-command">
    {issue.data ? <RunnerInstructions id={id} token={issue.data.token} hint={id
      ? '命令只能用一次。请在原机器上执行，保留已配置的 Agent。'
      : '命令只能注册一台机器，注册的 runner 供整个实例使用。'} />
      : <RegisterPrompt pending={issue.isPending} onIssue={() => issue.mutate()} {...id
        ? { title: '等待这台机器注册', note: '在原机器上运行命令，已配置的 Agent 会保留。' }
        : { title: say('连接一台机器', '连接一台电脑'), note: say('在要连接的机器上运行一条命令，注册的 runner 供整个实例使用。', '在装有 AI 的那台电脑上运行一条命令。') }} />}
    {issue.isError && <p className="error">{issue.error.message}</p>}
    {setup.isError && <p className="error">{setup.error.message}</p>}
  </div>
}

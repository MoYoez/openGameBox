import { useEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import '@material/web/ripple/ripple.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Check, ChevronDown, Copy, Download, KeyRound, Plus, Server, SquareTerminal, Trash2, X } from 'lucide-react'
import { createDeployKey, createHarnessToken, getSetup, harnessesKey, installGVisor, setupKey, tunnelQuery } from './api'
import { BuildDetails } from './BuildDetails'
import { Choice } from './controls'
import { Picker } from './Picker'
import { RemoteAccess } from './RemoteAccess'
import { loopback } from './address'
import { TunnelPrompt } from './TunnelPrompt'
import type { AgentPreset, GVisorStatus, Harness, Sandbox, SetupAgent, SetupHarness } from './api'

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

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="setting-row"><span className="setting-label">{label}</span>{children}</div>
}

function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return <div className="copy-line">
    <code>{text}</code>
    <button type="button" className="icon-action small" aria-label="复制" data-tip={copied ? '已复制' : '复制'}
      onClick={() => navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) })}>
      <md-ripple aria-hidden="true" />{copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  </div>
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
  const label = !harness ? '正在读取' : !harness.registered ? '等待注册' : !harness.online ? '等待 runner 启动'
    : harness.probing ? '探测中' : error ? '探测失败' : warning ? '部分模型不可用' : ready ? '已就绪' : '尚未探测'
  return { live, ready, label, error, warning }
}

function AgentCard({ agent, status, harnessId, sandboxes, gvisor, onChange, onRemove }: {
  agent: SetupAgent
  status: ReturnType<typeof agentStatus>
  harnessId: string
  sandboxes: Sandbox[]
  gvisor?: GVisorStatus
  onChange: (agent: SetupAgent) => void
  onRemove: () => void
}) {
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
  return <><details className="agent-card" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <Bot size={16} /><b>{agent.name || '未命名 Agent'}</b>
      <span className="chip">{sandboxLabel[agent.sandbox]}</span>
      <span className="live-dot" data-live={status.ready ? 'open' : undefined}>{status.label}</span>
      <button type="button" className="icon-action small" aria-label="删除 Agent" data-tip="删除 Agent" onClick={event => { event.preventDefault(); onRemove() }}>
        <md-ripple aria-hidden="true" /><Trash2 size={14} />
      </button>
      <ChevronDown size={14} className="run-caret" />
    </summary>
    <div className="agent-body">
      <Row label="Agent"><Choice label="Agent" value={agent.preset} onChange={preset => onChange({ ...newAgent(preset), sandbox: preset === 'custom' ? 'local' : agent.sandbox })}
        options={(Object.keys(presets) as AgentPreset[]).map(key => ({ value: key, label: presets[key].label }))} /></Row>
      {agent.preset === 'custom' && <div className="setup-row">
        <Field label="ID"><input value={agent.id} required pattern="[a-z0-9-]+" onChange={event => onChange({ ...agent, id: event.target.value })} /></Field>
        <Field label="ACP 启动命令"><input className="mono" required value={agent.command.join(' ')} placeholder="npx -y your-acp-adapter"
          onChange={event => onChange({ ...agent, command: event.target.value.split(' ').filter(Boolean) })} /></Field>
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
    {status.error && <p className="error probe-error">{status.error}</p>}
    {status.warning && <p className="runner-note">{status.warning}可在对话框中选择其他可用模型。</p>}
  </>
}

export function HarnessStep({ harnesses, live, localRunner, showBuild, onChange }: {
  harnesses: SetupHarness[]
  live: Harness[]
  localRunner: string
  showBuild?: boolean
  onChange: (harnesses: SetupHarness[]) => void
}) {
  const update = (index: number, value: SetupHarness) => onChange(harnesses.map((item, at) => at === index ? value : item))
  return <>
    <h2>Agent 与 Harness</h2>
    <p className="faint">在 Agent 所在的机器上注册并启动 runner。连接后，只有通过探测的 Agent 才能接收制作任务。</p>
    {harnesses.map((harness, index) => {
      const status = live.find(item => item.id === harness.id)
      // Agents installed on the Harness's machine that this Harness does not run yet.
      const found = (status?.installed ?? []).filter(preset => !harness.agents.some(agent => agent.preset === preset))
      return <section key={index} className="harness-card">
        <header>
          <Server size={16} />
          <input className="inline-input title" value={harness.name} required placeholder="Harness 名称" aria-label="Harness 名称"
            onChange={event => update(index, { ...harness, name: event.target.value })} />
          {status?.scope && <span className="chip">{scopeLabel[status.scope.kind]}</span>}
          <span className="live-dot" data-live={status?.online ? 'open' : undefined}>{status?.online ? status.platform : status?.registered ? '已注册，离线' : status ? '未注册' : '正在读取'}</span>
          {harness.id !== localRunner && <button type="button" className="icon-action small" aria-label="删除 Harness" data-tip="删除 Harness" onClick={() => onChange(harnesses.filter((_, at) => at !== index))}>
            <md-ripple aria-hidden="true" /><Trash2 size={14} />
          </button>}
        </header>
        {showBuild && status?.build && <BuildDetails build={status.build} />}
        {status && !status.online && (status.registered
          ? <RunnerStart />
          : <RegisterCommand id={harness.id} harnesses={harnesses} onChange={onChange} />)}
        {status?.online && !status.probing && !status.agents.length && <p className="register-hint runner-note">runner 已连接，尚无就绪的 Agent。</p>}
        {harness.agents.map((agent, at) => <AgentCard key={at} agent={agent} status={agentStatus(status, agent.id)} harnessId={harness.id} sandboxes={status?.sandboxes ?? ['local']} gvisor={status?.gvisor}
          onChange={value => update(index, { ...harness, agents: harness.agents.map((item, i) => i === at ? value : item) })}
          onRemove={() => update(index, { ...harness, agents: harness.agents.filter((_, i) => i !== at) })} />)}
        {found.length > 0 && <div className="found-agents">
          <span>这台机器上已安装</span>
          {found.map(preset => <button key={preset} type="button" className="tool-button" data-tip={`添加 ${presets[preset].label}`}
            onClick={() => update(index, { ...harness, agents: [...harness.agents, newAgent(preset)] })}>
            <md-ripple aria-hidden="true" /><Plus size={14} />{presets[preset].label}
          </button>)}
        </div>}
        <button type="button" className="add-button" onClick={() => update(index, { ...harness, agents: [...harness.agents, newAgent('codex')] })}>
          <md-ripple aria-hidden="true" /><Plus size={14} />添加 Agent
        </button>
      </section>
    })}
    <RegisterCommand harnesses={harnesses} onChange={onChange} />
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

const runnerPlatforms = [
  { value: 'linux-amd64', label: 'Linux x64' }, { value: 'linux-arm64', label: 'Linux ARM64' },
  { value: 'windows-amd64', label: 'Windows x64' }, { value: 'windows-arm64', label: 'Windows ARM64' },
  { value: 'darwin-arm64', label: 'macOS Apple Silicon' }, { value: 'darwin-amd64', label: 'macOS Intel' },
]
const runnerPresets = [
  { value: '', label: '自动检测' }, { value: 'deepseek', label: 'DeepSeek' },
  { value: 'codex', label: 'Codex' }, { value: 'claude-code', label: 'Claude Code' },
]
const releases = 'https://github.com/MoYoez/openGameBox/releases'
const runner = 'opengamebox-runner'
const localRunnerHint = '这是本地地址，指向运行命令的机器。只有 runner 和主核心在同一台机器上时才能用。'

function RunnerStart() {
  const { data } = useQuery(tunnelQuery)
  return <div className="register-command">
    <span className="faint">已注册，在 runner 所在的机器上启动：</span>
    <CopyLine text={`${runner} run`} />
    {data?.publicUrl && <>
      <span className="faint">如果公开地址变了，这次启动改用新地址，无需重新注册：</span>
      {loopback(data.publicUrl) && <span className="runner-note">{localRunnerHint}</span>}
      <CopyLine text={`${runner} run --core ${data.publicUrl}`} />
    </>}
  </div>
}

function coreOrigin(address: string) {
  const url = URL.parse(address)
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.pathname !== '/' || url.username || url.password || url.search || url.hash) return ''
  return url.origin
}

function RunnerInstructions({ token, hint, id }: { token: string; hint: string; id?: string }) {
  const setup = useQuery({ queryKey: setupKey, queryFn: getSetup })
  const tunnel = useQuery(tunnelQuery)
  const [platform, setPlatform] = useState(runnerPlatforms[0].value)
  const [preset, setPreset] = useState('')
  const [where, setWhere] = useState<'same' | 'other'>(loopback(location.origin) ? 'same' : 'other')
  const [address, setAddress] = useState<string>()
  const remote = setup.data?.settings.shareUrl || (!loopback(location.origin) && !location.hostname.endsWith('.trycloudflare.com') ? location.origin : '')
  const value = address ?? (where === 'same' ? setup.data?.localCore : remote) ?? ''
  const core = coreOrigin(value)
  const local = loopback(core || value)
  const valid = core && (where === 'same' || !local)
  const file = `${runner}-${platform}.${platform.startsWith('windows') ? 'zip' : 'tar.gz'}`
  const release = import.meta.env.VITE_RELEASE_TAG
  const download = release ? `${releases}/download/${release}/${file}` : releases
  return <>
    <b>1. 下载 runner</b>
    <div className="runner-options">
      <Picker label="runner 平台" value={platform} groups={[{ options: runnerPlatforms }]} onChange={setPlatform}>
        {runnerPlatforms.find(item => item.value === platform)!.label}
      </Picker>
      <a className="tool-button" href={download} target="_blank" rel="noreferrer"><Download size={14} />{release ? '下载' : '查看发行包'}</a>
    </div>
    <span className="faint">解压 <code>{file}</code>，把可执行文件放到 PATH，准备好 Git、Node.js 和 Agent。</span>
    <b>2. 注册到主核心</b>
    <span className="faint">{hint}</span>
    <Choice label="runner 位置" value={where} onChange={value => { setWhere(value); setAddress(undefined) }} options={[
      { value: 'same', label: '主核心所在机器' }, { value: 'other', label: '另一台机器' },
    ]} />
    <input className="inline-input" aria-label="runner 连接地址" placeholder="https://studio.example.com"
      value={value} onChange={event => setAddress(event.target.value)} />
    {local && <span className="runner-note" role="status">{localRunnerHint}</span>}
    {where === 'same' && <span className="faint">Docker 端口有映射时，请填宿主机上的实际地址。</span>}
    {where === 'other' && tunnel.data?.publicUrl && core !== tunnel.data.publicUrl &&
      <button type="button" className="tool-button" onClick={() => setAddress(tunnel.data!.publicUrl)}>使用公开链接</button>}
    {where === 'other' && !valid && !tunnel.data?.publicUrl && (setup.data?.completed
      ? <TunnelPrompt title="这台机器还没有公开链接" purpose="要在别的机器上注册 runner" />
      : <span className="runner-note">{tunnel.data?.note ?? '可先到下一步开启公开链接，再回来注册。'}</span>)}
    {!core && <span className="runner-note">请填写 runner 能访问的 HTTP 或 HTTPS 地址，包含端口，不带路径。</span>}
    {core.endsWith('.trycloudflare.com') && <span className="runner-note">这是临时地址。隧道重启后用 run --core 指定新地址，常驻服务建议使用固定地址。</span>}
    {!id && <div className="runner-options"><span>注册 Agent</span>
      <Picker label="注册 Agent" value={preset} groups={[{ options: runnerPresets }]} onChange={setPreset}>
        {runnerPresets.find(item => item.value === preset)!.label}
      </Picker>
    </div>}
    {preset === 'deepseek' && <span className="faint">在 runner 上安装 dsh，并在本机登录或设置 DEEPSEEK_API_KEY。不要把 Key 填进注册命令。</span>}
    {valid && <CopyLine text={`${runner} register --core ${core} --token ${token}${id ? ` --id ${id}` : preset ? ` --agent ${preset}` : ''}`} />}
    <b>3. 启动 runner</b>
    <CopyLine text={`${runner} run`} />
    {platform.startsWith('linux') && <span className="faint">Linux 常驻可用 <code>{runner} service install</code>，从本机文件加载变量时加 <code>--env-file 路径</code>。</span>}
  </>
}

// ScopedRunner gives a one-time command that registers a runner for the author, an org or a project.
export function ScopedRunner({ hint, issue }: { hint: string; issue: () => Promise<{ token: string }> }) {
  const token = useMutation({ mutationFn: issue })
  return <div className="register-command">
    {token.data ? <RunnerInstructions token={token.data.token} hint={hint} /> : <button type="button" className="tool-button" disabled={token.isPending} onClick={() => token.mutate()}>
      <md-ripple aria-hidden="true" /><SquareTerminal size={14} />{token.isPending ? '正在生成…' : '生成注册命令'}
    </button>}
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
      ? '在原机器上执行一次，保留已配置的 Agent。'
      : '在 Agent 所在的机器上运行一次。注册成功后，继续执行启动命令。'} />
      : <button type="button" className="tool-button" disabled={issue.isPending} onClick={() => issue.mutate()}>
      <md-ripple aria-hidden="true" /><SquareTerminal size={14} />{issue.isPending ? '正在生成…' : id ? '生成注册命令' : '用命令注册 Harness'}
    </button>}
    {issue.isError && <p className="error">{issue.error.message}</p>}
    {setup.isError && <p className="error">{setup.error.message}</p>}
  </div>
}

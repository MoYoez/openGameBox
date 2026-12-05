import { useState } from 'react'
import type { ReactNode } from 'react'
import '@material/web/ripple/ripple.js'
import { useMutation } from '@tanstack/react-query'
import { Bot, Check, ChevronDown, Copy, KeyRound, Plus, Server, Trash2 } from 'lucide-react'
import { createDeployKey, permissionLabel, permissionModes } from './api'
import { Choice } from './controls'
import { Picker } from './Picker'
import type { AgentPreset, Harness, Sandbox, SetupAgent, SetupHarness } from './api'

const presets: Record<AgentPreset, { label: string; command: string[] }> = {
  codex: { label: 'Codex', command: ['npx', '-y', '@agentclientprotocol/codex-acp@2.12.1'] },
  'claude-code': { label: 'Claude Code', command: ['npx', '-y', '@agentclientprotocol/claude-agent-acp@0.113.0'] },
  deepseek: { label: 'DeepSeek Harness', command: ['dsh', '--profile', 'acp'] },
  custom: { label: '自定义', command: [] },
}
const sandboxLabel = { local: '本机', docker: 'Docker', isolated: 'gVisor', remote: '远程' } as const

const newAgent = (preset: AgentPreset): SetupAgent => ({
  id: preset === 'custom' ? '' : preset, name: presets[preset].label, preset, command: presets[preset].command,
  sandbox: 'local', permission: 'ask', modes: { plan: '', execute: '' },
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

function AgentCard({ agent, live, sandboxes, onChange, onRemove }: {
  agent: SetupAgent
  live?: Harness['agents'][number]
  sandboxes: Sandbox[]
  onChange: (agent: SetupAgent) => void
  onRemove: () => void
}) {
  const modes = live?.modes ?? []
  const [open, setOpen] = useState(!agent.modes.plan)
  const modeOptions = modes.map(mode => ({ value: mode.id, label: mode.name }))
  return <details className="agent-card" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <Bot size={16} /><b>{agent.name || '未命名 Agent'}</b>
      <span className="chip">{sandboxLabel[agent.sandbox]}</span>
      <span className="chip">{permissionLabel[agent.permission]}</span>
      {live ? <span className="live-dot" data-live="open">已就绪</span> : <span className="live-dot">等待 Harness</span>}
      <button type="button" className="icon-action small" aria-label="删除 Agent" data-tip="删除 Agent" onClick={event => { event.preventDefault(); onRemove() }}>
        <md-ripple aria-hidden="true" /><Trash2 size={14} />
      </button>
      <ChevronDown size={14} className="run-caret" />
    </summary>
    <div className="agent-body">
      <Row label="Agent"><Choice label="Agent" value={agent.preset} onChange={preset => onChange({ ...newAgent(preset), sandbox: preset === 'custom' ? 'local' : agent.sandbox, permission: agent.permission })}
        options={(Object.keys(presets) as AgentPreset[]).map(key => ({ value: key, label: presets[key].label }))} /></Row>
      {agent.preset === 'custom' && <div className="setup-row">
        <Field label="ID"><input value={agent.id} required pattern="[a-z0-9-]+" onChange={event => onChange({ ...agent, id: event.target.value })} /></Field>
        <Field label="ACP 启动命令"><input className="mono" required value={agent.command.join(' ')} placeholder="npx -y your-acp-adapter"
          onChange={event => onChange({ ...agent, command: event.target.value.split(' ').filter(Boolean) })} /></Field>
      </div>}
      <Row label="名称"><input className="inline-input" value={agent.name} required onChange={event => onChange({ ...agent, name: event.target.value })} /></Row>
      <Row label="运行环境"><Choice label="运行环境" value={agent.sandbox} onChange={sandbox => onChange({ ...agent, sandbox, remote: sandbox === 'remote' ? agent.remote ?? { host: '', port: 22, user: '', workDir: '~/opengamebox' } : undefined })} options={[
        { value: 'local', label: '本机' },
        { value: 'docker', label: 'Docker', disabled: agent.preset === 'custom' || !sandboxes.includes('docker'), tip: agent.preset === 'custom' ? '自定义命令在本机运行' : sandboxes.includes('docker') ? '在普通容器里运行' : '这台机器没有检测到 Docker 或 Podman' },
        { value: 'isolated', label: 'gVisor', disabled: agent.preset === 'custom' || !sandboxes.includes('isolated'), tip: agent.preset === 'custom' ? '自定义命令在本机运行' : sandboxes.includes('isolated') ? '在 gVisor 容器里运行，隔离更强' : '这台机器没有检测到 runsc' },
        { value: 'remote', label: '远程服务器', tip: '通过 SSH 在另一台服务器上运行' },
      ]} /></Row>
      {agent.sandbox === 'remote' && agent.remote && <div className="setting-fields remote-fields">
        <div className="setup-row">
          <Field label="主机"><input required value={agent.remote.host} placeholder="build.example.com" onChange={event => onChange({ ...agent, remote: { ...agent.remote!, host: event.target.value } })} /></Field>
          <Field label="端口"><input required type="number" value={agent.remote.port} onChange={event => onChange({ ...agent, remote: { ...agent.remote!, port: Number(event.target.value) } })} /></Field>
          <Field label="用户"><input required value={agent.remote.user} placeholder="deploy" onChange={event => onChange({ ...agent, remote: { ...agent.remote!, user: event.target.value } })} /></Field>
        </div>
        <Field label="工作目录"><input required className="mono" value={agent.remote.workDir} onChange={event => onChange({ ...agent, remote: { ...agent.remote!, workDir: event.target.value } })} /></Field>
        <DeployKey />
      </div>}
      <Row label="最高权限"><Choice label="最高权限" value={agent.permission} onChange={permission => onChange({ ...agent, permission })}
        options={permissionModes.map(key => ({ value: key, label: permissionLabel[key] }))} /></Row>
      {agent.preset === 'custom' && <Row label="方案格式"><Choice label="方案格式" value={agent.planFormat ?? 'acp'} options={[{ value: 'acp', label: 'ACP 步骤' }, { value: 'json', label: 'JSON 步骤' }]} onChange={planFormat => onChange({ ...agent, planFormat })} /></Row>}
      {modes.length > 0 ? <>
        <Row label="规划模式"><Choice label="规划模式" value={agent.modes.plan} options={modeOptions} onChange={plan => onChange({ ...agent, modes: { ...agent.modes, plan } })} /></Row>
        <Row label="执行模式"><Choice label="执行模式" value={agent.modes.execute} options={modeOptions} onChange={execute => onChange({ ...agent, modes: { ...agent.modes, execute } })} /></Row>
      </> : <Row label="模式"><span className="faint">{live ? '该 Agent 没有上报可切换的模式。' : '保存并探测后，可以选择这个 Agent 提供的模式。'}</span></Row>}
      {live?.options.map(option => <Row key={option.id} label={option.name}>
        <Picker label={option.name} className="option-picker" value={agent.options?.[option.id] ?? option.current}
          onChange={value => onChange({ ...agent, options: { ...agent.options, [option.id]: value } })}
          groups={[...new Set(option.values.map(item => item.group))].map(group => ({
            label: group, options: option.values.filter(item => item.group === group).map(item => ({ value: item.value, label: item.name, detail: item.description })),
          }))}>
          {option.values.find(item => item.value === (agent.options?.[option.id] ?? option.current))!.name}
        </Picker>
      </Row>)}
    </div>
  </details>
}

export function HarnessStep({ harnesses, live, onChange }: { harnesses: SetupHarness[]; live: Harness[]; onChange: (harnesses: SetupHarness[]) => void }) {
  const update = (index: number, value: SetupHarness) => onChange(harnesses.map((item, at) => at === index ? value : item))
  return <>
    <h2>Agent 与 Harness</h2>
    <p className="faint">Harness 装在 Agent 所在的机器上，用一条命令启动并连回这里。连上后会报告这台机器支持的运行环境和每个 Agent 的模式。</p>
    {harnesses.map((harness, index) => {
      const status = live.find(item => item.id === harness.id)
      // Agents installed on the Harness's machine that this Harness does not run yet.
      const found = (status?.installed ?? []).filter(preset => !harness.agents.some(agent => agent.preset === preset))
      return <section key={index} className="harness-card">
        <header>
          <Server size={16} />
          <input className="inline-input title" value={harness.name} required placeholder="Harness 名称" aria-label="Harness 名称"
            onChange={event => update(index, { ...harness, name: event.target.value })} />
          <input className="inline-input mono id" value={harness.id} required pattern="[a-z0-9-]+" placeholder="id" aria-label="Harness ID"
            onChange={event => update(index, { ...harness, id: event.target.value })} />
          <span className="live-dot" data-live={status?.online ? 'open' : undefined}>{status?.online ? status.platform ?? '在线' : '未连接'}</span>
          <button type="button" className="icon-action small" aria-label="删除 Harness" data-tip="删除 Harness" onClick={() => onChange(harnesses.filter((_, at) => at !== index))}>
            <md-ripple aria-hidden="true" /><Trash2 size={14} />
          </button>
        </header>
        {harness.id && !status?.online && <CopyLine text={`opengamebox-harness --core ${location.origin} --id ${harness.id}`} />}
        {harness.agents.map((agent, at) => <AgentCard key={at} agent={agent} live={status?.agents.find(item => item.id === agent.id)} sandboxes={status?.sandboxes ?? ['local']}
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
    <button type="button" className="add-button outer" onClick={() => onChange([...harnesses, { id: '', name: '', agents: [newAgent('codex')] }])}>
      <md-ripple aria-hidden="true" /><Plus size={14} />添加 Harness
    </button>
  </>
}

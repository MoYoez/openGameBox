import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import '@material/web/button/filled-button.js'
import '@material/web/ripple/ripple.js'
import { Check } from 'lucide-react'
import { linkFields, localLinkHint, loopback, privateLinkHint, privateNetwork, publicLink } from './address'
import type { PublicLink } from './address'
import { agentStatus, HarnessStep } from './SetupAgents'
import { TunnelError, TunnelHelp } from './TunnelHelp'
import { ForwardedAddress } from './TunnelPrompt'
import { Choice, Switch } from './controls'
import { createAdmin, finishSetup, harnessesKey, harnessStatus, listHarnesses, meKey, saveSetup, setupKey, tunnelQuery } from './api'
import type { OwnTunnel, SetupSettings, SetupState } from './api'

const steps = ['管理员', '登录方式', 'Agent', '公开链接', '完成'] as const
const harnessPoll = 3000

const loginPlugins: { id: string; label: string; hint: string; fields: { key: string; label: string; secret?: boolean; placeholder?: string }[] }[] = [
  { id: 'auth-github', label: 'GitHub 登录', hint: '用 GitHub OAuth App 登录', fields: [{ key: 'clientId', label: 'Client ID' }, { key: 'clientSecret', label: 'Client Secret', secret: true }] },
  { id: 'auth-oidc', label: '通用 OIDC', hint: '对接企业身份服务，如 Keycloak、Authentik', fields: [{ key: 'issuer', label: 'Issuer', placeholder: 'https://login.example.com' }, { key: 'clientId', label: 'Client ID' }, { key: 'clientSecret', label: 'Client Secret', secret: true }] },
]

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>
}

export function SetupWizard({ state }: { state: SetupState }) {
  const client = useQueryClient()
  const [step, setStep] = useState(state.hasAdmin ? 1 : 0)
  const [settings, setSettings] = useState<SetupSettings>(state.settings)
  const [link, setLink] = useState<PublicLink>(() => publicLink(state.settings))
  const [admin, setAdmin] = useState({ name: '', email: '', password: '' })
  const harnesses = useQuery({ queryKey: harnessesKey, queryFn: () => listHarnesses(), enabled: step === 2 || step === 4, refetchInterval: harnessPoll })
  const agents = settings.harnesses.flatMap<{ id: string; name: string; ready: boolean; label: string; error?: string; warning?: string }>(harness => {
    const live = harnesses.data?.find(item => item.id === harness.id)
    if (!harness.agents.length) return [{ id: harness.id, name: harness.name, ready: false, label: live ? harnessStatus(live) : '正在读取' }]
    return harness.agents.map(agent => ({ id: `${harness.id}/${agent.id}`, name: `${agent.name}（${harness.name}）`, ...agentStatus(live, agent.id) }))
  })
  const ready = agents.some(item => item.ready) && !harnesses.isError
  const signUp = useMutation({ mutationFn: () => createAdmin(admin), onSuccess: author => { client.setQueryData(meKey, author); client.setQueryData(setupKey, { ...state, hasAdmin: true }) } })
  const save = useMutation({ mutationFn: (advance: boolean) => saveSetup(step === 3 ? { ...settings, ...linkFields(link) } : settings, !advance), onSuccess: (next, advance) => {
    client.setQueryData([...setupKey, 'admin'], next)
    client.setQueryData(setupKey, next)
    client.invalidateQueries({ queryKey: harnessesKey })
    if (step === 3) {
      setSettings(next.settings)
      setLink(publicLink(next.settings))
      client.invalidateQueries({ queryKey: tunnelQuery.queryKey })
    }
    if (advance) setStep(step + 1)
  } })
  const finish = useMutation({ mutationFn: finishSetup, onSuccess: next => { client.setQueryData(setupKey, next); client.invalidateQueries({ queryKey: meKey }) } })
  const plugin = (id: string) => settings.plugins[id] ?? { enabled: false, config: {} }
  const setPlugin = (id: string, value: SetupSettings['plugins'][string]) => setSettings({ ...settings, plugins: { ...settings.plugins, [id]: value } })
  const next = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); if (step === 0) signUp.mutate(); else if (step < 4) save.mutate(true) }
  const failure = signUp.error ?? save.error ?? finish.error

  return <section className="setup" aria-labelledby="setup-title">
    <h1 id="setup-title">设置 openGameBox</h1>
    <p className="login-note">第一次启动，先把这个实例配置好。每一步都会立即保存，之后也可以回来修改。</p>
    <ol className="setup-steps">
      {steps.map((label, index) => <li key={label} data-state={index < step ? 'done' : index === step ? 'current' : undefined}>
        <span>{index < step ? <Check size={12} /> : index + 1}</span>{label}
      </li>)}
    </ol>
    <form className="setup-card" onSubmit={next}>
      {step === 0 && <>
        <h2>创建管理员</h2>
        <p className="faint">管理员用邮箱和密码登录，可以管理成员和这些设置。头像默认使用该邮箱的 Gravatar。</p>
        <Field label="名称"><input value={admin.name} required maxLength={40} onChange={event => setAdmin({ ...admin, name: event.target.value })} /></Field>
        <Field label="邮箱"><input type="email" value={admin.email} required autoComplete="email" onChange={event => setAdmin({ ...admin, email: event.target.value })} /></Field>
        <Field label="密码"><input type="password" value={admin.password} required autoComplete="new-password" onChange={event => setAdmin({ ...admin, password: event.target.value })} /></Field>
      </>}
      {step === 1 && <>
        <h2>登录方式</h2>
        <div className="setting-list">
          <div className="setting-item"><div><b>账号密码</b><small>本地账号，始终开启</small></div><Switch checked disabled label="账号密码" /></div>
          {loginPlugins.map(item => <div key={item.id} className="setting-block">
            <div className="setting-item">
              <div><b>{item.label}</b><small>{item.hint}</small></div>
              <Switch checked={plugin(item.id).enabled} label={item.label} onChange={enabled => setPlugin(item.id, { ...plugin(item.id), enabled })} />
            </div>
            {plugin(item.id).enabled && <div className="setting-fields">{item.fields.map(field => <Field key={field.key} label={field.label}>
              <input type={field.secret ? 'password' : 'text'} required value={String(plugin(item.id).config[field.key] ?? '')} placeholder={field.placeholder}
                onChange={event => setPlugin(item.id, { ...plugin(item.id), config: { ...plugin(item.id).config, [field.key]: event.target.value } })} />
              {field.key === 'issuer' && loopback(String(plugin(item.id).config.issuer ?? '')) &&
                <span className="runner-note" role="status">这是本地地址，其他设备无法用它访问登录服务。</span>}
              {field.key === 'issuer' && privateNetwork(String(plugin(item.id).config.issuer ?? '')) &&
                <span className="runner-note" role="status">{privateLinkHint}</span>}
            </Field>)}</div>}
          </div>)}
        </div>
      </>}
      {step === 2 && <HarnessStep harnesses={settings.harnesses} live={harnesses.data ?? []} localRunner={settings.localRunner} onChange={value => setSettings({ ...settings, harnesses: value })} />}
      {step === 3 && <>
        <h2>公开试玩链接</h2>
        <p className="faint">临时链接不需要账号，重启后地址会变。已有穿透服务或反向代理时，选「自己的隧道」。</p>
        <TunnelFields link={link} state={state} onChange={value => { setLink(value); save.reset() }} />
      </>}
      {step === 4 && <>
        <h2>确认并完成</h2>
        <dl className="setup-summary">
          <dt>登录方式</dt><dd>{['账号密码', ...loginPlugins.filter(item => plugin(item.id).enabled).map(item => item.label)].join('、')}</dd>
          <dt>Agent</dt><dd>{harnesses.isError ? '状态读取失败' : agents.length === 0 ? '暂未添加' : agents.map(item =>
            <div key={item.id}>{item.name} <span className="live-dot" data-live={item.ready ? 'open' : undefined}>{item.label}</span>
              {item.error && <p className="error probe-error">{item.error}</p>}
              {item.warning && <p className="runner-note">{item.warning}</p>}
            </div>)}</dd>
          <dt>公开链接</dt><dd>{!link ? '不公开' : link.provider === 'quick' ? '匿名临时链接（trycloudflare.com）'
            : link.provider === 'external' ? <>自有穿透：{link.address}{privateNetwork(link.address) && <p className="runner-note">{privateLinkHint}</p>}</> : <>
            {link.provider}，{link.domain || '随机地址'}
            {loopback(link.domain) && <p className="runner-note">{localLinkHint}</p>}
            {privateNetwork(link.domain) && <p className="runner-note">{privateLinkHint}</p>}
          </>}</dd>
        </dl>
        {!ready && <p className="runner-note" role="status">当前没有可用的 Agent。仍可创建游戏、试玩模板，但暂时不能用 AI 制作或新建终端。</p>}
        <p className="faint">登录方式在主核心重启后生效，隧道和 Harness 登记保存后立即生效。</p>
      </>}
      {(step === 2 || step === 4) && harnesses.isError && <p className="error" role="alert">{harnesses.error.message}</p>}
      {failure && (step === 3 ? <TunnelError message={failure.message} provider={link?.provider} /> : <p className="error" role="alert">{failure.message}</p>)}
      <div className="login-actions">
        {step === 2 && <button type="button" className="tool-button" disabled={save.isPending} onClick={() => save.mutate(false)}><md-ripple aria-hidden="true" />保存并探测 Agent</button>}
        {step > 1 && <button type="button" className="tool-button" onClick={() => setStep(step - 1)}><md-ripple aria-hidden="true" />上一步</button>}
        {step === 4 && !ready && <button type="button" className="tool-button" onClick={() => setStep(2)}><md-ripple aria-hidden="true" />返回配置 Agent</button>}
        {step < 4 ? <md-filled-button type="submit" disabled={signUp.isPending || save.isPending}>{step === 0 ? '创建并继续' : '保存并继续'}</md-filled-button>
          : <md-filled-button type="button" disabled={finish.isPending || harnesses.isLoading} onClick={() => finish.mutate()}>{ready ? '进入创作室' : '暂时跳过'}</md-filled-button>}
      </div>
    </form>
  </section>
}

// The wizard and admin page share the same public link editor.
export function TunnelFields({ link, state, onChange }: { link: PublicLink; state: SetupState; onChange: (link: PublicLink) => void }) {
  const mode = !link ? 'none' : link.provider === 'quick' ? 'quick' : 'own'
  const tool = link && link.provider !== 'quick' ? link : undefined
  const own = tool?.provider === 'external' ? undefined : tool
  const set = (change: Partial<OwnTunnel>) => onChange({ ...own!, ...change })
  return <>
    <Choice label="公开方式" value={mode} onChange={next => {
      if (next !== mode) onChange(next === 'none' ? null : next === 'quick' ? { provider: 'quick' } : { provider: 'cloudflared', token: '', domain: '' })
    }}
      options={[{ value: 'quick', label: '匿名临时链接' }, { value: 'own', label: '自己的隧道' }, { value: 'none', label: '不公开' }]} />
    {link?.provider === 'quick' && <div className="tunnel-message faint">使用 Cloudflare 临时链接需要 cloudflared<TunnelHelp provider="quick" /></div>}
    {!link && state.settings.shareUrl && <p className="runner-note">保存后会清空实例的分享地址。自行配置的穿透或反向代理需要手动关闭。</p>}
    {tool && <div className="setting-fields tunnel-fields">
      <div className="tunnel-message">
        <Choice label="隧道工具" value={tool.provider} onChange={provider => {
          if (provider !== tool.provider) onChange(provider === 'external' ? { provider, address: state.settings.shareUrl ?? '' } : { provider, token: '', domain: '' })
        }} options={[{ value: 'cloudflared', label: 'cloudflared' }, { value: 'ngrok', label: 'ngrok' }, { value: 'external', label: '自有穿透' }]} />
        <TunnelHelp key={tool.provider} provider={tool.provider} />
      </div>
      {tool.provider === 'external' && <ForwardedAddress address={tool.address} onChange={address => onChange({ ...tool, address })} localCore={state.localCore} />}
      {own && <>
        {own.provider === 'cloudflared' ? <>
          <Field label="Tunnel Token"><input type="password" required={!own.tokenSet} value={own.token} placeholder={own.tokenSet ? '已保存，不改可留空' : '在 Cloudflare Zero Trust 里创建隧道后复制'}
            onChange={event => set({ token: event.target.value })} /></Field>
          <Field label="对外域名"><input required value={own.domain} placeholder="play.example.com" onChange={event => set({ domain: event.target.value })} /></Field>
        </> : <>
          <Field label="Authtoken"><input type="password" required={!own.tokenSet} value={own.token} placeholder={own.tokenSet ? '已保存，不改可留空' : '在 ngrok 控制台的 Your Authtoken 页面复制'}
            onChange={event => set({ token: event.target.value })} /></Field>
          <Field label="固定域名（可选）"><input value={own.domain ?? ''} placeholder="不填则使用 ngrok 分配的随机地址" onChange={event => set({ domain: event.target.value })} /></Field>
        </>}
        {loopback(own.domain) && <p className="runner-note" role="status">这是本地地址，请填写其他设备能访问的对外域名。</p>}
        {privateNetwork(own.domain) && <p className="runner-note" role="status">{privateLinkHint}</p>}
        <details className="advanced">
          <summary>高级</summary>
          <Field label="自定义启动命令"><input className="mono" value={own.command?.join(' ') ?? ''} placeholder="留空时按上面的配置自动生成"
            onChange={event => set({ command: event.target.value ? event.target.value.split(' ').filter(Boolean) : undefined })} /></Field>
        </details>
      </>}
    </div>}
  </>
}

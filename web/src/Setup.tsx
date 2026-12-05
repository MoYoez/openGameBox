import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import '@material/web/button/filled-button.js'
import '@material/web/ripple/ripple.js'
import { Check } from 'lucide-react'
import { HarnessStep } from './SetupAgents'
import { Choice, Switch } from './controls'
import { createAdmin, finishSetup, harnessesKey, listHarnesses, meKey, saveSetup, setupKey } from './api'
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
  const tunnelMode = !settings.tunnel ? 'none' : settings.tunnel.provider === 'quick' ? 'quick' : 'own'
  const [admin, setAdmin] = useState({ name: '', email: '', password: '' })
  const harnesses = useQuery({ queryKey: harnessesKey, queryFn: listHarnesses, enabled: step === 2, refetchInterval: harnessPoll })
  const signUp = useMutation({ mutationFn: () => createAdmin(admin), onSuccess: author => { client.setQueryData(meKey, author); client.setQueryData(setupKey, { ...state, hasAdmin: true }) } })
  const save = useMutation({ mutationFn: (_advance: boolean) => saveSetup(settings), onSuccess: (next, advance) => {
    client.setQueryData([...setupKey, 'admin'], next)
    client.invalidateQueries({ queryKey: harnessesKey })
    if (advance) setStep(step + 1)
  } })
  const finish = useMutation({ mutationFn: finishSetup, onSuccess: next => { client.setQueryData(setupKey, next); client.invalidateQueries({ queryKey: meKey }) } })
  const plugin = (id: string) => settings.plugins[id] ?? { enabled: false, config: {} }
  const setPlugin = (id: string, value: SetupSettings['plugins'][string]) => setSettings({ ...settings, plugins: { ...settings.plugins, [id]: value } })
  const next = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); if (step === 0) signUp.mutate(); else save.mutate(true) }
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
            </Field>)}</div>}
          </div>)}
        </div>
      </>}
      {step === 2 && <HarnessStep harnesses={settings.harnesses} live={harnesses.data ?? []} onChange={value => setSettings({ ...settings, harnesses: value })} />}
      {step === 3 && <>
        <h2>公开试玩链接</h2>
        <p className="faint">默认用 Cloudflare 的匿名临时隧道，不需要账号，地址在每次启动时随机分配。需要固定地址时，再换成你自己的隧道。</p>
        <Choice label="公开方式" value={tunnelMode} onChange={mode => setSettings({ ...settings, tunnel: mode === 'none' ? null : mode === 'quick' ? { provider: 'quick' } : { provider: 'cloudflared', token: '', domain: '' } })}
          options={[{ value: 'quick', label: '匿名临时链接' }, { value: 'own', label: '自己的隧道' }, { value: 'none', label: '不公开' }]} />
        {settings.tunnel && settings.tunnel.provider !== 'quick' && <div className="setting-fields">
          <Choice label="隧道工具" value={settings.tunnel.provider} onChange={provider => setSettings({ ...settings, tunnel: { provider, token: '', domain: '' } })}
            options={[{ value: 'cloudflared', label: 'cloudflared' }, { value: 'ngrok', label: 'ngrok' }]} />
          {settings.tunnel.provider === 'cloudflared' ? <>
            <Field label="Tunnel Token"><input type="password" required={!settings.tunnel.tokenSet} value={settings.tunnel.token} placeholder={settings.tunnel.tokenSet ? '已保存，不改可留空' : '在 Cloudflare Zero Trust 里创建隧道后复制'}
              onChange={event => setSettings({ ...settings, tunnel: { ...(settings.tunnel as OwnTunnel), token: event.target.value } })} /></Field>
            <Field label="对外域名"><input required value={settings.tunnel.domain} placeholder="play.example.com"
              onChange={event => setSettings({ ...settings, tunnel: { ...(settings.tunnel as OwnTunnel), domain: event.target.value } })} /></Field>
          </> : <>
            <Field label="Authtoken"><input type="password" required={!settings.tunnel.tokenSet} value={settings.tunnel.token} placeholder={settings.tunnel.tokenSet ? '已保存，不改可留空' : '在 ngrok 控制台的 Your Authtoken 页面复制'}
              onChange={event => setSettings({ ...settings, tunnel: { ...(settings.tunnel as OwnTunnel), token: event.target.value } })} /></Field>
            <Field label="固定域名（可选）"><input value={settings.tunnel.domain} placeholder="不填则使用 ngrok 分配的随机地址"
              onChange={event => setSettings({ ...settings, tunnel: { ...(settings.tunnel as OwnTunnel), domain: event.target.value } })} /></Field>
          </>}
          <details className="advanced">
            <summary>高级</summary>
            <Field label="自定义启动命令"><input className="mono" value={settings.tunnel.command?.join(' ') ?? ''} placeholder="留空时按上面的配置自动生成"
              onChange={event => setSettings({ ...settings, tunnel: { ...(settings.tunnel as OwnTunnel), command: event.target.value ? event.target.value.split(' ').filter(Boolean) : undefined } })} /></Field>
          </details>
        </div>}
      </>}
      {step === 4 && <>
        <h2>确认并完成</h2>
        <dl className="setup-summary">
          <dt>登录方式</dt><dd>{['账号密码', ...loginPlugins.filter(item => plugin(item.id).enabled).map(item => item.label)].join('、')}</dd>
          <dt>Agent</dt><dd>{settings.harnesses.flatMap(item => item.agents.map(agent => `${agent.name}（${item.name}，${agent.sandbox === 'isolated' ? 'gVisor' : '本机'}）`)).join('、') || '暂未添加'}</dd>
          <dt>公开链接</dt><dd>{!settings.tunnel ? '不公开' : settings.tunnel.provider === 'quick' ? '匿名临时链接（trycloudflare.com）' : `${settings.tunnel.provider}，${settings.tunnel.domain || '随机地址'}`}</dd>
        </dl>
        <p className="faint">登录方式在主核心重启后生效，隧道和 Harness 登记保存后立即生效。</p>
      </>}
      {failure && <p className="error" role="alert">{failure.message}</p>}
      <div className="login-actions">
        {step === 2 && <button type="button" className="tool-button" disabled={save.isPending} onClick={() => save.mutate(false)}><md-ripple aria-hidden="true" />保存并探测 Agent</button>}
        {step > 1 && <button type="button" className="tool-button" onClick={() => setStep(step - 1)}><md-ripple aria-hidden="true" />上一步</button>}
        {step < 4 ? <md-filled-button type="submit" disabled={signUp.isPending || save.isPending}>{step === 0 ? '创建并继续' : '保存并继续'}</md-filled-button>
          : <md-filled-button type="button" disabled={finish.isPending} onClick={() => finish.mutate()}>进入创作室</md-filled-button>}
      </div>
    </form>
  </section>
}

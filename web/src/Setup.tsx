import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import '@material/web/button/filled-button.js'
import '@material/web/ripple/ripple.js'
import { Check, Smile, SquareTerminal } from 'lucide-react'
import { linkFields, localLinkHint, loopback, privateLinkHint, privateNetwork, publicLink } from './address'
import type { PublicLink } from './address'
import { AgentNotes } from './AgentNotes'
import { agentStatus, HarnessStep } from './SetupAgents'
import { TunnelError, TunnelHelp } from './TunnelHelp'
import { ForwardedAddress } from './TunnelPrompt'
import { Choice, CommandInput, Switch, SubmitButton } from './controls'
import { createAdmin, finishSetup, getMe, harnessesKey, harnessStatus, listHarnesses, meKey, saveSetup, setupKey, tunnelQuery } from './api'
import type { OwnTunnel, SetupAgent, SetupSettings, SetupState } from './api'
import { modeChosen, say, setSimple, useSimple } from './simple'

type Step = 'mode' | 'admin' | 'login' | 'agents' | 'link' | 'done'
const stepLabel = (step: Step) => ({ mode: '选择模式', admin: say('管理员', '账号'), login: '登录方式', agents: say('Agent', 'AI 助手'), link: '公开链接', done: '完成' })[step]
// Simple mode sets the studio up for this computer: password accounts, the Agents installed here and no public link.
const allSteps: Step[] = ['mode', 'admin', 'login', 'agents', 'link', 'done']
const simpleSteps: Step[] = ['mode', 'admin', 'agents', 'done']
const modes = [
  { simple: true, label: '简易模式', icon: Smile, fit: '没写过代码也能上手', points: ['跟 AI 说说想法，就能做出游戏', '说的都是大白话', '复杂的功能先帮你收起来'] },
  { simple: false, label: '专业模式', icon: SquareTerminal, fit: '会写代码，想自己掌控细节', points: ['看得到代码每次改了哪里', '可以自己敲命令', '自己决定怎么登录、怎么分享给别人'] },
]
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
  const simple = useSimple()
  const steps = simple ? simpleSteps : allSteps
  const [step, setStep] = useState<Step>(state.hasAdmin ? steps[2] : 'mode')
  const at = steps.indexOf(step)
  // Neither mode is preselected, so nobody walks into the wrong one by pressing next.
  const [picked, setPicked] = useState(modeChosen)

  const [settings, setSettings] = useState<SetupSettings>(state.settings)
  const [link, setLink] = useState<PublicLink>(() => publicLink(state.settings))
  const [admin, setAdmin] = useState({ name: '', email: '', password: '' })
  const harnesses = useQuery({ queryKey: harnessesKey, queryFn: () => listHarnesses(), enabled: step === 'agents' || step === 'done', refetchInterval: harnessPoll })
  const agents = settings.harnesses.flatMap<{ id: string; name: string; ready: boolean; checking: boolean; dot?: string; label: string; notes?: { agent: SetupAgent; status: ReturnType<typeof agentStatus>; platform?: string } }>(harness => {
    const live = harnesses.data?.find(item => item.id === harness.id)
    if (!harness.agents.length) return [{ id: harness.id, name: harness.name, ready: false, checking: false, label: live ? harnessStatus(live) : '正在读取' }]
    return harness.agents.map(agent => {
      const status = agentStatus(live, agent.id)
      return { id: `${harness.id}/${agent.id}`, name: simple ? agent.name : `${agent.name}（${harness.name}）`, ready: status.ready, checking: !!live?.online && !status.ready && !status.error, dot: status.dot, label: status.label, notes: { agent, status, platform: live?.platform } }
    })
  })
  const ready = agents.some(item => item.ready) && !harnesses.isError
  const checking = !ready && (harnesses.isPending || agents.some(item => item.checking))
  const me = useQuery({ queryKey: meKey, queryFn: getMe, enabled: state.hasAdmin })
  const signUp = useMutation({ mutationFn: () => createAdmin(admin), onSuccess: author => { client.setQueryData(meKey, author); client.setQueryData(setupKey, { ...state, hasAdmin: true }) } })
  const save = useMutation({ mutationFn: (advance: boolean) => saveSetup(step === 'link' ? { ...settings, ...linkFields(link) } : settings, !advance), onSuccess: (next, advance) => {
    client.setQueryData([...setupKey, 'admin'], next)
    client.setQueryData(setupKey, next)
    client.invalidateQueries({ queryKey: harnessesKey })
    if (step === 'link') {
      setSettings(next.settings)
      setLink(publicLink(next.settings))
      client.invalidateQueries({ queryKey: tunnelQuery.queryKey })
    }
    if (advance) setStep(steps[at + 1])
  } })
  const finish = useMutation({ mutationFn: finishSetup, onSuccess: next => { client.setQueryData(setupKey, next); client.invalidateQueries({ queryKey: meKey }) } })
  const plugin = (id: string) => settings.plugins[id] ?? { enabled: false, config: {} }
  const setPlugin = (id: string, value: SetupSettings['plugins'][string]) => setSettings({ ...settings, plugins: { ...settings.plugins, [id]: value } })
  const next = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); if (step === 'mode' || (step === 'admin' && state.hasAdmin)) setStep(steps[at + 1]); else if (step === 'admin') signUp.mutate(); else if (step !== 'done') save.mutate(true) }
  const back = () => { save.reset(); setStep(steps[at - 1]) }
  // Nobody has picked a mode on the first step yet, so it speaks plainly to everyone.
  const plain = simple || step === 'mode'
  const failure = signUp.error ?? save.error ?? finish.error

  return <section className="setup" aria-labelledby="setup-title">
    <h1 id="setup-title">{plain ? '欢迎来到 openGameBox' : '设置 openGameBox'}</h1>
    <p className="login-note">{plain ? '第一次来，先花一分钟准备一下。选错了也没关系，之后都能改。' : '第一次启动，先把这个实例配置好。每一步都会立即保存，之后也可以回来修改。'}</p>

    <ol className="setup-steps">
      {steps.map((item, index) => <li key={item} data-state={index < at ? 'done' : index === at ? 'current' : undefined}>
        <span>{index < at ? <Check size={14} /> : index + 1}</span>{stepLabel(item)}
      </li>)}
    </ol>
    <form className="setup-card" onSubmit={next}>
      {step === 'mode' && <>
        <h2>你想怎么用？</h2>
        <p className="faint">先选一个顺手的，以后可以在「资料与账号」里换。</p>
        <div className="mode-cards" role="radiogroup" aria-label="界面模式">
          {modes.map(mode => <button key={mode.label} type="button" className="mode-card" role="radio" aria-checked={picked && mode.simple === simple} onClick={() => { setSimple(mode.simple); setPicked(true) }}>
            <md-ripple aria-hidden="true" />
            <span className="mode-head"><mode.icon size={18} aria-hidden="true" /><b>{mode.label}</b><span className="mode-check" aria-hidden="true"><Check size={12} /></span></span>
            <span>{mode.fit}</span>
            {mode.points.map(point => <small key={point}>{point}</small>)}
          </button>)}
        </div>
      </>}
      {step === 'admin' && state.hasAdmin && <>
        <h2>{say('管理员已创建', '账号已创建')}</h2>
        <p className="faint">进入创作室后，可以在「资料与账号」里修改。</p>
        <dl className="setup-summary"><dt>名称</dt><dd>{me.data?.name}</dd><dt>邮箱</dt><dd>{me.data?.email ?? '未填写，用名称登录'}</dd></dl>
      </>}
      {step === 'admin' && !state.hasAdmin && <>
        <h2>{say('创建管理员', '创建你的账号')}</h2>
        <p className="faint">{say('管理员可以管理成员和这些设置。填了邮箱时，头像默认使用该邮箱的 Gravatar。', '起个名字、设个密码就行。以后也可以叫朋友一起来做。')}</p>
        <Field label="名称"><input value={admin.name} required maxLength={40} onChange={event => setAdmin({ ...admin, name: event.target.value })} /></Field>
        <Field label="邮箱（选填）"><input type="email" value={admin.email} autoComplete="email" onChange={event => setAdmin({ ...admin, email: event.target.value })} />
          <small className="faint">{admin.email.trim() ? '以后用这个邮箱登录。' : '不填也行，以后就用上面的名称登录。'}</small></Field>
        <Field label="密码"><input type="password" value={admin.password} required autoComplete="new-password" onChange={event => setAdmin({ ...admin, password: event.target.value })} /></Field>
      </>}
      {step === 'login' && <>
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
      {step === 'agents' && <HarnessStep harnesses={settings.harnesses} live={harnesses.data ?? []} localRunner={settings.localRunner} onChange={value => setSettings({ ...settings, harnesses: value })} />}
      {step === 'link' && <>
        <h2>公开试玩链接</h2>
        <p className="faint">临时链接不需要账号，重启后地址会变。已有穿透服务或反向代理时，选「自己的隧道」。</p>
        <TunnelFields link={link} state={state} onChange={value => { setLink(value); save.reset() }} />
      </>}
      {step === 'done' && <>
        <h2>{say('确认并完成', ready ? '都准备好了' : checking ? '正在检查 AI' : '就差一个 AI')}</h2>
        <dl className="setup-summary">
          {!simple && <><dt>登录方式</dt><dd>{['账号密码', ...loginPlugins.filter(item => plugin(item.id).enabled).map(item => item.label)].join('、')}</dd></>}
          <dt>{say('Agent', 'AI 助手')}</dt><dd>{harnesses.isError ? '状态读取失败' : agents.length === 0 ? '暂未添加' : agents.map(item =>
            <div key={item.id}>{item.name} <span className="live-dot" data-live={item.dot}>{item.label}</span>
              {item.notes && <AgentNotes {...item.notes} />}
            </div>)}</dd>
          {!simple && <><dt>公开链接</dt><dd>{!link ? '不公开' : link.provider === 'quick' ? '匿名临时链接（trycloudflare.com）'
            : link.provider === 'external' ? <>自有穿透：{link.address}{privateNetwork(link.address) && <p className="runner-note">{privateLinkHint}</p>}</> : <>
            {link.provider}，{link.domain || '随机地址'}
            {loopback(link.domain) && <p className="runner-note">{localLinkHint}</p>}
            {privateNetwork(link.domain) && <p className="runner-note">{privateLinkHint}</p>}
          </>}</dd></>}
        </dl>
        {checking && <p className="faint" role="status">{say('正在探测 Agent，完成后就能使用。', '正在看看 AI 能不能用，一般十几秒就好。也可以先进去，不影响检查。')}</p>}
        {!ready && !checking && <p className="runner-note" role="status">{say('当前没有可用的 Agent。仍可创建游戏、试玩模板，但暂时不能用 AI 制作或新建终端。', '还没有能用的 AI。没关系，可以先进去玩玩模板，之后到「管理后台」里添加。')}</p>}
        <p className="faint">{say('登录方式在主核心重启后生效，隧道和 Harness 登记保存后立即生效。', '游戏和账号都存在这台电脑上。想发给朋友玩，之后到「管理后台」打开公开链接就行。')}</p>
      </>}
      {(step === 'agents' || step === 'done') && harnesses.isError && <p className="error" role="alert">{harnesses.error.message}</p>}
      {failure && (step === 'link' ? <TunnelError message={failure.message} provider={link?.provider} /> : <p className="error" role="alert">{failure.message}</p>)}
      <div className="login-actions">
        {step === 'agents' && <button type="button" className="tool-button" disabled={save.isPending} onClick={() => save.mutate(false)}><md-ripple aria-hidden="true" />{say('保存并探测 Agent', '重新检查')}</button>}
        {at > 0 && <button type="button" className="tool-button" disabled={signUp.isPending || save.isPending || finish.isPending} onClick={back}><md-ripple aria-hidden="true" />上一步</button>}
        {step === 'done' && !simple && !ready && !checking && <button type="button" className="tool-button" onClick={() => setStep('agents')}><md-ripple aria-hidden="true" />返回配置 Agent</button>}
        {step !== 'done' ? <SubmitButton disabled={signUp.isPending || save.isPending || (step === 'mode' && !picked)}>{step === 'mode' || (step === 'admin' && state.hasAdmin) ? '下一步' : step === 'admin' ? '创建并继续' : '保存并继续'}</SubmitButton>
          : <md-filled-button type="button" disabled={finish.isPending || harnesses.isLoading} onClick={() => finish.mutate()}>{ready || checking ? '进入创作室' : '暂时跳过'}</md-filled-button>}
      </div>
    </form>
  </section>
}

// The wizard and admin page share the same public link editor.
export function TunnelFields({ link, state, onChange }: { link: PublicLink; state: SetupState; onChange: (link: PublicLink) => void }) {
  const simple = useSimple()
  const mode = !link ? 'none' : link.provider === 'quick' ? 'quick' : 'own'
  const tool = link && link.provider !== 'quick' ? link : undefined
  const own = tool?.provider === 'external' ? undefined : tool
  const set = (change: Partial<OwnTunnel>) => onChange({ ...own!, ...change })
  return <>
    <Choice label="公开方式" value={mode} onChange={next => {
      if (next !== mode) onChange(next === 'none' ? null : next === 'quick' ? { provider: 'quick' } : { provider: 'cloudflared', token: '', domain: '' })
    }}
      options={[{ value: 'quick', label: say('匿名临时链接', '临时链接') }, ...simple && mode !== 'own' ? [] : [{ value: 'own' as const, label: '自己的隧道' }], { value: 'none', label: '不公开' }]} />
    {link?.provider === 'quick' && <div className="tunnel-message faint">{say('使用 Cloudflare 临时链接需要 cloudflared', '需要先安装一个免费的小工具 cloudflared')}<TunnelHelp provider="quick" /></div>}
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
          <Field label="自定义启动命令"><CommandInput value={own.command ?? []} placeholder="留空时按上面的配置自动生成"
            onChange={command => set({ command: command.length ? command : undefined })} /></Field>
        </details>
      </>}
    </div>}
  </>
}

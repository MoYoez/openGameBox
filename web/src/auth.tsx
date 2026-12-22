import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import '@material/web/ripple/ripple.js'
import { listEntries, logout, meKey, submitPassword } from './api'
import { SubmitButton } from './controls'
import type { Author, AuthEntry } from './api'
import { Avatar, ProfileDialog } from './Profile'
import { useNavigate } from '@tanstack/react-router'
import { useSay, useSimple } from './simple'

declare global {
  interface Window {
    openGameBoxClientSettings?: () => void
    openGameBoxRemote?: boolean
  }
}

function PasswordEntry({ entry }: { entry: AuthEntry }) {
  const client = useQueryClient()
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const submit = useMutation({
    mutationFn: () => submitPassword(mode === 'login' ? entry.url : entry.registerUrl!, mode === 'login' ? { email, password } : { name, email, password }),
    onSuccess: () => client.invalidateQueries({ queryKey: meKey }),
  })

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    submit.mutate()
  }

  return <form className="login-form" onSubmit={send}>
    <h2>{mode === 'login' ? entry.label : '注册新账号'}</h2>
    {mode === 'register' && <label className="field"><span>名称</span>
      <input value={name} required maxLength={40} autoComplete="nickname" onChange={event => setName(event.target.value)} />
    </label>}
    <label className="field"><span>{mode === 'login' ? '邮箱或名称' : '邮箱（选填，没填就用名称登录）'}</span>
      <input type={mode === 'login' ? 'text' : 'email'} value={email} required={mode === 'login'} autoComplete={mode === 'login' ? 'username' : 'email'} onChange={event => setEmail(event.target.value)} />
    </label>
    <label className="field"><span>密码</span>
      <input type="password" value={password} required autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
        onChange={event => setPassword(event.target.value)} />
    </label>
    {submit.isError && <p className="error" role="alert">{submit.error.message}</p>}
    <div className="login-actions">
      {entry.registerUrl && <button type="button" className="tool-button" onClick={() => { setMode(mode === 'login' ? 'register' : 'login'); submit.reset() }}>
        <md-ripple aria-hidden="true" />{mode === 'login' ? '没有账号？注册' : '已有账号，去登录'}
      </button>}
      <SubmitButton className="create-button" disabled={submit.isPending || !password || !(mode === 'login' ? email : name)}>
        {submit.isPending ? '请稍候…' : mode === 'login' ? '登录' : '注册并登录'}
      </SubmitButton>
    </div>
  </form>
}

export function LoginView() {
  const say = useSay()
  const entries = useQuery({ queryKey: ['auth', 'entries'], queryFn: listEntries })
  const forms = entries.data?.filter(entry => entry.kind === 'password') ?? []
  const links = entries.data?.filter(entry => entry.kind === 'redirect') ?? []

  return <section className="login-view" aria-labelledby="login-title">
    <h1 id="login-title">登录 openGameBox</h1>
    <p className="login-note">{say('登录后才能创建游戏、和 Agent 一起改游戏。', '登录后才能创建游戏、和 AI 一起改游戏。')}</p>
    <div className="login-card">
      {entries.isPending && <p className="menu-note" role="status">正在读取登录方式…</p>}
      {entries.isError && <p className="error" role="alert">{entries.error.message}</p>}
      {entries.data?.length === 0 && <p className="menu-note">这个实例还没有启用登录方式，请联系部署者。</p>}
      {forms.map(entry => <PasswordEntry key={`${entry.plugin}/${entry.id}`} entry={entry} />)}
      {forms.length > 0 && links.length > 0 && <p className="login-divider"><span>或</span></p>}
      {links.length > 0 && <div className="login-links">
        {links.map(entry => <a key={`${entry.plugin}/${entry.id}`} className="login-link" href={entry.url}>
          <md-ripple aria-hidden="true" />{entry.label}
        </a>)}
      </div>}
    </div>
  </section>
}

export function AccountMenu({ me }: { me: Author }) {
  // A fresh page drops everything the account had loaded.
  const out = useMutation({ mutationFn: logout, onSuccess: () => location.reload() })
  const profile = useRef<HTMLDialogElement>(null)
  const navigate = useNavigate()
  const [copied, setCopied] = useState(false)
  const simple = useSimple()
  return <>
    <button type="button" className="avatar-button" popoverTarget="account-menu" aria-label={`账号：${me.name}`} data-tip={me.name}>
      <md-ripple aria-hidden="true" /><Avatar author={me} />
    </button>
    <ProfileDialog me={me} dialog={profile} />
    <div id="account-menu" className="account-menu popover-surface" popover="auto">
      <div className="account-head">
        <Avatar author={me} large />
        <div><p className="account-name">{me.name}</p>{!simple && <button type="button" className="account-uuid mono" data-tip={copied ? '已复制' : '复制 UUID'}
          onClick={() => navigator.clipboard.writeText(me.uuid).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) })}>{me.uuid}</button>}</div>
      </div>
      <button type="button" className="tool-button logout" onClick={() => { document.getElementById("account-menu")!.hidePopover(); profile.current!.showModal() }}>
        <md-ripple aria-hidden="true" />资料与账号
      </button>
      {window.openGameBoxClientSettings && <button type="button" className="tool-button logout" popoverTarget="account-menu" popoverTargetAction="hide" onClick={window.openGameBoxClientSettings}>
        <md-ripple aria-hidden="true" />客户端设置
      </button>}
      {me.admin && <button type="button" className="tool-button logout" onClick={() => { document.getElementById("account-menu")!.hidePopover(); navigate({ to: '/admin' }) }}>
        <md-ripple aria-hidden="true" />管理后台
      </button>}
      {out.isError && <p className="error" role="alert">{out.error.message}</p>}
      <button type="button" className="tool-button logout" disabled={out.isPending} onClick={() => out.mutate()}>
        <md-ripple aria-hidden="true" />{out.isPending ? '正在退出…' : '退出登录'}
      </button>
    </div>
  </>
}

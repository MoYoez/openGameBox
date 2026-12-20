import { ScopedRunner } from './SetupAgents'
import { createScopedToken } from './api'
import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import '@material/web/button/filled-button.js'
import '@material/web/ripple/ripple.js'
import { Camera, Trash2 } from 'lucide-react'
import { BuildDetails } from './BuildDetails'
import { Choice, Switch } from './controls'
import { defaultThinkingWords, sendKey, setSendKey } from './GameIdea'
import type { SendKey } from './GameIdea'
import { getSetup, saveSetup, setupKey, authorsKey, changePassword, createUser, listAuthors, listEntries, meKey, updateMe, uploadAvatar, setAuthorAdmin, deleteAuthor } from './api'
import type { Author } from './api'

const avatarLimit = 2 * 1024 * 1024

export function Avatar({ author, large }: { author: Author; large?: boolean }) {
  return author.avatarUrl
    ? <img className={'avatar' + (large ? ' large' : '')} src={author.avatarUrl} alt="" />
    : <span className={'avatar' + (large ? ' large' : '')} aria-hidden="true">{author.name.slice(0, 1)}</span>
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="profile-section"><h3>{title}</h3>{children}</section>
}

export function ProfileDialog({ me, dialog }: { me: Author; dialog: React.RefObject<HTMLDialogElement | null> }) {
  const client = useQueryClient()
  const entries = useQuery({ queryKey: ['auth', 'entries'], queryFn: listEntries })
  const local = entries.data?.find(entry => entry.kind === 'password')
  const hasLocal = me.identities.some(identity => identity.provider === local?.plugin.replace('auth-', ''))
  const upload = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(me.name)
  const [email, setEmail] = useState(me.email ?? '')
  const [send, setSend] = useState<SendKey>(sendKey)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const saved = (author: Author) => client.setQueryData(meKey, author)
  const rename = useMutation({ mutationFn: () => updateMe({ name: name.trim(), email: email.trim() }), onSuccess: saved })
  const avatar = useMutation({
    mutationFn: (file: File) => {
      if (file.size > avatarLimit) throw new Error('头像不能超过 2 MB。')
      return new Promise<string>(resolve => {
        const reader = new FileReader()
        reader.onload = () => resolve((reader.result as string).split(',')[1])
        reader.readAsDataURL(file)
      }).then(data => uploadAvatar(file.type, data))
    },
    onSuccess: saved,
  })
  const secret = useMutation({ mutationFn: () => changePassword(local!.passwordUrl!, current, next), onSuccess: () => { setCurrent(''); setNext('') } })
  const submit = (action: () => void) => (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); action() }

  return <dialog ref={dialog} className="profile-dialog" aria-labelledby="profile-title"
    onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close() }}>
    <div className="profile-sheet">
      <div className="menu-head">
        <h2 id="profile-title">资料与账号</h2>
        <button type="button" className="icon-button" aria-label="关闭" onClick={() => dialog.current!.close()}><md-ripple aria-hidden="true" /><span className="cross" /></button>
      </div>
      <Section title="资料">
        <form className="profile-row" onSubmit={submit(() => rename.mutate())}>
          <button type="button" className="avatar-edit" aria-label="更换头像" data-tip="更换头像" onClick={() => upload.current!.click()}>
            <md-ripple aria-hidden="true" /><Avatar author={me} large /><span className="avatar-badge"><Camera size={12} /></span>
          </button>
          <label className="field"><span>名称</span><input value={name} required maxLength={40} onChange={event => setName(event.target.value)} /></label>
          <md-filled-button className="action-button" type="submit" disabled={!name.trim() || !email.trim() || (name.trim() === me.name && email.trim() === (me.email ?? '')) || rename.isPending}>保存</md-filled-button>
        </form>
        <label className="field"><span>邮箱</span><input type="email" value={email} required onChange={event => setEmail(event.target.value)} /></label>
        <p className="faint profile-hint">没有上传头像时，使用这个邮箱的 Gravatar。</p>
        <input ref={upload} type="file" accept="image/*" hidden onChange={event => { avatar.mutate(event.target.files![0]); event.target.value = '' }} />
        {(rename.isError || avatar.isError) && <p className="error">{(rename.error ?? avatar.error)!.message}</p>}
        {(rename.isSuccess || avatar.isSuccess) && <p className="profile-ok">已保存</p>}
      </Section>
      <Section title="偏好">
        <div className="setting-row"><span className="setting-label">发送消息</span>
          <Choice label="发送消息" value={send} onChange={value => { setSend(value); setSendKey(value) }}
            options={[{ value: 'enter', label: 'Enter 发送' }, { value: 'ctrl-enter', label: 'Ctrl + Enter 发送' }]} />
        </div>
      </Section>
      <Section title="个人 runner">
        <ScopedRunner hint="在你自己的机器上运行这条命令，注册的 runner 只接你发起的任务。命令只能用一次。" issue={() => createScopedToken('/v1/me/harness-tokens')} />
      </Section>
      {local?.passwordUrl && hasLocal && <Section title="修改密码">
        <form className="profile-form" onSubmit={submit(() => secret.mutate())}>
          <label className="field"><span>当前密码</span><input type="password" value={current} required autoComplete="current-password" onChange={event => setCurrent(event.target.value)} /></label>
          <label className="field"><span>新密码</span><input type="password" value={next} required autoComplete="new-password" onChange={event => setNext(event.target.value)} /></label>
          {secret.isError && <p className="error">{secret.error.message}</p>}
          {secret.isSuccess && <p className="profile-ok">密码已更新</p>}
          <md-filled-button className="action-button" type="submit" disabled={!current || !next || secret.isPending}>更新密码</md-filled-button>
        </form>
      </Section>}
    </div>
  </dialog>
}

// AuthorRow lets an instance admin make an account an admin, or delete it after a second click.
function AuthorRow({ author }: { author: Author }) {
  const client = useQueryClient()
  const me = client.getQueryData<Author | null>(meKey)
  const [confirming, setConfirming] = useState(false)
  const put = (next: Author[]) => client.setQueryData(authorsKey, next)
  const admin = useMutation({ mutationFn: (on: boolean) => setAuthorAdmin(author.id, on), onSuccess: put })
  const remove = useMutation({ mutationFn: () => deleteAuthor(author.id), onSuccess: put })
  const error = admin.error ?? remove.error
  return <li className="author-row" onMouseLeave={() => setConfirming(false)}>
    <Avatar author={author} />
    <span className="member-name">{author.name}<small className="mono faint" data-tip={author.uuid}>{author.email ?? author.uuid.slice(0, 8)}</small></span>
    <span className="author-admin"><span className="faint">实例管理员</span><Switch label={`${author.name} 是实例管理员`} checked={author.admin} disabled={admin.isPending} onChange={on => admin.mutate(on)} /></span>
    {author.id !== me?.id && (confirming
      ? <button type="button" className="danger-chip" disabled={remove.isPending} onClick={() => remove.mutate()}>确认删除</button>
      : <button type="button" className="icon-action small" aria-label="删除账号" data-tip="删除这个账号，他写过的消息会保留" onClick={() => setConfirming(true)}>
        <md-ripple aria-hidden="true" /><Trash2 size={14} />
      </button>)}
    {error && <p className="error author-error">{error.message}</p>}
  </li>
}

export function MembersPanel() {
  const client = useQueryClient()
  const entries = useQuery({ queryKey: ['auth', 'entries'], queryFn: listEntries })
  const authors = useQuery({ queryKey: authorsKey, queryFn: listAuthors })
  const local = entries.data?.find(entry => entry.kind === 'password')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const user = useMutation({
    mutationFn: () => createUser(local!.createUrl!, username.trim(), password),
    onSuccess: () => { setUsername(''); setPassword(''); client.invalidateQueries({ queryKey: authorsKey }) },
  })
  const submit = (action: () => void) => (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); action() }
  return <section className="admin-card" aria-labelledby="members-title">
    <div className="profile-sheet">
      <div className="menu-head">
        <h2 id="members-title">成员</h2>
      </div>
      <Section title={authors.data ? `${authors.data.length} 位作者` : '作者'}>
        {authors.isPending ? <p className="faint">正在读取…</p> : authors.isError ? <p className="error">{authors.error.message}</p>
          : <ul className="member-list">{authors.data.map(author => <AuthorRow key={author.id} author={author} />)}</ul>}
      </Section>
      {local?.createUrl && <Section title="添加本地账号">
        <form className="profile-form" onSubmit={submit(() => user.mutate())}>
          <label className="field"><span>邮箱</span><input type="email" value={username} required autoComplete="off" onChange={event => setUsername(event.target.value)} /></label>
          <label className="field"><span>初始密码</span><input type="password" value={password} required autoComplete="new-password" onChange={event => setPassword(event.target.value)} /></label>
          {user.isError && <p className="error">{user.error.message}</p>}
          {user.isSuccess && <p className="profile-ok">账号已创建，对方可以用它登录</p>}
          <md-filled-button className="action-button" type="submit" disabled={!username.trim() || !password || user.isPending}>创建</md-filled-button>
        </form>
      </Section>}
    </div>
  </section>
}

// shareHint warns when an address is unlikely to open for people elsewhere: plain http, a bare IP, or this machine.
export function shareHint(address: string) {
  const url = new URL(address)
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]'
  const ip = /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) || url.hostname.startsWith('[')
  if (!local && !ip && url.protocol === 'https:') return undefined
  return local ? '这是本机地址，只有你自己能打开。想让别人玩，可以开启公开链接（隧道映射），或者把游戏发布到托管服务；适合哪种托管要看游戏类型，可以在对话里输入 /publish 让 AI 判断。'
    : '这个地址是 http 或纯 IP，外网的人可能打不开，部分浏览器还会拦截。推荐开启公开链接（隧道映射）或给服务器配域名和 HTTPS，也可以把游戏发布到托管服务；适合哪种托管要看游戏类型，可以在对话里输入 /publish 让 AI 判断。'
}

export function InstancePanel() {
  const client = useQueryClient()
  const setup = useQuery({ queryKey: setupKey, queryFn: getSetup })
  const [words, setWords] = useState<string>()
  const value = words ?? (setup.data?.settings.thinkingWords ?? defaultThinkingWords).join('\n')
  const [share, setShare] = useState<string>()
  const shareUrl = share ?? setup.data?.settings.shareUrl ?? ''
  const local = setup.data?.settings.plugins['auth-local']
  const [open, setOpen] = useState<boolean>()
  const registration = open ?? local?.config.registration === true
  const save = useMutation({
    mutationFn: () => saveSetup({
      ...setup.data!.settings,
      thinkingWords: value.split('\n').map(word => word.trim()).filter(Boolean),
      shareUrl,
      plugins: { ...setup.data!.settings.plugins, 'auth-local': { ...local!, config: { ...local!.config, registration } } },
    }),
    onSuccess: next => { client.setQueryData(setupKey, next); setWords(undefined); setShare(undefined); setOpen(undefined) },
  })
  return <section className="admin-card" aria-labelledby="instance-title">
    <div className="profile-sheet">
      <div className="menu-head">
        <h2 id="instance-title">实例设置</h2>
      </div>
      <div className="admin-fields">
        {setup.data?.build && <section className="instance-section">
          <h3>主核心版本</h3>
          <BuildDetails build={setup.data.build} />
        </section>}
        <section className="instance-section">
          <h3>Agent 工作提示</h3>
          <p className="faint">Agent 干活时轮流显示的小字，每行一个，对所有作者生效。清空就恢复默认。</p>
          <textarea className="words-input" rows={5} value={value} aria-label="Agent 工作提示" placeholder={defaultThinkingWords.join('\n')} onChange={event => setWords(event.target.value)} />
        </section>
        <section className="instance-section">
          <h3>分享地址</h3>
          <p className="faint">别人打开试玩和分享链接时用的地址。部署在服务器上就填服务器的访问地址；开了公开链接时以公开链接为准。</p>
          <span className="share-field">
            <input value={shareUrl} aria-label="分享地址" placeholder={location.origin} onChange={event => setShare(event.target.value)} />
            <button type="button" className="tool-button" onClick={() => setShare(location.origin)}><md-ripple aria-hidden="true" />用当前地址</button>
          </span>
          {shareHint(shareUrl || location.origin) && <p className="share-hint">{shareHint(shareUrl || location.origin)}</p>}
        </section>
        <section className="instance-section">
          <div className="setting-item">
            <div><b>开放注册</b><small>关闭后登录页不再显示注册入口，新账号只能由管理员在成员里添加。保存后重启实例生效。</small></div>
            <Switch checked={registration} label="开放注册" onChange={setOpen} />
          </div>
        </section>
        {save.isError && <p className="error">{save.error.message}</p>}
        <div className="login-actions"><md-filled-button type="button" disabled={(words === undefined && share === undefined && open === undefined) || save.isPending} onClick={() => save.mutate()}>保存</md-filled-button></div>
      </div>
    </div>
  </section>
}

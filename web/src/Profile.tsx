import { ScopedRunner } from './SetupAgents'
import { createScopedToken } from './api'
import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import '@material/web/button/filled-button.js'
import '@material/web/ripple/ripple.js'
import { Camera } from 'lucide-react'
import { shareHint } from './address'
import { BuildDetails } from './BuildDetails'
import { Choice, Switch } from './controls'
import { defaultThinkingWords, sendKey, setSendKey } from './GameIdea'
import type { SendKey } from './GameIdea'
import { getSetup, saveSetup, setupKey, changePassword, listEntries, meKey, updateMe, uploadAvatar } from './api'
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

export function InstancePanel() {
  const client = useQueryClient()
  const setup = useQuery({ queryKey: setupKey, queryFn: getSetup })
  const [words, setWords] = useState<string>()
  const value = words ?? (setup.data?.settings.thinkingWords ?? defaultThinkingWords).join('\n')
  const [share, setShare] = useState<string>()
  const shareUrl = share ?? setup.data?.settings.shareUrl ?? ''
  const hint = shareHint(shareUrl.trim() || location.origin)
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
  return <section className="admin-card instance-panel" aria-labelledby="instance-title">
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
          <p className="faint">Agent 工作时轮流显示，每行一条。所有作者共用，清空后恢复默认。</p>
          <textarea className="words-input" rows={5} value={value} aria-label="Agent 工作提示" placeholder={defaultThinkingWords.join('\n')} onChange={event => setWords(event.target.value)} />
        </section>
        <section className="instance-section">
          <h3>分享地址</h3>
          <p className="faint">与「自有穿透」共用，供分享、发布和异地 runner 连接。若 Studio 正在运行隧道，优先使用隧道地址。</p>
          <span className="share-field">
            <input value={shareUrl} aria-label="分享地址" placeholder={location.origin} onChange={event => setShare(event.target.value)} />
            <button type="button" className="tool-button" onClick={() => setShare(location.origin)}><md-ripple aria-hidden="true" />用当前地址</button>
          </span>
          {hint && <p className="share-hint" role="status">{hint}</p>}
        </section>
        <section className="instance-section">
          <div className="setting-item">
            <div><b>开放注册</b><small>关闭后只能由管理员在「成员」里添加账号。保存后重启实例生效。</small></div>
            <Switch checked={registration} label="开放注册" onChange={setOpen} />
          </div>
        </section>
        {save.isError && <p className="error">{save.error.message}</p>}
        <div className="login-actions"><md-filled-button type="button" disabled={(words === undefined && share === undefined && open === undefined) || save.isPending} onClick={() => save.mutate()}>保存</md-filled-button></div>
      </div>
    </div>
  </section>
}

import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import '@material/web/ripple/ripple.js'
import { Building2, Search, Trash2, UserPlus, X } from 'lucide-react'
import { authorsKey, createUser, deleteAuthor, listAuthors, listEntries, listOrgs, meKey, orgMembersKey, orgsKey, setAuthorAdmin, setOrgMember } from './api'
import type { Author, ListedAuthor, Org, ProjectRole } from './api'
import { Choice, Switch, SubmitButton } from './controls'
import { Picker } from './Picker'
import { Avatar } from './Profile'
import { roleLabel } from './ShareDialog'

const roleHint = {
  viewer: '可以查看和试玩组织里的项目。',
  editor: '可以修改组织里的所有项目。',
  admin: '可以管理这个组织的成员和项目，不会获得实例管理权限。',
}
export const orgRoles = (['viewer', 'editor', 'admin'] as const).map(value => ({ value, label: roleLabel[value] }))

// From an org the destination is fixed. From Members a new account can join an org at creation.
export function MemberDialog({ org, candidates = [], onClose }: {
  org?: Org; candidates?: Author[]; onClose: (message: string) => void
}) {
  const client = useQueryClient()
  const dialog = useRef<HTMLDialogElement>(null)
  const canCreate = client.getQueryData<Author>(meKey)!.admin
  const entries = useQuery({ queryKey: ['auth', 'entries'], queryFn: listEntries, enabled: canCreate })
  const orgs = useQuery({ queryKey: orgsKey, queryFn: listOrgs, enabled: !org })
  const createUrl = entries.data?.find(entry => entry.kind === 'password')?.createUrl
  const [mode, setMode] = useState<'existing' | 'new'>(candidates.length || !canCreate ? 'existing' : 'new')
  const [account, setAccount] = useState('')
  const [orgId, setOrgId] = useState('')
  const [role, setRole] = useState<ProjectRole>('editor')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [created, setCreated] = useState(false)
  const member = candidates.find(item => item.id === Number(account))
  const target = org ?? orgs.data?.find(item => item.id === Number(orgId))
  const creating = mode === 'new' && !created
  // What the account signs in with: its email, or its name without one. The core keeps emails in lower case.
  const typed = email.trim() || name.trim()
  const login = typed.includes('@') ? typed.toLowerCase() : typed
  const mismatch = !!confirmation && password !== confirmation
  useEffect(() => { dialog.current!.showModal() }, [])

  const save = useMutation({
    mutationFn: async () => {
      if (creating) {
        await createUser(createUrl!, name.trim(), email.trim(), password)
        setCreated(true)
        setPassword('')
        setConfirmation('')
        if (!target) return `已创建本地账号 ${login}。`
      }
      // Creation and membership are separate operations. A failed join must not create the account again.
      let author = member
      if (mode === 'new') {
        const authors = await listAuthors()
        author = authors.find(item => item.identities.some(id => id.provider === 'local' && id.subject === login))
      }
      if (!author) throw new Error('找不到这个账号，请重新选择。')
      const members = await setOrgMember(target!.id, author.id, role)
      client.setQueryData(orgMembersKey(target!.id), members)
      client.invalidateQueries({ queryKey: orgsKey, exact: true })
      return `${author.name} 已加入「${target!.name}」，组织角色为${roleLabel[role]}。`
    },
    onSuccess: message => dialog.current!.close(message),
    onSettled: () => client.invalidateQueries({ queryKey: authorsKey }),
  })
  const disabled = creating ? !createUrl || !name.trim() || !password || password !== confirmation
    : !target || (!created && !member)
  const close = () => dialog.current!.close()

  return <dialog ref={dialog} className="profile-dialog member-dialog" aria-labelledby="member-title"
    onClose={event => onClose(event.currentTarget.returnValue)} onCancel={event => { if (save.isPending) event.preventDefault() }}
    onClick={event => { if (event.target === event.currentTarget && !save.isPending) close() }}>
    <div className="menu-head">
      <h2 id="member-title">{org ? `加入「${org.name}」` : '添加本地账号'}</h2>
      <button type="button" className="icon-button" data-tip="关闭" aria-label="关闭" disabled={save.isPending} onClick={close}>
        <md-ripple aria-hidden="true" /><X size={18} />
      </button>
    </div>
    <form className="member-form" onSubmit={event => { event.preventDefault(); save.mutate() }}>
      {org && canCreate && !created && <Choice label="添加方式" value={mode} onChange={next => { setMode(next); save.reset() }}
        options={[{ value: 'existing', label: '已有账号' }, { value: 'new', label: '新建账号' }]} />}
      {org && !candidates.length && !created && <p>现有账号都已加入这个组织。{canCreate ? '可以新建本地账号，直接加入。' : '请联系实例管理员创建新账号。'}</p>}
      {mode === 'existing' && candidates.length > 0 && <div className="field">
        <span>选择成员</span>
        <Picker label="选择成员" value={account} onChange={setAccount} groups={[{ options: candidates.map(item => ({
          value: String(item.id), label: item.name, detail: item.email ?? item.uuid,
        })) }]}>
          {member ? <><span>{member.name}</span><small>{member.email ?? member.uuid}</small></> : '选择尚未加入的账号'}
        </Picker>
      </div>}
      {creating && (entries.isPending ? <p>正在读取登录方式…</p> : entries.isError ? <p className="error">{entries.error.message}</p>
        : !createUrl ? <p className="error">当前实例不支持创建本地账号。</p> : <>
          <label className="field"><span>名称</span><input required maxLength={40} autoComplete="off" value={name} onChange={event => setName(event.target.value)} /></label>
          <label className="field"><span>邮箱（选填）</span><input type="email" autoComplete="off" value={email} placeholder="name@example.com" onChange={event => setEmail(event.target.value)} /></label>
          <div className="password-pair">
            <label className="field"><span>初始密码</span><input type="password" required autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} /></label>
            <label className="field"><span>确认密码</span><input type="password" required autoComplete="new-password" value={confirmation} aria-invalid={mismatch} onChange={event => setConfirmation(event.target.value)} /></label>
          </div>
          {mismatch && <p className="error" role="alert">两次输入的密码不一致。</p>}
          <p>没填邮箱就用名称登录。创建后请把{email.trim() ? '邮箱' : '名称'}和初始密码告诉对方，创作室不会发邮件。</p>
        </>)}
      {created && <p className="profile-ok" role="status">账号 {login} 已创建。{!save.isPending && '尚未加入组织，可以继续添加。'}</p>}
      {!org && (orgs.isError ? <p className="error">{orgs.error.message}</p> : <div className="field">
        <span>加入组织（选填）</span>
        <Picker label="加入组织" value={orgId} onChange={setOrgId} disabled={orgs.isPending || created}
          groups={[{ options: [{ value: '', label: '暂不加入' }, ...(orgs.data ?? []).map(item => ({ value: String(item.id), label: item.name }))] }]}>
          <Building2 size={15} /><span>{target?.name ?? '暂不加入'}</span>
        </Picker>
      </div>)}
      {target && (mode === 'new' || candidates.length > 0) && <div className="member-role">
        <span>组织角色</span><Choice label="组织角色" value={role} onChange={setRole} options={orgRoles} />
        <p>{roleHint[role]}</p>
      </div>}
      {save.isError && <p className="error" role="alert">{save.error.message}</p>}
      <div className="login-actions">
        <button type="button" className="tool-button" disabled={save.isPending} onClick={close}><md-ripple aria-hidden="true" />取消</button>
        <SubmitButton disabled={disabled || save.isPending}>
          {save.isPending ? '正在添加…' : creating ? target ? '创建并加入' : '创建账号' : '加入组织'}
        </SubmitButton>
      </div>
    </form>
  </dialog>
}

const loginNames: Record<string, string> = { local: '本地账号', github: 'GitHub', oidc: 'OIDC' }

function AuthorRow({ author }: { author: ListedAuthor }) {
  const client = useQueryClient()
  const self = author.id === client.getQueryData<Author>(meKey)?.id
  const [confirming, setConfirming] = useState(false)
  const put = (next: ListedAuthor[]) => {
    client.setQueryData(authorsKey, next)
    client.invalidateQueries({ queryKey: orgsKey })
    if (self) client.invalidateQueries({ queryKey: meKey })
  }
  const admin = useMutation({ mutationFn: (on: boolean) => setAuthorAdmin(author.id, on), onSuccess: put })
  const remove = useMutation({ mutationFn: () => deleteAuthor(author.id), onSuccess: put })
  const error = admin.error ?? remove.error
  return <li className="author-row">
    <div className="author-identity">
      <Avatar author={author} />
      <span><b>{author.name}{self && <small>你</small>}</b><span data-tip={author.uuid}>{author.email ?? author.uuid}</span></span>
    </div>
    <span className="author-logins">{author.identities.map(id => loginNames[id.provider] ?? id.provider).join('、')}</span>
    <div className="author-orgs">{author.memberships?.length ? author.memberships.map(item =>
      <span key={item.orgId}><Building2 size={13} />{item.name}<small>{roleLabel[item.role]}</small></span>) : '未加入组织'}</div>
    <span className="author-admin"><span>实例管理员</span><Switch label={`${author.name} 是实例管理员`} checked={author.admin} disabled={admin.isPending} onChange={on => admin.mutate(on)} /></span>
    {!self && <button type="button" className="icon-action small" aria-label={`删除账号 ${author.name}`} data-tip="删除账号" onClick={() => setConfirming(true)}>
      <md-ripple aria-hidden="true" /><Trash2 size={15} />
    </button>}
    {confirming && <div className="author-confirm">
      <span>删除 {author.name} 的账号？会同时移出组织和项目，已发送的消息会保留。</span>
      <button type="button" className="tool-button" onClick={() => setConfirming(false)}><md-ripple aria-hidden="true" />取消</button>
      <button type="button" className="danger-chip" disabled={remove.isPending} onClick={() => remove.mutate()}>确认删除</button>
    </div>}
    {error && <p className="error" role="alert">{error.message}</p>}
  </li>
}

export function MembersPanel() {
  const authors = useQuery({ queryKey: authorsKey, queryFn: listAuthors })
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'all' | 'member' | 'admin'>('all')
  const [adding, setAdding] = useState(false)
  const [notice, setNotice] = useState('')
  const query = search.trim().toLowerCase()
  const all = authors.data ?? []
  const admins = all.filter(author => author.admin).length
  const visible = all.filter(author => (filter === 'all' || author.admin === (filter === 'admin')) &&
    [author.name, author.email, author.uuid, ...author.memberships?.map(item => item.name) ?? []].some(text => text?.toLowerCase().includes(query)))

  return <section className="admin-card members-panel" aria-labelledby="members-title">
    <div className="profile-sheet">
      <div className="menu-head"><h2 id="members-title">成员</h2></div>
      <div className="members-toolbar">
        <label className="member-search"><Search size={16} /><input type="search" aria-label="搜索成员" placeholder="搜索名称、邮箱或组织" value={search} onChange={event => setSearch(event.target.value)} /></label>
        <Choice label="实例角色" value={filter} onChange={setFilter} options={[
          { value: 'all', label: `全部 ${all.length}` }, { value: 'member', label: `普通成员 ${all.length - admins}` }, { value: 'admin', label: `管理员 ${admins}` },
        ]} />
        <button type="button" className="tool-button primary" aria-haspopup="dialog" onClick={() => setAdding(true)}>
          <md-ripple aria-hidden="true" /><UserPlus size={16} />添加成员
        </button>
      </div>
      {notice && <p className="profile-ok" role="status">{notice}</p>}
      {authors.isPending ? <p className="faint">正在读取…</p> : authors.isError ? <p className="error">{authors.error.message}</p>
        : !visible.length ? <p className="members-empty">没有符合条件的成员。</p> : <>
          <div className="author-columns"><span>成员</span><span>登录方式</span><span>所属组织与角色</span><span>实例管理员</span></div>
          <ul className="author-list">{visible.map(author => <AuthorRow key={author.id} author={author} />)}</ul>
        </>}
      {adding && <MemberDialog onClose={message => {
        setAdding(false)
        setNotice(message)
        if (message) { setSearch(''); setFilter('all') }
      }} />}
    </div>
  </section>
}

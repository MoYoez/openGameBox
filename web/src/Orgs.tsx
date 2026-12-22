import { useState } from 'react'
import type { FormEvent } from 'react'
import '@material/web/ripple/ripple.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, Pencil, Trash2, UserMinus, UserPlus } from 'lucide-react'
import { authorsKey, createOrg, createScopedToken, deleteOrg, listAuthors, listOrgMembers, listOrgs, meKey, orgMembersKey, orgsKey, removeOrgMember, renameOrg, setOrgMember } from './api'
import type { Author, Org, ProjectRole } from './api'
import { Choice, SubmitButton } from './controls'
import { MemberDialog, orgRoles } from './Members'
import { projectsKey } from './projects'
import { ScopedRunner } from './SetupAgents'
import { roleLabel } from './ShareDialog'
import { useSimple } from './simple'

// OrgsPanel creates orgs and manages who is in them. An org role applies to every project of the org.
export function OrgsPanel() {
  const client = useQueryClient()
  const orgs = useQuery({ queryKey: orgsKey, queryFn: listOrgs })
  const [name, setName] = useState('')
  const [open, setOpen] = useState<number>()
  const create = useMutation({
    mutationFn: () => createOrg(name.trim()),
    onSuccess: org => {
      setName('')
      setOpen(org.id)
      client.invalidateQueries({ queryKey: orgsKey })
      client.invalidateQueries({ queryKey: authorsKey })
    },
  })
  const submit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); create.mutate() }
  return <section className="admin-card" aria-labelledby="orgs-title">
    <div className="profile-sheet">
      <div className="menu-head"><h2 id="orgs-title">组织</h2></div>
      <div className="admin-fields">
        <p className="faint">成员的组织权限适用于所有组织项目。如果某个项目单独授予了更高权限，以项目权限为准。</p>
        {orgs.isPending ? <p className="faint">正在读取…</p> : orgs.isError ? <p className="error">{orgs.error.message}</p>
          : orgs.data.length === 0 ? <p className="faint">还没有组织。</p>
            : <ul className="org-list">{orgs.data.map(org => <OrgRow key={org.id} org={org} open={open === org.id} onToggle={() => setOpen(open === org.id ? undefined : org.id)} />)}</ul>}
        <form className="org-create" onSubmit={submit}>
          <input value={name} placeholder="新组织的名称，比如「独立游戏小组」" aria-label="组织名称" onChange={event => setName(event.target.value)} />
          <SubmitButton disabled={!name.trim() || create.isPending}>新建组织</SubmitButton>
        </form>
        {create.isError && <p className="error">{create.error.message}</p>}
      </div>
    </div>
  </section>
}

function OrgRow({ org, open, onToggle }: { org: Org; open: boolean; onToggle: () => void }) {
  const client = useQueryClient()
  const admin = org.role === 'admin'
  const [title, setTitle] = useState<string>()
  const [confirming, setConfirming] = useState(false)
  const refresh = () => {
    client.invalidateQueries({ queryKey: orgsKey, exact: true })
    client.invalidateQueries({ queryKey: authorsKey })
  }
  const rename = useMutation({ mutationFn: () => renameOrg(org.id, title!.trim()), onSuccess: () => { setTitle(undefined); refresh() } })
  const drop = useMutation({ mutationFn: () => deleteOrg(org.id), onSuccess: refresh })
  const error = rename.error ?? drop.error

  return <li className="org-row" data-open={open || undefined}>
    <div className="org-head">
      <button type="button" className="org-toggle" aria-expanded={open} onClick={onToggle}>
        <md-ripple aria-hidden="true" /><Building2 size={16} />
        {title === undefined ? <b>{org.name}</b> : null}
        <span className="faint">{org.members} 人，你是{roleLabel[org.role]}</span>
      </button>
      {title !== undefined && <form className="org-rename" onSubmit={event => { event.preventDefault(); rename.mutate() }}>
        <input autoFocus value={title} aria-label="组织名称" onChange={event => setTitle(event.target.value)} />
        <button type="submit" className="file-link" disabled={!title.trim()}>保存</button>
        <button type="button" className="file-link faint" onClick={() => setTitle(undefined)}>取消</button>
      </form>}
      {admin && title === undefined && <button type="button" className="icon-action small" aria-label="改名" data-tip="改名" onClick={() => setTitle(org.name)}>
        <md-ripple aria-hidden="true" /><Pencil size={14} />
      </button>}
      {admin && (confirming
        ? <button type="button" className="danger-chip" onClick={() => drop.mutate()} onMouseLeave={() => setConfirming(false)}>确认删除</button>
        : <button type="button" className="icon-action small" aria-label="删除组织" data-tip="删除组织，项目和项目成员会保留" onClick={() => setConfirming(true)}>
          <md-ripple aria-hidden="true" /><Trash2 size={14} />
        </button>)}
    </div>
    {error && <p className="error">{error.message}</p>}
    {open && <OrgMembers org={org} />}
  </li>
}

// Org admins can manage their own members without access to the instance admin page.
export function OrgMembers({ org }: { org: Org }) {
  const simple = useSimple()
  const client = useQueryClient()
  const me = client.getQueryData<Author>(meKey)!
  const admin = org.role === 'admin'
  const members = useQuery({ queryKey: orgMembersKey(org.id), queryFn: () => listOrgMembers(org.id) })
  const authors = useQuery({ queryKey: authorsKey, queryFn: listAuthors, enabled: admin })
  const [adding, setAdding] = useState(false)
  const [notice, setNotice] = useState('')
  const change = useMutation({
    mutationFn: ({ id, role }: { id: number; role?: ProjectRole }) => role ? setOrgMember(org.id, id, role) : removeOrgMember(org.id, id),
    onSuccess: (next, { id }) => {
      setNotice('')
      client.setQueryData(orgMembersKey(org.id), next)
      client.invalidateQueries({ queryKey: orgsKey, exact: true })
      client.invalidateQueries({ queryKey: authorsKey })
      if (id === me.id) client.invalidateQueries({ queryKey: projectsKey })
    },
  })
  const outside = authors.data?.filter(author => !members.data?.some(member => member.id === author.id)) ?? []
  const error = members.error ?? authors.error ?? change.error
  const loading = members.isPending || (admin && authors.isPending)
  return <section className="org-body" aria-label="组织成员">
    {admin ? <div className="org-invite">
      <button type="button" className="tool-button org-add" aria-haspopup="dialog" disabled={!authors.data || !members.data || (!outside.length && !me.admin)}
        onClick={() => { change.reset(); setAdding(true) }}>
        <md-ripple aria-hidden="true" /><UserPlus size={15} />添加成员
      </button>
      {members.data && authors.data && !outside.length && <span className="faint">
        {authors.data.length ? '现有账号都已加入。' : '还没有可添加的账号。'}{me.admin ? '可直接创建账号并加入。' : '请联系实例管理员创建新账号。'}
      </span>}
    </div> : <p className="faint">你是{roleLabel[org.role]}，只有组织管理员能添加、移出成员或更改角色。</p>}
    {adding && <MemberDialog org={org} candidates={outside} onClose={message => { setAdding(false); setNotice(message) }} />}
    {notice && <p className="profile-ok" role="status">{notice}</p>}
    {loading && <p className="faint" role="status">正在读取成员…</p>}
    {error && <p className="error" role="alert">{error.message}</p>}
    {members.data && <ul className="member-list">{members.data.map(member => <li key={member.id}>
      <span className="member-initial">{member.name.slice(0, 1)}</span>
      <span className="member-name">{member.name}<small>{authors.data?.find(item => item.id === member.id)?.email ?? member.uuid.slice(0, 8)}</small></span>
      {admin ? <>
        <Choice label={`${member.name} 的角色`} value={member.role} onChange={role => change.mutate({ id: member.id, role })} options={orgRoles} />
        <button type="button" className="icon-action small" aria-label={`移出 ${member.name}`} data-tip="移出组织" disabled={change.isPending} onClick={() => change.mutate({ id: member.id })}>
          <md-ripple aria-hidden="true" /><UserMinus size={14} />
        </button>
      </> : <span className="chip">{roleLabel[member.role]}</span>}
    </li>)}</ul>}
    {admin && !simple && <ScopedRunner title="组织专用 runner" note="接入一台机器，只为这个组织的项目工作。" hint="在那台机器上运行这条命令，注册的 runner 只为这个组织的项目工作。命令只能用一次。" issue={() => createScopedToken(`/v1/orgs/${org.id}/harness-tokens`)} />}
  </section>
}

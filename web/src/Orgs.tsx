import { ScopedRunner } from './SetupAgents'
import { createScopedToken } from './api'
import { useState } from 'react'
import type { FormEvent } from 'react'
import '@material/web/button/filled-button.js'
import '@material/web/ripple/ripple.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, Pencil, Trash2, UserMinus, UserPlus } from 'lucide-react'
import { authorsKey, createOrg, deleteOrg, listAuthors, listOrgMembers, listOrgs, orgMembersKey, orgsKey, removeOrgMember, renameOrg, setOrgMember } from './api'
import type { Org, ProjectRole } from './api'
import { Choice } from './controls'
import { Picker } from './Picker'
import { roleLabel } from './ShareDialog'

const roles: ProjectRole[] = ['viewer', 'editor', 'admin']

// OrgsPanel creates orgs and manages who is in them. An org role applies to every project of the org.
export function OrgsPanel() {
  const client = useQueryClient()
  const orgs = useQuery({ queryKey: orgsKey, queryFn: listOrgs })
  const [name, setName] = useState('')
  const [open, setOpen] = useState<number>()
  const create = useMutation({
    mutationFn: () => createOrg(name.trim()),
    onSuccess: org => { setName(''); setOpen(org.id); client.invalidateQueries({ queryKey: orgsKey }) },
  })
  const submit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); create.mutate() }
  return <section className="admin-card" aria-labelledby="orgs-title">
    <div className="profile-sheet">
      <div className="menu-head"><h2 id="orgs-title">组织</h2></div>
      <div className="admin-fields">
        <p className="faint">组织把人和项目归到一起。成员在组织里是只读、编辑或管理员，这个角色对组织的所有项目生效；在某个项目里单独给的角色更高时，以高的为准。</p>
        {orgs.isPending ? <p className="faint">正在读取…</p> : orgs.isError ? <p className="error">{orgs.error.message}</p>
          : orgs.data.length === 0 ? <p className="faint">还没有组织。</p>
            : <ul className="org-list">{orgs.data.map(org => <OrgRow key={org.id} org={org} open={open === org.id} onToggle={() => setOpen(open === org.id ? undefined : org.id)} />)}</ul>}
        <form className="org-create" onSubmit={submit}>
          <input value={name} placeholder="新组织的名称，比如「独立游戏小组」" aria-label="组织名称" onChange={event => setName(event.target.value)} />
          <md-filled-button type="submit" disabled={!name.trim() || create.isPending}>新建组织</md-filled-button>
        </form>
        {create.isError && <p className="error">{create.error.message}</p>}
      </div>
    </div>
  </section>
}

function OrgRow({ org, open, onToggle }: { org: Org; open: boolean; onToggle: () => void }) {
  const client = useQueryClient()
  const admin = org.role === 'admin'
  const members = useQuery({ queryKey: orgMembersKey(org.id), queryFn: () => listOrgMembers(org.id), enabled: open })
  const authors = useQuery({ queryKey: authorsKey, queryFn: listAuthors, enabled: open && admin })
  const [title, setTitle] = useState<string>()
  const [confirming, setConfirming] = useState(false)
  const refresh = () => client.invalidateQueries({ queryKey: orgsKey })
  const put = (next: Awaited<ReturnType<typeof listOrgMembers>>) => { client.setQueryData(orgMembersKey(org.id), next); refresh() }
  const setRole = useMutation({ mutationFn: (input: { author: number; role: ProjectRole }) => setOrgMember(org.id, input.author, input.role), onSuccess: put })
  const remove = useMutation({ mutationFn: (author: number) => removeOrgMember(org.id, author), onSuccess: put })
  const rename = useMutation({ mutationFn: () => renameOrg(org.id, title!.trim()), onSuccess: () => { setTitle(undefined); refresh() } })
  const drop = useMutation({ mutationFn: () => deleteOrg(org.id), onSuccess: refresh })
  const error = setRole.error ?? remove.error ?? rename.error ?? drop.error
  const outside = authors.data?.filter(author => !members.data?.some(member => member.id === author.id)) ?? []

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
    {open && <div className="org-body">
      {admin && <ScopedRunner hint="在那台机器上运行这条命令，注册的 runner 只为这个组织的项目工作。命令只能用一次。" issue={() => createScopedToken(`/v1/orgs/${org.id}/harness-tokens`)} />}
      {members.isPending ? <p className="faint">正在读取…</p> : members.isError ? <p className="error">{members.error.message}</p>
        : <ul className="member-list">{members.data.map(member => <li key={member.id}>
          <span className="member-initial">{member.name.slice(0, 1)}</span>
          <span className="member-name">{member.name}</span>
          {admin ? <>
            <Choice label={`${member.name} 的角色`} value={member.role} onChange={role => setRole.mutate({ author: member.id, role })}
              options={roles.map(role => ({ value: role, label: roleLabel[role] }))} />
            <button type="button" className="icon-action small" aria-label="移出" data-tip="移出组织" onClick={() => remove.mutate(member.id)}>
              <md-ripple aria-hidden="true" /><UserMinus size={14} />
            </button>
          </> : <span className="chip">{roleLabel[member.role]}</span>}
        </li>)}</ul>}
      {admin && outside.length > 0 && <Picker label="添加成员" className="org-add" value="" onChange={author => setRole.mutate({ author: Number(author), role: 'editor' })}
        groups={[{ label: '添加为编辑', options: outside.map(author => ({ value: String(author.id), label: author.name, detail: author.email ?? author.uuid.slice(0, 8) })) }]}>
        <UserPlus size={14} /><span>添加成员</span>
      </Picker>}
      {error && <p className="error">{error.message}</p>}
    </div>}
  </li>
}

import { useEffect, useState } from 'react'
import type { RefObject } from 'react'
import '@material/web/ripple/ripple.js'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useParams } from '@tanstack/react-router'
import { Building2, Copy, Link2, Trash2, UserMinus } from 'lucide-react'
import { accessKey, createShareLink, getAccess, keepShareToken, listOrgs, openShareLink, orgsKey, removeMember, removeShareLink, setMemberRole, setProjectOrg } from './api'
import { getProject } from './projects'
import { Picker } from './Picker'
import type { ProjectRole, ShareLink } from './api'
import { Choice } from './controls'
import { loopback, privateLinkHint, privateNetwork } from './address'
import { TunnelPrompt } from './TunnelPrompt'

export const roleLabel: Record<ProjectRole, string> = { viewer: '只读', editor: '编辑', admin: '管理员' }
const linkLabel: Record<ShareLink['role'], { title: string; detail: string }> = {
  viewer: { title: '只读链接', detail: '任何人打开都能查看整个项目，不需要账号，不能修改' },
  editor: { title: '协作链接', detail: '登录后打开就成为编辑，可以一起修改' },
}

// ShareDialog manages who may open the project: share links and members with their roles.
export function ShareDialog({ dialog, projectId, base }: { dialog: RefObject<HTMLDialogElement | null>; projectId: string; base: string }) {
  const client = useQueryClient()
  const access = useQuery({ queryKey: accessKey(projectId), queryFn: () => getAccess(projectId) })
  const refresh = () => client.invalidateQueries({ queryKey: accessKey(projectId) })
  const create = useMutation({ mutationFn: (role: ShareLink['role']) => createShareLink(projectId, role), onSuccess: refresh })
  const revoke = useMutation({ mutationFn: (token: string) => removeShareLink(projectId, token), onSuccess: refresh })
  const setRole = useMutation({ mutationFn: (input: { author: number; role: ProjectRole }) => setMemberRole(projectId, input.author, input.role), onSuccess: next => client.setQueryData(accessKey(projectId), next) })
  const remove = useMutation({ mutationFn: (author: number) => removeMember(projectId, author), onSuccess: next => client.setQueryData(accessKey(projectId), next) })
  const [copied, setCopied] = useState<string>()
  const admin = access.data?.role === 'admin'
  const game = useQuery({ queryKey: ['projects', projectId], queryFn: () => getProject(projectId) })
  const orgs = useQuery({ queryKey: orgsKey, queryFn: listOrgs, enabled: admin })
  const move = useMutation({
    mutationFn: (org: number | null) => setProjectOrg(projectId, org),
    onSuccess: () => { client.invalidateQueries({ queryKey: ['projects', projectId] }); refresh() },
  })
  const error = create.error ?? revoke.error ?? setRole.error ?? remove.error ?? move.error
  const local = loopback(base)
  const internal = privateNetwork(base)
  const close = () => dialog.current!.close()
  const copy = (token: string) => navigator.clipboard.writeText(`${base}/share/${token}`).then(() => { setCopied(token); setTimeout(() => setCopied(undefined), 1500) })

  return <dialog ref={dialog} data-atom="share" className="profile-dialog share-dialog" aria-labelledby="share-title" onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="menu-head">
      <h2 id="share-title">分享与成员</h2>
      <button type="button" className="icon-button" aria-label="关闭" onClick={close}><md-ripple aria-hidden="true" /><span className="cross" /></button>
    </div>
    <div className="share-body">
      {access.isPending ? <p className="faint">正在读取…</p> : access.isError ? <p className="error">{access.error.message}</p> : <>
        {local && <TunnelPrompt />}
        {internal && <p className="runner-note">{privateLinkHint}</p>}
        {admin && <section>
          <h3>分享链接</h3>
          {(['viewer', 'editor'] as const).map(role => {
            const links = access.data.links.filter(link => link.role === role)
            return <div key={role} className="share-link">
              <p><b>{linkLabel[role].title}</b><span className="faint">{linkLabel[role].detail}</span></p>
              {links.map(link => <div key={link.token} className="share-link-row">
                <span className="mono">{`${base}/share/${link.token.slice(0, 8)}…`}</span>
                {(local || internal) && <span className="chip-scope">{local ? '本地地址' : '内网地址'}</span>}
                <button type="button" className="icon-action small" aria-label="复制" data-tip={copied === link.token ? '已复制' : '复制链接'} onClick={() => copy(link.token)}>
                  <md-ripple aria-hidden="true" /><Copy size={14} />
                </button>
                <button type="button" className="icon-action small" aria-label="作废" data-tip="作废这个链接，已经打开的人之后就进不来了" onClick={() => revoke.mutate(link.token)}>
                  <md-ripple aria-hidden="true" /><Trash2 size={14} />
                </button>
              </div>)}
              <button type="button" className="tool-button" disabled={create.isPending} onClick={() => create.mutate(role)}>
                <md-ripple aria-hidden="true" /><Link2 size={14} />新建{linkLabel[role].title}
              </button>
            </div>
          })}
        </section>}
        {admin && orgs.data && <section>
          <h3>所属组织</h3>
          <p className="faint share-note">组织成员按他们在组织里的角色参与这个项目。</p>
          <Picker label="所属组织" className="org-picker" value={String(game.data?.orgId ?? '')} onChange={value => move.mutate(value ? Number(value) : null)}
            groups={[{ label: '所属组织', options: [{ value: '', label: '不属于组织', detail: '只有项目成员能进来' },
              ...orgs.data.filter(org => org.role !== 'viewer').map(org => ({ value: String(org.id), label: org.name, detail: `${org.members} 人` }))] }]}>
            <Building2 size={14} /><span>{orgs.data.find(org => org.id === game.data?.orgId)?.name ?? '不属于组织'}</span>
          </Picker>
        </section>}
        <section>
          <h3>成员</h3>
          <ul className="member-list">{access.data.members.map(member => <li key={member.id}>
            <span className="member-initial">{member.name.slice(0, 1)}</span>
            <span className="member-name">{member.name}</span>
            {admin ? <>
              <Choice label={`${member.name} 的角色`} value={member.role} onChange={role => setRole.mutate({ author: member.id, role })}
                options={(['viewer', 'editor', 'admin'] as ProjectRole[]).map(role => ({ value: role, label: roleLabel[role] }))} />
              <button type="button" className="icon-action small" aria-label="移出" data-tip="移出项目" onClick={() => remove.mutate(member.id)}>
                <md-ripple aria-hidden="true" /><UserMinus size={14} />
              </button>
            </> : <span className="chip">{roleLabel[member.role]}</span>}
          </li>)}</ul>
          {!admin && <p className="faint">你是{roleLabel[access.data.role]}。只有管理员能邀请别人和调整角色。</p>}
        </section>
        {error && <p className="error">{error.message}</p>}
      </>}
    </div>
  </dialog>
}

// ShareOpen opens a share link: a signed-in author joins the project, anyone else reads it with the link.
export function ShareOpen() {
  const { token } = useParams({ strict: false }) as { token: string }
  const navigate = useNavigate()
  const open = useQuery({ queryKey: ['share', token], queryFn: () => openShareLink(token) })
  useEffect(() => {
    if (!open.data) return
    if (!open.data.signedIn) keepShareToken(token)
    navigate({ to: '/projects/$projectId', params: { projectId: String(open.data.projectId) } })
  }, [open.data])
  return open.isError ? <p className="page-note error" role="alert">{open.error.message}</p> : <p className="page-note" role="status">正在打开分享的项目…</p>
}

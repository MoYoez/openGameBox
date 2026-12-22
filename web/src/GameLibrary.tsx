import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from '@tanstack/react-router'
import '@material/web/ripple/ripple.js'
import { ArrowLeft, ArrowRight, Building2, ChevronRight, ImagePlus, Info, Users, X } from 'lucide-react'
import { accessKey, getAccess, listOrgs, orgsKey } from './api'
import type { Org } from './api'
import { OrgMembers } from './Orgs'
import { getProject, listProjects, projectsKey, uploadProjectCover } from './projects'
import type { Project } from './projects'
import { roleLabel } from './ShareDialog'
import emptyCover from './empty-cover.svg'
import { useSimple } from './simple'

const projectsQuery = { queryKey: projectsKey, queryFn: listProjects }
const orgsQuery = { queryKey: orgsKey, queryFn: listOrgs }
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', hour12: false })

function ProjectDetails({ game, org, onClose }: { game: Project; org?: Org; onClose: () => void }) {
  const simple = useSimple()
  const id = String(game.id)
  const dialog = useRef<HTMLDialogElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  const client = useQueryClient()
  const project = useQuery({ queryKey: ['projects', id], queryFn: () => getProject(id) })
  const access = useQuery({ queryKey: accessKey(id), queryFn: () => getAccess(id) })
  const cover = useMutation({
    mutationFn: (file: File) => uploadProjectCover(id, file),
    onSuccess: () => client.invalidateQueries({ queryKey: projectsKey, exact: true }),
  })
  const error = cover.error ?? project.error ?? access.error
  useEffect(() => { dialog.current!.showModal() }, [])

  return <dialog ref={dialog} className="profile-dialog project-detail" aria-labelledby="detail-heading" onClose={onClose}
    onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close() }}>
    <div className="menu-head">
      <h2 id="detail-heading">项目详情 <span className="mono">#{game.id}</span></h2>
      <button type="button" className="icon-button" aria-label="关闭" data-tip="关闭" onClick={() => dialog.current!.close()}>
        <md-ripple aria-hidden="true" /><X size={18} />
      </button>
    </div>
    <div className="project-detail-body">
      <div className="detail-cover">
        <img src={game.coverUrl ?? emptyCover} alt={game.coverUrl ? `${game.name} 的封面` : '未设置项目封面'} />
        {access.data && access.data.role !== 'viewer' && <>
          <button type="button" className="tool-button" disabled={cover.isPending} onClick={() => upload.current!.click()}>
            <md-ripple aria-hidden="true" /><ImagePlus size={16} />
            {cover.isPending ? '正在上传…' : game.coverUrl ? '更换封面' : '上传封面'}
          </button>
          <input ref={upload} type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif" onChange={event => {
            const file = event.target.files?.[0]
            if (file) cover.mutate(file)
            event.target.value = ''
          }} />
        </>}
      </div>
      {error && <p className="error" role="alert">{error.message}</p>}
      <div>
        <h3>{game.name}</h3>
        {game.description && <p className="game-description">{game.description}</p>}
      </div>
      <dl className="project-facts">
        <dt>所属组织</dt><dd>{org ? <Link to="/orgs/$orgId" params={{ orgId: String(org.id) }} onClick={() => dialog.current!.close()}>{org.name}</Link>
          : game.orgId === null ? '个人项目' : '未加入该组织'}</dd>
        {access.data && <><dt>我的权限</dt><dd>{roleLabel[access.data.role]}</dd></>}
        {project.data && !simple && <><dt>主分支</dt><dd className="mono">main {project.data.currentVersionId.slice(0, 8)}</dd></>}
        <dt>创建时间</dt><dd><time dateTime={game.createdAt}>{dateTime.format(new Date(game.createdAt))}</time></dd>
        <dt>最近更新</dt><dd><time dateTime={game.updatedAt}>{dateTime.format(new Date(game.updatedAt))}</time></dd>
      </dl>
      <Link className="tool-button primary" to="/projects/$projectId" params={{ projectId: id }}>
        <md-ripple aria-hidden="true" />进入项目<ArrowRight size={16} />
      </Link>
    </div>
  </dialog>
}

function GameRows({ games, orgs, currentOrg }: { games: Project[]; orgs?: Org[]; currentOrg?: Org }) {
  const [selected, setSelected] = useState<number>()
  const detail = games.find(game => game.id === selected)
  return <>
    <ul className="game-rows">
      {games.map(game => {
        const org = orgs?.find(item => item.id === game.orgId)
        return <li key={game.id}>
          <Link className="game-row" to="/projects/$projectId" params={{ projectId: String(game.id) }}>
            <md-ripple aria-hidden="true" />
            <img src={game.coverUrl ?? emptyCover} alt="" loading="lazy" />
            <span className="game-caption">
              <b>{game.name}</b>
              {game.description && <span>{game.description}</span>}
            </span>
            <span className="game-meta">
              {org && <span><Building2 size={13} />{org.name}</span>}
              <time dateTime={game.updatedAt}>{new Date(game.updatedAt).toLocaleDateString('zh-CN')}</time>
            </span>
          </Link>
          <button type="button" className="icon-action" aria-label={`${game.name} 的详情`} data-tip="详情" aria-haspopup="dialog" onClick={() => setSelected(game.id)}>
            <md-ripple aria-hidden="true" /><Info size={18} />
          </button>
        </li>
      })}
    </ul>
    {detail && <ProjectDetails game={detail} org={currentOrg ?? orgs?.find(org => org.id === detail.orgId)} onClose={() => setSelected(undefined)} />}
  </>
}

export function GameLibrary({ importButton }: { importButton: ReactNode }) {
  const games = useQuery(projectsQuery)
  const orgs = useQuery(orgsQuery)
  // On a reload the router looks for the fragment before sign-in and the lists have finished loading.
  useLayoutEffect(() => {
    if (games.isPending || orgs.isPending) return
    if (location.hash === '#games' || location.hash === '#organizations') {
      document.querySelector(location.hash)!.scrollIntoView({ behavior: 'instant' })
    }
  }, [games.isPending, orgs.isPending])

  return <div className="home-library">
    <section id="games" className="game-list" aria-labelledby="games-heading">
      <h2 id="games-heading">我的游戏{games.data && <span className="count">{games.data.length}</span>}{importButton}</h2>
      {games.isPending ? <p className="faint">正在读取…</p> : games.isError ? <p className="error">{games.error.message}</p>
        : games.data.length === 0 ? <p className="faint">还没有游戏，从上面选个模板开始吧。</p>
          : <GameRows games={games.data} orgs={orgs.data} />}
    </section>
    <section id="organizations" className="game-list" aria-labelledby="organizations-heading">
      <h2 id="organizations-heading">我的组织{orgs.data && <span className="count">{orgs.data.length}</span>}</h2>
      {orgs.isPending ? <p className="faint">正在读取…</p> : orgs.isError ? <p className="error">{orgs.error.message}</p>
        : orgs.data.length === 0 ? <p className="faint">还没有加入组织。</p>
          : <ul className="org-links">{orgs.data.map(org => <li key={org.id}>
            <Link to="/orgs/$orgId" params={{ orgId: String(org.id) }}>
              <md-ripple aria-hidden="true" />
              <span className="org-mark"><Building2 size={20} /></span>
              <span className="game-caption">
                <b>{org.name}</b>
                <span>{org.members} 位成员{games.data && `，${games.data.filter(game => game.orgId === org.id).length} 个项目`}</span>
              </span>
              <ChevronRight size={18} />
            </Link>
          </li>)}</ul>}
    </section>
  </div>
}

export function OrgProjects() {
  const { orgId } = useParams({ from: '/orgs/$orgId' })
  const [showMembers, setShowMembers] = useState(false)
  const orgs = useQuery(orgsQuery)
  const org = orgs.data?.find(item => String(item.id) === orgId)
  const games = useQuery({ ...projectsQuery, enabled: !!org, select: list => list.filter(game => game.orgId === Number(orgId)) })
  if (orgs.isPending) return <p className="page-note">正在读取组织…</p>
  if (orgs.isError) return <p className="page-note error">{orgs.error.message}</p>
  if (!org) return <p className="page-note">找不到组织，或你没有访问权限。</p>
  return <section className="org-projects" aria-labelledby="org-heading">
    <Link className="tool-button" to="/" hash="organizations"><ArrowLeft size={16} />我的组织</Link>
    <header>
      <span className="org-mark"><Building2 size={24} /></span>
      <div><h1 id="org-heading">{org.name}</h1><p>{org.members} 位成员 <span className="chip">{roleLabel[org.role]}</span></p></div>
      <button type="button" className="tool-button" aria-expanded={showMembers} onClick={() => setShowMembers(!showMembers)}>
        <md-ripple aria-hidden="true" /><Users size={16} />{showMembers ? '收起成员' : '组织成员'}
      </button>
    </header>
    {showMembers && <OrgMembers key={org.id} org={org} />}
    <section className="game-list" aria-labelledby="org-games-heading">
      <h2 id="org-games-heading">组织项目{games.data && <span className="count">{games.data.length}</span>}</h2>
      {games.isPending ? <p className="faint">正在读取…</p> : games.isError ? <p className="error">{games.error.message}</p>
        : games.data.length === 0 ? <p className="faint">这个组织还没有项目。</p>
          : <GameRows games={games.data} currentOrg={org} />}
    </section>
  </section>
}

import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import '@material/web/button/filled-button.js'
import '@material/web/ripple/ripple.js'
import { Bot, Building2, Globe, SlidersHorizontal, Users } from 'lucide-react'
import { localLinkHint, loopback } from './address'
import { getMe, getSetup, harnessesKey, listHarnesses, meKey, reconnectTunnel, saveSetup, setupKey, tunnelQuery } from './api'
import type { SetupHarness, SetupSettings } from './api'
import { TunnelFields } from './Setup'
import { InstancePanel, MembersPanel } from './Profile'
import { OrgsPanel } from './Orgs'
import { HarnessStep } from './SetupAgents'

const harnessPoll = 5000

function AgentsPanel() {
  const client = useQueryClient()
  const setup = useQuery({ queryKey: setupKey, queryFn: getSetup })
  const live = useQuery({ queryKey: harnessesKey, queryFn: () => listHarnesses(), refetchInterval: harnessPoll })
  const [draft, setDraft] = useState<SetupHarness[]>()
  const harnesses = draft ?? setup.data?.settings.harnesses ?? []
  const save = useMutation({
    mutationFn: () => saveSetup({ ...setup.data!.settings, harnesses }, true),
    onSuccess: next => { client.setQueryData(setupKey, next); setDraft(undefined); client.invalidateQueries({ queryKey: harnessesKey }) },
  })
  if (!setup.data) return null
  return <section className="admin-card">
    <HarnessStep showBuild harnesses={harnesses} live={live.data ?? []} localRunner={setup.data.settings.localRunner} onChange={setDraft} />
    {save.isError && <p className="error">{save.error.message}</p>}
    <div className="login-actions">
      <md-filled-button type="button" disabled={save.isPending} onClick={() => save.mutate()}>{draft ? '保存并探测 Agent' : '重新探测 Agent'}</md-filled-button>
    </div>
  </section>
}

// TunnelPanel changes how the studio is reached from outside; a new tunnel starts as soon as it is saved.
function TunnelPanel() {
  const client = useQueryClient()
  const setup = useQuery({ queryKey: setupKey, queryFn: getSetup })
  const [draft, setDraft] = useState<SetupSettings['tunnel']>()
  const status = useQuery(tunnelQuery)
  const save = useMutation({
    mutationFn: () => saveSetup({ ...setup.data!.settings, tunnel: draft! }),
    onSuccess: next => { client.setQueryData(setupKey, next); setDraft(undefined) },
    onSettled: () => client.invalidateQueries({ queryKey: tunnelQuery.queryKey }),
  })
  // The link that stopped running starts again as it is set; why it does not start shows as its status.
  const reconnect = useMutation({ mutationFn: reconnectTunnel, onSettled: () => client.invalidateQueries({ queryKey: tunnelQuery.queryKey }) })
  if (!setup.data) return null
  const tunnel = draft === undefined ? setup.data.settings.tunnel : draft
  const stopped = status.data?.state === 'stopped'
  const retry = stopped && draft === undefined
  return <section className="admin-card" aria-labelledby="tunnel-title">
    <form className="profile-sheet" onSubmit={event => { event.preventDefault(); if (retry) reconnect.mutate(); else save.mutate() }}>
      <div className="menu-head">
        <h2 id="tunnel-title">公开链接</h2>
      </div>
      <div className="admin-fields">
        <p className="faint">别人打开试玩、分享链接和在其他机器上注册 runner 时用的公开地址。匿名临时链接不需要账号，重启后地址会变；需要固定地址时用自己的隧道。</p>
        <TunnelFields tunnel={tunnel} onChange={setDraft} />
        {status.data?.publicUrl && <p className="faint">当前公开链接：{status.data.publicUrl}
          {loopback(status.data.publicUrl) && <span className="runner-note"> {localLinkHint}</span>}
        </p>}
        {status.data?.note && <p className={stopped ? 'error' : 'faint'}>{status.data.note}</p>}
      </div>
      {save.isError && <p className="error">{save.error.message}</p>}
      <div className="login-actions">
        <md-filled-button type="submit" disabled={(draft === undefined && !stopped) || save.isPending || reconnect.isPending}>{save.isPending ? '正在保存…' : reconnect.isPending ? '正在连接…' : retry ? '重新连接' : '保存'}</md-filled-button>
      </div>
    </form>
  </section>
}

const sections = [
  { id: 'agents', label: 'Agent', icon: Bot, panel: AgentsPanel },
  { id: 'tunnel', label: '公开链接', icon: Globe, panel: TunnelPanel },
  { id: 'members', label: '成员', icon: Users, panel: MembersPanel },
  { id: 'orgs', label: '组织', icon: Building2, panel: OrgsPanel },
  { id: 'instance', label: '实例设置', icon: SlidersHorizontal, panel: InstancePanel },
]

// AdminPage is one surface: the section list on the left and the chosen section beside it.
export function AdminPage() {
  const me = useQuery({ queryKey: meKey, queryFn: getMe })
  const [section, setSection] = useState(sections[0].id)
  if (!me.data?.admin) return <p className="page-note">只有管理员可以打开管理后台。</p>
  const Panel = sections.find(item => item.id === section)!.panel
  return <section className="admin-view" aria-labelledby="admin-heading">
    <nav className="admin-nav" aria-label="管理后台">
      <h1 id="admin-heading">管理后台</h1>
      {sections.map(item => <button key={item.id} type="button" className="admin-link" aria-current={item.id === section || undefined} onClick={() => setSection(item.id)}>
        <md-ripple aria-hidden="true" /><item.icon size={16} />{item.label}
      </button>)}
    </nav>
    <div className="admin-pane"><Panel /></div>
  </section>
}

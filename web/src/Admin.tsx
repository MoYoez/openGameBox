import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import '@material/web/button/filled-button.js'
import '@material/web/ripple/ripple.js'
import { Bot, Building2, Globe, RefreshCw, SlidersHorizontal, Users } from 'lucide-react'
import { linkFields, localLinkHint, loopback, privateLinkHint, privateNetwork, publicLink } from './address'
import type { PublicLink } from './address'
import { getMe, getSetup, harnessesKey, listHarnesses, meKey, reconnectTunnel, saveSetup, setupKey, tunnelQuery } from './api'
import { SubmitButton } from './controls'
import type { SetupHarness } from './api'
import { Picker } from './Picker'
import { TunnelFields } from './Setup'
import { InstancePanel } from './Profile'
import { MembersPanel } from './Members'
import { OrgsPanel } from './Orgs'
import { HarnessStep } from './SetupAgents'
import { TunnelError } from './TunnelHelp'
import { say, useSay, useSimple } from './simple'

const harnessPoll = 5000

function AgentsPanel() {
  const say = useSay()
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
    <HarnessStep showBuild harnesses={harnesses} live={live.data ?? []} localRunner={setup.data.settings.localRunner} onChange={setDraft}
      action={!draft && <button type="button" className="tool-button" disabled={save.isPending} onClick={() => save.mutate()}>
        <md-ripple aria-hidden="true" /><RefreshCw size={16} />{say('重新探测', '重新检查')}
      </button>} />
    {save.isError && <p className="error">{save.error.message}</p>}
    {draft && <div className="login-actions">
      <md-filled-button type="button" disabled={save.isPending} onClick={() => save.mutate()}>{say('保存并探测 Agent', '保存')}</md-filled-button>
    </div>}
  </section>
}

// TunnelPanel changes how the studio is reached from outside; a new tunnel starts as soon as it is saved.
function TunnelPanel() {
  const say = useSay()
  const client = useQueryClient()
  const setup = useQuery({ queryKey: setupKey, queryFn: getSetup })
  const [draft, setDraft] = useState<PublicLink>()
  const status = useQuery(tunnelQuery)
  const save = useMutation({
    mutationFn: () => saveSetup({ ...setup.data!.settings, ...linkFields(draft!) }),
    onSuccess: next => { client.setQueryData(setupKey, next); setDraft(undefined) },
    onSettled: () => client.invalidateQueries({ queryKey: tunnelQuery.queryKey }),
  })
  // The link that stopped running starts again as it is set; why it does not start shows as its status.
  const reconnect = useMutation({ mutationFn: reconnectTunnel, onSettled: () => client.invalidateQueries({ queryKey: tunnelQuery.queryKey }) })
  if (!setup.data) return null
  const link = draft === undefined ? publicLink(setup.data.settings) : draft
  const stopped = status.data?.state === 'stopped'
  const retry = stopped && draft === undefined
  const failure = save.error?.message ?? (retry ? reconnect.error?.message ?? status.data?.note : undefined)
  return <section className="admin-card" aria-labelledby="tunnel-title">
    <form className="profile-sheet" onSubmit={event => { event.preventDefault(); if (retry) reconnect.mutate(); else if (draft !== undefined) save.mutate() }}>
      <div className="menu-head">
        <h2 id="tunnel-title">公开链接</h2>
      </div>
      <div className="admin-fields">
        <p className="faint">{say('试玩、分享和异地 runner 使用这个地址。临时链接重启后会变；已有穿透服务或反向代理时，选「自己的隧道」。', '要把游戏发给别人玩，需要开启公开链接。临时链接在创作室重启后会变。')}</p>
        <TunnelFields link={link} state={setup.data} onChange={value => { setDraft(value); save.reset() }} />
        {draft === undefined && status.data?.publicUrl && <p className="faint">当前公开链接：{status.data.publicUrl}
          {loopback(status.data.publicUrl) && <span className="runner-note"> {localLinkHint}</span>}
          {privateNetwork(status.data.publicUrl) && <span className="runner-note"> {privateLinkHint}</span>}
        </p>}
        {draft === undefined && status.data?.state === 'starting' && <p className="faint">{status.data.note}</p>}
        {save.isSuccess && link?.provider === 'external' && <p className="profile-ok" role="status">已更新分享和异地 runner 的对外地址。</p>}
      </div>
      {failure && <TunnelError message={failure} provider={link?.provider} />}
      <div className="login-actions">
        <SubmitButton disabled={(draft === undefined && !stopped) || save.isPending || reconnect.isPending}>{save.isPending ? '正在保存…' : reconnect.isPending ? '正在连接…' : retry ? '重新连接' : '保存'}</SubmitButton>
      </div>
    </form>
  </section>
}

// Simple mode names the Agent and instance sections after what they are for.
const sectionLabel = (item: { id: string; label: string }) => item.id === 'agents' ? say('Agent', 'AI 助手') : item.id === 'instance' ? say('实例设置', '创作室设置') : item.label

const sections = [
  { id: 'agents', label: 'Agent', icon: Bot, panel: AgentsPanel },
  { id: 'tunnel', label: '公开链接', icon: Globe, panel: TunnelPanel },
  { id: 'members', label: '成员', icon: Users, panel: MembersPanel },
  { id: 'orgs', label: '组织', icon: Building2, panel: OrgsPanel },
  { id: 'instance', label: '实例设置', icon: SlidersHorizontal, panel: InstancePanel },
]


export function AdminPage() {
  useSimple()
  const me = useQuery({ queryKey: meKey, queryFn: getMe })
  const [section, setSection] = useState(sections[0].id)
  if (!me.data?.admin) return <p className="page-note">只有管理员可以打开管理后台。</p>
  const active = sections.find(item => item.id === section)!
  return <section className="admin-view" aria-labelledby="admin-heading">
    <nav className="admin-nav" aria-label="管理后台">
      <h1 id="admin-heading">管理后台</h1>
      <Picker className="admin-picker" label={`切换栏目，当前为${sectionLabel(active)}`} value={section} onChange={setSection} groups={[{ options: sections.map(item => ({
        value: item.id, label: <><item.icon size={17} aria-hidden="true" />{sectionLabel(item)}</>,
      })) }]}>
        <active.icon size={17} aria-hidden="true" />{sectionLabel(active)}
      </Picker>
      {sections.map(item => <button key={item.id} type="button" className="admin-link" aria-current={item.id === section || undefined} onClick={() => setSection(item.id)}>
        <md-ripple aria-hidden="true" /><item.icon size={16} />{sectionLabel(item)}
      </button>)}
    </nav>
    <div className="admin-pane" key={section}><active.panel /></div>
  </section>
}

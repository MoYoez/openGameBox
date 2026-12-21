import { createContext, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Outlet, useRouterState } from '@tanstack/react-router'
import '@material/web/ripple/ripple.js'
import { House } from 'lucide-react'
import { getMe, getSetup, meKey, setupKey, shareToken } from './api'
import { SetupWizard } from './Setup'
import { AccountMenu, LoginView } from './auth'
import { TooltipLayer } from './Tooltip'


export const DraftContext = createContext<[string, Dispatch<SetStateAction<string>>] | null>(null)

const remoteCheckInterval = 10000

export function StudioShell() {
  const draft = useState('')
  const client = useQueryClient()
  const remote = window.openGameBoxRemote
  const setup = useQuery({
    queryKey: setupKey, queryFn: getSetup,
    refetchInterval: remote ? remoteCheckInterval : false, refetchIntervalInBackground: remote,
  })
  const disconnected = setup.isError || setup.isPaused
  const wasDisconnected = useRef(false)
  useEffect(() => {
    if (!remote) return
    if (disconnected) wasDisconnected.current = true
    else if (wasDisconnected.current && setup.isSuccess && !setup.isFetching) {
      wasDisconnected.current = false
      client.refetchQueries({ type: 'active', predicate: query => query.state.status === 'error' })
    }
  }, [client, remote, disconnected, setup.isSuccess, setup.isFetching])
  const me = useQuery({ queryKey: meKey, queryFn: getMe, enabled: !!setup.data?.hasAdmin })
  const resume = !!(setup.data?.hasAdmin && !setup.data.completed && me.data?.admin)
  const editor = useQuery({ queryKey: [...setupKey, 'admin'], queryFn: getSetup, enabled: resume })
  // Without an account, a share link still opens its project to read.
  const path = useRouterState({ select: state => state.location.pathname })
  const visitor = me.data === null && (path.startsWith('/share/') || path.startsWith('/c/') || (!!shareToken() && path.startsWith('/projects/')))
  const inStudio = setup.data?.completed && (me.data || visitor)
  return <div className="studio-shell">
    <header className="masthead">
      <Link className="brand" to="/" aria-label="openGameBox Studio 创作室首页">
        <span className="box-mark" aria-hidden="true"><i /><b /><em /></span>
        <span>openGameBox</span><span className="brand-studio">Studio</span>
      </Link>
      {inStudio && path !== '/' && <Link className="tool-button home-link" to="/">
        <md-ripple aria-hidden="true" /><House size={16} aria-hidden="true" />返回首页
      </Link>}
      <div className="masthead-actions">
        {remote && <span className="live" role="status" data-live={disconnected ? 'closed' : setup.isPending ? 'connecting' : 'open'}>
          {disconnected ? '远程连接已断开，正在重连…' : setup.isPending ? '正在连接…' : '远程已连接'}
        </span>}
        {setup.data?.completed && me.data && <AccountMenu me={me.data} />}
      </div>
    </header>
    <TooltipLayer />
    <DraftContext value={draft}><main>
      {setup.isPending && <p className="page-note" role="status">正在读取实例状态…</p>}
      {setup.isLoadingError && <p className="page-note error" role="alert">{remote ? '暂时无法读取远程创作室的实例信息。' : setup.error.message}</p>}
      {setup.data && !setup.data.hasAdmin && <SetupWizard state={setup.data} />}
      {resume && editor.data && <SetupWizard state={editor.data} />}
      {resume && editor.isLoadingError && <p className="page-note error" role="alert">{editor.error.message}</p>}
      {setup.data?.hasAdmin && me.isPending && <p className="page-note" role="status">正在确认登录状态…</p>}
      {me.isLoadingError && <p className="page-note error" role="alert">{me.error.message}</p>}
      {setup.data?.hasAdmin && me.data === null && !visitor && <LoginView />}
      {setup.data?.hasAdmin && !setup.data.completed && me.data && !me.data.admin && <div className="page-note">请用实例管理员账号继续设置。<AccountMenu me={me.data} /></div>}
      {setup.data?.completed && (me.data || visitor) && <Outlet />}
    </main></DraftContext>
  </div>
}

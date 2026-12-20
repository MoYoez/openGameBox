import { createContext, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, Outlet, useRouterState } from '@tanstack/react-router'
import '@material/web/ripple/ripple.js'
import { House } from 'lucide-react'
import { getMe, getSetup, meKey, setupKey, shareToken } from './api'
import { SetupWizard } from './Setup'
import { AccountMenu, LoginView } from './auth'
import { TooltipLayer } from './Tooltip'


export const DraftContext = createContext<[string, Dispatch<SetStateAction<string>>] | null>(null)


export function StudioShell() {
  const draft = useState('')
  const setup = useQuery({ queryKey: setupKey, queryFn: getSetup })
  const me = useQuery({ queryKey: meKey, queryFn: getMe, enabled: !!setup.data?.hasAdmin })
  const resume = !!(setup.data?.hasAdmin && !setup.data.completed && me.data?.admin)
  const editor = useQuery({ queryKey: [...setupKey, 'admin'], queryFn: getSetup, enabled: resume })
  // Without an account, a share link still opens its project to read.
  const path = useRouterState({ select: state => state.location.pathname })
  const visitor = me.data === null && (path.startsWith('/share/') || path.startsWith('/c/') || (!!shareToken() && path.startsWith('/projects/')))
  return <div className="studio-shell">
    <header className="masthead">
      <Link className="brand" to="/" aria-label="openGameBox Studio 创作室首页">
        <span className="box-mark" aria-hidden="true"><i /><b /><em /></span>
        <span>openGameBox</span><span className="brand-studio">Studio</span>
      </Link>
      {setup.data?.completed && (me.data || visitor) && <div className="masthead-actions">
        {path !== '/' && <Link className="tool-button home-link" to="/">
          <md-ripple aria-hidden="true" /><House size={16} aria-hidden="true" />返回首页
        </Link>}
        {me.data && <AccountMenu me={me.data} />}
      </div>}
    </header>
    <TooltipLayer />
    <DraftContext value={draft}><main>
      {setup.isPending && <p className="page-note" role="status">正在读取实例状态…</p>}
      {setup.isError && <p className="page-note error" role="alert">{setup.error.message}</p>}
      {setup.data && !setup.data.hasAdmin && <SetupWizard state={setup.data} />}
      {resume && editor.data && <SetupWizard state={editor.data} />}
      {resume && editor.isError && <p className="page-note error" role="alert">{editor.error.message}</p>}
      {setup.data?.hasAdmin && me.isPending && <p className="page-note" role="status">正在确认登录状态…</p>}
      {me.isError && <p className="page-note error" role="alert">{me.error.message}</p>}
      {setup.data?.hasAdmin && me.data === null && !visitor && <LoginView />}
      {setup.data?.hasAdmin && !setup.data.completed && me.data && !me.data.admin && <div className="page-note">请用实例管理员账号继续设置。<AccountMenu me={me.data} /></div>}
      {setup.data?.completed && (me.data || visitor) && <Outlet />}
    </main></DraftContext>
  </div>
}

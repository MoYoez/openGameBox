import '@material/web/button/filled-button.js'
import { TriangleAlert } from 'lucide-react'
import type { ErrorComponentProps } from '@tanstack/react-router'

// ErrorView is what a page that failed to render shows: what happened in plain words, a way back,
// and the error itself folded away for whoever reports it.
export function ErrorView({ error }: ErrorComponentProps) {
  return <section className="error-view" role="alert">
    <TriangleAlert size={28} className="error-view-icon" />
    <h1>页面出了点问题</h1>
    <p className="faint">刷新一下通常就好了。还是不行的话，把下面的错误信息发给管理员。</p>
    <div className="login-actions">
      <md-filled-button onClick={() => location.reload()}>刷新页面</md-filled-button>
      <a className="file-link" href="/">回到首页</a>
    </div>
    <details className="advanced">
      <summary>错误信息</summary>
      <pre className="mono">{error instanceof Error ? error.stack || error.message : String(error)}</pre>
    </details>
  </section>
}

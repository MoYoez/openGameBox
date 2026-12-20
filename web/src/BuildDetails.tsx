import { Moon } from 'lucide-react'
import type { BuildInfo } from './api'

export function BuildDetails({ build }: { build: BuildInfo }) {
  return <dl className="build-details">
    <div>
      <dt>版本号</dt>
      <dd><code>{build.version}</code>{build.nightly && <span className="chip"><Moon size={12} aria-hidden="true" />Nightly</span>}</dd>
    </div>
    <div>
      <dt>构建时间</dt>
      <dd>{build.buildTime
        ? <time dateTime={build.buildTime}>{build.buildTime.replace('T', ' ').replace(/Z$/, ' UTC')}</time>
        : '未写入'}</dd>
    </div>
    <div>
      <dt>Git 提交</dt>
      <dd>{build.commit ? <code data-tip={build.commit}>{build.commit.slice(0, 8)}</code> : '未写入'}</dd>
    </div>
  </dl>
}

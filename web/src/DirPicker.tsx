import { useId, useState } from 'react'
import '@material/web/ripple/ripple.js'
import { useQuery } from '@tanstack/react-query'
import { ArrowUp, Folder, FolderOpen } from 'lucide-react'
import { loopback } from './address'
import { harnessesKey, listDirectories, listHarnesses } from './api'
import type { Remote } from './api'
import { placeBelow } from './popover'

// DirPicker browses the folders on the machine of a Harness that serves the project, or on the game's server
// through it, and picks one. The Harness reads with its own user's rights and says when a folder is out of reach.
// absolute matches a Windows or POSIX absolute path.
const absolute = /^([a-zA-Z]:[\\/]|\/)/

export function DirPicker({ projectId, server, start, onPick }: { projectId: string; server?: Remote; start: string; onPick: (path: string) => void }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [path, setPath] = useState<string>()
  const harnesses = useQuery({ queryKey: [...harnessesKey, projectId], queryFn: () => listHarnesses(projectId), enabled: open })
  const harness = harnesses.data?.find(item => item.online)
  // Only an absolute path is a place to start from; anything else starts at the user's home folder.
  const at = path ?? (absolute.test(start) ? start : '')
  const listing = useQuery({
    queryKey: ['directories', projectId, harness?.id, server?.host, server?.port, server?.user, at],
    queryFn: () => listDirectories(projectId, { harnessId: harness!.id, path: at, server }),
    enabled: open && !!harness, retry: false,
  })
  const separator = listing.data?.path.includes('\\') ? '\\' : '/'
  const join = (name: string) => listing.data!.path.replace(/[\\/]+$/, '') + separator + name
  const up = () => {
    const current = listing.data!.path.replace(/[\\/]+$/, '')
    const cut = Math.max(current.lastIndexOf('/'), current.lastIndexOf('\\'))
    setPath(cut <= 0 ? current.slice(0, cut + 1) || '/' : current.slice(0, cut + (current[cut - 1] === ':' ? 1 : 0)))
  }
  return <>
    <button type="button" className="tool-button dir-pick" popoverTarget={id}><md-ripple aria-hidden="true" /><FolderOpen size={14} />选择</button>
    <div id={id} className="dir-picker popover-surface" popover="auto" onToggle={event => { const shown = (event as unknown as ToggleEvent).newState === 'open'; setOpen(shown); if (shown) { setPath(undefined); placeBelow(event.currentTarget) } }}>
      <p className="more-group-label">
        {server ? `${server.user}@${server.host} 上的目录` : `${harness?.name ?? 'Harness'} 所在机器上的目录`}
        {server && loopback(server.host) && <span className="chip-scope">本地地址</span>}
      </p>
      {harnesses.isSuccess && !harness && <p className="error">没有在线的 Harness，连上以后再选。</p>}
      {listing.isPending && harness && <p className="faint">正在读取…</p>}
      {listing.isError && <p className="error">{listing.error.message}</p>}
      {listing.data && <>
        <p className="mono dir-current">{listing.data.path}</p>
        {listing.data.error && <p className="error">{listing.data.error}</p>}
        <div className="dir-list">
          <button type="button" className="menu-row" onClick={up}><md-ripple aria-hidden="true" /><ArrowUp size={15} /><span>上一级</span></button>
          {listing.data.dirs.map(name => <button key={name} type="button" className="menu-row" onClick={() => setPath(join(name))}>
            <md-ripple aria-hidden="true" /><Folder size={15} /><span>{name}</span>
          </button>)}
          {!listing.data.error && listing.data.dirs.length === 0 && <p className="faint">这里没有子目录。</p>}
        </div>
        <button type="button" className="tool-button primary" disabled={!!listing.data.error} onClick={event => {
          onPick(listing.data!.path)
          ;(event.currentTarget.closest('[popover]') as HTMLElement).hidePopover()
        }}><md-ripple aria-hidden="true" />选用这个目录</button>
      </>}
    </div>
  </>
}

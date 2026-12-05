import { useEffect, useState } from 'react'
import type { RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import '@material/web/button/filled-button.js'
import '@material/web/ripple/ripple.js'
import { Crosshair, MessageSquarePlus } from 'lucide-react'
import { compare } from './api'
import { DiffView } from './DiffView'

interface ChangesDialogProps {
  dialog: RefObject<HTMLDialogElement | null>
  projectId: string
  base: string
  head: string
  title: string
  open: boolean
  onAttach: (paths: string[]) => void
  onTarget: (path: string) => void
}

export function ChangesDialog({ dialog, projectId, base, head, title, open, onAttach, onTarget }: ChangesDialogProps) {
  const diff = useQuery({ queryKey: ['projects', projectId, 'compare', base, head], queryFn: () => compare(projectId, base, head), enabled: open })
  const [selected, setSelected] = useState<string>()
  const files = diff.data?.files ?? []
  const file = files.find(item => item.path === selected) ?? files[0]
  useEffect(() => setSelected(undefined), [head])
  const close = () => dialog.current!.close()

  return <dialog ref={dialog} data-atom="changes" className="profile-dialog changes-dialog" aria-labelledby="changes-title"
    onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="changes-sheet">
      <div className="menu-head">
        <h2 id="changes-title">查看改动</h2>
        <span className="faint mono">{title}</span>
        <button type="button" className="icon-button" aria-label="关闭" onClick={close}><md-ripple aria-hidden="true" /><span className="cross" /></button>
      </div>
      {diff.isPending ? <p className="page-note faint">正在读取改动…</p> : diff.isError ? <p className="page-note error">{diff.error.message}</p> : <div className="changes-body">
        <ul className="changes-files">{files.map(item => <li key={item.path}>
          <button type="button" className="tree-row" aria-current={item.path === file?.path || undefined} onClick={() => setSelected(item.path)}>
            <md-ripple aria-hidden="true" /><span className="mono">{item.path}</span>
            <span className="diff"><ins>+{item.added}</ins> <del>−{item.removed}</del></span>
          </button>
        </li>)}</ul>
        {file && <div className="changes-diff">
          <div className="file-head">
            <span className="mono">{file.path}</span>
            <button type="button" className="icon-action small" aria-label="加入对话" data-tip="把这个文件加入对话" onClick={() => { onAttach([file.path]); close() }}>
              <md-ripple aria-hidden="true" /><MessageSquarePlus size={15} />
            </button>
            <button type="button" className="icon-action small" aria-label="只改这个文件" data-tip="只改这个文件" onClick={() => { onTarget(file.path); close() }}>
              <md-ripple aria-hidden="true" /><Crosshair size={15} />
            </button>
          </div>
          <DiffView key={file.path} projectId={projectId} versionId={head} path={file.path} patch={file.patch} removed={file.added === 0 && file.removed > 0} />
        </div>}
      </div>}
      <div className="login-actions">
        <md-filled-button type="button" disabled={!files.length} onClick={() => { onAttach(files.map(item => item.path)); close() }}>全部加入对话</md-filled-button>
      </div>
    </div>
  </dialog>
}

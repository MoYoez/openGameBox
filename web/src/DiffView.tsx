import { useQuery } from '@tanstack/react-query'
import { ChevronsUpDown } from 'lucide-react'
import { fileContent } from './api'
import type { LiveView } from './live'

interface Hunk { header: string; oldStart: number; newStart: number; lines: string[] }

const hunkHeader = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

function parse(patch: string): Hunk[] {
  const hunks: Hunk[] = []
  for (const line of patch.split('\n')) {
    const head = hunkHeader.exec(line)
    if (head) hunks.push({ header: line, oldStart: Number(head[1]), newStart: Number(head[2]), lines: [] })
    else if (hunks.length && (line.startsWith('+') || line.startsWith('-') || line.startsWith(' '))) hunks.at(-1)!.lines.push(line)
  }
  return hunks
}

// newEnd is the last line of the new file a hunk covers.
const newEnd = (hunk: Hunk) => hunk.newStart - 1 + hunk.lines.filter(line => !line.startsWith('-')).length

// DiffView shows a file's patch with line numbers. The unchanged lines between hunks open on request from the new version.
export function DiffView({ projectId, versionId, path, patch, removed, expanded, onExpand }: {
  projectId: string; versionId: string; path: string; patch: string; removed: boolean
  expanded: LiveView['expanded']; onExpand: (key: string) => void
}) {
  const hunks = parse(patch)
  const area = `diff:${versionId}:${path}`
  const gapKey = (index: number) => `${area}:gap:${index}`
  const open = hunks.some((_, index) => expanded[gapKey(index)]) || !!expanded[gapKey(hunks.length)]
  const source = useQuery({ queryKey: ['projects', projectId, 'file', versionId, path], queryFn: () => fileContent(projectId, versionId, path), enabled: open })
  const lines = source.data?.split('\n') ?? []

  // Gap i is the run of unchanged lines before hunk i; the gap after the last hunk has index hunks.length.
  function gap(index: number) {
    const from = index === 0 ? 1 : newEnd(hunks[index - 1]) + 1
    const to = index === hunks.length ? lines.length : hunks[index].newStart - 1
    const shift = index === 0 ? 0 : (hunks[index - 1].oldStart - hunks[index - 1].newStart)
      + hunks[index - 1].lines.filter(line => line.startsWith('-')).length - hunks[index - 1].lines.filter(line => line.startsWith('+')).length
    if (!expanded[gapKey(index)]) {
      const hidden = index === hunks.length ? !removed : from <= to
      return hidden && <button key={`gap-${index}`} type="button" className="diff-expand" data-anchor={gapKey(index)} onClick={() => onExpand(gapKey(index))}>
        <ChevronsUpDown size={13} />{index === hunks.length ? '展开后面的内容' : `展开 ${to - from + 1} 行未改动的内容`}
      </button>
    }
    if (source.isPending) return <p key={`gap-${index}`} className="diff-note">正在读取…</p>
    return lines.slice(from - 1, to).map((text, offset) => <span key={`gap-${index}-${offset}`} className="diff-line" data-anchor={`${area}:ctx:${from + offset}`} data-kind="ctx">
      <i>{from + offset + shift}</i><i>{from + offset}</i>{' ' + text}{'\n'}
    </span>)
  }

  return <pre className="diff-view" data-area={area} data-selectable>
    {hunks.map((hunk, index) => {
      let old = hunk.oldStart
      let next = hunk.newStart
      return [gap(index), <span key={`head-${index}`} className="diff-line" data-kind="hunk" data-anchor={`${area}:head:${index}`}><i /><i />{hunk.header}{'\n'}</span>,
        ...hunk.lines.map((line, offset) => {
          const kind = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'ctx'
          const left = kind === 'add' ? '' : old++
          const right = kind === 'del' ? '' : next++
          return <span key={`${index}-${offset}`} className="diff-line" data-kind={kind} data-anchor={`${area}:${index}:${offset}`}><i>{left}</i><i>{right}</i>{line}{'\n'}</span>
        })]
    })}
    {hunks.length > 0 && !removed && (source.data === undefined || newEnd(hunks.at(-1)!) < lines.length) && gap(hunks.length)}
  </pre>
}

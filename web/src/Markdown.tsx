import { marked } from 'marked'

export function Markdown({ text, className, anchor }: { text: string; className?: string; anchor?: string }) {
  return <div className={'markdown ' + (className ?? '')} data-anchor={anchor} dangerouslySetInnerHTML={{ __html: marked.parse(text, { async: false, gfm: true, breaks: true }) }} />
}

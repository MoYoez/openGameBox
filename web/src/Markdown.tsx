import { marked } from 'marked'

export function Markdown({ text, className }: { text: string; className?: string }) {
  return <div className={'markdown ' + (className ?? '')} dangerouslySetInnerHTML={{ __html: marked.parse(text, { async: false, gfm: true, breaks: true }) }} />
}

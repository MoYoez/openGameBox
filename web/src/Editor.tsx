import { useEffect, useRef } from 'react'
import { basicSetup } from 'codemirror'
import { EditorState } from '@codemirror/state'
import type { Extension } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { indentWithTab } from '@codemirror/commands'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { yaml } from '@codemirror/lang-yaml'
import { markdown } from '@codemirror/lang-markdown'
import { yCollab } from 'y-codemirror.next'
import type { SharedDoc } from './live'

const languages: Record<string, () => Extension> = {
  js: () => javascript(), mjs: () => javascript(), jsx: () => javascript({ jsx: true }),
  ts: () => javascript({ typescript: true }), tsx: () => javascript({ typescript: true, jsx: true }),
  json: () => json(), html: () => html(), css: () => css(), yaml: () => yaml(), yml: () => yaml(), md: () => markdown(),
}

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '12.5px', backgroundColor: 'var(--bg)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.6' },
  '.cm-gutters': { backgroundColor: 'var(--bg)', border: 'none', color: 'var(--faint)' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: '#0284c70d' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: '#0284c733 !important' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '.cm-panels': { backgroundColor: 'var(--surface)', borderColor: 'var(--line)' },
  '.cm-tooltip': { border: 'none', borderRadius: '10px', boxShadow: '0 8px 24px #0000001f', overflow: 'hidden' },
})

interface CodeEditorProps {
  path: string
  anchor?: string
  value: string
  readOnly: boolean
  onChange?: (value: string) => void
  onSave?: () => void
  // shared binds the editor to a document edited together; its text and others' cursors come from there.
  shared?: SharedDoc
}

export function CodeEditor({ path, anchor, value, readOnly, onChange, onSave, shared }: CodeEditorProps) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView>(null)
  const handlers = useRef({ onChange, onSave })
  handlers.current = { onChange, onSave }

  useEffect(() => {
    const language = languages[path.split('.').at(-1)!.toLowerCase()]
    view.current = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: shared ? shared.text.toString() : value,
        extensions: [
          basicSetup, theme, language ? language() : [], shared ? yCollab(shared.text, shared.awareness) : [],
          keymap.of([indentWithTab, { key: 'Mod-s', preventDefault: true, run: () => { handlers.current.onSave?.(); return true } }]),
          EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly),
          EditorView.updateListener.of(update => { if (update.docChanged) handlers.current.onChange?.(update.state.doc.toString()) }),
        ],
      }),
    })
    if (!readOnly) view.current.focus()
    return () => view.current!.destroy()
  }, [path, readOnly, shared])

  useEffect(() => {
    if (shared) return
    const current = view.current!.state.doc.toString()
    if (current !== value) view.current!.dispatch({ changes: { from: 0, to: current.length, insert: value } })
  }, [value])

  return <div ref={host} className="code-editor" data-area={anchor} data-anchor={anchor} data-editing={!readOnly || undefined} />
}

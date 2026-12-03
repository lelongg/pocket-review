import { useMemo } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noopener noreferrer')
  }
})

export function Markdown({ source, className }: { source: string | null | undefined; className?: string }) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(source ?? '', { gfm: true, breaks: true, async: false })), [source])
  return <div className={`markdown ${className ?? ''}`} dangerouslySetInnerHTML={{ __html: html }} />
}

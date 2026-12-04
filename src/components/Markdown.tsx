import { useMemo } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noopener noreferrer')
  }
})

export function Markdown({ source, className, breaks = true }: { source: string | null | undefined; className?: string; breaks?: boolean }) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(source ?? '', { gfm: true, breaks, async: false })), [source, breaks])
  return <div className={`markdown ${className ?? ''}`} dangerouslySetInnerHTML={{ __html: html }} />
}

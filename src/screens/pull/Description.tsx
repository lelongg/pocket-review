import { useLayoutEffect, useRef, useState } from 'react'
import { Markdown } from '../../components/Markdown'

const MAX = 360

export function Description({ body }: { body: string | null }) {
  const ref = useRef<HTMLDivElement>(null)
  const [long, setLong] = useState(false)
  const [expanded, setExpanded] = useState(false)

  useLayoutEffect(() => {
    const el = ref.current
    if (el) setLong(el.scrollHeight > MAX + 120)
  }, [body])

  if (!body?.trim()) return <p className="ov-no-desc muted">No description provided.</p>

  const clamp = long && !expanded
  return (
    <section className="ov-desc">
      <div ref={ref} className={`ov-desc-body ${clamp ? 'is-clamped' : ''}`} style={clamp ? { maxHeight: MAX } : undefined}>
        <Markdown source={body} />
      </div>
      {long && (
        <button className="btn btn-ghost ov-desc-toggle" onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show less' : 'Show full description'}
        </button>
      )}
    </section>
  )
}

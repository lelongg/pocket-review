import { jobState, formatSeconds } from './analysis'

export interface Dot {
  key: string | number
  conclusion: string | null
  seconds?: number | null
  at?: string
  href?: string
}

export function HistoryDots({ dots, label, current }: { dots: Dot[]; label: string; current?: string | null }) {
  if (!dots.length && current === undefined) return null
  const ordered = [...dots].reverse()
  return (
    <span className="ci-dots" role="img" aria-label={label} title={label}>
      {ordered.map((d) => {
        const state = jobState('completed', d.conclusion)
        const title = [d.conclusion ?? 'unknown', formatSeconds(d.seconds), d.at ? new Date(d.at).toLocaleString() : ''].filter(Boolean).join(' · ')
        return d.href ? (
          <a key={d.key} className={`ci-dot is-${state}`} href={d.href} target="_blank" rel="noreferrer" title={title} onClick={(e) => e.stopPropagation()} />
        ) : (
          <span key={d.key} className={`ci-dot is-${state}`} title={title} />
        )
      })}
      {current !== undefined && <span className={`ci-dot is-current is-${current}`} title="This PR" />}
    </span>
  )
}

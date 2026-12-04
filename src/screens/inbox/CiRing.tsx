import type { CheckRollup } from '../../api/inbox'

const PASS = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])
const FAIL = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'])

function ciCounts(rollup: CheckRollup | null | undefined) {
  if (!rollup) return null
  let pass = 0
  let fail = 0
  let total = 0
  const c = rollup.contexts
  for (const e of [...(c?.checkRunCountsByState ?? []), ...(c?.statusContextCountsByState ?? [])]) {
    total += e.count
    if (PASS.has(e.state)) pass += e.count
    else if (FAIL.has(e.state)) fail += e.count
  }
  if (!total) {
    const s = rollup.state
    if (!s) return null
    total = 1
    if (s === 'SUCCESS') pass = 1
    else if (s === 'FAILURE' || s === 'ERROR') fail = 1
  }
  return { pass, fail, pending: total - pass - fail, total }
}

export function CiRing({ rollup }: { rollup: CheckRollup | null | undefined }) {
  const n = ciCounts(rollup)
  if (!n) return null
  const r = 7
  const len = 2 * Math.PI * r
  const seg = (count: number) => (count / n.total) * len
  const arcs = [
    { count: n.fail, color: 'var(--danger)' },
    { count: n.pass, color: 'var(--success)' },
    { count: n.pending, color: 'var(--warning)' },
  ]
  let offset = 0
  const state = n.fail ? 'fail' : n.pending ? 'pending' : 'pass'
  const title = `${n.pass} passed, ${n.fail} failed, ${n.pending} running or queued`
  return (
    <span className={`ci-ring is-${state}`} title={title} aria-label={title}>
      <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true">
        <circle cx="9" cy="9" r={r} fill="none" stroke="var(--border-muted)" strokeWidth="2.6" />
        {arcs.map((a, i) => {
          if (!a.count) return null
          const d = seg(a.count)
          const el = (
            <circle
              key={i}
              cx="9"
              cy="9"
              r={r}
              fill="none"
              stroke={a.color}
              strokeWidth="2.6"
              strokeDasharray={`${d} ${len - d}`}
              strokeDashoffset={-offset}
              transform="rotate(-90 9 9)"
            />
          )
          offset += d
          return el
        })}
      </svg>
      <span className="ci-ring-text">{n.fail ? `${n.fail} failed` : `${n.pass}/${n.total}`}</span>
    </span>
  )
}

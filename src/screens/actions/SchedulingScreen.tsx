import { useMemo, useState, type ReactNode } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Avatar } from '../../components/Avatar'
import { ErrorBox } from '../../components/ErrorBox'
import { Icon } from '../../components/Icon'
import { PullToRefresh } from '../../components/PullToRefresh'
import { TopBar } from '../../components/TopBar'
import { useHotkeys } from '../../lib/hotkeys'
import { relativeTime } from '../../lib/time'
import { CheckIcon } from '../pull/CheckIcon'
import { formatSeconds, jobState, median, useNow } from '../ci/analysis'
import { ActionsTabs } from './ActionsTabs'
import { ConcurrencyChart } from './ConcurrencyChart'
import { useRecentRuns, useWindowJobs, useRepo, useRunners, useWorkflowFiles, useWorkflows, type JobsProgress, type RepoRef, type Run, type Runner, type Workflow } from './api'
import { eventLabel, runState, title } from './health'
import { callers, isBot, nextTicks, pools, scheduleDelay, slots, triggers, upstream, waitSummary, type Bar, type Member, type Pool, type Slot, type Spec, type Val } from './scheduling'
import '../ci/Ci.css'
import './Actions.css'

const GAP = 3
const PAD = 60_000

const BURSTS = 12
const WINDOWS = [
  { id: '1h', label: 'Last hour', hours: 1 },
  { id: '24h', label: '24 hours', hours: 24 },
  { id: '7d', label: '7 days', hours: 24 * 7 },
] as const
const MIN_LABEL = 24

interface Axis {
  from: number
  segs: { a: number; b: number; x: number; w: number }[]
  x: (t: number) => number
}

function axisOf(intervals: [number, number][]): Axis {
  const sorted = intervals.filter(([a, b]) => b >= a).sort((p, q) => p[0] - q[0])
  const merged: [number, number][] = []
  for (const [a, b] of sorted) {
    const last = merged[merged.length - 1]
    if (last && a - PAD * 10 <= last[1]) last[1] = Math.max(last[1], b)
    else merged.push([a, b])
  }
  const padded = merged.slice(-BURSTS).map(([a, b]) => [a - PAD, b + PAD] as [number, number])
  const total = padded.reduce((s, [a, b]) => s + (b - a), 0) || 1
  const room = 100 - GAP * Math.max(0, padded.length - 1)
  let x = 0
  const segs = padded.map(([a, b]) => {
    const w = ((b - a) / total) * room
    const seg = { a, b, x, w }
    x += w + GAP
    return seg
  })
  return {
    from: segs[0]?.a ?? 0,
    segs,
    x: (t) => {
      const s = segs.find((g) => t <= g.b) ?? segs[segs.length - 1]
      if (!s) return 0
      return s.x + (Math.min(Math.max(t, s.a), s.b) - s.a) / (s.b - s.a || 1) * s.w
    },
  }
}

const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
const day = (t: number) => new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })

function shown(axis: Axis, i: number) {
  let last = axis.segs[0]
  for (let j = 1; j < i; j++) if (axis.segs[j].x - last.x >= MIN_LABEL) last = axis.segs[j]
  return last
}

function AxisLabels({ axis }: { axis: Axis }) {
  return (
    <div className="sc-axis">
      {axis.segs.map((s, i) => {
        const showDay = i === 0 || day(s.a) !== day(axis.segs[i - 1].a)
        const prev = shown(axis, i)
        if (i > 0 && prev && s.x - prev.x < MIN_LABEL) return null
        return (
          <span key={i} className="sc-axis-label" style={s.x > 70 ? { right: `${100 - s.x - s.w}%` } : { left: `${s.x}%` }}>
            {showDay && <b>{day(s.a)} </b>}
            {clock(s.a)}
          </span>
        )
      })}
    </div>
  )
}

function Gaps({ axis }: { axis: Axis }) {
  return axis.segs.slice(1).map((s, i) => (
    <span key={i} className="sc-gap" style={{ left: `${s.x - GAP}%`, width: `${GAP}%` }} title={`${formatSeconds((s.a - axis.segs[i].b) / 1000)} idle`} />
  ))
}

function Depth({ pool, axis, now }: { pool: Pool; axis: Axis; now: number }) {
  const max = Math.max(1, ...pool.depth.map((d) => d.n))
  if (!pool.depth.length) return null
  const pts: string[] = []
  let n = 0
  for (const d of pool.depth) {
    pts.push(`${axis.x(d.t)},${20 - (n / max) * 18}`, `${axis.x(d.t)},${20 - (d.n / max) * 18}`)
    n = d.n
  }
  pts.push(`${axis.x(now)},${20 - (n / max) * 18}`)
  return (
    <div className="sc-depth" title={`Up to ${max} job${max > 1 ? 's' : ''} waiting for a runner`}>
      <svg viewBox="0 0 100 20" preserveAspectRatio="none">
        <polygon points={`0,20 ${pts.join(' ')} ${axis.x(now)},20`} />
      </svg>
    </div>
  )
}

function BarView({ repo, bar, axis, now }: { repo: RepoRef; bar: Bar; axis: Axis; now: number }) {
  const state = jobState(bar.job.status, bar.job.conclusion)
  const q = axis.x(bar.queued)
  const s = axis.x(bar.start)
  const e = axis.x(bar.end ?? now)
  const wait = (bar.start - bar.queued) / 1000
  const ran = ((bar.end ?? now) - bar.start) / 1000
  return (
    <>
      {s - q > 0.3 && <span className="sc-wait" style={{ left: `${q}%`, width: `${s - q}%` }} />}
      <Link
        className={`sc-bar is-${state}`}
        style={{ left: `${s}%`, width: `max(3px, ${e - s}%)` }}
        to={`/${repo.owner}/${repo.repo}/actions/runs/${bar.run.id}?job=${bar.job.id}`}
        title={`${bar.run.name} › ${bar.job.name} · waited ${formatSeconds(wait)} · ran ${formatSeconds(ran)}${bar.job.runner_name ? ` · ${bar.job.runner_name}` : ''}`}
        aria-label={`${bar.job.name}, waited ${formatSeconds(wait)}, ran ${formatSeconds(ran)}`}
      />
    </>
  )
}

function runnersFor(pool: Pool, runners: Runner[] | undefined) {
  if (!runners || pool.hosted) return null
  const match = runners.filter((r) => pool.labels.every((l) => r.labels.some((x) => x.name.toLowerCase() === l.toLowerCase())))
  if (!match.length) return null
  return { online: match.filter((r) => r.status === 'online').length, busy: match.filter((r) => r.busy).length, total: match.length }
}

function PoolCard({ repo, pool, axis, now, runners }: { repo: RepoRef; pool: Pool; axis: Axis; now: number; runners: Runner[] | undefined }) {
  const w = waitSummary(pool)
  const fleet = runnersFor(pool, runners)
  const slow = (w.p90 ?? 0) > 60
  return (
    <section className="card sc-pool">
      <header className="sc-pool-head">
        <span className="sc-labels">
          {pool.labels.map((l) => (
            <code key={l}>{l}</code>
          ))}
        </span>
        <span className="muted">{pool.hosted ? 'GitHub-hosted' : 'self-hosted'}</span>
      </header>
      <div className="sc-now">
        {pool.running > 0 && (
          <span className="sc-now-item is-running">
            <span className="sc-dot" /> {pool.running} running
          </span>
        )}
        {pool.waiting.length > 0 && (
          <span className="sc-now-item is-waiting">
            {pool.waiting.length} waiting for a runner · longest {formatSeconds(Math.max(...pool.waiting.map((b) => (now - b.queued) / 1000)))}
          </span>
        )}
        {fleet && (
          <span className="sc-now-item">
            {fleet.busy}/{fleet.online} runners busy{fleet.total > fleet.online ? ` · ${fleet.total - fleet.online} offline` : ''}
          </span>
        )}
        {!pool.running && !pool.waiting.length && !fleet && <span className="muted">Idle now</span>}
      </div>
      <dl className="sc-stats">
        <div className={slow ? 'is-slow' : ''}>
          <dt>Wait for a runner</dt>
          <dd>
            {formatSeconds(w.p50)} <span className="muted">typical</span> · {formatSeconds(w.p90)} <span className="muted">p90</span>
          </dd>
        </div>
        <div>
          <dt>Longest wait</dt>
          <dd>{formatSeconds(w.max)}</dd>
        </div>
        <div>
          <dt>Peak in parallel</dt>
          <dd>{pool.peak}</dd>
        </div>
        <div>
          <dt>Jobs</dt>
          <dd>{pool.bars.length + pool.waiting.length}</dd>
        </div>
      </dl>
      <div className="sc-timeline">
        <Depth pool={pool} axis={axis} now={now} />
        {pool.lanes.map((lane) => ({ ...lane, bars: lane.bars.filter((b) => (b.end ?? now) >= axis.from) })).filter((lane) => lane.bars.length).map((lane) => (
          <div key={lane.name} className="sc-lane" title={lane.name}>
            {!pool.hosted && <span className="sc-lane-name">{lane.name}</span>}
            {lane.bars.map((b) => (
              <BarView key={b.job.id} repo={repo} bar={b} axis={axis} now={now} />
            ))}
          </div>
        ))}
        {pool.waiting.length > 0 && (
          <div className="sc-lane is-queue" title="Waiting for a runner">
            {pool.waiting.map((b) => (
              <span key={b.job.id} className="sc-wait is-live" style={{ left: `${axis.x(b.queued)}%`, width: `${axis.x(now) - axis.x(b.queued)}%` }} />
            ))}
          </div>
        )}
        <Gaps axis={axis} />
        <AxisLabels axis={axis} />
      </div>
      <p className="sc-legend muted">
        <span><i className="sc-key is-ran" /> ran</span>
        <span><i className="sc-key is-wait" /> waited for a runner</span>
        {pool.depth.length > 0 && <span><i className="sc-key is-depth" /> jobs queued over 15s</span>}
        <span><i className="sc-key is-gap" /> idle time folded</span>
      </p>
    </section>
  )
}

function memberLabel(m: Member) {
  return m.job ? `${m.run.name} › ${m.job.name}` : m.run.name
}

function heldFor(m: Member, now: number) {
  const from = m.job?.started_at ?? (m.kind === 'run' ? m.run.run_started_at : null) ?? m.created_at
  const s = (now - +new Date(from)) / 1000
  return Number.isFinite(s) ? Math.max(0, s) : null
}

const waitedFor = (m: Member, now: number) => Math.max(0, (now - +new Date(m.created_at)) / 1000)

const memberHref = (repo: RepoRef, m: Member) => `/${repo.owner}/${repo.repo}/actions/runs/${m.run.id}${m.job ? `?job=${m.job.id}` : ''}`

function sharedBranch(members: Member[]) {
  const b = new Set(members.map((m) => m.run.head_branch))
  return b.size === 1 ? [...b][0] : null
}

function describeGroup(group: string, run: Run): string {
  const pr = /refs\/pull\/(\d+)\//.exec(group)
  if (pr) return pr[1] === '0' ? `pull request from ${run.head_branch}` : `PR #${pr[1]}`
  if (run.head_branch && group.includes(`refs/heads/${run.head_branch}`)) return `branch ${run.head_branch}`
  const branch = /refs\/heads\/(.+)$/.exec(group)
  if (branch) return `branch ${branch[1]}`
  const tag = /refs\/tags\/(.+)$/.exec(group)
  if (tag) return `tag ${tag[1]}`
  for (const login of [run.triggering_actor?.login, run.actor?.login]) if (login && group.includes(login)) return `${login.replace(/\[bot\]$/, ' (bot)')}’s own queue`
  return group
}

function slotTitle(slot: Slot): string {
  const members = slot.all
  const first = [...slot.holders, ...slot.queue][0] ?? members[0]
  if (!first) return slot.group
  const where = describeGroup(slot.group, first.run)
  const names = [...new Set(members.map((m) => m.run.name))]
  if (slot.scope === 'job') {
    if (names.length > 1) return `Job queue shared by ${names.length} workflows · ${where}`
    return `${names[0]} › ${first.job?.name ?? 'job'} · ${where}`
  }
  return names.length === 1 ? `${names[0]} · ${where}` : `Run queue of ${where}`
}

function GroupBadge({ slot, member }: { slot: Slot; member: Member }) {
  const [raw, setRaw] = useState(false)
  const human = describeGroup(slot.group, member.run)
  return (
    <button type="button" className={`sc-qbadge is-${slot.scope}`} title={slot.group} onClick={(e) => { e.preventDefault(); setRaw(!raw) }}>
      <span className="sc-qbadge-scope">{slot.scope === 'job' ? `job ${member.job?.name ?? ''}`.trim() : 'run'}</span>
      {raw ? <code>{slot.group}</code> : human}
    </button>
  )
}

function GroupHead({ slot }: { slot: Slot }) {
  return (
    <div className="sc-slot-head">
      <strong className="sc-group-human">{slotTitle(slot)}</strong>
      <span className="sc-badge">{slot.scope === 'job' ? 'job level' : 'run level'}</span>
      {slot.cancel && <span className="sc-badge is-warn">cancels in-progress</span>}
      <code className="sc-group muted" title={slot.group}>
        {slot.group}
      </code>
    </div>
  )
}

function QueueCard({ repo, slot, now }: { repo: RepoRef; slot: Slot; now: number }) {
  const all = [...slot.holders, ...slot.queue]
  const branch = sharedBranch(all)
  const longest = Math.max(...slot.queue.map((m) => waitedFor(m, now)))
  return (
    <li className="sc-slot is-queued">
      <GroupHead slot={slot} />
      <p className="sc-queue-sum">
        <b>
          {slot.queue.length} waiting
        </b>{' '}
        · longest {formatSeconds(longest)}
        {branch && <span className="muted"> · {branch}</span>}
      </p>
      {slot.holders.map((m) => (
        <Link key={m.key} to={memberHref(repo, m)} className="sc-holder">
          <CheckIcon state={jobState(m.blockedBy ? 'pending' : m.status, m.conclusion)} size={14} />
          <span className="sc-holder-name">{memberLabel(m)}</span>
          <span className="muted sc-holder-time">
            {m.blockedBy ? 'waiting' : m.status === 'queued' ? 'holds the slot, no runner yet' : 'running'} {formatSeconds(heldFor(m, now))}
          </span>
        </Link>
      ))}
      {slot.holders
        .filter((m) => m.blockedBy)
        .map((m) => (
          <p key={`b${m.key}`} className="sc-blocked">
            its job is queued in <b>{slotTitle(m.blockedBy!.slot)}</b>
            {m.blockedBy!.by && <> behind {memberLabel(m.blockedBy!.by)}</>}
          </p>
        ))}
      {!slot.holders.length && <p className="muted sc-holder">Slot free, next run starting</p>}
      <ol className="sc-queue">
        {slot.queue.map((m, i) => (
          <li key={m.key}>
            <Link to={memberHref(repo, m)} title={`${title(m.run)} · ${m.run.head_branch}`}>
              <span className="sc-queue-pos">{i + 1}</span>
              <span className="sc-queue-name">{memberLabel(m)}</span>
              <span className="sc-queue-time">{formatSeconds(waitedFor(m, now))}</span>
            </Link>
          </li>
        ))}
      </ol>
      {slot.superseded.length > 0 && (
        <p className="muted sc-superseded">
          {slot.superseded.length} earlier run{slot.superseded.length > 1 ? 's' : ''} cancelled by a newer one, last {relativeTime(slot.superseded[0].created_at)}
        </p>
      )}
    </li>
  )
}

function HeldRuns({ repo, slots: list, now }: { repo: RepoRef; slots: Slot[]; now: number }) {
  const byRun = new Map<number, { run: Run; main: Member; entries: { slot: Slot; member: Member }[] }>()
  for (const slot of list)
    for (const m of slot.holders) {
      const e = byRun.get(m.run.id) ?? { run: m.run, main: m, entries: [] }
      if (m.kind === 'run') e.main = m
      e.entries.push({ slot, member: m })
      byRun.set(m.run.id, e)
    }
  const rows = [...byRun.values()].sort((a, b) => (heldFor(b.main, now) ?? 0) - (heldFor(a.main, now) ?? 0))
  return (
    <ul className="sc-held-list">
      {rows.map(({ run, main, entries }) => (
        <li key={run.id} className="sc-held">
          <Link to={`/${repo.owner}/${repo.repo}/actions/runs/${run.id}`} className="sc-held-row">
            <CheckIcon state={jobState(run.status, run.conclusion)} size={14} />
            <span className="sc-held-name">
              {run.name} <span className="muted">· {run.head_branch}</span>
            </span>
            <span className="muted sc-held-time">{formatSeconds(heldFor(main, now))}</span>
          </Link>
          <div className="sc-qbadges">
            {entries
              .sort((a, b) => (a.slot.scope === b.slot.scope ? 0 : a.slot.scope === 'workflow' ? -1 : 1))
              .map(({ slot, member }) => (
                <GroupBadge key={`${slot.scope}:${slot.group}`} slot={slot} member={member} />
              ))}
          </div>
        </li>
      ))}
    </ul>
  )
}

function Concurrency({ repo, slots: list, specs, now, loading }: { repo: RepoRef; slots: Slot[]; specs: { workflow: Workflow; spec: Spec | undefined }[]; now: number; loading: boolean }) {
  const declared = specs.filter((s) => s.spec && (s.spec.concurrency || s.spec.jobs.some((j) => j.concurrency)))
  const roots = list.filter((s) => s.root).sort((a, b) => b.queue.length - a.queue.length)
  const behind = list.filter((s) => s.queue.length && !s.root)
  const rootSet = new Set(roots)
  const lanes = [...roots, ...behind, ...list.filter((s) => !s.queue.length && s.holders.length), ...list.filter((s) => !s.queue.length && !s.holders.length && s.all.length)].slice(0, 16)
  const behindRuns = new Set(behind.flatMap((s) => s.queue.map((m) => m.run.id))).size
  const queued = list.filter((s) => s.queue.length).sort((a, b) => Math.max(...b.queue.map((m) => waitedFor(m, now))) - Math.max(...a.queue.map((m) => waitedFor(m, now))))
  const held = list.filter((s) => !s.queue.length && s.holders.length)
  const heldRuns = new Set(held.flatMap((s) => s.holders.map((m) => m.run.id))).size
  const waiting = queued.reduce((n, s) => n + s.queue.length, 0)
  const longest = queued.length ? Math.max(...queued.flatMap((s) => s.queue.map((m) => waitedFor(m, now)))) : 0
  const cancelled = list.filter((s) => !s.queue.length).reduce((n, s) => n + s.superseded.length, 0)
  return (
    <section className="card sc-section">
      <header className="sc-section-head">
        <h2>Concurrency</h2>
      </header>
      {loading && !list.length ? (
        <span className="skeleton" style={{ height: 40 }} />
      ) : !declared.length ? (
        <p className="muted sc-empty">
          No workflow here declares <code>concurrency</code>. Runs never wait on each other, and a new push does not cancel the run before it.
        </p>
      ) : (
        <>
          <p className={`sc-conc-verdict${waiting ? ' is-blocked' : ''}`}>
            {waiting && roots.length
              ? `${roots.length === 1 ? `Bottleneck: ${slotTitle(roots[0])}` : `${roots.length} bottlenecks`}, ${roots.reduce((n, s) => n + s.queue.length, 0)} waiting there${behindRuns ? `, ${behindRuns} more run${behindRuns > 1 ? 's' : ''} queued behind` : ''} · longest ${formatSeconds(longest)}`
              : waiting
              ? `${waiting} run${waiting > 1 ? 's' : ''} waiting in ${queued.length} group${queued.length > 1 ? 's' : ''}, longest for ${formatSeconds(longest)}`
              : list.length
                ? 'Nothing is waiting on a concurrency group.'
                : `No run of ${declared.map((d) => d.workflow.name).join(', ')} in this window.`}
          </p>
          {lanes.length > 0 && <ConcurrencyChart repo={repo} slots={lanes} titles={lanes.map(slotTitle)} now={now} bottleneck={rootSet} />}
          {lanes.length > 0 && (
            <p className="sc-legend muted">
              <span><i className="sc-key is-wait" /> waiting</span>
              <span><i className="sc-key is-hold" /> holds the slot</span>
              <span><i className="sc-key is-link" /> its job waits in the queue it points to</span>
              <span><i className="sc-key is-ran" /> held, finished</span>
              <span><i className="sc-key is-cancelled" /> cancelled by a newer run</span>
            </p>
          )}
          {roots.length > 0 && (
            <ul className="sc-slots">
              {roots.map((s) => (
                <QueueCard key={`${s.scope}:${s.group}`} repo={repo} slot={s} now={now} />
              ))}
            </ul>
          )}
          {behind.length > 0 && (
            <details className="sc-config" open={!roots.length}>
              <summary>
                {behindRuns} run{behindRuns > 1 ? 's' : ''} waiting behind {roots.length === 1 ? 'it' : 'them'}, in {behind.length} other group{behind.length > 1 ? 's' : ''}
              </summary>
              <ul className="sc-slots">
                {behind.map((s) => (
                  <QueueCard key={`${s.scope}:${s.group}`} repo={repo} slot={s} now={now} />
                ))}
              </ul>
            </details>
          )}
          {held.length > 0 && (
            <details className="sc-config">
              <summary>
                {heldRuns} run{heldRuns > 1 ? 's' : ''} running with nobody waiting behind
              </summary>
              <HeldRuns repo={repo} slots={held} now={now} />
            </details>
          )}
          {cancelled > 0 && (
            <p className="muted sc-superseded">
              {queued.length ? 'In the other groups, ' : ''}
              {cancelled} run{cancelled > 1 ? 's were' : ' was'} cancelled because a newer run entered the same group.
            </p>
          )}
          <details className="sc-config">
            <summary>How groups are defined</summary>
            <ul>
              {declared.map(({ workflow, spec }) => (
                <li key={workflow.id}>
                  <b>{workflow.name}</b>
                  {spec!.concurrency && <ConcLine scope="workflow" group={spec!.concurrency.group} cancel={spec!.concurrency.cancel} />}
                  {spec!.jobs
                    .filter((j) => j.concurrency)
                    .map((j) => (
                      <ConcLine key={j.id} scope={`job ${j.id}`} group={j.concurrency!.group} cancel={j.concurrency!.cancel} />
                    ))}
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  )
}

const valText = (v: Val) => ('lit' in v ? v.lit : `\${{ ${v.expr} }}`)

function ConcLine({ scope, group, cancel }: { scope: string; group: Val; cancel: boolean | Val }) {
  return (
    <div className="sc-conc-line">
      <span className="muted">{scope}</span> <code>{valText(group)}</code>
      {cancel !== false && <span className="muted"> · cancel-in-progress: {typeof cancel === 'boolean' ? 'true' : valText(cancel)}</span>}
    </div>
  )
}

function why(run: Run, spec: Spec | undefined, runs: Run[], repo: RepoRef) {
  const who = run.actor?.login
  const re = run.triggering_actor && run.actor && run.triggering_actor.login !== run.actor.login ? run.triggering_actor.login : null
  const parts: ReactNode[] = []
  switch (run.event) {
    case 'push':
      parts.push(<>push to <b>{run.head_branch}</b></>)
      break
    case 'pull_request':
    case 'pull_request_target':
      parts.push(<>pull request {run.pull_requests[0] ? <Link to={`/${repo.owner}/${repo.repo}/pull/${run.pull_requests[0].number}/checks`}>#{run.pull_requests[0].number}</Link> : run.head_branch}</>)
      break
    case 'schedule': {
      const delay = spec ? scheduleDelay(spec, run) : null
      parts.push(<>schedule{delay !== null && delay > 60 && <span className="sc-late"> · started {formatSeconds(delay)} late</span>}</>)
      break
    }
    case 'workflow_run': {
      const up = upstream(run, spec, runs)
      parts.push(up ? <>after <Link to={`/${repo.owner}/${repo.repo}/actions/runs/${up.id}`}>{up.name} #{up.run_number}</Link></> : <>after another workflow</>)
      break
    }
    default:
      parts.push(<>{run.event === 'workflow_dispatch' && isBot(who) ? 'dispatched' : eventLabel(run.event)}</>)
  }
  if (isBot(who) && run.event !== 'workflow_run' && run.event !== 'schedule') {
    const from = callers(run, runs)
    const link = (r: Run) => <Link key={r.id} to={`/${repo.owner}/${repo.repo}/actions/runs/${r.id}`}>{r.name} #{r.run_number}</Link>
    if (from.length === 1) parts.push(<> by workflow {link(from[0])}</>)
    else if (from.length > 1 && from.length <= 3)
      parts.push(<> by a workflow, one of {from.map((r, i) => <span key={r.id}>{i ? ', ' : ''}{link(r)}</span>)}</>)
    else parts.push(<> by another workflow ({who})</>)
  } else if (who && run.event !== 'schedule') parts.push(<> by {who}</>)
  if (run.run_attempt > 1) parts.push(<> · re-run #{run.run_attempt}{re ? ` by ${re}` : ''}</>)
  return parts
}

function RecentTriggers({ repo, runs, specOf }: { repo: RepoRef; runs: Run[]; specOf: (r: Run) => Spec | undefined }) {
  return (
    <section className="card sc-section">
      <header className="sc-section-head">
        <h2>What started each run</h2>
      </header>
      <ul className="sc-why">
        {runs.slice(0, 15).map((r) => (
          <li key={r.id}>
            <Link to={`/${repo.owner}/${repo.repo}/actions/runs/${r.id}`} className="sc-why-row">
              <CheckIcon state={runState(r)} size={14} />
              {r.actor && <Avatar src={(r.triggering_actor ?? r.actor).avatar_url} size={18} alt="" />}
              <span className="sc-why-main">
                <span className="sc-why-name">{r.name}</span>
                <span className="sc-why-cause">{why(r, specOf(r), runs, repo)}</span>
              </span>
              <span className="muted sc-why-time">{relativeTime(r.created_at)}</span>
            </Link>
          </li>
        ))}
      </ul>
      {!runs.length && <p className="muted sc-empty">No runs yet.</p>}
    </section>
  )
}

const EVENT_ORDER = ['push', 'pull_request', 'pull_request_target', 'merge_group', 'schedule', 'workflow_dispatch', 'workflow_run', 'workflow_call', 'release']

function WorkflowCard({ workflow, spec, unreadable, runs, now }: { workflow: Workflow; spec: Spec | undefined; unreadable: boolean; runs: Run[]; now: number }) {
  const mine = runs.filter((r) => r.workflow_id === workflow.id)
  const mix = new Map<string, number>()
  for (const r of mine) mix.set(r.event, (mix.get(r.event) ?? 0) + 1)
  const next = spec ? nextTicks(spec, now, 1)[0] : undefined
  const delays = spec ? mine.map((r) => scheduleDelay(spec, r)).filter((d): d is number => d !== null) : []
  const trig = spec ? triggers(spec).sort((a, b) => (EVENT_ORDER.indexOf(a.event) + 99) % 99 - (EVENT_ORDER.indexOf(b.event) + 99) % 99) : []
  const runsOn = spec ? [...new Set(spec.jobs.map((j) => j.runsOn).filter(Boolean))] : []
  return (
    <article className="card sc-wf">
      <header className="sc-wf-head">
        <strong>{workflow.name}</strong>
        <code className="muted">{workflow.path.replace('.github/workflows/', '')}</code>
      </header>
      {!spec && unreadable ? (
        <p className="muted sc-empty">This workflow file is not on the default branch any more.</p>
      ) : !spec ? (
        <span className="skeleton" style={{ height: 14, width: '60%' }} />
      ) : (
        <>
          <ul className="sc-triggers">
            {trig.map((t) => (
              <li key={t.event}>
                <span className="sc-trigger">{eventLabel(t.event)}</span>
                {t.detail.length > 0 && <span className="muted"> {t.detail.join(' · ')}</span>}
              </li>
            ))}
          </ul>
          {next && (
            <p className="sc-next">
              <Icon name="clock" size={14} /> Next scheduled run {relativeTime(next.toISOString())}, {day(+next)} {clock(+next)}
              {delays.length > 0 && <span className="muted"> · usually starts {formatSeconds(median(delays))} late</span>}
            </p>
          )}
          {runsOn.length > 0 && (
            <p className="muted sc-runs-on">
              runs on {runsOn.map((r, i) => (
                <code key={i}>{r}</code>
              ))}
            </p>
          )}
          {spec.errors.length > 0 && <p className="fg-danger sc-errors">{spec.errors[0]}</p>}
        </>
      )}
      {mine.length > 0 && (
        <p className="muted sc-mix">
          Last {mine.length} run{mine.length > 1 ? 's' : ''}:{' '}
          {[...mix]
            .sort((a, b) => b[1] - a[1])
            .map(([e, n]) => `${n} ${eventLabel(e)}`)
            .join(' · ')}
        </p>
      )}
    </article>
  )
}

function JobsBar({ progress }: { progress: JobsProgress }) {
  const { loaded, total, quotaReset, failed } = progress
  if (!total || (loaded >= total && !quotaReset && !failed)) return null
  return (
    <div className={`sc-progress${quotaReset ? ' is-stopped' : ''}`} role="status">
      <div className="sc-progress-text">
        {quotaReset ? (
          <>
            GitHub API quota used up: jobs of {loaded} of {total} runs loaded. Loading resumes by itself at {clock(quotaReset)}.
          </>
        ) : loaded < total ? (
          <>
            Loading jobs of {loaded} / {total} runs…
          </>
        ) : null}
        {failed > 0 && <span className="muted"> {failed} run{failed > 1 ? 's' : ''} could not be read.</span>}
      </div>
      {!quotaReset && loaded < total && (
        <div className="sc-progress-track">
          <div className="sc-progress-fill" style={{ width: `${(loaded / total) * 100}%` }} />
        </div>
      )}
    </div>
  )
}

export function SchedulingScreen() {
  const params = useParams()
  const repo = useMemo<RepoRef>(() => ({ owner: params.owner!, repo: params.repo! }), [params.owner, params.repo])
  const info = useRepo(repo)
  const workflows = useWorkflows(repo)
  const [search, setSearch] = useSearchParams()
  const win = WINDOWS.find((w) => w.id === search.get('window')) ?? WINDOWS[1]
  const recent = useRecentRuns(repo, win.hours)
  const runs = useMemo(() => (recent.data?.runs ?? []).filter((r) => r.conclusion !== 'skipped'), [recent.data])
  const progress = useWindowJobs(repo, runs)
  const { jobsOf } = progress
  const listCapped = (recent.data?.total ?? 0) > (recent.data?.runs.length ?? 0)
  const runners = useRunners(repo)
  const branch = info.data?.default_branch
  const active = useMemo(() => (workflows.data ?? []).filter((w) => w.state === 'active' && !w.path.startsWith('dynamic/')), [workflows.data])
  const refOf = (r: Run) => (r.status !== 'completed' ? r.head_sha : branch ?? '')
  const files = useMemo(() => {
    const set = new Map<string, { path: string; ref: string }>()
    if (branch) for (const w of active) set.set(`${w.path}@${branch}`, { path: w.path, ref: branch })
    for (const r of runs) {
      const path = r.path?.split('@')[0]
      if (!path || path.startsWith('dynamic/') || r.status === 'completed') continue
      set.set(`${path}@${r.head_sha}`, { path, ref: r.head_sha })
    }
    return [...set.values()]
  }, [active, runs, branch])
  const { fileOf, failed } = useWorkflowFiles(repo, files)
  const pathOf = (r: Run) => r.path?.split('@')[0] ?? active.find((w) => w.id === r.workflow_id)?.path
  const specOf = (r: Run) => {
    const path = pathOf(r)
    if (!path || !branch) return undefined
    return fileOf(path, refOf(r)) ?? fileOf(path, branch)
  }
  const live = runs.some((r) => r.status !== 'completed')
  const now = useNow(live)
  const poolList = pools(runs, jobsOf, now)
  const axis = axisOf(poolList.flatMap((p) => [...p.bars.map((b) => [b.queued, b.end ?? now] as [number, number]), ...p.waiting.map((b) => [b.queued, now] as [number, number])]))
  const slotList = slots(repo, runs, specOf, jobsOf)
  const specs = active.map((w) => ({ workflow: w, spec: branch ? fileOf(w.path, branch) : undefined }))
  const [all, setAll] = useState(false)

  useHotkeys({ u: () => history.back(), r: () => recent.refetch() })

  return (
    <div className="actions-screen">
      <TopBar
        back="/"
        title="Actions"
        subtitle={`${repo.owner}/${repo.repo}`}
        actions={
          <a className="icon-btn" href={`https://github.com/${repo.owner}/${repo.repo}/actions`} target="_blank" rel="noreferrer" aria-label="Open on GitHub">
            <Icon name="external" size={21} />
          </a>
        }
      >
        <ActionsTabs repo={repo} active="scheduling" />
        <div className="ac-filters">
          {WINDOWS.map((w) => (
            <button
              key={w.id}
              className={`ac-chip${w.id === win.id ? ' is-on' : ''}`}
              onClick={() => setSearch((cur) => { const n = new URLSearchParams(cur); n.set('window', w.id); return n }, { replace: true })}
            >
              {w.label}
            </button>
          ))}
        </div>
      </TopBar>
      <PullToRefresh onRefresh={() => recent.refetch()}>
        <div className="sc-layout">
          {recent.isError && <ErrorBox error={recent.error} title="Couldn’t load workflow runs" onRetry={() => recent.refetch()} />}
          <div className="sc-conc-wide">
            <Concurrency repo={repo} slots={slotList} specs={specs} now={now} loading={!branch || specs.some((s) => !s.spec && !failed(s.workflow.path, branch))} />
          </div>
          <div className="sc-runners">
            <header className="sc-section-head sc-runners-head">
              <h2>Runners</h2>
              <span className="muted">
                {runs.length} run{runs.length === 1 ? '' : 's'} in the {win.label.toLowerCase()}
                {listCapped && ` (GitHub lists the ${recent.data!.runs.length} most recent of ${recent.data!.total})`} · idle time folded
                {axis.segs.length >= BURSTS && `, last ${BURSTS} bursts shown`}
              </span>
            </header>
            <JobsBar progress={progress} />
            {(recent.isPending || (progress.loaded < progress.total && !progress.quotaReset && !poolList.length)) && <div className="card sc-pool"><span className="skeleton" style={{ height: 90 }} /></div>}
            {recent.data && !runs.length && (
              <p className="card sc-pool muted sc-empty">
                No workflow run in the {win.label.toLowerCase()}.
                {win.id !== '7d' && <> Try <Link to={`?window=${win.id === '1h' ? '24h' : '7d'}`} replace>a longer window</Link>.</>}
              </p>
            )}
            {(all ? poolList : poolList.slice(0, 4)).map((p) => (
              <PoolCard key={p.key} repo={repo} pool={p} axis={axis} now={now} runners={runners.data} />
            ))}
            {poolList.length > 4 && (
              <button className="ac-skipped" onClick={() => setAll(!all)}>
                {all ? 'Show fewer' : `${poolList.length - 4} more runner pools`}
              </button>
            )}
          </div>
          <div className="sc-side">
            <RecentTriggers repo={repo} runs={runs} specOf={specOf} />
          </div>
          <div className="sc-workflows">
            <header className="sc-section-head">
              <h2>Triggers</h2>
            </header>
            {active.map((w) => (
              <WorkflowCard key={w.id} workflow={w} spec={specs.find((s) => s.workflow.id === w.id)?.spec} unreadable={!!branch && failed(w.path, branch)} runs={runs} now={now} />
            ))}
          </div>
        </div>
      </PullToRefresh>
    </div>
  )
}

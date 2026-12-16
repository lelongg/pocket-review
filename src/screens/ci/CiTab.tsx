import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { rerunFailedJobs, useJobLog, useLogById, type Job } from '../../api/checks'
import { useChecks, type CheckState, type FullPull } from '../../api/pull'
import type { PrRef } from '../../api/types'
import { ErrorBox } from '../../components/ErrorBox'
import { Icon } from '../../components/Icon'
import { useHotkeys } from '../../lib/hotkeys'
import { useMediaQuery, WIDE } from '../../lib/landscape'
import { CheckDetail } from '../check/CheckScreen'
import { parseLog } from '../check/log'
import { useFiles } from '../files/api'
import { fileLineParams } from '../files/openAt'
import { CheckIcon } from '../pull/CheckIcon'
import { causeOf, causeText, elapsed, excerpt, formatSeconds, jobState, knownLines, lastGreen, normalize, ORDER, useNow, usualSeconds, type Location } from './analysis'
import { ciKey, useCi, useHistories, type CiRun, type History, type HistoryEntry } from './api'
import { HistoryDots } from './HistoryDots'
import { LogText } from './LogText'
import './Ci.css'

export interface Row {
  run: CiRun['run']
  job: Job
  state: CheckState
  history: HistoryEntry[] | undefined
}

export function Summary({ rows, now, branch }: { rows: Row[]; now: number; branch: string }) {
  const failed = rows.filter((r) => r.state === 'failure')
  const running = rows.filter((r) => r.state === 'pending')
  const state: CheckState = failed.length ? 'failure' : running.length ? 'pending' : rows.length ? 'success' : 'neutral'
  const starts = rows.map((r) => r.job.started_at).filter(Boolean).map((s) => Date.parse(s!))
  const ends = rows.map((r) => (r.job.completed_at ? Date.parse(r.job.completed_at) : now))
  const wall = starts.length ? (Math.max(...ends) - Math.min(...starts)) / 1000 : null
  const remaining = running
    .map((r) => {
      const u = usualSeconds(r.history)
      const e = elapsed(r.job, now)
      return u !== null && e !== null ? u - e : null
    })
    .filter((x): x is number => x !== null)
  const eta = remaining.length ? Math.max(0, ...remaining) : null
  const causes = failed.map((r) => causeOf(r.history).kind)
  const title = failed.length
    ? `${failed.length} of ${rows.length} job${rows.length > 1 ? 's' : ''} failed`
    : running.length
      ? `${running.length} job${running.length > 1 ? 's' : ''} running`
      : rows.length
        ? `All ${rows.length} job${rows.length > 1 ? 's' : ''} passed`
        : 'No GitHub Actions run for this commit'
  const verdict = !failed.length
    ? null
    : causes.every((c) => c === 'base')
      ? `Already broken on ${branch}: not this PR’s fault.`
      : causes.every((c) => c === 'flaky')
        ? 'Looks flaky: a re-run may pass.'
        : causes.some((c) => c === 'new')
          ? `${causes.filter((c) => c === 'new').length} failure${causes.filter((c) => c === 'new').length > 1 ? 's' : ''} caused by this PR (green on ${branch}).`
          : null
  return (
    <section className="card ci-summary">
      <span className={`ck-status-icon status-${state}`}>
        <CheckIcon state={state} size={22} />
      </span>
      <div className="ci-summary-main">
        <strong>{title}</strong>
        <span className="muted">
          {[
            wall !== null && `${running.length ? 'running for' : 'took'} ${formatSeconds(wall)}`,
            eta !== null && eta > 0 && `about ${formatSeconds(eta)} left`,
            eta !== null && eta <= 0 && 'taking longer than usual',
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {verdict && <span className="ci-summary-verdict">{verdict}</span>}
      </div>
    </section>
  )
}

function Excerpt({
  prRef,
  row,
  files,
  href,
  sameAs,
  onSignature,
}: {
  prRef: PrRef
  row: Row
  files: string[]
  href: (l: Location) => string
  sameAs?: string
  onSignature: (id: number, sig: string) => void
}) {
  const log = useJobLog(prRef, row.job)
  const green = lastGreen(row.history)
  const greenLog = useLogById(prRef, green?.jobId)
  const steps = useMemo(() => (log.data ? parseLog(log.data) : null), [log.data])
  const known = useMemo(() => (greenLog.data ? knownLines(parseLog(greenLog.data)) : null), [greenLog.data])
  const ex = useMemo(() => (steps ? excerpt(steps, row.job, known) : null), [steps, row.job, known])
  const sig = ex ? ex.lines.filter((l) => l.hit).map((l) => normalize(l.line.text)).join('\n') : ''
  useEffect(() => {
    if (sig) onSignature(row.job.id, sig)
  }, [sig, row.job.id, onSignature])
  if (log.isPending) return <div className="ci-excerpt is-loading"><span className="skeleton" style={{ height: 12, width: '80%' }} /><span className="skeleton" style={{ height: 12, width: '55%' }} /></div>
  if (log.isError) return <p className="muted ci-excerpt-error">Couldn’t load the log to find the error.</p>
  if (!ex) return null
  if (sameAs)
    return (
      <p className="ci-same muted">
        Same error as <strong>{sameAs}</strong> in {ex.step.title}.
      </p>
    )
  return (
    <div className="ci-excerpt-wrap">
      <div className="ci-excerpt-step">
        <Icon name="x" size={14} className="fg-danger" />
        <span>{ex.step.title}</span>
        {ex.newCount !== null && green && (
          <span className="ci-fresh-count" title={`Lines not in the green run on ${green.sha.slice(0, 7)}`}>
            {ex.newCount} new line{ex.newCount === 1 ? '' : 's'} vs green
          </span>
        )}
      </div>
      <div className="ci-excerpt">
        {ex.lines.map(({ line, hit, fresh }, i) => {
          const gap = i > 0 && line.index > ex.lines[i - 1].line.index + 1
          return (
            <div key={line.index}>
              {gap && <div className="ci-excerpt-gap">⋯</div>}
              <div className={`ci-excerpt-line${hit ? ' is-hit' : ''}${fresh ? ' is-fresh' : ''}`}>
                <LogText spans={line.spans} text={line.text} files={files} href={href} />
              </div>
            </div>
          )
        })}
        {ex.exit && <div className="ci-excerpt-line is-exit">{ex.exit}</div>}
      </div>
    </div>
  )
}

export function FailureCard({
  prRef,
  row,
  branch,
  files,
  href,
  open,
  sameAs,
  onSignature,
}: {
  prRef: PrRef
  row: Row
  branch: string
  files: string[]
  href: (l: Location) => string
  open: (job: Job) => void
  sameAs?: string
  onSignature: (id: number, sig: string) => void
}) {
  const cause = causeOf(row.history)
  const t = causeText(cause, branch)
  const qc = useQueryClient()
  const [sent, setSent] = useState(false)
  const rerun = useMutation({
    mutationFn: () => rerunFailedJobs(prRef, row.job.run_id),
    onSuccess: () => {
      setSent(true)
      setTimeout(() => {
        qc.invalidateQueries({ queryKey: ciKey(prRef, row.run.head_sha) })
        qc.invalidateQueries({ queryKey: ['repo', prRef.owner, prRef.repo] })
      }, 3000)
    },
  })
  return (
    <section className="card ci-failure">
      <header className="ci-failure-head">
        <div className="ci-failure-title">
          <strong>{row.job.name}</strong>
          <span className="muted">{row.run.name}</span>
        </div>
        <span className={`ci-chip tone-${t.tone}`} title={t.detail}>
          {t.label}
        </span>
      </header>
      <p className="ci-failure-why muted">{t.detail}</p>
      <Excerpt prRef={prRef} row={row} files={files} href={href} sameAs={sameAs} onSignature={onSignature} />
      <div className="ci-failure-actions">
        <button className="btn grow" onClick={() => open(row.job)}>
          <Icon name="file" size={17} />
          Full log
        </button>
        <button className="btn grow" disabled={rerun.isPending || sent} onClick={() => rerun.mutate()}>
          {rerun.isPending ? <span className="ck-spin" /> : <Icon name="refresh" size={17} />}
          {sent ? 'Re-run requested' : 'Re-run failed'}
        </button>
      </div>
      {rerun.isError && <ErrorBox error={rerun.error} title="Couldn’t re-run" />}
    </section>
  )
}

function timeline(rows: Row[], now: number): Map<number, React.ReactNode> {
  const out = new Map<number, React.ReactNode>()
  const starts = rows.map((r) => (r.job.started_at ? Date.parse(r.job.started_at) : null)).filter((x): x is number => x !== null)
  if (!starts.length) return out
  const t0 = Math.min(...starts)
  const ends = rows.flatMap((r) => {
    const s = r.job.started_at ? Date.parse(r.job.started_at) : null
    const u = usualSeconds(r.history)
    return [r.job.completed_at ? Date.parse(r.job.completed_at) : now, s !== null && u !== null ? s + u * 1000 : t0]
  })
  const span = Math.max(1000, Math.max(...ends) - t0)
  const pct = (ms: number) => `${Math.max(0, Math.min(100, (ms / span) * 100))}%`
  for (const r of rows) {
    const s = r.job.started_at ? Date.parse(r.job.started_at) : null
    if (s === null) continue
    const e = r.job.completed_at ? Date.parse(r.job.completed_at) : now
    const u = usualSeconds(r.history)
    out.set(
      r.job.id,
      <span className="ci-tl-row" aria-hidden="true">
        {u !== null && <span className="ci-tl-usual" style={{ left: pct(s - t0), width: pct(u * 1000) }} />}
        <span className={`ci-tl-bar is-${r.state}`} style={{ left: pct(s - t0), width: pct(e - s) }} />
      </span>,
    )
  }
  return out
}

export function WorkflowCard({
  ci,
  rows,
  history,
  branch,
  now,
  selected,
  open,
  runHref,
}: {
  ci: CiRun
  rows: Row[]
  history: History | undefined
  branch: string
  now: number
  selected: number | null
  open: (job: Job) => void
  runHref?: string
}) {
  const run = ci.run
  const state = jobState(run.status, run.conclusion)
  const bars = timeline(rows, now)
  return (
    <section className="card ci-workflow">
      <header className="ci-wf-head">
        <CheckIcon state={state} size={18} />
        <div className="ci-wf-title">
          {runHref ? (
            <Link to={runHref} className="ci-wf-link">
              <strong>{run.name}</strong>
            </Link>
          ) : (
            <strong>{run.name}</strong>
          )}
          <span className="muted">
            {[run.event.replace('_', ' '), `#${run.run_number}`, run.run_attempt > 1 && `attempt ${run.run_attempt}`].filter(Boolean).join(' · ')}
          </span>
        </div>
        {history && history.runs.length > 0 && (
          <HistoryDots
            dots={history.runs.map((h) => ({ key: h.run.id, conclusion: h.run.conclusion, seconds: h.seconds, at: h.run.created_at, href: h.run.html_url }))}
            label={`Last ${history.runs.length} runs of ${run.name} on ${branch}`}
          />
        )}
      </header>
      <div className="ci-wf-body">
        <ul className="ci-jobs">
          {rows.map((r) => {
            const e = elapsed(r.job, now)
            const u = usualSeconds(r.history)
            const slow = e !== null && u !== null && e - u > 10 && e > u * 1.4
            return (
              <li key={r.job.id}>
                <button className={`ci-job${selected === r.job.id ? ' is-selected' : ''}`} onClick={() => open(r.job)}>
                  <CheckIcon state={r.state} size={16} />
                  <span className="ci-job-name">{r.job.name}</span>
                  {r.job.status === 'queued' && <span className="muted ci-job-time">queued</span>}
                  {e !== null && (
                    <span className={`ci-job-time${slow ? ' is-slow' : ''}`} title={u !== null ? `Usually ${formatSeconds(u)} on ${branch}` : undefined}>
                      {formatSeconds(e)}
                      {r.state === 'pending' && u !== null && <span className="muted"> / ~{formatSeconds(u)}</span>}
                    </span>
                  )}
                  <Icon name="chevronRight" size={16} className="fg-muted ci-job-chevron" />
                  {bars.get(r.job.id)}
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </section>
  )
}

function OtherChecks({ prRef, pr, jobIds }: { prRef: PrRef; pr: FullPull; jobIds: Set<number> }) {
  const checks = useChecks(prRef, pr.head.sha)
  const items = (checks.data ?? []).filter((c) => !(c.id.startsWith('run-') && jobIds.has(Number(c.id.slice(4)))))
  if (!items.length) return null
  const base = `/${prRef.owner}/${prRef.repo}/pull/${prRef.number}`
  return (
    <section className="card ci-workflow">
      <header className="ci-wf-head">
        <CheckIcon state={[...items].sort((a, b) => ORDER[a.state] - ORDER[b.state])[0].state} size={18} />
        <div className="ci-wf-title">
          <strong>Other checks</strong>
          <span className="muted">Apps and commit statuses</span>
        </div>
      </header>
      <ul className="ci-jobs">
        {items.map((c) => (
          <li key={c.id}>
            {c.id.startsWith('run-') ? (
              <Link className="ci-job" to={`${base}/checks/${c.id.slice(4)}`}>
                <CheckIcon state={c.state} size={16} />
                <span className="ci-job-name">{c.name}</span>
                <Icon name="chevronRight" size={16} className="fg-muted ci-job-chevron" />
              </Link>
            ) : (
              <a className="ci-job" href={c.url ?? undefined} target="_blank" rel="noreferrer">
                <CheckIcon state={c.state} size={16} />
                <span className="ci-job-name">{c.name}</span>
                <Icon name="external" size={15} className="fg-muted ci-job-chevron" />
              </a>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function CiTab({ prRef, pr }: { prRef: PrRef; pr: FullPull }) {
  const ci = useCi(prRef, pr.head.sha)
  const branch = pr.base.ref
  const wide = useMediaQuery(WIDE)
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const files = useFiles(prRef)
  const fileNames = useMemo(() => (files.data ?? []).map((f) => f.filename), [files.data])
  const base = `/${prRef.owner}/${prRef.repo}/pull/${prRef.number}`
  const href = useMemo(() => (l: Location) => `${base}/files?${fileLineParams(l.path, l.line)}`, [base])

  const runs = useMemo(() => ci.data ?? [], [ci.data])
  const workflowIds = useMemo(() => [...new Set(runs.map((r) => r.run.workflow_id))], [runs])
  const histories = useHistories(prRef, workflowIds, branch)
  const grouped = useMemo(
    () =>
      runs
        .map((c) => ({
          ci: c,
          rows: c.jobs
            .map((job) => ({
              run: c.run,
              job,
              state: jobState(job.status, job.conclusion),
              history: histories.get(c.run.workflow_id)?.jobs.get(job.name),
            }))
            .sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.job.name.localeCompare(b.job.name)),
        }))
        .sort((a, b) => ORDER[jobState(a.ci.run.status, a.ci.run.conclusion)] - ORDER[jobState(b.ci.run.status, b.ci.run.conclusion)] || a.ci.run.name.localeCompare(b.ci.run.name)),
    [runs, histories],
  )
  const rows = useMemo(() => grouped.flatMap((g) => g.rows), [grouped])
  const failed = rows.filter((r) => r.state === 'failure')
  const now = useNow(rows.some((r) => r.state === 'pending'))
  const jobIds = useMemo(() => new Set(rows.map((r) => r.job.id)), [rows])
  const [sigs, setSigs] = useState<Map<number, string>>(() => new Map())
  const onSignature = useCallback((id: number, sig: string) => setSigs((m) => (m.get(id) === sig ? m : new Map(m).set(id, sig))), [])
  const sameAs = (r: Row) => {
    const sig = sigs.get(r.job.id)
    if (!sig) return undefined
    return failed.find((o) => o !== r && failed.indexOf(o) < failed.indexOf(r) && sigs.get(o.job.id) === sig)?.job.name
  }

  const param = Number(params.get('job')) || null
  const selected = wide ? (param && jobIds.has(param) ? param : (failed[0] ?? rows[0])?.job.id ?? null) : null

  function open(job: Job) {
    if (wide)
      setParams(
        (cur) => {
          const n = new URLSearchParams(cur)
          n.set('job', String(job.id))
          return n
        },
        { replace: true },
      )
    else navigate(`${base}/checks/${job.id}`)
  }

  useHotkeys(
    {
      j: () => step(1),
      k: () => step(-1),
    },
    wide && rows.length > 0,
  )
  function step(d: number) {
    const i = rows.findIndex((r) => r.job.id === selected)
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + d))]
    if (next) open(next.job)
  }

  const list = (
    <div className="ci-list">
      {ci.isPending && (
        <section className="card ci-summary">
          <span className="skeleton" style={{ height: 40, width: 40, borderRadius: 20 }} />
          <span className="skeleton" style={{ height: 18, flex: 1 }} />
        </section>
      )}
      {ci.isError && <ErrorBox error={ci.error} title="Couldn’t load GitHub Actions" onRetry={() => ci.refetch()} />}
      {ci.data && <Summary rows={rows} now={now} branch={branch} />}
      {failed.map((r) => (
        <FailureCard key={r.job.id} prRef={prRef} row={r} branch={branch} files={fileNames} href={href} open={open} sameAs={sameAs(r)} onSignature={onSignature} />
      ))}
      {grouped.map((g) => (
        <WorkflowCard
          key={g.ci.run.id}
          ci={g.ci}
          rows={g.rows}
          history={histories.get(g.ci.run.workflow_id)}
          branch={branch}
          now={now}
          selected={selected}
          open={open}
          runHref={`/${prRef.owner}/${prRef.repo}/actions/runs/${g.ci.run.id}`}
        />
      ))}
      {ci.data && <OtherChecks prRef={prRef} pr={pr} jobIds={jobIds} />}
      <Link className="ci-all-runs" to={`/${prRef.owner}/${prRef.repo}/actions`}>
        <Icon name="play" size={18} />
        <span>All workflow runs of {prRef.owner}/{prRef.repo}</span>
        <Icon name="chevronRight" size={16} className="fg-muted" />
      </Link>
    </div>
  )

  if (!wide) return <div className="ci">{list}</div>
  return (
    <div className="ci ci-split">
      {list}
      <div className="ci-detail check-screen">{selected ? <CheckDetail key={selected} prRef={prRef} id={selected} embedded /> : null}</div>
    </div>
  )
}

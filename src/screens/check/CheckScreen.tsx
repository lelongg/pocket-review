import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { isActions, rerunFailedJobs, rerunJob, useAnnotations, useCheckRun, useJob, useJobLog, type Annotation, type CheckRun, type Job } from '../../api/checks'
import { pullKey, type CheckState } from '../../api/pull'
import type { PrRef } from '../../api/types'
import { ErrorBox } from '../../components/ErrorBox'
import { Icon } from '../../components/Icon'
import { Markdown } from '../../components/Markdown'
import { Spinner } from '../../components/Spinner'
import { TopBar } from '../../components/TopBar'
import { useFiles } from '../files/api'
import { fileLineParams } from '../files/openAt'
import { CheckIcon } from '../pull/CheckIcon'
import '../pull/Overview.css'
import { LogView } from './LogView'
import { parseLog } from './log'
import './Check.css'

function runState(status: string | undefined, conclusion: string | null | undefined): CheckState {
  if (status !== 'completed') return 'pending'
  if (conclusion === 'success') return 'success'
  if (conclusion === 'skipped') return 'skipped'
  if (conclusion === 'neutral') return 'neutral'
  return 'failure'
}

function duration(from: string | null, to: string | null, now: number): string {
  if (!from) return ''
  const s = Math.max(0, Math.round(((to ? Date.parse(to) : now) - Date.parse(from)) / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

const VERDICT: Record<string, string> = {
  success: 'Succeeded',
  failure: 'Failed',
  timed_out: 'Timed out',
  cancelled: 'Cancelled',
  action_required: 'Action required',
  startup_failure: 'Failed to start',
  stale: 'Stale',
  skipped: 'Skipped',
  neutral: 'Neutral',
}

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active])
  return now
}

function StatusCard({ prRef, run, job }: { prRef: PrRef; run: CheckRun; job: Job | undefined }) {
  const qc = useQueryClient()
  const state = runState(run.status, run.conclusion)
  const now = useNow(state === 'pending')
  const [notice, setNotice] = useState<string | null>(null)
  const time = duration(run.started_at, run.completed_at, now)
  const verdict = run.status === 'completed' ? VERDICT[run.conclusion ?? ''] ?? 'Completed' : run.status === 'queued' ? 'Queued' : 'In progress'
  const failed = state === 'failure' && job?.status === 'completed'

  const rerun = useMutation({
    mutationFn: (all: boolean) => (all ? rerunFailedJobs(prRef, job!.run_id) : rerunJob(prRef, job!.id)),
    onSuccess: () => {
      setNotice('Re-run requested. The new attempt shows up in the checks list in a few seconds.')
      setTimeout(() => qc.invalidateQueries({ queryKey: pullKey(prRef, 'checks') }), 4000)
    },
  })

  return (
    <section className="card ck-card">
      <div className="ck-status">
        <span className={`ck-status-icon status-${state}`}>
          <CheckIcon state={state} size={22} />
        </span>
        <div className="ck-status-main">
          <strong>
            {verdict}
            {time && <span className="muted"> {run.status === 'completed' ? `in ${time}` : `for ${time}`}</span>}
          </strong>
          <span className="muted ck-status-sub">
            {[job?.workflow_name, run.app?.name, job && job.run_attempt > 1 ? `attempt ${job.run_attempt}` : null].filter(Boolean).join(' · ')}
          </span>
        </div>
      </div>
      {run.output.title && <p className="ck-output-title">{run.output.title}</p>}
      {job && run.status === 'completed' && (
        <div className="ck-actions">
          {failed && (
            <button className="btn btn-primary grow" disabled={rerun.isPending || !!notice} onClick={() => rerun.mutate(true)}>
              {rerun.isPending && rerun.variables ? <span className="ck-spin" /> : <Icon name="refresh" size={18} />}
              Re-run failed
            </button>
          )}
          <button className="btn grow" disabled={rerun.isPending || !!notice} onClick={() => rerun.mutate(false)}>
            {rerun.isPending && !rerun.variables ? <span className="ck-spin" /> : <Icon name="refresh" size={18} />}
            Re-run job
          </button>
        </div>
      )}
      {notice && <p className="ck-notice">{notice}</p>}
      {rerun.isError && <ErrorBox error={rerun.error} title="Couldn’t re-run" />}
    </section>
  )
}

const LEVEL_ORDER: Record<Annotation['annotation_level'], number> = { failure: 0, warning: 1, notice: 2 }

function Annotations({ prRef, list, inPr }: { prRef: PrRef; list: Annotation[]; inPr: Set<string> }) {
  const base = `/${prRef.owner}/${prRef.repo}/pull/${prRef.number}`
  const sorted = [...list].sort((a, b) => LEVEL_ORDER[a.annotation_level] - LEVEL_ORDER[b.annotation_level])
  return (
    <section className="card ck-card ck-annotations">
      <h2 className="ck-h2">Annotations</h2>
      <ul>
        {sorted.map((a, i) => {
          const where = a.path && a.path !== '.github' ? `${a.path}${a.start_line ? `:${a.start_line}` : ''}` : null
          const body = (
            <>
              <Icon
                name={a.annotation_level === 'failure' ? 'x' : a.annotation_level === 'warning' ? 'alert' : 'dot'}
                size={16}
                className={a.annotation_level === 'failure' ? 'fg-danger' : a.annotation_level === 'warning' ? 'fg-warning' : 'fg-muted'}
              />
              <span className="ck-ann-main">
                {a.title && <strong>{a.title}</strong>}
                <span className="ck-ann-msg">{a.message}</span>
                {where && <code className="ck-ann-where">{where}</code>}
              </span>
            </>
          )
          return (
            <li key={i}>
              {inPr.has(a.path) ? (
                <Link className="ck-ann" to={`${base}/files?${fileLineParams(a.path, a.start_line || undefined)}`}>
                  {body}
                  <Icon name="chevronRight" size={18} className="fg-muted" />
                </Link>
              ) : (
                <div className="ck-ann">{body}</div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function Steps({ job, now }: { job: Job; now: number }) {
  return (
    <section className="card ck-card">
      <h2 className="ck-h2">Steps</h2>
      <ul className="ck-steps">
        {(job.steps ?? []).map((s) => (
          <li key={s.number} className="ck-step">
            <CheckIcon state={s.status === 'completed' ? runState(s.status, s.conclusion) : s.status === 'in_progress' ? 'pending' : 'neutral'} size={16} />
            <span className="ck-step-name">{s.name}</span>
            <span className="muted ck-step-time">{duration(s.started_at, s.completed_at, now)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

export function CheckScreen() {
  const params = useParams()
  const prRef = useMemo<PrRef>(
    () => ({ owner: params.owner!, repo: params.repo!, number: Number(params.number) }),
    [params.owner, params.repo, params.number],
  )
  const id = Number(params.checkId)
  const runQ = useCheckRun(prRef, id)
  const run = runQ.data
  const jobQ = useJob(prRef, run)
  const job = jobQ.data
  const logQ = useJobLog(prRef, job)
  const annQ = useAnnotations(prRef, run)
  const files = useFiles(prRef)
  const inPr = useMemo(() => new Set((files.data ?? []).map((f) => f.filename)), [files.data])
  const steps = useMemo(() => (logQ.data ? parseLog(logQ.data) : null), [logQ.data])
  const now = useNow(job?.status !== undefined && job.status !== 'completed')
  const base = `/${prRef.owner}/${prRef.repo}/pull/${prRef.number}`
  const external = run?.html_url ?? run?.details_url ?? job?.html_url
  const summary = [run?.output.summary, run?.output.text].filter(Boolean).join('\n\n')

  return (
    <div className="check-screen">
      <TopBar
        back={base}
        title={run?.name ?? 'Check'}
        subtitle={`${prRef.owner}/${prRef.repo} #${prRef.number}`}
        actions={
          external && (
            <a className="icon-btn" href={external} target="_blank" rel="noreferrer" aria-label="Open on GitHub">
              <Icon name="external" size={21} />
            </a>
          )
        }
      />
      <main className="ck-body">
        {runQ.isPending && (
          <section className="card ck-card">
            <span className="skeleton" style={{ height: 22, width: '60%' }} />
          </section>
        )}
        {runQ.isError && <ErrorBox error={runQ.error} title="Couldn’t load this check" onRetry={() => runQ.refetch()} />}
        {run && (
          <>
            <StatusCard prRef={prRef} run={run} job={job} />
            {annQ.data && annQ.data.length > 0 && <Annotations prRef={prRef} list={annQ.data} inPr={inPr} />}
            {summary && (
              <section className="card ck-card">
                <h2 className="ck-h2">Summary</h2>
                <Markdown source={summary} className="ck-summary" />
              </section>
            )}
            {job && job.status !== 'completed' && <Steps job={job} now={now} />}
            {jobQ.isError && <ErrorBox error={jobQ.error} title="Couldn’t load the job" onRetry={() => jobQ.refetch()} />}
            {logQ.isPending && job?.status === 'completed' && (
              <Spinner label="Loading log…" />
            )}
            {logQ.isError && (
              <>
                <ErrorBox error={logQ.error} title="Couldn’t load the log" onRetry={() => logQ.refetch()} />
                {job && <Steps job={job} now={now} />}
              </>
            )}
            {steps && <LogView steps={steps} failed={runState(run.status, run.conclusion) === 'failure'} />}
            {!isActions(run) && !summary && !annQ.data?.length && (
              <section className="card ck-card ck-empty">
                <p className="muted">{run.app?.name ?? 'This app'} did not publish any details for this check.</p>
                {external && (
                  <a className="btn" href={external} target="_blank" rel="noreferrer">
                    <Icon name="external" size={18} />
                    Open details
                  </a>
                )}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  )
}

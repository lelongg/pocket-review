import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import type { Job } from '../../api/checks'
import type { PrRef } from '../../api/types'
import { Avatar } from '../../components/Avatar'
import { ErrorBox } from '../../components/ErrorBox'
import { Icon } from '../../components/Icon'
import { TopBar } from '../../components/TopBar'
import { useHotkeys } from '../../lib/hotkeys'
import { useMediaQuery, WIDE } from '../../lib/landscape'
import { relativeTime } from '../../lib/time'
import { CheckDetail } from '../check/CheckScreen'
import { fileLineParams } from '../files/openAt'
import { useFiles } from '../files/api'
import { CheckIcon } from '../pull/CheckIcon'
import { formatSeconds, jobState, median, ORDER, priorTo, useNow, type Location } from '../ci/analysis'
import { useHistory } from '../ci/api'
import { FailureCard, WorkflowCard, type Row } from '../ci/CiTab'
import { cancelRun, repoKey, rerunRun, useBranchPull, useRepo, useRun, useRunJobs, type RepoRef } from './api'
import { eventLabel, queuedSeconds, runSeconds, runState, title } from './health'
import '../check/Check.css'
import '../ci/Ci.css'
import './Actions.css'

export function RunScreen() {
  const params = useParams()
  const repo = useMemo<RepoRef>(() => ({ owner: params.owner!, repo: params.repo! }), [params.owner, params.repo])
  const id = Number(params.runId)
  const runQ = useRun(repo, id)
  const run = runQ.data
  const jobsQ = useRunJobs(repo, run)
  const info = useRepo(repo)
  const branch = info.data?.default_branch ?? 'main'
  const branchPull = useBranchPull(repo, run)
  const pr = run?.pull_requests[0]?.number ?? branchPull.data ?? 0
  const prRef = useMemo<PrRef>(() => ({ owner: repo.owner, repo: repo.repo, number: pr }), [repo, pr])
  const historyQ = useHistory(prRef, run?.workflow_id, branch)
  const files = useFiles(prRef)
  const fileNames = useMemo(() => (files.data ?? []).map((f) => f.filename), [files.data])
  const wide = useMediaQuery(WIDE)
  const navigate = useNavigate()
  const [search, setSearch] = useSearchParams()
  const qc = useQueryClient()
  const [notice, setNotice] = useState<string | null>(null)

  const rows: Row[] = useMemo(
    () =>
      run
        ? (jobsQ.data ?? [])
            .map((job) => ({
              run,
              job,
              state: jobState(job.status, job.conclusion),
              history: priorTo(historyQ.data?.jobs.get(job.name), run.id, run.created_at),
            }))
            .sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.job.name.localeCompare(b.job.name))
        : [],
    [run, jobsQ.data, historyQ.data],
  )
  const failed = rows.filter((r) => r.state === 'failure')
  const now = useNow(!!run && run.status !== 'completed')
  const jobIds = new Set(rows.map((r) => r.job.id))
  const param = Number(search.get('job')) || null
  const selected = wide ? (param && jobIds.has(param) ? param : (failed[0] ?? rows[0])?.job.id ?? null) : null
  const href = useCallback((l: Location) => `/${repo.owner}/${repo.repo}/pull/${pr}/files?${fileLineParams(l.path, l.line)}`, [repo, pr])

  const [sigs, setSigs] = useState<Map<number, string>>(() => new Map())
  const onSignature = useCallback((jid: number, sig: string) => setSigs((m) => (m.get(jid) === sig ? m : new Map(m).set(jid, sig))), [])
  const sameAs = (r: Row) => {
    const sig = sigs.get(r.job.id)
    if (!sig) return undefined
    return failed.find((o) => failed.indexOf(o) < failed.indexOf(r) && sigs.get(o.job.id) === sig)?.job.name
  }

  const act = useMutation({
    mutationFn: (what: 'failed' | 'all' | 'cancel') => (what === 'cancel' ? cancelRun(repo, id) : rerunRun(repo, id, what === 'failed')),
    onSuccess: (_, what) => {
      setNotice(what === 'cancel' ? 'Cancellation requested.' : 'Re-run requested. The new attempt appears here in a few seconds.')
      setTimeout(() => qc.invalidateQueries({ queryKey: repoKey(repo) }), 3000)
    },
  })

  function open(job: Job) {
    if (wide)
      setSearch(
        (cur) => {
          const n = new URLSearchParams(cur)
          n.set('job', String(job.id))
          return n
        },
        { replace: true },
      )
    else navigate(`/${repo.owner}/${repo.repo}/actions/jobs/${job.id}${pr ? `?pr=${pr}` : ''}`)
  }

  function step(d: number) {
    const i = rows.findIndex((r) => r.job.id === selected)
    const next = rows[Math.max(0, Math.min(rows.length - 1, i + d))]
    if (next) open(next.job)
  }
  useHotkeys({ j: () => step(1), k: () => step(-1), u: () => navigate(`/${repo.owner}/${repo.repo}/actions`) }, wide)

  const state = run ? runState(run) : 'pending'
  const queued = run ? queuedSeconds(run, now) : null
  const ran = run ? runSeconds(run, now) : null
  const wait = run?.run_started_at && run.run_attempt === 1 ? (Date.parse(run.run_started_at) - Date.parse(run.created_at)) / 1000 : null
  const usual = median((historyQ.data?.runs ?? []).filter((h) => h.run.id !== id && h.run.conclusion === 'success').map((h) => h.seconds))

  const list = (
    <div className="ci-list">
      {runQ.isError && <ErrorBox error={runQ.error} title="Couldn’t load this run" onRetry={() => runQ.refetch()} />}
      {runQ.isPending && (
        <section className="card ci-summary">
          <span className="skeleton" style={{ height: 40, width: 40, borderRadius: 20 }} />
          <span className="skeleton" style={{ height: 18, flex: 1 }} />
        </section>
      )}
      {run && (
        <section className="card ac-run-head">
          <div className="ac-run-top">
            <span className={`ck-status-icon status-${state}`}>
              <CheckIcon state={state} size={22} />
            </span>
            <div className="ac-run-title">
              <strong>{title(run)}</strong>
              <span className="muted">
                {run.name} #{run.run_number}
                {run.run_attempt > 1 && ` · attempt ${run.run_attempt}`}
              </span>
            </div>
          </div>
          <div className="ac-group-meta muted">
            {run.actor && <Avatar src={run.actor.avatar_url} size={16} alt={run.actor.login} />}
            {run.actor && <span>{run.actor.login}</span>}
            <span className="ac-branch">{run.head_branch}</span>
            {pr > 0 && (
              <Link className="ac-pr" to={`/${repo.owner}/${repo.repo}/pull/${pr}/checks`}>
                #{pr}
              </Link>
            )}
            <span>{eventLabel(run.event)}</span>
            <span>{relativeTime(run.created_at)}</span>
            <code className="ac-sha">{run.head_sha.slice(0, 7)}</code>
          </div>
          <div className="ac-times">
            {queued !== null ? (
              <span>
                <b>Queued</b> {formatSeconds(queued)}
              </span>
            ) : (
              <>
                {wait !== null && wait >= 1 && (
                  <span className={wait > 60 ? 'is-slow' : ''}>
                    <b>Waited</b> {formatSeconds(wait)} for a runner
                  </span>
                )}
                <span>
                  <b>{run.status === 'completed' ? 'Ran' : 'Running'}</b> {formatSeconds(ran)}
                </span>
                {usual !== null && (
                  <span>
                    <b>Usually</b> {formatSeconds(usual)} on {branch}
                  </span>
                )}
              </>
            )}
          </div>
          <div className="ck-actions">
            {run.status === 'completed' ? (
              <>
                {state === 'failure' && (
                  <button className="btn btn-primary grow" disabled={act.isPending || !!notice} onClick={() => act.mutate('failed')}>
                    <Icon name="refresh" size={18} />
                    Re-run failed
                  </button>
                )}
                <button className="btn grow" disabled={act.isPending || !!notice} onClick={() => act.mutate('all')}>
                  <Icon name="refresh" size={18} />
                  Re-run all
                </button>
              </>
            ) : (
              <button className="btn grow" disabled={act.isPending || !!notice} onClick={() => act.mutate('cancel')}>
                <Icon name="x" size={18} />
                Cancel run
              </button>
            )}
          </div>
          {notice && <p className="ck-notice">{notice}</p>}
          {act.isError && <ErrorBox error={act.error} title="Couldn’t do that" />}
        </section>
      )}
      {failed.map((r) => (
        <FailureCard
          key={r.job.id}
          prRef={prRef}
          row={r}
          branch={branch}
          files={fileNames}
          href={href}
          open={open}
          sameAs={sameAs(r)}
          onSignature={onSignature}
        />
      ))}
      {run && rows.length > 0 && (
        <WorkflowCard ci={{ run, jobs: jobsQ.data ?? [] }} rows={rows} history={historyQ.data} branch={branch} now={now} selected={selected} open={open} />
      )}
      {jobsQ.isError && <ErrorBox error={jobsQ.error} title="Couldn’t load the jobs" onRetry={() => jobsQ.refetch()} />}
    </div>
  )

  return (
    <div className="actions-screen run-screen">
      <TopBar
        back={`/${repo.owner}/${repo.repo}/actions`}
        title={run ? `${run.name} #${run.run_number}` : 'Run'}
        subtitle={`${repo.owner}/${repo.repo}`}
        actions={
          run && (
            <a className="icon-btn" href={run.html_url} target="_blank" rel="noreferrer" aria-label="Open on GitHub">
              <Icon name="external" size={21} />
            </a>
          )
        }
      />
      {wide ? (
        <div className="ci ci-split ac-run-split">
          {list}
          <div className="ci-detail check-screen">{selected ? <CheckDetail key={selected} prRef={prRef} id={selected} embedded branch={branch} /> : null}</div>
        </div>
      ) : (
        <div className="ci">{list}</div>
      )}
    </div>
  )
}


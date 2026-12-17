import { useEffect, useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useViewer } from '../../api/viewer'
import { Avatar } from '../../components/Avatar'
import { ErrorBox } from '../../components/ErrorBox'
import { Icon } from '../../components/Icon'
import { PullToRefresh } from '../../components/PullToRefresh'
import { TopBar } from '../../components/TopBar'
import { useHotkeys } from '../../lib/hotkeys'
import { relativeTime } from '../../lib/time'
import { CheckIcon } from '../pull/CheckIcon'
import { formatSeconds, jobState, useNow } from '../ci/analysis'
import { HistoryDots } from '../ci/HistoryDots'
import { ActionsTabs } from './ActionsTabs'
import { rememberRepo, useHealth, useJobsOfRuns, useRepo, useRunJobs, useRuns, useWorkflowFiles, useWorkflows, type RepoRef, type Run, type RunFilters, type Workflow } from './api'
import { BURST, groupRuns, isBot, members, starter, type Trigger } from './grouping'
import { asCalled, calls, eventLabel, health, queuedSeconds, runSeconds, runState, title } from './health'
import '../ci/Ci.css'
import './Actions.css'

function HealthRow({ repo, workflow, runs, branch, active, onPick }: { repo: RepoRef; workflow: Workflow; runs: Run[]; branch: string; active: boolean; onPick: () => void }) {
  const h = health(runs)
  const base = `/${repo.owner}/${repo.repo}/actions/runs`
  return (
    <li>
      <button className={`ac-health-row${active ? ' is-active' : ''}`} onClick={onPick}>
        <CheckIcon state={h.state === 'none' ? 'neutral' : h.state} size={16} />
        <span className="ac-health-main">
          <span className="ac-health-name">{workflow.name}</span>
          {h.brokenSince ? (
            <span className="ac-broken">
              Broken {h.streak > 1 ? `for ${h.streak} runs ` : ''}since “{title(h.brokenSince)}”
              {h.brokenSince.actor && <> by {h.brokenSince.actor.login}</>}, {relativeTime(h.brokenSince.created_at)}
            </span>
          ) : (
            <span className="muted ac-health-sub">
              {[h.rate !== null && `${Math.round(h.rate * 100)}% green`, h.usual !== null && `~${formatSeconds(h.usual)}`, h.latest && relativeTime(h.latest.created_at)]
                .filter(Boolean)
                .join(' · ')}
            </span>
          )}
        </span>
        <HistoryDots
          dots={h.done.slice(0, 12).map((r) => ({ key: r.id, conclusion: r.conclusion, seconds: runSeconds(r, 0), at: r.created_at }))}
          label={`Last runs of ${workflow.name} on ${branch}`}
        />
      </button>
      {h.brokenSince && (
        <Link className="ac-broken-link" to={`${base}/${h.brokenSince.id}`}>
          See the first failing run
          <Icon name="chevronRight" size={14} />
        </Link>
      )}
    </li>
  )
}

function HealthBoard({
  repo,
  workflows,
  branch,
  active,
  onPick,
}: {
  repo: RepoRef
  workflows: Workflow[]
  branch: string
  active: number | undefined
  onPick: (id: number | undefined) => void
}) {
  const files = useMemo(() => workflows.map((w) => ({ path: w.path, ref: branch })), [workflows, branch])
  const { fileOf } = useWorkflowFiles(repo, files)
  const callerOf = new Map<string, { caller: Workflow; job: string }>()
  for (const w of workflows) for (const c of calls(fileOf(w.path, branch))) callerOf.set(c.path, { caller: w, job: c.job.name })
  const raw = useHealth(repo, workflows, branch)
  const callerRuns = [...new Set([...callerOf.values()].map((c) => c.caller.id))].flatMap((id) => raw.find((r) => r.workflow.id === id)?.runs ?? [])
  const jobsOf = useJobsOfRuns(repo, callerRuns)
  const rows = raw.map((r) => {
    const c = callerOf.get(r.workflow.path)
    if (!c) return { ...r, pick: r.workflow.id }
    const callerRow = raw.find((x) => x.workflow.id === c.caller.id)
    const called = callerRow?.runs ? asCalled(callerRow.runs, c.job, r.workflow.name, jobsOf) : undefined
    const since = called?.length ? Math.min(...called.map((x) => +new Date(x.created_at))) : Infinity
    const runs = called && r.runs ? [...called, ...r.runs.filter((x) => +new Date(x.created_at) > since)].sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at)) : undefined
    return { workflow: r.workflow, runs, loading: !runs || callerRow!.runs!.some((x) => !jobsOf(x)), pick: c.caller.id }
  })
  const shown = rows.filter((r) => r.loading || (r.runs && r.runs.length))
  const broken = rows.filter((r) => health(r.runs).brokenSince).length
  const loading = rows.some((r) => r.loading)
  return (
    <section className="card ac-health">
      <header className="ac-health-head">
        <Icon name="branch" size={16} className="fg-muted" />
        <strong>{branch}</strong>
        <span className={`ac-health-verdict${broken ? ' is-broken' : ''}`}>
          {loading ? '' : broken ? `${broken} workflow${broken > 1 ? 's' : ''} broken` : 'All green'}
        </span>
      </header>
      <ul>
        {shown.map((r) =>
          r.runs ? (
            <HealthRow
              key={r.workflow.id}
              repo={repo}
              workflow={r.workflow}
              runs={r.runs}
              branch={branch}
              active={active === r.pick && r.pick === r.workflow.id}
              onPick={() => onPick(active === r.pick ? undefined : r.pick)}
            />
          ) : (
            <li key={r.workflow.id} className="ac-health-row">
              <span className="skeleton" style={{ height: 14, flex: 1 }} />
            </li>
          ),
        )}
      </ul>
    </section>
  )
}

function FailedJobs({ repo, run }: { repo: RepoRef; run: Run }) {
  const jobs = useRunJobs(repo, run)
  const failed = (jobs.data ?? []).filter((j) => jobState(j.status, j.conclusion) === 'failure')
  if (!failed.length) return null
  return (
    <ul className="ac-failed-jobs">
      {failed.slice(0, 4).map((j) => (
        <li key={j.id}>
          <Link to={`/${repo.owner}/${repo.repo}/actions/runs/${run.id}?job=${j.id}`}>
            <Icon name="x" size={12} className="fg-danger" />
            <span className="ac-failed-job">{j.name}</span>
            {j.steps?.find((s) => s.conclusion === 'failure') && <span className="muted"> › {j.steps.find((s) => s.conclusion === 'failure')!.name}</span>}
          </Link>
        </li>
      ))}
      {failed.length > 4 && <li className="muted">and {failed.length - 4} more</li>}
    </ul>
  )
}

function RunPill({ repo, run, now }: { repo: RepoRef; run: Run; now: number }) {
  const state = runState(run)
  const queued = queuedSeconds(run, now)
  const secs = runSeconds(run, now)
  return (
    <Link className={`ac-pill is-${state}`} to={`/${repo.owner}/${repo.repo}/actions/runs/${run.id}`}>
      <CheckIcon state={state} size={14} />
      <span className="ac-pill-name">{run.name}</span>
      <span className="ac-pill-time">
        {queued !== null ? `queued ${formatSeconds(queued)}` : formatSeconds(secs)}
        {run.run_attempt > 1 && ` · #${run.run_attempt}`}
      </span>
    </Link>
  )
}

function dispatcher(run: Run, all: Run[]): Run | undefined {
  const at = new Date(run.created_at).getTime()
  const from = all.filter(
    (r) =>
      r.id !== run.id &&
      r.workflow_id !== run.workflow_id &&
      new Date(r.run_started_at ?? r.created_at).getTime() <= at &&
      (r.status !== 'completed' || new Date(r.updated_at).getTime() >= at),
  )
  return from.length === 1 ? from[0] : undefined
}

function TriggerLabel({ repo, group, all }: { repo: RepoRef; group: Trigger; all: Run[] }) {
  const run = group.lead
  const link = (r: Run) => <Link to={`/${repo.owner}/${repo.repo}/actions/runs/${r.id}`}>{r.name} #{r.run_number}</Link>
  if (group.event === 'workflow_run') return <span className="ac-event">after {group.upstream ?? 'another workflow'}</span>
  if (isBot(starter(run)?.login) && group.event !== 'schedule') {
    const from = dispatcher(run, all)
    if (from) return <span className="ac-event">{group.event === 'workflow_dispatch' ? 'dispatched' : eventLabel(group.event)} by {link(from)}</span>
  }
  return <span className="ac-event">{eventLabel(group.event)}</span>
}

function RunGroup({ repo, group, all, siblings, onCommit, now, eager }: { repo: RepoRef; group: Trigger; all: Run[]; siblings: number; onCommit?: () => void; now: number; eager: boolean }) {
  const first = group.lead
  const runs = members(group)
  const pr = first.pull_requests[0]?.number
  const who = group.event === 'schedule' ? null : BURST.includes(group.event) ? starter(first) : first.actor
  const rerun = [...new Set(runs.filter((r) => r.triggering_actor && r.actor && r.triggering_actor.login !== r.actor.login && r.triggering_actor.login !== who?.login).map((r) => r.triggering_actor!.login))]
  const failed = runs.filter((r) => runState(r) === 'failure')
  const states = runs.map(runState)
  const overall = states.includes('failure') ? 'failure' : states.includes('pending') ? 'pending' : 'success'
  return (
    <article className={`card ac-group is-${overall}`}>
      <div className="ac-group-head">
        <span className="ac-group-title">{title(first)}</span>
        <div className="ac-group-meta muted">
          <TriggerLabel repo={repo} group={group} all={all} />
          {who && <Avatar src={who.avatar_url} size={16} alt={who.login} />}
          {who && <span>{who.login}</span>}
          {rerun.length > 0 && <span>re-run by {rerun.join(', ')}</span>}
          <span className="ac-branch">{first.head_branch}</span>
          {pr && (
            <Link className="ac-pr" to={`/${repo.owner}/${repo.repo}/pull/${pr}/checks`}>
              #{pr}
            </Link>
          )}
          <span>{relativeTime(first.created_at)}</span>
          <code className="ac-sha">{group.sha.slice(0, 7)}</code>
        </div>
        {siblings > 0 && onCommit && (
          <button className="ac-siblings" onClick={onCommit}>
            {siblings} other trigger{siblings > 1 ? 's' : ''} on {group.sha.slice(0, 7)}
          </button>
        )}
      </div>
      <div className="ac-runs">
        <div className="ac-pills">
          {group.runs.map((r) => (
            <RunPill key={r.id} repo={repo} run={r} now={now} />
          ))}
        </div>
        {group.chains.map((c) => (
          <div key={c.parent.id} className="ac-chain">
            <span className="ac-chain-label muted">
              <Icon name="chevronRight" size={12} />
              after {c.parent.name}
            </span>
            <div className="ac-pills">
              {c.runs.map((r) => (
                <RunPill key={r.id} repo={repo} run={r} now={now} />
              ))}
            </div>
          </div>
        ))}
      </div>
      {eager && failed.map((r) => <FailedJobs key={r.id} repo={repo} run={r} />)}
    </article>
  )
}

const STATUS: { id: RunFilters['status']; label: string }[] = [
  { id: 'failure', label: 'Failed' },
  { id: 'in_progress', label: 'Running' },
  { id: 'success', label: 'Passed' },
]

export function ActionsScreen() {
  const params = useParams()
  const repo = useMemo<RepoRef>(() => ({ owner: params.owner!, repo: params.repo! }), [params.owner, params.repo])
  const [search, setSearch] = useSearchParams()
  const info = useRepo(repo)
  const workflows = useWorkflows(repo)
  const viewer = useViewer()
  const branchDefault = info.data?.default_branch
  const filters: RunFilters = {
    workflow: Number(search.get('workflow')) || undefined,
    branch: search.get('branch') || undefined,
    status: (search.get('status') as RunFilters['status']) || undefined,
    actor: search.get('mine') && viewer.data ? viewer.data.login : undefined,
    event: search.get('event') || undefined,
    sha: search.get('sha') || undefined,
  }
  const runs = useRuns(repo, filters)
  const all = useMemo(() => runs.data?.pages.flatMap((p) => p.runs) ?? [], [runs.data])
  const [showSkipped, setShowSkipped] = useState(false)
  const skipped = all.filter((r) => r.conclusion === 'skipped').length
  const chained = useMemo(() => {
    const paths = new Set<string>()
    for (const r of all) if (r.event === 'workflow_run' && r.path) paths.add(r.path.split('@')[0])
    return branchDefault ? [...paths].map((path) => ({ path, ref: branchDefault })) : []
  }, [all, branchDefault])
  const { fileOf } = useWorkflowFiles(repo, chained)
  const groups = useMemo(() => {
    const shown = showSkipped ? all : all.filter((r) => r.conclusion !== 'skipped')
    const namesOf = (r: Run) => {
      const path = r.path?.split('@')[0]
      const spec = path && branchDefault ? fileOf(path, branchDefault) : undefined
      const wr = spec?.events.workflow_run as { workflows?: unknown } | undefined
      return Array.isArray(wr?.workflows) ? wr.workflows.map(String) : undefined
    }
    return groupRuns(all, shown, namesOf)
  }, [all, showSkipped, branchDefault, fileOf])
  const perSha = useMemo(() => {
    const n = new Map<string, number>()
    for (const g of groups) n.set(g.sha, (n.get(g.sha) ?? 0) + 1)
    return n
  }, [groups])
  const now = useNow(all.some((r) => r.status !== 'completed'))
  const active = (workflows.data ?? []).filter((w) => w.state === 'active' && !w.path.startsWith('dynamic/'))
  const branches = useMemo(() => [...new Set([branchDefault, ...all.map((r) => r.head_branch)].filter(Boolean) as string[])].slice(0, 30), [all, branchDefault])

  useEffect(() => rememberRepo(`${repo.owner}/${repo.repo}`), [repo])

  function set(key: string, value: string | undefined) {
    setSearch(
      (cur) => {
        const n = new URLSearchParams(cur)
        if (value) n.set(key, value)
        else n.delete(key)
        return n
      },
      { replace: true },
    )
  }

  useHotkeys({ u: () => history.back(), r: () => runs.refetch() })

  const filtered = !!(filters.workflow || filters.branch || filters.status || search.get('mine') || filters.event || filters.sha)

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
        <ActionsTabs repo={repo} active="runs" />
        <div className="ac-filters">
          <label className={`ac-chip ac-select${filters.workflow ? ' is-on' : ''}`}>
            <select value={filters.workflow ?? ''} onChange={(e) => set('workflow', e.target.value || undefined)} aria-label="Workflow">
              <option value="">All workflows</option>
              {(workflows.data ?? []).map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            <Icon name="chevronDown" size={14} />
          </label>
          <label className={`ac-chip ac-select${filters.branch ? ' is-on' : ''}`}>
            <select value={filters.branch ?? ''} onChange={(e) => set('branch', e.target.value || undefined)} aria-label="Branch">
              <option value="">All branches</option>
              {branches.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
            <Icon name="chevronDown" size={14} />
          </label>
          {STATUS.map((s) => (
            <button key={s.id} className={`ac-chip${filters.status === s.id ? ' is-on' : ''}`} onClick={() => set('status', filters.status === s.id ? undefined : s.id)}>
              {s.label}
            </button>
          ))}
          <button className={`ac-chip${search.get('mine') ? ' is-on' : ''}`} onClick={() => set('mine', search.get('mine') ? undefined : '1')}>
            Mine
          </button>
          {filters.sha && (
            <button className="ac-chip is-on" onClick={() => set('sha', undefined)}>
              <Icon name="commit" size={14} />
              {filters.sha.slice(0, 7)}
              <Icon name="x" size={12} />
            </button>
          )}
          {filtered && (
            <button className="ac-chip ac-clear" onClick={() => setSearch(new URLSearchParams(), { replace: true })}>
              <Icon name="x" size={14} />
              Clear
            </button>
          )}
        </div>
      </TopBar>
      <PullToRefresh onRefresh={() => runs.refetch()}>
        <div className="ac-layout">
          <aside className="ac-aside">
            {info.isError && <ErrorBox error={info.error} title="Couldn’t load this repository" onRetry={() => info.refetch()} />}
            {branchDefault && active.length > 0 && (
              <HealthBoard repo={repo} workflows={active} branch={branchDefault} active={filters.workflow} onPick={(id) => set('workflow', id ? String(id) : undefined)} />
            )}
          </aside>
          <main className="ac-feed">
            {runs.isPending &&
              [0, 1, 2].map((i) => (
                <div key={i} className="card ac-group">
                  <span className="skeleton" style={{ height: 16, width: '70%' }} />
                  <span className="skeleton" style={{ height: 12, width: '45%' }} />
                  <span className="skeleton" style={{ height: 28, width: '90%' }} />
                </div>
              ))}
            {runs.isError && <ErrorBox error={runs.error} title="Couldn’t load workflow runs" onRetry={() => runs.refetch()} />}
            {runs.data && !groups.length && <p className="muted ac-empty">No workflow runs{filtered ? ' match these filters' : ''}.</p>}
            {groups.map((g, i) => (
              <RunGroup
                key={g.key}
                repo={repo}
                group={g}
                all={all}
                siblings={(perSha.get(g.sha) ?? 1) - 1}
                onCommit={filters.sha ? undefined : () => set('sha', g.sha)}
                now={now}
                eager={i < 12}
              />
            ))}
            {skipped > 0 && (
              <button className="ac-skipped" onClick={() => setShowSkipped(!showSkipped)}>
                {showSkipped ? `Hide ${skipped} skipped run${skipped > 1 ? 's' : ''}` : `${skipped} skipped run${skipped > 1 ? 's' : ''} hidden · Show`}
              </button>
            )}
            {runs.hasNextPage && (
              <button className="btn ac-more" disabled={runs.isFetchingNextPage} onClick={() => runs.fetchNextPage()}>
                {runs.isFetchingNextPage ? 'Loading…' : 'Load older runs'}
              </button>
            )}
          </main>
        </div>
      </PullToRefresh>
    </div>
  )
}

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
import { rememberRepo, useHealth, useRepo, useRunJobs, useRuns, useWorkflows, type RepoRef, type Run, type RunFilters, type Workflow } from './api'
import { eventLabel, health, queuedSeconds, runSeconds, runState, title } from './health'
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
  const rows = useHealth(repo, workflows, branch)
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
              active={active === r.workflow.id}
              onPick={() => onPick(active === r.workflow.id ? undefined : r.workflow.id)}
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

interface Group {
  sha: string
  runs: Run[]
}

function RunGroup({ repo, group, now, eager }: { repo: RepoRef; group: Group; now: number; eager: boolean }) {
  const first = group.runs[0]
  const pr = first.pull_requests[0]?.number
  const failed = group.runs.filter((r) => runState(r) === 'failure')
  const states = group.runs.map(runState)
  const overall = states.includes('failure') ? 'failure' : states.includes('pending') ? 'pending' : 'success'
  return (
    <article className={`card ac-group is-${overall}`}>
      <div className="ac-group-head">
        <span className="ac-group-title">{title(first)}</span>
        <div className="ac-group-meta muted">
          {first.actor && <Avatar src={first.actor.avatar_url} size={16} alt={first.actor.login} />}
          {first.actor && <span>{first.actor.login}</span>}
          <span className="ac-branch">{first.head_branch}</span>
          {pr && (
            <Link className="ac-pr" to={`/${repo.owner}/${repo.repo}/pull/${pr}/checks`}>
              #{pr}
            </Link>
          )}
          <span>{eventLabel(first.event)}</span>
          <span>{relativeTime(first.created_at)}</span>
          <code className="ac-sha">{group.sha.slice(0, 7)}</code>
        </div>
      </div>
      <div className="ac-pills">
        {group.runs.map((r) => (
          <RunPill key={r.id} repo={repo} run={r} now={now} />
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
  }
  const runs = useRuns(repo, filters)
  const all = useMemo(() => runs.data?.pages.flatMap((p) => p.runs) ?? [], [runs.data])
  const [showSkipped, setShowSkipped] = useState(false)
  const skipped = all.filter((r) => r.conclusion === 'skipped').length
  const groups = useMemo(() => {
    const map = new Map<string, Group>()
    for (const r of all) {
      if (!showSkipped && r.conclusion === 'skipped') continue
      const g = map.get(r.head_sha)
      if (g) g.runs.push(r)
      else map.set(r.head_sha, { sha: r.head_sha, runs: [r] })
    }
    return [...map.values()]
  }, [all, showSkipped])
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

  const filtered = !!(filters.workflow || filters.branch || filters.status || search.get('mine') || filters.event)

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
              <RunGroup key={g.sha} repo={repo} group={g} now={now} eager={i < 12} />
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

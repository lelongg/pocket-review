import type { CheckState } from '../../api/pull'
import { jobState, median } from '../ci/analysis'
import { seconds } from '../ci/api'
import type { Job } from '../../api/checks'
import type { Run } from './api'
import type { JobSpec, Spec } from './scheduling'

export function runState(r: Pick<Run, 'status' | 'conclusion'>): CheckState {
  return jobState(r.status, r.conclusion)
}

export function runSeconds(r: Run, now: number): number | null {
  return seconds(r.run_started_at ?? r.created_at, r.status === 'completed' ? r.updated_at : new Date(now).toISOString())
}

export function queuedSeconds(r: Run, now: number): number | null {
  if (r.status === 'queued' || r.status === 'waiting' || r.status === 'pending' || r.status === 'requested')
    return seconds(r.created_at, new Date(now).toISOString())
  return null
}

export interface Health {
  latest: Run | undefined
  state: CheckState | 'none'
  rate: number | null
  usual: number | null
  brokenSince: Run | null
  streak: number
  done: Run[]
}

export function health(runs: Run[] | undefined): Health {
  const list = (runs ?? []).filter((r) => r.conclusion !== 'cancelled' && r.conclusion !== 'skipped')
  const done = list.filter((r) => r.status === 'completed')
  const latest = list[0]
  const failed = (r: Run) => runState(r) === 'failure'
  let streak = 0
  while (streak < done.length && failed(done[streak])) streak++
  const brokenSince = streak ? done[streak - 1] : null
  const rate = done.length ? done.filter((r) => runState(r) === 'success').length / done.length : null
  const usual = median(done.filter((r) => r.conclusion === 'success').map((r) => seconds(r.run_started_at, r.updated_at)))
  const state: Health['state'] = !latest ? 'none' : runState(latest) === 'pending' ? 'pending' : done[0] ? runState(done[0]) : 'neutral'
  return { latest, state, rate, usual, brokenSince, streak, done }
}

export function title(r: Run): string {
  return (r.display_title || r.head_commit?.message || r.name).split('\n')[0]
}

const EVENTS: Record<string, string> = {
  workflow_dispatch: 'manual',
  pull_request: 'pull request',
  pull_request_target: 'pull request',
  dynamic: 'Copilot',
  schedule: 'scheduled',
  workflow_run: 'after another workflow',
}

export function eventLabel(e: string) {
  return EVENTS[e] ?? e.replace(/_/g, ' ')
}

export function asCalled(callerRuns: Run[], callerJob: string, name: string, jobsOf: (r: Run) => Job[] | undefined): Run[] {
  const out: Run[] = []
  for (const run of callerRuns) {
    const jobs = jobsOf(run)?.filter((j) => j.name.startsWith(`${callerJob} / `))
    if (!jobs?.length) continue
    const open = jobs.some((j) => j.status !== 'completed')
    const failed = jobs.some((j) => j.conclusion === 'failure' || j.conclusion === 'timed_out')
    const conclusion = open ? null : failed ? 'failure' : jobs.every((j) => j.conclusion === 'skipped') ? 'skipped' : jobs.some((j) => j.conclusion === 'cancelled') ? 'cancelled' : 'success'
    const started = jobs.map((j) => j.started_at).filter(Boolean).sort()[0]
    const ended = jobs.map((j) => j.completed_at).filter(Boolean).sort().at(-1)
    out.push({ ...run, name, status: open ? (jobs.some((j) => j.status === 'in_progress') ? 'in_progress' : 'queued') : 'completed', conclusion, run_started_at: started ?? run.run_started_at, updated_at: ended ?? run.updated_at })
  }
  return out
}

export function calls(spec: Spec | undefined): { job: JobSpec; path: string }[] {
  return (spec?.jobs ?? []).filter((j) => j.uses).map((j) => ({ job: j, path: j.uses! }))
}

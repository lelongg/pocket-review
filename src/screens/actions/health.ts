import type { CheckState } from '../../api/pull'
import { jobState, median } from '../ci/analysis'
import { seconds } from '../ci/api'
import type { Run } from './api'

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

import { useQueries, useQuery } from '@tanstack/react-query'
import { rest } from '../../api/client'
import type { Job } from '../../api/checks'
import { pullKey } from '../../api/pull'
import type { PrRef } from '../../api/types'

export interface WorkflowRun {
  id: number
  name: string
  workflow_id: number
  event: string
  status: string
  conclusion: string | null
  run_attempt: number
  run_number: number
  run_started_at: string | null
  created_at: string
  updated_at: string
  head_branch: string
  head_sha: string
  html_url: string
  path?: string
}

export interface CiRun {
  run: WorkflowRun
  jobs: Job[]
}

export interface HistoryEntry {
  runId: number
  jobId: number
  sha: string
  at: string
  conclusion: string | null
  seconds: number | null
  steps: Job['steps']
}

export interface History {
  runs: { run: WorkflowRun; seconds: number | null }[]
  jobs: Map<string, HistoryEntry[]>
}

function base(ref: PrRef) {
  return `/repos/${ref.owner}/${ref.repo}`
}

export function seconds(from: string | null | undefined, to: string | null | undefined): number | null {
  if (!from || !to) return null
  const s = (Date.parse(to) - Date.parse(from)) / 1000
  return Number.isFinite(s) && s >= 0 ? s : null
}

const live = (r: { status: string }) => r.status !== 'completed'

async function jobsOf(ref: PrRef, runId: number): Promise<Job[]> {
  const res = await rest<{ jobs: Job[] }>(`${base(ref)}/actions/runs/${runId}/jobs?per_page=100`)
  return res.jobs
}

export function ciKey(ref: PrRef, sha: string) {
  return pullKey(ref, 'ci', sha)
}

export function useCi(ref: PrRef, sha: string | undefined) {
  return useQuery({
    queryKey: ciKey(ref, sha ?? ''),
    enabled: !!sha,
    refetchInterval: (q) => (q.state.data?.some((c) => live(c.run) || c.jobs.some(live)) ? 5000 : false),
    queryFn: async (): Promise<CiRun[]> => {
      const res = await rest<{ workflow_runs: WorkflowRun[] }>(`${base(ref)}/actions/runs?head_sha=${sha}&per_page=100`)
      const latest = new Map<string, WorkflowRun>()
      for (const r of res.workflow_runs) {
        const k = `${r.workflow_id}:${r.event}`
        if (!latest.has(k)) latest.set(k, r)
      }
      const runs = [...latest.values()]
      const jobs = await Promise.all(runs.map((r) => jobsOf(ref, r.id)))
      return runs.map((run, i) => ({ run, jobs: jobs[i] }))
    },
  })
}

const HISTORY = 10

export function historyQuery(ref: PrRef, workflowId: number, branch: string) {
  return {
    queryKey: pullKey(ref, 'ci-history', workflowId, branch),
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<History> => {
      const res = await rest<{ workflow_runs: WorkflowRun[] }>(
        `${base(ref)}/actions/workflows/${workflowId}/runs?branch=${encodeURIComponent(branch)}&status=completed&exclude_pull_requests=true&per_page=${HISTORY}`,
      )
      const runs = res.workflow_runs.filter((r) => r.conclusion !== 'cancelled' && r.conclusion !== 'skipped')
      const all = await Promise.all(runs.map((r) => jobsOf(ref, r.id).catch(() => [] as Job[])))
      const jobs = new Map<string, HistoryEntry[]>()
      runs.forEach((run, i) => {
        for (const j of all[i]) {
          if (j.conclusion === 'skipped' || j.conclusion === 'cancelled') continue
          const list = jobs.get(j.name) ?? []
          list.push({
            runId: run.id,
            jobId: j.id,
            sha: run.head_sha,
            at: run.created_at,
            conclusion: j.conclusion,
            seconds: seconds(j.started_at, j.completed_at),
            steps: j.steps,
          })
          jobs.set(j.name, list)
        }
      })
      return { runs: runs.map((run) => ({ run, seconds: seconds(run.run_started_at, run.updated_at) })), jobs }
    },
  }
}

export function useHistories(ref: PrRef, workflowIds: number[], branch: string | undefined) {
  const results = useQueries({
    queries: workflowIds.map((id) => ({ ...historyQuery(ref, id, branch ?? ''), enabled: !!branch })),
  })
  const map = new Map<number, History>()
  workflowIds.forEach((id, i) => {
    const d = results[i]?.data
    if (d) map.set(id, d)
  })
  return map
}

export function useWorkflowRun(ref: PrRef, runId: number | undefined) {
  return useQuery({
    queryKey: pullKey(ref, 'workflow-run', runId ?? 0),
    enabled: !!runId,
    staleTime: 60_000,
    queryFn: () => rest<WorkflowRun>(`${base(ref)}/actions/runs/${runId}`),
  })
}

export function useHistory(ref: PrRef, workflowId: number | undefined, branch: string | undefined) {
  return useQuery({ ...historyQuery(ref, workflowId ?? 0, branch ?? ''), enabled: !!workflowId && !!branch })
}

import { useQuery } from '@tanstack/react-query'
import { GitHubError, getToken, rest } from './client'
import { pullKey } from './pull'
import type { PrRef } from './types'

export interface CheckRun {
  id: number
  name: string
  head_sha: string
  status: string
  conclusion: string | null
  started_at: string | null
  completed_at: string | null
  details_url: string | null
  html_url: string | null
  output: { title: string | null; summary: string | null; text: string | null; annotations_count: number }
  app: { slug?: string; name?: string } | null
}

export interface Annotation {
  path: string
  start_line: number
  end_line: number
  annotation_level: 'notice' | 'warning' | 'failure'
  title: string | null
  message: string
  raw_details: string | null
}

export interface JobStep {
  name: string
  status: string
  conclusion: string | null
  number: number
  started_at: string | null
  completed_at: string | null
}

export interface Job {
  id: number
  run_id: number
  run_attempt: number
  name: string
  status: string
  conclusion: string | null
  html_url: string
  head_sha?: string
  created_at?: string
  started_at?: string | null
  runner_name?: string | null
  runner_group_name?: string | null
  labels?: string[]
  completed_at?: string | null
  workflow_name?: string
  steps?: JobStep[]
}

function base(ref: PrRef) {
  return `/repos/${ref.owner}/${ref.repo}`
}

const live = (status: string | undefined) => status !== undefined && status !== 'completed'

export function useCheckRun(ref: PrRef, id: number) {
  return useQuery({
    queryKey: pullKey(ref, 'check-run', id),
    queryFn: () => rest<CheckRun>(`${base(ref)}/check-runs/${id}`),
    refetchInterval: (q) => (live(q.state.data?.status) ? 5000 : false),
  })
}

export function useAnnotations(ref: PrRef, run: CheckRun | undefined) {
  return useQuery({
    queryKey: pullKey(ref, 'check-annotations', run?.id ?? 0, run?.output.annotations_count ?? 0),
    enabled: !!run && run.output.annotations_count > 0,
    queryFn: () => rest<Annotation[]>(`${base(ref)}/check-runs/${run!.id}/annotations?per_page=100`),
  })
}

export function isActions(run: CheckRun | undefined) {
  return run?.app?.slug === 'github-actions'
}

export function useJob(ref: PrRef, run: CheckRun | undefined) {
  return useQuery({
    queryKey: pullKey(ref, 'job', run?.id ?? 0),
    enabled: isActions(run),
    queryFn: () => rest<Job>(`${base(ref)}/actions/jobs/${run!.id}`),
    refetchInterval: (q) => (live(q.state.data?.status) ? 5000 : false),
  })
}

const LOG_ENDPOINT = (import.meta.env.VITE_LOGS_ENDPOINT as string | undefined) ?? './api/logs'

export async function fetchLog(ref: PrRef, job: number): Promise<string> {
  const token = getToken()
  const auth: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}
  const params = new URLSearchParams({ repo: `${ref.owner}/${ref.repo}`, job: String(job) })
  const res = await fetch(`${LOG_ENDPOINT}?${params}`, { headers: auth }).catch(() => null)
  const type = res?.headers.get('content-type') ?? ''
  if (res?.ok && type.startsWith('text/plain')) return res.text()
  if (res && !type.includes('html') && res.status !== 404) {
    const body = await res.text()
    let message = body
    try {
      message = JSON.parse(body).message ?? body
    } catch {
      message = body || res.statusText
    }
    throw new GitHubError(res.status, message)
  }
  return rest<string>(`${base(ref)}/actions/jobs/${job}/logs`, { text: true })
}

export function useJobLog(ref: PrRef, job: Job | undefined) {
  return useQuery({
    queryKey: pullKey(ref, 'job-log', job?.id ?? 0, job?.status ?? ''),
    enabled: !!job && job.status === 'completed',
    staleTime: Infinity,
    queryFn: () => fetchLog(ref, job!.id),
  })
}

export function useLogById(ref: PrRef, jobId: number | undefined) {
  return useQuery({
    queryKey: pullKey(ref, 'job-log', jobId ?? 0, 'completed'),
    enabled: !!jobId,
    staleTime: Infinity,
    retry: 1,
    queryFn: () => fetchLog(ref, jobId!),
  })
}

export function rerunFailedJobs(ref: PrRef, runId: number) {
  return rest<void>(`${base(ref)}/actions/runs/${runId}/rerun-failed-jobs`, { method: 'POST' })
}

export function rerunJob(ref: PrRef, jobId: number) {
  return rest<void>(`${base(ref)}/actions/jobs/${jobId}/rerun`, { method: 'POST' })
}

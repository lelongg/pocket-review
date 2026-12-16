import { useEffect, useState } from 'react'
import type { Job } from '../../api/checks'
import type { CheckState } from '../../api/pull'
import type { LogLine, LogStep } from '../check/log'
import { seconds, type HistoryEntry } from './api'

export function jobState(status: string | undefined, conclusion: string | null | undefined): CheckState {
  if (status !== 'completed') return 'pending'
  if (conclusion === 'success') return 'success'
  if (conclusion === 'skipped') return 'skipped'
  if (conclusion === 'neutral' || conclusion === 'cancelled') return 'neutral'
  return 'failure'
}

export function formatSeconds(s: number | null | undefined): string {
  if (s === null || s === undefined) return ''
  const r = Math.max(0, Math.round(s))
  if (r < 60) return `${r}s`
  const m = Math.floor(r / 60)
  if (m < 60) return `${m}m ${String(r % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

export function median(values: (number | null | undefined)[]): number | null {
  const v = values.filter((x): x is number => typeof x === 'number').sort((a, b) => a - b)
  if (!v.length) return null
  const mid = Math.floor(v.length / 2)
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2
}

export function usualSeconds(history: HistoryEntry[] | undefined): number | null {
  return median((history ?? []).filter((h) => h.conclusion === 'success').map((h) => h.seconds))
}

export function usualStepSeconds(history: HistoryEntry[] | undefined): Map<string, number> {
  const per = new Map<string, number[]>()
  for (const h of history ?? [])
    if (h.conclusion === 'success')
      for (const s of h.steps ?? []) {
        const d = s.started_at && s.completed_at ? (Date.parse(s.completed_at) - Date.parse(s.started_at)) / 1000 : null
        if (d === null || !Number.isFinite(d)) continue
        const list = per.get(s.name) ?? []
        list.push(d)
        per.set(s.name, list)
      }
  const out = new Map<string, number>()
  for (const [k, v] of per) out.set(k, median(v)!)
  return out
}

export type Cause =
  | { kind: 'new'; total: number }
  | { kind: 'base'; streak: number; total: number }
  | { kind: 'flaky'; fails: number; total: number }
  | { kind: 'unknown' }

export function causeOf(history: HistoryEntry[] | undefined): Cause {
  const h = (history ?? []).filter((e) => e.conclusion !== null)
  if (!h.length) return { kind: 'unknown' }
  const failed = (e: HistoryEntry) => jobState('completed', e.conclusion) === 'failure'
  if (failed(h[0])) {
    let streak = 0
    while (streak < h.length && failed(h[streak])) streak++
    return { kind: 'base', streak, total: h.length }
  }
  const fails = h.filter(failed).length
  if (fails) return { kind: 'flaky', fails, total: h.length }
  return { kind: 'new', total: h.length }
}

export function causeText(c: Cause, branch: string): { label: string; detail: string; tone: 'danger' | 'warning' | 'muted' } {
  switch (c.kind) {
    case 'new':
      return {
        label: 'Caused by this PR',
        detail: `Passed on ${branch} in all of the last ${c.total} runs.`,
        tone: 'danger',
      }
    case 'base':
      return {
        label: `Also broken on ${branch}`,
        detail:
          c.streak >= c.total
            ? `Failed in all of the last ${c.total} runs on ${branch}. Not this PR’s fault.`
            : `Failing on ${branch} for the last ${c.streak} run${c.streak > 1 ? 's' : ''}. Not this PR’s fault.`,
        tone: 'warning',
      }
    case 'flaky':
      return {
        label: 'Possibly flaky',
        detail: `Failed ${c.fails} of the last ${c.total} runs on ${branch}, which is green now. A re-run may pass.`,
        tone: 'warning',
      }
    default:
      return { label: 'No history', detail: `No finished run on ${branch} to compare with.`, tone: 'muted' }
  }
}

export function lastGreen(history: HistoryEntry[] | undefined): HistoryEntry | undefined {
  return history?.find((h) => h.conclusion === 'success')
}

const UUID = /\b[0-9a-f]{4,}(?:-[0-9a-f]{3,}){2,}\b/gi
const HEX = /\b[0-9a-f]{7,64}\b/gi
export const INFRA_STEP = /^(Set up job|Complete job|Post job cleanup|Post Run |Run actions\/)/
const NUM = /\d+(?:\.\d+)?/g
const TMP = /\/tmp\/[\w.-]+/g

export function normalize(text: string): string {
  return text.replace(TMP, '/tmp/_').replace(UUID, '#').replace(HEX, '#').replace(NUM, '0').replace(/\s+/g, ' ').trim()
}

export function knownLines(steps: LogStep[]): Set<string> {
  const out = new Set<string>()
  for (const s of steps) for (const l of s.lines) out.add(normalize(l.text))
  return out
}

const EXIT = /^Process completed with exit code \d+\.?$/
const HIT =
  /(^|[\s:[(])(error|Error|ERROR)(\[[\w-]+\])?(:|\s+TS\d+)|\berror TS\d+|\bFAIL(ED)?\b|panicked at|Traceback \(most recent|npm ERR!|AssertionError|[✗✕✖]|^\s*×|\bexpected\b.*\breceived\b|Cannot find module|Segmentation fault|Killed$/

export function isHit(l: LogLine): boolean {
  if (l.kind === 'error') return !EXIT.test(l.text)
  if (l.kind === 'command' || l.kind === 'debug') return false
  return HIT.test(l.text) && !/\b0 (errors?|failed|failures)\b/i.test(l.text)
}

export interface Excerpt {
  step: LogStep
  lines: { line: LogLine; hit: boolean; fresh: boolean | null }[]
  exit: string | null
  newCount: number | null
}

function failingStep(steps: LogStep[], job: Job | undefined): LogStep | undefined {
  const failedName = job?.steps?.find((s) => s.conclusion === 'failure')?.name
  if (failedName) {
    const byName = steps.find((s) => s.title === failedName)
    if (byName) return byName
  }
  return steps.find((s) => s.lines.some(isHit)) ?? steps.find((s) => s.errors > 0) ?? [...steps].reverse().find((s) => s.title.startsWith('Run '))
}

export function excerpt(steps: LogStep[], job: Job | undefined, known: Set<string> | null, max = 14): Excerpt | null {
  const step = failingStep(steps, job)
  if (!step) return null
  const fresh = (l: LogLine) => (known ? !known.has(normalize(l.text)) : null)
  const exitLine = step.lines.find((l) => l.kind === 'error' && EXIT.test(l.text))
  const body = step.lines.filter((l) => l !== exitLine && l.text.trim() !== '')
  let hits = body.filter(isHit)
  if (known) {
    const freshHits = hits.filter((l) => fresh(l))
    if (freshHits.length) hits = freshHits
  }
  const pick = new Set<number>()
  const pos = new Map(body.map((l, i) => [l.index, i]))
  if (hits.length) {
    for (const h of hits) {
      const i = pos.get(h.index)!
      for (const j of [i, i + 1, i - 1, i + 2]) if (j >= 0 && j < body.length && pick.size < max) pick.add(j)
      if (pick.size >= max) break
    }
  } else {
    const candidates = known ? body.filter((l) => fresh(l)) : body
    for (const l of (candidates.length ? candidates : body).slice(-Math.min(8, max))) pick.add(pos.get(l.index)!)
  }
  const hitSet = new Set(hits.map((h) => h.index))
  const lines = [...pick]
    .sort((a, b) => a - b)
    .map((i) => body[i])
    .map((line) => ({ line, hit: hitSet.has(line.index), fresh: fresh(line) }))
  const newCount = known ? step.lines.filter((l) => !known.has(normalize(l.text))).length : null
  return { step, lines, exit: exitLine?.text ?? null, newCount }
}

export interface Location {
  start: number
  end: number
  path: string
  line: number
}

const LOC = /((?:[A-Za-z]:)?[\w@.+~-]*(?:\/[\w@.+~-]+)*\.[A-Za-z][\w]{0,9})(?::(\d+)(?::\d+)?|\((\d+)(?:,\d+)?\))/g

export function locations(text: string, files: string[]): Location[] {
  if (!files.length) return []
  const out: Location[] = []
  LOC.lastIndex = 0
  for (let m = LOC.exec(text); m; m = LOC.exec(text)) {
    const raw = m[1].replace(/^\.\//, '')
    const line = Number(m[2] ?? m[3])
    const path = files.find((f) => raw === f || raw.endsWith('/' + f))
    if (path && line > 0) out.push({ start: m.index, end: m.index + m[0].length, path, line })
  }
  return out
}

export function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active])
  return now
}

export const ORDER: Record<CheckState, number> = { failure: 0, pending: 1, success: 2, neutral: 3, skipped: 4 }

export function elapsed(job: { started_at?: string | null; completed_at?: string | null }, now: number): number | null {
  if (!job.started_at) return null
  return seconds(job.started_at, job.completed_at ?? new Date(now).toISOString())
}

export function priorTo(history: HistoryEntry[] | undefined, runId: number | undefined, createdAt: string | undefined): HistoryEntry[] | undefined {
  if (!history || runId === undefined) return history
  return history.filter((h) => h.runId !== runId && (!createdAt || h.at <= createdAt))
}

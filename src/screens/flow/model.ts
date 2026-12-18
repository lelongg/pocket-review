import type { FlowConfig } from './config'
import { promotionLabels, stageLabel, stages } from './config'
import type { Pin, Presence, PullRequest } from './load'

export const DAY = 86_400

export const daysBetween = (timestamp: number, now: number) => Math.floor(Math.max(0, now - timestamp) / DAY)

export type Deployment =
  | { kind: 'absent' }
  | { kind: 'partial'; deployed: number; total: number; first: Pin }
  | { kind: 'complete'; first: Pin }

export function summarize(pins: (Pin | null)[]): Deployment {
  const set = pins.filter((p): p is Pin => !!p)
  if (!set.length) return { kind: 'absent' }
  const first = set.reduce((a, b) => (b.timestamp < a.timestamp ? b : a))
  return set.length < pins.length ? { kind: 'partial', deployed: set.length, total: pins.length, first } : { kind: 'complete', first }
}

export interface Soak {
  stage: string
  index: number
  entered: Pin
}

export function currentSoak(config: FlowConfig, pr: PullRequest): Soak | null {
  const list = stages(config)
  for (let index = list.length - 1; index >= 0; index--) {
    const stage = list[index]
    let entered: Pin | null = null
    config.deployments.targets.forEach((t, ti) => {
      if (t.stage !== stage) return
      for (const p of pr.deployments[ti] ?? []) if (p && (!entered || p.timestamp < entered.timestamp)) entered = p
    })
    if (entered) return { stage, index, entered }
  }
  return null
}

export type Reach = 0 | 1 | 2
export const OLDER_IN_BRANCH: Reach = 0
export const IN_BRANCH: Reach = 1
export const DEPLOYED: Reach = 2

export type Stage =
  | { kind: 'none' }
  | { kind: 'at'; index: number; revision: string }
  | { kind: 'carried'; index: number; by: number }
  | { kind: 'several' }

export function currentStage(pr: PullRequest): Stage {
  const present = pr.stageBranches.map((r, i) => [i, r] as const).filter((x): x is readonly [number, string] => x[1] !== null)
  if (!present.length) {
    for (let i = pr.carriedBy.length - 1; i >= 0; i--) {
      const by = pr.carriedBy[i]
      if (by !== null) return { kind: 'carried', index: i, by }
    }
    return { kind: 'none' }
  }
  if (present.length === 1) return { kind: 'at', index: present[0][0], revision: present[0][1] }
  return { kind: 'several' }
}

export function evictedStage(pr: PullRequest): number | null {
  const s = currentStage(pr)
  if (s.kind !== 'at' || !pr.evictionIssue) return null
  return !pr.evictionIssue.tip || pr.evictionIssue.tip === s.revision ? s.index : null
}

const presenceRank = (p: Presence) => (p.kind === 'complete' ? 2 : p.kind === 'partial' ? 1 : 0)

export interface Step {
  stage: string
  index: number
  reach: Reach
}

export function furthestStep(config: FlowConfig, pr: PullRequest): Step | null {
  const cur = currentStage(pr)
  const own = cur.kind === 'at' ? cur.index : null
  const list = stages(config)
  for (let index = list.length - 1; index >= 0; index--) {
    const stage = list[index]
    const deployed = config.deployments.targets.some((t, ti) => t.stage === stage && (pr.deployments[ti] ?? []).some((p) => p !== null))
    let best = { kind: 'absent' } as Presence
    config.branches.forEach((b, bi) => {
      const p = pr.branches[bi]
      if (b.label === stage && p && presenceRank(p) > presenceRank(best)) best = p
    })
    if (deployed) return { stage, index, reach: DEPLOYED }
    if (best.kind === 'complete') return { stage, index, reach: IN_BRANCH }
    if (best.kind === 'partial') {
      if (own !== null && own < index) continue
      return { stage, index, reach: OLDER_IN_BRANCH }
    }
  }
  return null
}

export function isStale(config: FlowConfig, pr: PullRequest, soak: Soak, staleAfterDays: number, now: number) {
  return (!pr.isMerged || config.promotionStages.length === 0) && soak.index + 1 < stages(config).length && now - soak.entered.timestamp > staleAfterDays * DAY
}

export function isAlert(config: FlowConfig, pr: PullRequest, staleAfterDays: number, now: number) {
  if (evictedStage(pr) !== null) return true
  const soak = currentSoak(config, pr)
  return !!soak && isStale(config, pr, soak, staleAfterDays, now)
}

export type Tone = 'success' | 'accent' | 'warning' | 'danger' | 'muted'

function pendingStage(config: FlowConfig, pr: PullRequest): number | null {
  const s = currentStage(pr)
  if (s.kind !== 'at') return null
  const step = furthestStep(config, pr)
  const pending = !step || step.index < s.index || (step.index === s.index && step.reach === OLDER_IN_BRANCH && s.revision === pr.head)
  return pending ? s.index : null
}

export function stageText(config: FlowConfig, pr: PullRequest): { text: string; tone: Tone } {
  const evicted = evictedStage(pr)
  if (evicted !== null) {
    const step = furthestStep(config, pr)
    if (!step || step.index <= evicted || step.reach === OLDER_IN_BRANCH) {
      const s = currentStage(pr)
      const behind = s.kind === 'at' && s.revision !== pr.head ? '~' : ''
      return { text: `${promotionLabels(config)[evicted]}!${behind}`, tone: 'danger' }
    }
  }
  const pending = pendingStage(config, pr)
  if (pending !== null) return { text: `${promotionLabels(config)[pending]}…`, tone: 'muted' }
  const step = furthestStep(config, pr)
  if (!step) return { text: '·', tone: 'muted' }
  if (step.reach === DEPLOYED) return { text: step.stage, tone: 'success' }
  if (step.reach === IN_BRANCH) return { text: `${step.stage}*`, tone: 'accent' }
  return { text: `${step.stage}~`, tone: 'warning' }
}

type Rank = (number | boolean)[]

function cmpRank(a: Rank, b: Rank): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = Number(a[i] ?? -Infinity)
    const y = Number(b[i] ?? -Infinity)
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

function stageRank(config: FlowConfig, pr: PullRequest): Rank {
  const step = furthestStep(config, pr)
  const a: Rank = step ? [1, step.index, 1, step.reach] : [0]
  const s = currentStage(pr)
  const b: Rank = s.kind === 'at' ? [1, s.index, 0] : [0]
  return cmpRank(a, b) >= 0 ? a : b
}

function soakDays(config: FlowConfig, pr: PullRequest, now: number) {
  const s = currentSoak(config, pr)
  return s ? daysBetween(s.entered.timestamp, now) : -1
}

function soakRank(config: FlowConfig, pr: PullRequest, now: number): Rank {
  const s = currentSoak(config, pr)
  return s ? [s.index + 1, daysBetween(s.entered.timestamp, now)] : [0, 0]
}

function deploymentRank(pins: (Pin | null)[], now: number): Rank {
  const d = summarize(pins)
  if (d.kind === 'absent') return [0, 0]
  if (d.kind === 'partial') return [1, d.deployed]
  return [2, now - d.first.timestamp]
}

export type SortKey = 'progress' | 'number' | 'author' | 'title' | 'stage' | 'soak' | `target:${number}` | `image:${number}:${number}`

export const descendingByDefault = (key: SortKey) => key === 'progress' || key === 'number' || key === 'soak' || key.startsWith('target:')

export function compare(config: FlowConfig, staleAfterDays: number, now: number, key: SortKey, a: PullRequest, b: PullRequest): number {
  let o = 0
  if (key === 'progress') {
    o = cmpRank(progressRank(config, a, staleAfterDays, now), progressRank(config, b, staleAfterDays, now))
  } else if (key === 'author') o = a.author.toLowerCase().localeCompare(b.author.toLowerCase())
  else if (key === 'title') o = a.title.toLowerCase().localeCompare(b.title.toLowerCase())
  else if (key === 'stage') o = cmpRank(stageRank(config, a), stageRank(config, b))
  else if (key === 'soak') o = cmpRank(soakRank(config, a, now), soakRank(config, b, now))
  else if (key.startsWith('target:')) {
    const i = Number(key.slice(7))
    o = cmpRank(deploymentRank(a.deployments[i] ?? [], now), deploymentRank(b.deployments[i] ?? [], now))
  } else if (key.startsWith('image:')) {
    const [, t, i] = key.split(':').map(Number)
    const r = (p: PullRequest): Rank => {
      const pin = p.deployments[t]?.[i]
      return pin ? [1, now - pin.timestamp] : [0, 0]
    }
    o = cmpRank(r(a), r(b))
  }
  return o || a.number - b.number
}

function progressRank(config: FlowConfig, pr: PullRequest, staleAfterDays: number, now: number): Rank {
  const sr = stageRank(config, pr)
  const padded = [...sr, ...Array(4 - sr.length).fill(-Infinity)]
  return [isAlert(config, pr, staleAfterDays, now), ...padded, soakDays(config, pr, now), !pr.isDraft]
}

export function nestEmbedded(prs: PullRequest[], indices: number[]): [number, number][] {
  const visibleCarriers = (i: number) => indices.some((c) => prs[i].embeddedIn.includes(prs[c].number))
  const rows: [number, number][] = []
  const push = (i: number, path: number[]) => {
    if (path.includes(i)) return
    const expanded = rows.some(([r]) => r === i)
    rows.push([i, path.length])
    if (expanded) return
    path.push(i)
    for (const child of indices) if (prs[child].embeddedIn.includes(prs[i].number)) push(child, path)
    path.pop()
  }
  const reachesRoot = (i: number, seen: number[]): boolean => {
    if (!visibleCarriers(i)) return true
    if (seen.includes(i)) return false
    seen.push(i)
    return indices.some((c) => prs[i].embeddedIn.includes(prs[c].number) && reachesRoot(c, seen))
  }
  for (const i of indices) {
    const isRoot = !visibleCarriers(i) || (!rows.some(([r]) => r === i) && !reachesRoot(i, []))
    if (isRoot) push(i, [])
  }
  for (const i of indices) if (!rows.some(([r]) => r === i)) push(i, [])
  return rows
}

export const isCommitLike = (text: string) => /^[0-9a-f]{7,40}$/i.test(text)

export function shortSha(s: string) {
  return s.slice(0, 8)
}

export function branchDisplay(b: { label: string; name: string }) {
  return b.label === b.name ? b.name : `${b.label} (${b.name})`
}

export { stageLabel }

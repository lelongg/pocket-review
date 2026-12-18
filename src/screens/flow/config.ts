import { parse } from 'smol-toml'

export interface BranchConfig {
  label: string
  name: string
  formerly: string[]
}

export type SourceConfig = { kind: 'flake-lock'; input: string } | { kind: 'kustomize-images'; registry: string }

export interface TargetConfig {
  name: string
  branch: string
  paths: string[]
  stage: string
  onlyRef?: string
}

export interface DeploymentsConfig {
  repository: string
  source: SourceConfig
  targets: TargetConfig[]
}

export interface FlowConfig {
  name: string
  repository: string
  keepInProdDays: number
  pullRequestLimit: number
  branches: BranchConfig[]
  promotionStages: string[]
  rebuildWorkflow?: string
  baseBranch: string
  overlapIgnore: string[]
  deployments: DeploymentsConfig
}

export interface Config {
  refreshMinutes: number
  staleAfterDays: number
  minDaysBeforePromotion: number
  alsoMine: string[]
  flows: FlowConfig[]
}

type Table = Record<string, unknown>

const str = (v: unknown, what: string): string => {
  if (typeof v !== 'string') throw new Error(`${what} must be a string`)
  return v
}
const num = (v: unknown, fallback: number) => (typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : fallback)
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : [])

function flow(t: Table): FlowConfig {
  const name = str(t.name, 'flows.name')
  const d = (t.deployments ?? {}) as Table
  const source: SourceConfig =
    d.source === 'flake-lock'
      ? { kind: 'flake-lock', input: str(d.input, `${name}: deployments.input`) }
      : d.source === 'kustomize-images'
        ? { kind: 'kustomize-images', registry: str(d.registry, `${name}: deployments.registry`) }
        : (() => {
            throw new Error(`${name}: unknown deployment source ${String(d.source)}`)
          })()
  return {
    name,
    repository: str(t.repository, `${name}: repository`),
    keepInProdDays: num(t.keep_in_prod_days, 7),
    pullRequestLimit: num(t.pull_request_limit, 300),
    branches: ((t.branches ?? []) as Table[]).map((b) => ({
      label: str(b.label, `${name}: branches.label`),
      name: str(b.name, `${name}: branches.name`),
      formerly: strs(b.formerly),
    })),
    promotionStages: strs(t.promotion_stages),
    rebuildWorkflow: typeof t.rebuild_workflow === 'string' ? t.rebuild_workflow : undefined,
    baseBranch: typeof t.base_branch === 'string' ? t.base_branch : 'master',
    overlapIgnore: strs(t.overlap_ignore),
    deployments: {
      repository: str(d.repository, `${name}: deployments.repository`),
      source,
      targets: ((d.targets ?? []) as Table[]).map((x) => {
        const target = str(x.name, `${name}: targets.name`)
        return {
          name: target,
          branch: str(x.branch, `${name}: targets.branch`),
          paths: strs(x.path),
          stage: typeof x.stage === 'string' ? x.stage : target,
          onlyRef: typeof x.only_ref === 'string' ? x.only_ref : undefined,
        }
      }),
    },
  }
}

export function parseConfig(text: string): Config {
  const t = parse(text) as Table
  return {
    refreshMinutes: num(t.refresh_minutes, 5),
    staleAfterDays: num(t.stale_after_days, 7),
    minDaysBeforePromotion: num(t.min_days_before_promotion, 2),
    alsoMine: strs(t.also_mine),
    flows: ((t.flows ?? []) as Table[]).map(flow),
  }
}

export function stageLabel(config: FlowConfig, stage: string) {
  return config.branches.find((b) => b.name === stage)?.label ?? stage
}

export function promotionLabels(config: FlowConfig) {
  return config.promotionStages.map((s) => stageLabel(config, s))
}

export function rebuildBase(config: FlowConfig, stage: string) {
  const i = config.promotionStages.indexOf(stage)
  return (i >= 0 ? config.promotionStages[i + 1] : undefined) ?? config.baseBranch
}

export function stages(config: FlowConfig): string[] {
  const out: string[] = []
  for (const t of config.deployments.targets) if (!out.includes(t.stage)) out.push(t.stage)
  return out
}

export interface ConfigLocation {
  owner: string
  repo: string
  path: string
  ref?: string
}

const LOCATION = /^(?:https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\/(?:blob|tree)\/([^/]+))?\/(.+?)(?:@([\w./-]+))?$/

export function parseLocation(text: string): ConfigLocation | null {
  const m = LOCATION.exec(text.trim())
  if (!m) return null
  return { owner: m[1], repo: m[2], path: m[4], ref: m[5] ?? m[3] }
}

export function formatLocation(l: ConfigLocation) {
  return `${l.owner}/${l.repo}/${l.path}${l.ref ? `@${l.ref}` : ''}`
}

const KEY = 'pocket-review.flow-config'

export function savedLocation(): ConfigLocation | null {
  try {
    const v = localStorage.getItem(KEY)
    return v ? parseLocation(v) : null
  } catch {
    return null
  }
}

export function saveLocation(l: ConfigLocation | null) {
  try {
    if (l) localStorage.setItem(KEY, formatLocation(l))
    else localStorage.removeItem(KEY)
  } catch {
    return
  }
}

function globSource(pattern: string) {
  let out = ''
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '*' && pattern[i + 1] === '*') {
      if (pattern[i + 2] === '/') {
        out += '(?:.*/)?'
        i += 2
      } else {
        out += '.*'
        i += 1
      }
    } else if (c === '*') out += '[^/]*'
    else if (c === '?') out += '[^/]'
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return out
}

export function globMatcher(patterns: string[]): (path: string) => boolean {
  if (!patterns.length) return () => false
  const re = new RegExp(`^(?:${patterns.map(globSource).join('|')})$`)
  return (path) => re.test(path)
}

export function literalPrefix(patterns: string[]): string {
  const dirs = patterns.map((p) => {
    const parts = p.split('/')
    const out: string[] = []
    for (const part of parts.slice(0, -1)) {
      if (/[*?[]/.test(part)) break
      out.push(part)
    }
    return out
  })
  if (!dirs.length) return ''
  const common: string[] = []
  for (let i = 0; ; i++) {
    const v = dirs[0][i]
    if (v === undefined || dirs.some((d) => d[i] !== v)) break
    common.push(v)
  }
  return common.join('/')
}

export function pathspecMatcher(patterns: string[]): (path: string) => boolean {
  const res = patterns.map((p) =>
    /[*?[]/.test(p)
      ? new RegExp(`^${p.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`)
      : new RegExp(`^${p.replace(/\/$/, '').replace(/[.+^${}()|[\]\\*?]/g, '\\$&')}(?:/.*)?$`),
  )
  return (path) => res.some((r) => r.test(path))
}

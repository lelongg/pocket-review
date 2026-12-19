import type { Config, FlowConfig, TargetConfig } from './config'
import { globMatcher, literalPrefix, pathspecMatcher } from './config'
import { cached, fresh, gate, pages, rest, toCommit, type Commit, type RestCommit } from './source'

export interface Pin {
  timestamp: number
  date: string
}

export type Presence = { kind: 'absent' } | { kind: 'partial'; integrated: number; total: number; version: string } | { kind: 'complete' }

export interface EvictionIssue {
  url: string
  number: number
  tip?: string
  cause?: string
  files: string[]
}

export interface Overlap {
  number: number
  files: string[]
}

export interface Target {
  name: string
  stage: string
  images: string[]
  revisions: (string | null)[]
  truncated: boolean
}

export interface PullRequest {
  number: number
  author: string
  title: string
  url: string
  head: string
  revision: string
  headBranch: string
  base: string
  isDraft: boolean
  isMerged: boolean
  mergedAt: number | null
  isInFlow: boolean
  branches: Presence[]
  deployments: (Pin | null)[][]
  earlierVersions: (string | null)[][]
  stageBranches: (string | null)[]
  carriedBy: (number | null)[]
  embeddedIn: number[]
  stackedOn: number | null
  isBehindBase: boolean
  evictionIssue: EvictionIssue | null
  ownCommits: string[]
  overlaps: Overlap[]
}

export interface FlowData {
  targets: Target[]
  pullRequests: PullRequest[]
  branchTips: (string | null)[]
  loadedAt: number
  calls: number
  partial?: boolean
}

export interface Progress {
  step: string
  calls: number
  partial?: FlowData
}

const DAY = 86_400
const MAX_HISTORY_DAYS = 180
const MEMBER_LOG = 500
const CHUNK = 24
const KEEP_DEPTH = 40

interface RestPull {
  number: number
  title: string
  html_url: string
  user: { login: string } | null
  draft?: boolean
  merged_at: string | null
  merge_commit_sha: string | null
  head: { sha: string; ref: string }
  base: { ref: string }
}

interface Listed {
  number: number
  title: string
  author: string
  url: string
  revision: string
  head: string
  base: string
  headBranch: string
  isDraft: boolean
  mergedAt: number | null
}

const enc = (s: string) => s.split('/').map(encodeURIComponent).join('/')

async function listPulls(repo: string, base: string, limit: number): Promise<Listed[]> {
  const toListed = (p: RestPull): Listed => ({
    number: p.number,
    title: p.title,
    author: p.user?.login ?? 'ghost',
    url: p.html_url,
    revision: p.merged_at && p.merge_commit_sha ? p.merge_commit_sha : p.head.sha,
    head: p.head.sha,
    base: p.base.ref,
    headBranch: p.head.ref,
    isDraft: !!p.draft,
    mergedAt: p.merged_at ? Date.parse(p.merged_at) / 1000 : null,
  })
  const [open, closed] = await Promise.all([
    fresh(`fresh:open:${repo}`, () => pages<RestPull>(`/repos/${repo}/pulls?state=open`, Math.ceil(limit / 100))),
    fresh(`fresh:merged:${repo}:${base}`, async () => {
      let merged = 0
      return pages<RestPull>(`/repos/${repo}/pulls?state=closed&base=${encodeURIComponent(base)}&sort=updated&direction=desc`, 12, (batch) => {
        merged += batch.filter((p) => p.merged_at).length
        return merged >= limit
      })
    }),
  ])
  return [
    ...open.slice(0, limit).map(toListed),
    ...closed
      .filter((p) => p.merged_at && p.merge_commit_sha)
      .slice(0, limit)
      .map(toListed),
  ]
}

async function branchTip(repo: string, branch: string): Promise<string | null> {
  try {
    const ref = await fresh(`fresh:ref:${repo}:${branch}`, () => rest<{ object: { sha: string } }>(`/repos/${repo}/git/ref/heads/${enc(branch)}`))
    return ref.object.sha
  } catch {
    return null
  }
}

async function stageBranchRefs(repo: string, stages: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  await Promise.all(
    stages.map(async (stage) => {
      const refs = await fresh(`fresh:refs:${repo}:${stage}_`, () =>
        rest<{ ref: string; object: { sha: string } }[]>(`/repos/${repo}/git/matching-refs/heads/${enc(stage)}_`),
      )
      for (const r of refs) out.set(r.ref.replace(/^refs\/heads\//, ''), r.object.sha)
    }),
  )
  return out
}

interface RestIssue {
  title: string
  html_url: string
  number: number
  body: string | null
  pull_request?: unknown
}

export function evictedBranch(title: string): string | null {
  const m = /^`([^`]+)` evicted from `/.exec(title)
  return m ? m[1] : null
}

export function evictionCause(body: string): {
  cause?: string
  files: string[]
} {
  const lines = body.split(/\r?\n/)
  let cause: string | undefined
  for (const l of lines) {
    if (l.startsWith('Conflicts with: ')) {
      cause = l.slice('Conflicts with: '.length).replaceAll('`', '')
      break
    }
  }
  if (cause === undefined && lines.includes('Workflow files:')) cause = 'workflow changes'
  const files: string[] = []
  const start = lines.findIndex((l) => l === 'Conflicting files:' || l === 'Workflow files:')
  if (start >= 0) {
    for (const l of lines.slice(start + 1)) {
      const m = /^- `(.*)`$/.exec(l)
      if (!m) break
      files.push(m[1])
    }
  }
  return { cause, files }
}

export function evictedTip(body: string): string | undefined {
  const first = body.split(/\r?\n/)[0] ?? ''
  return first.split(/[()]/).find((p) => /^[0-9a-f]{40}$/i.test(p))
}

export function conflictingBranches(issue: EvictionIssue): string[] {
  if (!issue.cause || issue.cause === 'workflow changes') return []
  return issue.cause
    .split(', ')
    .map((p) => p.trim().split(/\s+/)[0])
    .filter(Boolean)
}

async function evictions(repo: string): Promise<Map<string, EvictionIssue>> {
  const issues = await fresh(`fresh:evictions:${repo}`, () => pages<RestIssue>(`/repos/${repo}/issues?state=open&labels=integration-eviction`, 5))
  const out = new Map<string, EvictionIssue>()
  for (const i of issues) {
    if (i.pull_request) continue
    const branch = evictedBranch(i.title)
    if (!branch) continue
    const body = i.body ?? ''
    out.set(branch, {
      url: i.html_url,
      number: i.number,
      tip: evictedTip(body),
      ...evictionCause(body),
    })
  }
  return out
}

interface PullCommits {
  all: string[]
  own: string[]
}

function pullCommits(repo: string, number: number, head: string): Promise<PullCommits> {
  return cached(`flow:pull-commits:${repo}#${number}@${head}`, async () => {
    const list: RestCommit[] = []
    const sep = '?'
    for (let page = 1; page <= 3; page++) {
      const batch = await rest<RestCommit[]>(`/repos/${repo}/pulls/${number}/commits${sep}per_page=100&page=${page}`)
      list.push(...batch)
      if (batch.length < 100) break
    }
    return {
      all: list.map((c) => c.sha),
      own: list
        .filter((c) => c.parents.length <= 1)
        .map((c) => c.sha)
        .reverse(),
    }
  })
}

function pullFiles(repo: string, number: number, head: string): Promise<string[]> {
  return cached(`flow:pull-files:${repo}#${number}@${head}`, async () => {
    const out: string[] = []
    for (let page = 1; page <= 30; page++) {
      const batch = await rest<{ filename: string; previous_filename?: string }[]>(`/repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`)
      for (const f of batch) out.push(f.filename)
      if (batch.length < 100) break
    }
    return out
  })
}

interface CompareResult {
  status: string
  ahead_by: number
  behind_by: number
  total_commits: number
  merge_base_commit: { sha: string; commit?: { committer?: { date: string } } }
  commits: { sha: string }[]
}

interface Reach {
  set: Set<string>
  base?: string
  baseTime?: number
}

interface StoredReach {
  commits: string[]
  base?: string
  baseTime?: number
  big?: boolean
}

const BIG = 1500

function compareReach(repo: string, base: string, tip: string, key = tip): Promise<StoredReach> {
  return cached(`flow:reach:${repo}:${key}`, async () => {
    const first = await rest<CompareResult>(`/repos/${repo}/compare/${base}...${tip}`)
    const date = first.merge_base_commit?.commit?.committer?.date
    const baseTime = date ? Date.parse(date) / 1000 : undefined
    if (first.total_commits > BIG)
      return {
        commits: [],
        base: first.merge_base_commit?.sha,
        baseTime,
        big: true,
      }
    const commits = first.commits.map((c) => c.sha)
    if (first.total_commits > commits.length) {
      commits.length = 0
      for (let page = 1; page <= 20; page++) {
        const r = await rest<CompareResult>(`/repos/${repo}/compare/${base}...${tip}?per_page=100&page=${page}`)
        commits.push(...r.commits.map((c) => c.sha))
        if (r.commits.length < 100) break
      }
    }
    return { commits, base: first.merge_base_commit?.sha, baseTime }
  })
}

function isAncestorByCompare(repo: string, ancestor: string, descendant: string): Promise<boolean> {
  return cached(`flow:ancestor:${repo}:${ancestor}:${descendant}`, async () => {
    try {
      const r = await rest<CompareResult>(`/repos/${repo}/compare/${ancestor}...${descendant}?per_page=1`)
      return r.behind_by === 0
    } catch {
      return false
    }
  })
}

class Chain {
  index = new Map<string, number>()
  commits: Commit[] = []
  oldest = Infinity
  private loading: Promise<void> | null = null
  private known = new Map<string, Commit>()
  private page = 0
  private exhausted = false

  private repo: string
  private tip: string

  constructor(repo: string, tip: string) {
    this.repo = repo
    this.tip = tip
  }

  async init() {
    const stored = await cached<Commit[]>(`flow:chain-head:${this.repo}:${this.tip}`, async () => {
      const batch = await rest<RestCommit[]>(`/repos/${this.repo}/commits?sha=${this.tip}&per_page=100`)
      return batch.map(toCommit)
    })
    this.page = 1
    for (const c of stored) this.known.set(c.sha, c)
    this.follow()
  }

  private follow() {
    let cur = this.commits.length ? this.commits[this.commits.length - 1].parents[0] : this.tip
    this.exhausted = false
    while (cur) {
      const c = this.known.get(cur)
      if (!c) return
      this.index.set(c.sha, this.commits.length)
      this.commits.push(c)
      this.oldest = Math.min(this.oldest, c.time)
      cur = c.parents[0]
    }
    this.exhausted = true
  }

  extendTo(time: number): Promise<void> {
    if (this.exhausted || this.oldest <= time || this.page >= 60) return Promise.resolve()
    if (!this.loading) {
      this.loading = (async () => {
        while (!this.exhausted && this.oldest > time && this.page < 60) {
          this.page++
          const from = this.commits.length ? this.commits[this.commits.length - 1].parents[0] : this.tip
          const batch = await cached<Commit[]>(`flow:chain-page:${this.repo}:${from}`, async () =>
            (await rest<RestCommit[]>(`/repos/${this.repo}/commits?sha=${from}&per_page=100`)).map(toCommit),
          )
          for (const c of batch) this.known.set(c.sha, c)
          this.follow()
          if (batch.length < 100) this.exhausted = true
        }
      })().finally(() => {
        this.loading = null
      })
    }
    return this.loading.then(() => this.extendTo(time))
  }

  commit(sha: string) {
    return this.known.get(sha)
  }

  has(sha: string) {
    return this.index.has(sha)
  }
}

interface Snapshot {
  pin: Pin
  time: number
  revisions: Map<string, string>
}

interface FileState {
  rev: string
  ref?: string
  url?: string
}

interface DetailFile {
  filename: string
  status: string
  patch?: string
  previous_filename?: string
}

interface Detail {
  parents: string[]
  files: DetailFile[]
}

function pinOf(c: Commit): Pin {
  return {
    timestamp: c.time,
    date: new Date(c.time * 1000).toISOString().slice(0, 10),
  }
}

export function parseFlakeLock(text: string, input: string): FileState | null {
  try {
    const lock = JSON.parse(text)
    const node = lock?.nodes?.[input]
    const rev = node?.locked?.rev
    if (typeof rev !== 'string' || rev.startsWith('-')) return null
    const ref = node?.original?.ref
    const url = node?.locked?.url ?? node?.original?.url ?? (node?.locked?.repo ? `${node.locked.owner}/${node.locked.repo}` : undefined)
    return { rev, ref: typeof ref === 'string' ? ref : undefined, url }
  } catch {
    return null
  }
}

export function revertLockPatch(patch: string, after: FileState): FileState | 'unknown' {
  const hunks = patch.split(/\n(?=@@)/)
  let state: FileState = { ...after }
  let found = false
  for (const hunk of hunks) {
    const lines = hunk.split('\n')
    const revAt = lines.findIndex((l) => l.startsWith('+') && new RegExp(`"rev":\\s*"${after.rev}"`).test(l))
    const touchesUrl = !!after.url && lines.some((l) => l.includes(after.url as string))
    if (revAt >= 0) {
      let old: string | undefined
      for (let i = revAt - 1; i >= 0 && !lines[i].startsWith('@@'); i--) {
        const m = /^-\s*"rev":\s*"([^"]+)"/.exec(lines[i])
        if (m) {
          old = m[1]
          break
        }
      }
      if (!old) {
        for (let i = revAt + 1; i < lines.length; i++) {
          const m = /^-\s*"rev":\s*"([^"]+)"/.exec(lines[i])
          if (m) {
            old = m[1]
            break
          }
        }
      }
      if (!old) return 'unknown'
      state = { ...state, rev: old }
      found = true
    }
    if (revAt >= 0 || touchesUrl) {
      const plus = lines.map((l) => /^\+\s*"ref":\s*"([^"]*)"/.exec(l)).find(Boolean)
      const minus = lines.map((l) => /^-\s*"ref":\s*"([^"]*)"/.exec(l)).find(Boolean)
      if (plus && minus && plus[1] === after.ref) state = { ...state, ref: minus[1] }
      else if (plus && !minus && plus[1] === after.ref) state = { ...state, ref: undefined }
      else if (minus && !plus && after.ref === undefined) state = { ...state, ref: minus[1] }
    }
  }
  void found
  return state
}

export function parseKustomizeImages(text: string, registry: string): Map<string, string> {
  const imageOf = (ref: string) => {
    const t = ref.trim()
    const i = t.indexOf(registry)
    return i >= 0 ? t.slice(i + registry.length) : null
  }
  const out = new Map<string, string>()
  let image: string | null = null
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('- name:')) image = imageOf(line.slice('- name:'.length))
    else if (line.startsWith('newName:')) image = imageOf(line.slice('newName:'.length)) ?? image
    else if (line.startsWith('newTag:') && image) {
      const tag = line
        .slice('newTag:'.length)
        .split('#')[0]
        .trim()
        .replace(/^["']+|["']+$/g, '')
      const revision = tag.startsWith('commit-') ? tag.slice('commit-'.length) : tag
      if (revision && !revision.startsWith('-')) out.set(image, revision)
      image = null
    }
  }
  return out
}

const KUSTOMIZE_LINE = /^\s*(- name:|newName:|newTag:)/
const KUSTOMIZATION_FILE = /(^|\/)(kustomization\.ya?ml|Kustomization)$/

function blobText(repo: string, sha: string): Promise<string> {
  return cached(`flow:blob:${repo}:${sha}`, () =>
    rest<string>(`/repos/${repo}/git/blobs/${sha}`, {
      accept: 'application/vnd.github.raw',
      text: true,
    }),
  )
}

export function revertPatch(after: string, patch: string): string | null {
  const lines = after.split('\n')
  const hunks: { start: number; count: number; oldCount: number; old: string[] }[] = []
  let current: { start: number; count: number; oldCount: number; old: string[] } | null = null
  for (const l of patch.split('\n')) {
    const h = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l)
    if (h) {
      const count = h[3] === undefined ? 1 : Number(h[3])
      const oldCount = h[1] === undefined ? 1 : Number(h[1])
      current = { start: count === 0 ? Number(h[2]) : Number(h[2]) - 1, count, oldCount, old: [] }
      hunks.push(current)
      continue
    }
    if (!current || l.startsWith('\\')) continue
    if (l.startsWith('-') || l.startsWith(' ')) current.old.push(l.slice(1))
  }
  for (const h of hunks.reverse()) {
    if (h.old.length !== h.oldCount || h.start + h.count > lines.length) return null
    lines.splice(h.start, h.count, ...h.old)
  }
  return lines.join('\n')
}

function fileAt(repo: string, path: string, ref: string): Promise<string | null> {
  return cached(`flow:file:${repo}:${ref}:${path}`, async () => {
    try {
      return await rest<string>(`/repos/${repo}/contents/${enc(path)}?ref=${ref}`, { accept: 'application/vnd.github.raw', text: true })
    } catch {
      return null
    }
  })
}

interface TreeEntry {
  path: string
  type: string
  sha: string
}

function treeAt(repo: string, commit: string): Promise<TreeEntry[]> {
  return cached(`flow:tree:${repo}:${commit}`, async () => {
    const t = await rest<{ tree: TreeEntry[] }>(`/repos/${repo}/git/trees/${commit}?recursive=1`)
    return t.tree.filter((e) => e.type === 'blob').map((e) => ({ path: e.path, type: e.type, sha: e.sha }))
  })
}

class History {
  snapshots: Snapshot[] = []
  exhausted = false
  private commits: Commit[] = []
  private page = 0
  private tip: string | null = null
  private state: Map<string, FileState> | null = null
  private texts: Map<string, string> | null = null
  private chain: Chain | null = null
  private cursor = 0
  private touching = new Set<string>()
  private pathDone = false
  private processed = 0
  private busy: Promise<void> | null = null

  private repo: string
  private branch: string
  private patterns: string[]
  private flow: FlowConfig
  private target: TargetConfig

  constructor(repo: string, branch: string, patterns: string[], flow: FlowConfig, target: TargetConfig) {
    this.repo = repo
    this.branch = branch
    this.patterns = patterns
    this.flow = flow
    this.target = target
  }

  private get matcher() {
    return pathspecMatcher(this.patterns)
  }

  more(): Promise<void> {
    if (!this.busy) this.busy = this.load().finally(() => (this.busy = null))
    return this.busy
  }

  private async load() {
    if (this.exhausted) return
    if (this.tip === null) {
      this.tip = await branchTip(this.repo, this.branch)
      if (!this.tip) {
        this.exhausted = true
        return
      }
    }
    const prefix = literalPrefix(this.patterns)
    const page = ++this.page
    const key = `${this.repo}:${this.tip}:${prefix}:${page}`
    const batch = await cached(`flow:path-log:${key}`, async () =>
      (
        await rest<RestCommit[]>(`/repos/${this.repo}/commits?sha=${this.tip}${prefix ? `&path=${encodeURIComponent(prefix)}` : ''}&per_page=100&page=${page}`)
      ).map(toCommit),
    )
    for (const c of batch) this.touching.add(c.sha)
    if (batch.length < 100) this.pathDone = true
    const boundary = this.pathDone ? 0 : Math.min(...batch.map((c) => c.time))
    const chain = (this.chain ??= new Chain(this.repo, this.tip))
    await chain.extendTo(Math.max(boundary, Date.now() / 1000 - MAX_HISTORY_DAYS * DAY))
    while (this.cursor < chain.commits.length && chain.commits[this.cursor].time >= boundary) {
      const c = chain.commits[this.cursor]
      const touches = this.touching.has(c.sha) || (c.parents.length > 1 ? this.sideTouches(chain, c, boundary) : false)
      if (touches === undefined && !this.pathDone) break
      this.cursor++
      if (touches) this.commits.push(c)
    }
    const horizon = Date.now() / 1000 - MAX_HISTORY_DAYS * DAY
    if ((this.pathDone || boundary < horizon) && (this.cursor >= chain.commits.length || chain.oldest > boundary)) this.exhausted = true
    const src = this.flow.deployments.source
    if (src.kind === 'flake-lock') await this.flakeLock(src.input)
    else await this.kustomize(src.registry)
    const oldest = this.snapshots[this.snapshots.length - 1]
    if (oldest && Date.now() / 1000 - oldest.time > MAX_HISTORY_DAYS * DAY) this.exhausted = true
  }

  private sideTouches(chain: Chain, merge: Commit, boundary: number): boolean | undefined {
    const queue = merge.parents.slice(1)
    const seen = new Set<string>()
    let undecided = false
    while (queue.length && seen.size < 2000) {
      const sha = queue.pop() as string
      if (seen.has(sha) || chain.has(sha)) continue
      seen.add(sha)
      if (this.touching.has(sha)) return true
      const c = chain.commit(sha)
      if (!c || c.time < boundary) undecided = true
      if (c) queue.push(...c.parents)
    }
    return undecided ? undefined : false
  }

  private async detail(sha: string): Promise<Detail> {
    const match = this.matcher
    const prefix = literalPrefix(this.patterns)
    const inPrefix = (f: string) => !prefix || f === prefix || f.startsWith(prefix + '/')
    const d = await cached<Detail>(`flow:detail:${this.repo}:${sha}:${prefix}`, async () => {
      const d = await rest<{
        parents: { sha: string }[]
        files?: DetailFile[]
      }>(`/repos/${this.repo}/commits/${sha}`)
      return {
        parents: d.parents.map((p) => p.sha),
        files: (d.files ?? [])
          .filter((f) => inPrefix(f.filename) || (f.previous_filename && inPrefix(f.previous_filename)))
          .map((f) => ({
            filename: f.filename,
            status: f.status,
            patch: f.patch,
            previous_filename: f.previous_filename,
          })),
      }
    })
    return {
      parents: d.parents,
      files: d.files.filter((f) => match(f.filename) || (f.previous_filename && match(f.previous_filename))),
    }
  }

  private async flakeLock(input: string) {
    const match = this.matcher
    if (!this.state) {
      const tree = await treeAt(this.repo, this.tip as string)
      const files = tree.filter((e) => match(e.path))
      const states = await Promise.all(files.map(async (f) => [f.path, parseFlakeLock(await blobText(this.repo, f.sha), input)] as const))
      this.state = new Map(states.filter((s): s is [string, FileState] => !!s[1]))
    }
    const todo = this.commits.slice(this.processed)
    const details = await Promise.all(todo.map((c) => this.detail(c.sha)))
    for (let i = 0; i < todo.length; i++) {
      const c = todo[i]
      const d = details[i]
      const state = this.state
      const revisions = new Map<string, string>()
      for (const [path, s] of state) {
        if (this.target.onlyRef !== undefined && s.ref !== this.target.onlyRef) continue
        revisions.set(configurationName(path), s.rev)
      }
      if (revisions.size) this.snapshots.push({ pin: pinOf(c), time: c.time, revisions })
      for (const f of d.files) {
        if (f.status === 'added') {
          state.delete(f.filename)
          continue
        }
        const path = f.status === 'renamed' && f.previous_filename ? f.previous_filename : f.filename
        if (f.status === 'renamed') state.delete(f.filename)
        const after = state.get(f.filename)
        let before: FileState | null | 'unknown' = 'unknown'
        if (f.status === 'modified' && f.patch && after) before = revertLockPatch(f.patch, after)
        if (before === 'unknown') {
          const parent = d.parents[0]
          const text = parent ? await fileAt(this.repo, path, parent) : null
          before = text ? parseFlakeLock(text, input) : null
        }
        if (before) state.set(path, before)
        else state.delete(path)
      }
    }
    this.processed = this.commits.length
  }

  private async kustomize(registry: string) {
    const match = (path: string) => this.matcher(path) && KUSTOMIZATION_FILE.test(path)
    if (!this.texts) {
      const tree = await treeAt(this.repo, this.tip as string)
      const files = tree.filter((e) => match(e.path))
      this.texts = new Map(await Promise.all(files.map(async (f) => [f.path, await blobText(this.repo, f.sha)] as const)))
    }
    const todo = this.commits.slice(this.processed)
    const details = await Promise.all(todo.map((c) => this.detail(c.sha)))
    for (let i = 0; i < todo.length; i++) {
      const texts = this.texts
      const lines = [...texts.keys()]
        .sort()
        .flatMap((path) => (texts.get(path) as string).split('\n').filter((l) => KUSTOMIZE_LINE.test(l)))
      const revisions = parseKustomizeImages(lines.join('\n'), registry)
      if (revisions.size) this.snapshots.push({ pin: pinOf(todo[i]), time: todo[i].time, revisions })
      const d = details[i]
      for (const f of d.files) {
        const path = f.status === 'renamed' && f.previous_filename ? f.previous_filename : f.filename
        const after = texts.get(f.filename)
        if (f.status === 'renamed') texts.delete(f.filename)
        if (f.status === 'added') {
          texts.delete(f.filename)
          continue
        }
        if (!match(path)) continue
        let before: string | null = null
        if (f.status === 'modified' && f.patch && after !== undefined) before = revertPatch(after, f.patch)
        if (before === null) {
          const parent = d.parents[0]
          before = parent ? await fileAt(this.repo, path, parent) : null
        }
        if (before !== null) texts.set(path, before)
        else texts.delete(path)
      }
    }
    this.processed = this.commits.length
  }

}

function configurationName(path: string) {
  const parts = path.split('/')
  return parts.length >= 2 ? parts[parts.length - 2] : path
}

type Kind = 'own' | 'merge'

class Ancestry {
  private members = new Map<string, Promise<string[]>>()
  private reaches = new Map<string, Promise<Reach>>()
  private resolvedMembers = new Map<string, string[]>()
  private resolvedReach = new Map<string, Reach>()
  private tags = new Map<string, Promise<string | null>>()
  resolvedTags = new Map<string, string | null>()

  private repo: string
  private master: string
  private chain: Chain
  private targets: string[]
  private pullReach: Map<string, Set<string>>

  constructor(repo: string, master: string, chain: Chain, targets: string[], pullReach: Map<string, Set<string>>) {
    this.repo = repo
    this.master = master
    this.chain = chain
    this.targets = targets
    this.pullReach = pullReach
  }

  resolveTag(revision: string): Promise<string | null> {
    if (/^[0-9a-f]{40}$/i.test(revision)) {
      this.resolvedTags.set(revision, revision)
      return Promise.resolve(revision)
    }
    let p = this.tags.get(revision)
    if (!p) {
      p = cached<string | null>(`flow:tag:${this.repo}:${revision}`, async () => {
        try {
          const ref = await rest<{ object: { sha: string; type: string } }>(`/repos/${this.repo}/git/ref/tags/${enc(revision)}`)
          if (ref.object.type === 'commit') return ref.object.sha
          const tag = await rest<{ object: { sha: string } }>(`/repos/${this.repo}/git/tags/${ref.object.sha}`)
          return tag.object.sha
        } catch {
          return null
        }
      }).then((sha) => {
        this.resolvedTags.set(revision, sha)
        return sha
      })
      this.tags.set(revision, p)
    }
    return p
  }

  private loadMembers(tip: string): Promise<string[]> {
    let p = this.members.get(tip)
    if (!p) {
      p = (async () => {
        if (!this.targets.length || this.chain.has(tip)) return [tip]
        return cached<string[]>(`flow:members:${this.repo}:${tip}:${this.targets.join(',')}`, async () => {
          const known = new Map<string, Commit>()
          let page = 0
          let done = false
          const get = async (sha: string) => {
            while (!known.has(sha) && !done && page < 8) {
              page++
              const batch = await rest<RestCommit[]>(`/repos/${this.repo}/commits?sha=${tip}&per_page=100&page=${page}`)
              for (const c of batch) known.set(c.sha, toCommit(c))
              if (batch.length < 100) done = true
            }
            return known.get(sha)
          }
          const out: string[] = []
          let cur: string | undefined = tip
          for (let n = 0; n < MEMBER_LOG && cur; n++) {
            const c = await get(cur)
            if (!c) {
              out.push(cur)
              return out
            }
            const isKeep = this.targets.some((t) => c.subject === `Keep the previous ${t} reachable`)
            const merged = this.targets.some((t) => c.subject.startsWith("Merge branch '") && c.subject.endsWith(`' into ${t}`))
            if (isKeep && c.parents.length === 2) {
              cur = c.parents[0]
              continue
            }
            if (!isKeep && merged && c.parents.length === 2) {
              out.push(c.parents[1])
              cur = c.parents[0]
              continue
            }
            out.push(c.sha)
            return out
          }
          out.push(tip)
          return out
        })
      })()
      p.then((m) => this.resolvedMembers.set(tip, m)).catch(() => undefined)
      this.members.set(tip, p)
    }
    return p
  }

  private loadReach(member: string): Promise<Reach> {
    let p = this.reaches.get(member)
    if (!p) {
      p = this.computeReach(member).catch((): Reach => ({ set: new Set() }))
      p.then((r) => this.resolvedReach.set(member, r))
      this.reaches.set(member, p)
    }
    return p
  }

  private async computeReach(member: string): Promise<Reach> {
    const at = this.chain.index.get(member)
    if (at !== undefined)
      return {
        set: new Set(),
        base: member,
        baseTime: this.chain.commits[at].time,
      }
    const pr = this.pullReach.get(member)
    if (pr) return { set: pr }
    const r = await compareReach(this.repo, this.master, member)
    if (!r.big)
      return {
        set: new Set(r.commits),
        base: r.base,
        baseTime: r.baseTime,
      }
    const fork = await this.forkPoint(member)
    if (!fork) return { set: new Set(), base: r.base, baseTime: r.baseTime }
    const own = await compareReach(this.repo, fork.sha, member, `${fork.sha}...${member}`)
    const set = new Set(own.commits)
    if (!fork.rebuild) return { set, base: fork.sha, baseTime: fork.time }
    const rebuilds: string[] = []
    for (let rebuild: string | null = fork.sha; rebuild && rebuilds.length < KEEP_DEPTH; rebuild = await this.keptPrevious(rebuild)) rebuilds.push(rebuild)
    const all = await Promise.all(rebuilds.map(async (r) => Promise.all((await this.loadMembers(r)).map((m) => this.loadReach(m)))))
    for (const reaches of all) for (const x of reaches) for (const c of x.set) set.add(c)
    const last = all[0]?.[all[0].length - 1]
    return { set, base: last?.base, baseTime: last?.baseTime }
  }

  private keptPrevious(tip: string): Promise<string | null> {
    return cached(`flow:kept:${this.repo}:${tip}`, async () => {
      const [c] = await rest<RestCommit[]>(`/repos/${this.repo}/commits?sha=${tip}&per_page=1`)
      if (!c || c.parents.length !== 2) return null
      const subject = c.commit.message.split('\n')[0]
      return this.targets.some((t) => subject === `Keep the previous ${t} reachable`) ? c.parents[1].sha : null
    })
  }

  private forkPoint(tip: string): Promise<{ sha: string; time: number; rebuild: boolean } | null> {
    return cached(`flow:fork:${this.repo}:${tip}:${this.targets.join(',')}`, async () => {
      const known = new Map<string, Commit>()
      let page = 0
      let done = false
      let cur: string | undefined = tip
      for (let n = 0; n < 600 && cur; n++) {
        while (!known.has(cur) && !done && page < 8) {
          page++
          const batch = await rest<RestCommit[]>(`/repos/${this.repo}/commits?sha=${tip}&per_page=100&page=${page}`)
          for (const c of batch) known.set(c.sha, toCommit(c))
          if (batch.length < 100) done = true
        }
        const c = known.get(cur)
        if (!c) return null
        if (this.chain.has(c.sha)) return { sha: c.sha, time: c.time, rebuild: false }
        const rebuild = this.targets.some(
          (t) => c.subject === `Keep the previous ${t} reachable` || (c.subject.startsWith("Merge branch '") && c.subject.endsWith(`' into ${t}`)),
        )
        if (rebuild) return { sha: c.sha, time: c.time, rebuild: true }
        cur = c.parents[0]
      }
      return null
    })
  }

  async ensure(tips: Iterable<string>) {
    const unique = [...new Set(tips)]
    const members = await Promise.all(unique.map((t) => this.loadMembers(t)))
    const all = [...new Set(members.flat())]
    await Promise.all(all.map((m) => this.loadReach(m)))
  }

  private versions = new Map<string, { list: string[]; pos: number }>()

  registerVersions(list: string[]) {
    list.forEach((sha, pos) => {
      if (!this.versions.has(sha)) this.versions.set(sha, { list, pos })
    })
  }

  membersOf(tip: string): string[] {
    return this.resolvedMembers.get(tip) ?? []
  }

  isMember(sha: string) {
    return this.resolvedReach.has(sha)
  }

  contains(member: string, commit: string, kind: Kind, mergeTime?: number): boolean {
    if (member === commit) return true
    const r = this.resolvedReach.get(member)
    if (!r) return false
    if (kind === 'own') {
      if (r.set.has(commit)) return true
      const a = this.versions.get(member)
      const b = this.versions.get(commit)
      return !!a && !!b && a.list === b.list && b.pos <= a.pos
    }
    if (!r.base) return false
    const bi = this.chain.index.get(r.base)
    const ci = this.chain.index.get(commit)
    if (bi !== undefined && ci !== undefined) return ci >= bi
    if (r.baseTime !== undefined && mergeTime !== undefined) return mergeTime <= r.baseTime
    return false
  }

  mergeMembers(tip: string): string[] {
    const members = this.membersOf(tip)
    return members.length > 1 ? members.filter((m) => this.chain.has(m)) : members
  }

  has(tip: string, commit: string, kind: Kind, mergeTime?: number): boolean {
    const members = kind === 'merge' ? this.mergeMembers(tip) : this.membersOf(tip)
    return members.some((m) => this.contains(m, commit, kind, mergeTime))
  }
}

interface Work {
  listed: Listed
  own: string[]
  isMerged: boolean
}

export function embeddings(
  prs: {
    number: number
    isMerged: boolean
    stageBranches: (string | null)[]
    ownCommits: string[]
    stackedOn: number | null
  }[],
  contains: (tip: string, commit: string) => boolean,
): { carriedBy: (number | null)[]; embeddedIn: number[] }[] {
  const carriers = prs.map((carried) =>
    carried.stageBranches.map((_, index) => {
      if (carried.isMerged) return [] as number[]
      return prs
        .filter((c) => c.number !== carried.number && !c.isMerged)
        .filter((c) => {
          const revision = c.stageBranches[index]
          return !!revision && carried.ownCommits.some((commit) => contains(revision, commit))
        })
        .map((c) => c.number)
    }),
  )
  const allCarriers = prs.map((carried, i) => {
    const all = carriers[i].flat()
    for (const s of prs) if (!carried.isMerged && s.stackedOn === carried.number) all.push(s.number)
    return [...new Set(all)].sort((a, b) => a - b)
  })
  const carriersOf = (n: number) => {
    const i = prs.findIndex((p) => p.number === n)
    return i >= 0 ? allCarriers[i] : []
  }
  return prs.map((carried, i) => {
    const all = allCarriers[i]
    const embeddedIn = all.filter((carrier) => !all.some((other) => other !== carrier && carriersOf(other).includes(carrier)))
    const hasOwn = carried.stageBranches.some((s) => s !== null)
    const carriedBy = carriers[i].map((cs) => (hasOwn ? null : (embeddedIn.find((n) => cs.includes(n)) ?? cs[0] ?? null)))
    return { carriedBy, embeddedIn }
  })
}

export function overlapsOf(
  prs: {
    number: number
    isMerged: boolean
    isInFlow: boolean
    stackedOn: number | null
    embeddedIn: number[]
    ownCommits: string[]
  }[],
  files: Map<number, string[]>,
): Overlap[][] {
  const byNumber = new Map(prs.map((p) => [p.number, p]))
  const ancestors = new Map<number, Set<number>>()
  for (const p of prs) {
    const seen = new Set<number>()
    const pending = [p]
    while (pending.length) {
      const cur = pending.pop()!
      for (const n of [...(cur.stackedOn !== null ? [cur.stackedOn] : []), ...cur.embeddedIn]) {
        if (!seen.has(n)) {
          seen.add(n)
          const a = byNumber.get(n)
          if (a) pending.push(a)
        }
      }
    }
    ancestors.set(p.number, seen)
  }
  const related = (a: (typeof prs)[number], b: (typeof prs)[number]) =>
    ancestors.get(a.number)!.has(b.number) || ancestors.get(b.number)!.has(a.number) || a.ownCommits.some((c) => b.ownCommits.includes(c))
  const sets = prs.map((p) => new Set(p.isMerged ? [] : (files.get(p.number) ?? [])))
  return prs.map((p, i) => {
    const out: Overlap[] = []
    prs.forEach((o, j) => {
      if (o.number === p.number || !(p.isInFlow || o.isInFlow) || related(p, o)) return
      const shared = [...sets[i]].filter((f) => sets[j].has(f)).sort()
      if (shared.length) out.push({ number: o.number, files: shared })
    })
    return out.sort((a, b) => b.files.length - a.files.length)
  })
}

export const debugHooks: {
  histories?: History[]
  ancestry?: Ancestry
  work?: Work[]
} = {}

export async function loadFlow(flow: FlowConfig, config: Config, onProgress: (p: Progress) => void): Promise<FlowData> {
  const startCalls = gate.calls
  let partial: FlowData | undefined
  let lastStep = ''
  const report = (step: string) => {
    lastStep = step
    onProgress({ step, calls: gate.calls - startCalls, partial })
  }
  let emitted = 0
  const emit = (data: FlowData, force = false) => {
    if (!force && Date.now() - emitted < 1500) return
    emitted = Date.now()
    partial = data
    report(lastStep)
  }
  const now = Date.now() / 1000
  const repo = flow.repository
  report('Pull requests and branches')
  const [listed, master, branchTips, stageRefs, evicted] = await Promise.all([
    listPulls(repo, flow.baseBranch, flow.pullRequestLimit),
    branchTip(repo, flow.baseBranch),
    Promise.all(flow.branches.map((b) => branchTip(repo, b.name))),
    flow.promotionStages.length ? stageBranchRefs(repo, flow.promotionStages) : Promise.resolve(new Map<string, string>()),
    flow.promotionStages.length ? evictions(repo) : Promise.resolve(new Map<string, EvictionIssue>()),
  ])
  if (!master) throw new Error(`${repo} has no ${flow.baseBranch} branch`)
  const chain = new Chain(repo, master)
  await chain.init()
  const oldestMerge = Math.min(...listed.filter((l) => l.mergedAt !== null).map((l) => l.mergedAt as number), now)
  report('History of ' + flow.baseBranch)
  await chain.extendTo(Math.max(oldestMerge - DAY, now - 120 * DAY))

  const integrationTargets = flow.branches.filter((b) => b.name !== flow.baseBranch).flatMap((b) => [b.name, ...b.formerly])
  const open = listed.filter((l) => l.mergedAt === null)
  report('Commits of the open pull requests')
  const openCommits = await Promise.all(open.map((l) => pullCommits(repo, l.number, l.head)))
  const pullReach = new Map<string, Set<string>>()
  open.forEach((l, i) => {
    if (l.base === flow.baseBranch) pullReach.set(l.head, new Set(openCommits[i].all))
  })
  const ancestry = new Ancestry(repo, master, chain, integrationTargets, pullReach)

  const histories = flow.deployments.targets.map((t) => new History(flow.deployments.repository, t.branch, t.paths, flow, t))
  report('Deployments')
  await Promise.all(histories.map((h) => h.more()))
  debugHooks.histories = histories
  debugHooks.ancestry = ancestry
  const isKustomize = flow.deployments.source.kind === 'kustomize-images'
  const tipOf = async (revision: string | undefined) => {
    if (!revision) return null
    if (!isKustomize) return revision
    return ancestry.resolveTag(revision)
  }
  const images = await Promise.all(
    histories.map(async (h) => {
      const newest = h.snapshots[0]
      if (!newest) return [] as string[]
      const names = [...newest.revisions.keys()].sort()
      const tips = await Promise.all(names.map((n) => tipOf(newest.revisions.get(n))))
      return names.filter((_, i) => tips[i] !== null)
    }),
  )

  const work: Work[] = [
    ...open.map((l, i) => ({
      listed: l,
      own: openCommits[i].own.length ? openCommits[i].own : [l.revision],
      isMerged: false,
    })),
    ...listed.filter((l) => l.mergedAt !== null).map((l) => ({ listed: l, own: [] as string[], isMerged: true })),
  ]

  const containsWork = (w: Work, tip: string) =>
    (w.isMerged && ancestry.has(tip, w.listed.revision, 'merge', w.listed.mergedAt ?? undefined)) ||
    (w.own.length > 0 && w.own.every((c) => ancestry.has(tip, c, 'own')))

  const ensureTips = async (tips: (string | null)[], merged: Work[]) => {
    void merged
    await ancestry.ensure(tips.filter((t): t is string => !!t))
  }

  report('Branches')
  const mergedWork = work.filter((w) => w.isMerged)
  await ensureTips(branchTips, mergedWork)

  const deployments = new Map<Work, (Pin | null)[][]>()
  for (const w of work)
    deployments.set(
      w,
      images.map((names) => names.map(() => null)),
    )
  const stageBranchesOf = (n: number) => flow.promotionStages.map((s) => stageRefs.get(`${s}_${n}`) ?? null)
  const openHeads = new Map(open.map((l) => [l.headBranch, l.number]))

  const presence = (w: Work, tip: string | null): Presence => {
    if (!tip) return { kind: 'absent' }
    if (containsWork(w, tip)) return { kind: 'complete' }
    const inside = w.own.filter((c) => ancestry.has(tip, c, 'own'))
    if (!inside.length) return { kind: 'absent' }
    return {
      kind: 'partial',
      integrated: inside.length,
      total: w.own.length,
      version: inside[0],
    }
  }

  const build = (list: Work[], tipsNow: (string | null)[][] | null): PullRequest[] =>
    list.map((w) => {
      const l = w.listed
      const pins = deployments.get(w)!
      const stageBranches = w.isMerged ? flow.promotionStages.map(() => null) : stageBranchesOf(l.number)
      const evictionIssue = flow.promotionStages.map((s, i) => (stageBranches[i] ? (evicted.get(`${s}_${l.number}`) ?? null) : null)).find((x) => x) ?? null
      const earlierVersions = images.map((names, ti) =>
        names.map((_, i) => {
          if (pins[ti][i]) return null
          const tip = tipsNow?.[ti][i]
          if (!tip) return null
          return w.own.find((c) => ancestry.has(tip, c, 'own')) ?? null
        }),
      )
      return {
        number: l.number,
        author: l.author,
        title: l.title,
        url: l.url,
        head: l.head,
        revision: l.revision,
        headBranch: l.headBranch,
        base: l.base,
        isDraft: l.isDraft,
        isMerged: w.isMerged,
        mergedAt: l.mergedAt,
        isInFlow: w.isMerged || pins.some((t) => t.some((p) => p !== null)) || stageBranches.some((s) => s !== null),
        branches: branchTips.map((t) => presence(w, t)),
        deployments: pins,
        earlierVersions,
        stageBranches,
        carriedBy: flow.promotionStages.map(() => null),
        embeddedIn: [],
        stackedOn: w.isMerged ? null : (openHeads.get(l.base) ?? null),
        isBehindBase: false,
        evictionIssue,
        ownCommits: w.own,
        overlaps: [],
      }
    })

  const snapshotData = (list: Work[]): FlowData => ({
    targets: flow.deployments.targets.map((t, ti) => ({
      name: t.name,
      stage: t.stage,
      images: images[ti],
      revisions: images[ti].map(() => null),
      truncated: false,
    })),
    pullRequests: build(list, null),
    branchTips,
    loadedAt: Date.now(),
    calls: gate.calls - startCalls,
    partial: true,
  })
  const truncated = histories.map(() => false)
  let shown = work.filter((w) => !w.isMerged)
  emit(snapshotData(shown), true)

  const walk = async (ti: number, candidates: Work[], until?: number) => {
    const h = histories[ti]
    const names = images[ti]
    const alive = names.map(() => new Set(candidates))
    for (let d = 0; ; d++) {
      while (d >= h.snapshots.length && !h.exhausted) await h.more()
      if (d >= h.snapshots.length) {
        if (alive.some((a) => a.size) && h.exhausted && h.snapshots.length && now - h.snapshots[h.snapshots.length - 1].time > MAX_HISTORY_DAYS * DAY - DAY)
          truncated[ti] = true
        break
      }
      const snap = h.snapshots[d]
      if (d % CHUNK === 0) {
        while (h.snapshots.length < d + CHUNK && !h.exhausted) await h.more()
        const ahead = h.snapshots.slice(d, d + CHUNK)
        const revs = new Set<string>()
        for (const a of ahead) names.forEach((n, i) => alive[i].size && a.revisions.has(n) && revs.add(a.revisions.get(n) as string))
        const resolved = await Promise.all([...revs].map((r) => tipOf(r)))
        await ensureTips(resolved, [])
      }
      const tips = await Promise.all(names.map((n, i) => (alive[i].size ? tipOf(snap.revisions.get(n)) : Promise.resolve(null))))
      names.forEach((_, i) => {
        for (const w of [...alive[i]]) {
          const tip = tips[i]
          if (tip && containsWork(w, tip)) deployments.get(w)![ti][i] = snap.pin
          else alive[i].delete(w)
        }
      })
      if (alive.every((a) => !a.size)) break
      if (until !== undefined && snap.time < until) break
      report(`Deployments: ${flow.deployments.targets[ti].name}, ${snap.pin.date}`)
      emit(snapshotData(shown))
    }
  }

  const prodIndex = histories.length - 1
  const kept = new Set<Work>(work.filter((w) => !w.isMerged))
  if (prodIndex >= 0 && mergedWork.length) {
    report('Merged pull requests in prod')
    await walk(prodIndex, mergedWork, now - (flow.keepInProdDays + 1) * DAY)
    for (const w of mergedWork) {
      const pins = deployments.get(w)![prodIndex].filter((p): p is Pin => !!p)
      const entered = pins.length ? Math.min(...pins.map((p) => p.timestamp)) : null
      if (entered !== null && now - entered > flow.keepInProdDays * DAY) continue
      kept.add(w)
    }
  } else for (const w of mergedWork) kept.add(w)

  const keptMerged = mergedWork.filter((w) => kept.has(w))
  report('Commits of the merged pull requests')
  const mergedCommits = await Promise.all(keptMerged.map((w) => pullCommits(repo, w.listed.number, w.listed.head)))
  keptMerged.forEach((w, i) => {
    w.own = mergedCommits[i].own.length ? mergedCommits[i].own : [w.listed.revision]
    ancestry.registerVersions(mergedCommits[i].all)
  })
  openCommits.forEach((c) => ancestry.registerVersions(c.all))
  const active = work.filter((w) => kept.has(w))
  shown = active
  emit(snapshotData(shown), true)
  for (const w of active)
    deployments.set(
      w,
      images.map((names) => names.map(() => null)),
    )
  await Promise.all(histories.map((_, ti) => walk(ti, active)))
  for (const w of keptMerged) {
    const pins = deployments.get(w)![prodIndex]?.filter((p): p is Pin => !!p) ?? []
    if (pins.length && now - Math.min(...pins.map((p) => p.timestamp)) > flow.keepInProdDays * DAY) kept.delete(w)
  }

  const currentTips = await Promise.all(histories.map((h, ti) => Promise.all(images[ti].map((n) => tipOf(h.snapshots[0]?.revisions.get(n))))))
  await ensureTips(currentTips.flat(), [])
  const prs = build(active.filter((w) => kept.has(w)), currentTips)

  report('Stacks and overlaps')
  const heads = new Map(prs.map((p) => [p.number, p.head]))
  await Promise.all(
    prs.map(async (p) => {
      const baseHead = p.stackedOn !== null ? heads.get(p.stackedOn) : undefined
      if (baseHead) p.isBehindBase = !(await isAncestorByCompare(repo, baseHead, p.head))
    }),
  )
  const emb = embeddings(prs, (tip, commit) => ancestry.isMember(tip) && ancestry.contains(tip, commit, 'own'))
  prs.forEach((p, i) => {
    p.carriedBy = emb[i].carriedBy
    p.embeddedIn = emb[i].embeddedIn
    p.isInFlow ||= p.carriedBy.some((c) => c !== null)
  })
  const ignore = globMatcher(flow.overlapIgnore)
  const files = new Map<number, string[]>()
  await Promise.all(
    prs
      .filter((p) => !p.isMerged)
      .map(async (p) => {
        files.set(
          p.number,
          (await pullFiles(repo, p.number, p.head)).filter((f) => !ignore(f)),
        )
      }),
  )
  const overlaps = overlapsOf(prs, files)
  prs.forEach((p, i) => (p.overlaps = overlaps[i]))
  void config
  return {
    targets: flow.deployments.targets.map((t, ti) => ({
      name: t.name,
      stage: t.stage,
      images: images[ti],
      revisions: currentTips[ti],
      truncated: truncated[ti],
    })),
    pullRequests: prs,
    branchTips,
    loadedAt: Date.now(),
    calls: gate.calls - startCalls,
  }
}

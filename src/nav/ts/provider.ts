import { isIndexable, langForPath, sharedPrefixDepth } from '../engine/paths.ts'
import type { NavProvider, ProviderHost } from '../engine/provider.ts'
import type { ChangedFile, InitParams, WarmMode, LangId, Loc, PeekResult, RefTarget, References, Resolution, Side, TapRequest } from '../protocol.ts'
import type { TsDefinition, TsReferences, TsRequest, TsResponse, TsScope } from './messages.ts'
import type { NpmEndpoints } from './npm.ts'

const LANGS = new Set<LangId>(['typescript', 'tsx', 'javascript'])
const FIRST_BUDGET = 15000
const BUDGET = 6000
const SCAN_LIMIT = 400
const SCAN_BUDGET = 15000
const MAX_CRASHES = 3
const WARM_DELAY = 2000

type Body = TsRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never

export interface TypescriptProviderOptions {
  endpoints?: NpmEndpoints
  createWorker?: () => Worker
}

export function typescriptProvider(host: ProviderHost, opts: TypescriptProviderOptions = {}): NavProvider {
  let worker: Worker | null = null
  let seq = 0
  let crashes = 0
  let warmed = false
  let changed = new Set<string>()
  let warmTimer: ReturnType<typeof setTimeout> | undefined
  let warmedFor = ''
  const trees = new Set<Side>()
  const pending = new Map<number, (v: unknown) => void>()

  const fail = () => {
    worker?.terminate()
    worker = null
    warmed = false
    trees.clear()
    for (const p of pending.values()) p(null)
    pending.clear()
  }

  const start = (): Worker => {
    if (worker) return worker
    const w = opts.createWorker?.() ?? new Worker(new URL('./ts.worker.ts', import.meta.url), { type: 'module', name: 'typescript' })
    w.onmessage = (e: MessageEvent<TsResponse>) => {
      const msg = e.data
      if ('type' in msg) {
        const side = host.side(msg.side)
        Promise.all(msg.paths.map((p) => side.source(p).catch(() => null))).then((texts) => w.postMessage({ type: 'files', reqId: msg.reqId, texts } satisfies TsRequest))
        return
      }
      const resolve = pending.get(msg.id)
      pending.delete(msg.id)
      resolve?.(msg.ok ? msg.result : null)
    }
    w.onerror = (e) => {
      e.preventDefault?.()
      crashes++
      fail()
    }
    worker = w
    if (opts.endpoints) send({ type: 'reset', endpoints: opts.endpoints }, 0)
    return w
  }

  function send<T>(body: Body, timeout: number): Promise<T | null> {
    const w = start()
    const id = ++seq
    return new Promise<T | null>((resolve) => {
      pending.set(id, resolve as (v: unknown) => void)
      w.postMessage({ ...body, id } as TsRequest)
      if (timeout > 0)
        setTimeout(() => {
          if (pending.delete(id)) resolve(null)
        }, timeout)
    })
  }

  const prepare = async (side: Side, path: string) => {
    const text = await host.side(side).source(path)
    if (text === null) return false
    if (!trees.has(side)) {
      trees.add(side)
      send({ type: 'tree', side, paths: host.side(side).paths() }, 0)
    }
    return true
  }

  const candidates = async (side: Side, path: string, names: string[]): Promise<{ files: string[]; partial: boolean }> => {
    const h = host.side(side)
    const all = h.paths().filter((p) => p !== path && LANGS.has(langForPath(p)!) && isIndexable(p, 0))
    all.sort((a, b) => Number(changed.has(b)) - Number(changed.has(a)) || sharedPrefixDepth(path, b) - sharedPrefixDepth(path, a) || a.localeCompare(b))
    const scan = all.slice(0, SCAN_LIMIT)
    const files: string[] = []
    const deadline = Date.now() + SCAN_BUDGET
    let next = 0
    let late = false
    const work = async () => {
      while (next < scan.length) {
        if (Date.now() > deadline) {
          late = true
          return
        }
        const p = scan[next++]
        const a = await h.analysis(p).catch(() => null)
        if (a && names.some((n) => a.idents[n]?.length)) files.push(p)
      }
    }
    await Promise.all(Array.from({ length: 8 }, work))
    return { files, partial: late || all.length > scan.length }
  }

  return {
    id: 'typescript',

    handles: (lang) => LANGS.has(lang) && crashes < MAX_CRASHES,

    init(params: InitParams) {
      changed = new Set(params.changed.map((f) => f.filename))
      trees.clear()
      if (worker) send({ type: 'reset', endpoints: opts.endpoints }, 0)
      clearTimeout(warmTimer)
      warmTimer = undefined
      warmedFor = ''
    },

    warm(_mode: WarmMode, list: ChangedFile[]) {
      changed = new Set(list.map((f) => f.filename))
      const first = list.find((f) => f.status !== 'removed' && LANGS.has(langForPath(f.filename)!) && isIndexable(f.filename, 0))
      const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
      if (!first || saveData || crashes >= MAX_CRASHES || warmedFor === first.filename) return
      warmedFor = first.filename
      clearTimeout(warmTimer)
      warmTimer = setTimeout(() => {
        prepare('RIGHT', first.filename)
          .then((ok) => ok && send({ type: 'warm', side: 'RIGHT', path: first.filename, line: 1, column: 0, word: '' }, 0))
          .catch(() => undefined)
      }, WARM_DELAY)
    },

    async definition(tap: TapRequest, lang: LangId): Promise<Resolution | null> {
      if (!(await prepare(tap.side, tap.path).catch(() => false))) return null
      const budget = warmed ? BUDGET : FIRST_BUDGET
      const r = await send<TsDefinition>({ type: 'definition', side: tap.side, path: tap.path, line: tap.line, column: tap.column, word: tap.word }, budget)
      if (!r?.definitions.length) return null
      warmed = true
      const definitions: Loc[] = r.definitions.map((d) => ({ ...d, side: tap.side }))
      const local = definitions.every((d) => d.path === tap.path)
      return {
        name: r.name,
        kind: r.kind,
        lang,
        precise: true,
        via: local ? 'local' : 'import',
        definitions,
        candidates: [],
        partial: false,
        target: { name: r.name, side: tap.side, lang, at: { path: tap.path, line: tap.line, column: tap.column } },
        hover: r.hover,
      }
    },

    async references(target: RefTarget): Promise<References | null> {
      const at = target.at
      if (!at || !LANGS.has(target.lang)) return null
      const pos = { side: target.side, path: at.path, line: at.line, column: at.column, word: target.name }
      const scope = await send<TsScope>({ type: 'scope', ...pos }, BUDGET)
      if (!scope) return null
      const scan = scope.local ? { files: [], partial: false } : await candidates(target.side, at.path, scope.names)
      const r = await send<TsReferences>({ type: 'references', ...pos, extra: scan.files }, 45000)
      if (!r) return null
      return { groups: r.groups, total: r.total, truncated: r.truncated, partial: scan.partial }
    },

    async peek(side: Side, path: string, line: number, before: number, after: number): Promise<PeekResult | null> {
      if (!worker || !path.startsWith('node_modules/')) return null
      return send<PeekResult>({ type: 'peek', side, path, line, before, after }, 5000)
    },
  }
}

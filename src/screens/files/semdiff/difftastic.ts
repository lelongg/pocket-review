import { ConsoleStdout, File, OpenFile, PreopenDirectory, WASI } from '@bjorn3/browser_wasi_shim'
import wasmUrl from './difft.wasm.gz?url'
import type { InputLine, LineState, Range, SemDiff } from './engine'

export interface DifftasticInput {
  name: string
  oldText: string
  newText: string
}

interface Change {
  start: number
  end: number
}

interface Side {
  line_number: number
  changes: Change[]
}

interface Output {
  aligned_lines?: [number | null, number | null][]
  chunks?: { lhs?: Side; rhs?: Side }[][]
  language?: string
  status?: string
}

const GRAPH_LIMIT = '3000000'

let module: Promise<WebAssembly.Module> | null = null

function load(): Promise<WebAssembly.Module> {
  module ??= (async () => {
    const res = await fetch(new URL(wasmUrl, self.location.href))
    if (!res.ok || !res.body) throw new Error(`difftastic: HTTP ${res.status}`)
    const decoded = /gzip/i.test(res.headers.get('Content-Encoding') ?? '')
    const wasm = new Response(decoded ? res.body : res.body.pipeThrough(new DecompressionStream('gzip')), {
      headers: { 'Content-Type': 'application/wasm' },
    })
    return WebAssembly.compileStreaming(wasm)
  })()
  module.catch(() => {
    module = null
  })
  return module
}

async function run(input: DifftasticInput): Promise<Output | null> {
  const mod = await load()
  const enc = new TextEncoder()
  const base = input.name.slice(input.name.lastIndexOf('/') + 1) || 'file'
  const out: string[] = []
  const fds = [
    new OpenFile(new File([])),
    ConsoleStdout.lineBuffered((l) => out.push(l)),
    ConsoleStdout.lineBuffered(() => undefined),
    new PreopenDirectory('/old', new Map([[base, new File(enc.encode(input.oldText))]])),
    new PreopenDirectory('/new', new Map([[base, new File(enc.encode(input.newText))]])),
  ]
  const wasi = new WASI(
    ['difft', '--display', 'json', '--graph-limit', GRAPH_LIMIT, `/old/${base}`, `/new/${base}`],
    ['DFT_UNSTABLE=yes'],
    fds,
  )
  const inst = await WebAssembly.instantiate(mod, { wasi_snapshot_preview1: wasi.wasiImport })
  const code = wasi.start(inst as unknown as { exports: { memory: WebAssembly.Memory; _start: () => unknown } })
  if (code !== 0) return null
  return JSON.parse(out.join('\n')) as Output
}

function byteToUtf16(line: string): (b: number) => number {
  if (!/[\u0080-\uffff]/.test(line)) return (b) => b
  const map: number[] = []
  let u = 0
  for (const ch of line) {
    const bytes = new TextEncoder().encode(ch).length
    for (let i = 0; i < bytes; i++) map.push(u)
    u += ch.length
  }
  map.push(u)
  return (b) => map[Math.min(b, map.length - 1)]
}

function toRanges(text: string, changes: Change[]): Range[] {
  const conv = byteToUtf16(text)
  const sorted = [...changes].sort((a, b) => a.start - b.start)
  const out: Range[] = []
  for (const c of sorted) {
    let s = conv(c.start)
    let e = conv(c.end)
    while (s < e && /\s/.test(text[s])) s++
    while (e > s && /\s/.test(text[e - 1])) e--
    if (s >= e) continue
    const last = out[out.length - 1]
    if (last && text.slice(last[1], s).trim() === '') last[1] = Math.max(last[1], e)
    else out.push([s, e])
  }
  return out
}

function coversLine(text: string, ranges: Range[]): boolean {
  let covered = 0
  for (const [a, b] of ranges) covered += text.slice(a, b).replace(/\s/g, '').length
  return covered >= text.replace(/\s/g, '').length
}

export async function difftastic(lines: InputLine[], input: DifftasticInput, base: SemDiff): Promise<SemDiff | null> {
  const res = await run(input)
  if (!res?.chunks || !res.language || res.language.startsWith('Text')) return null
  const lhs = new Map<number, Change[]>()
  const rhs = new Map<number, Change[]>()
  for (const chunk of res.chunks) {
    for (const e of chunk) {
      if (e.lhs) lhs.set(e.lhs.line_number + 1, e.lhs.changes)
      if (e.rhs) rhs.set(e.rhs.line_number + 1, e.rhs.changes)
    }
  }
  const delAt = new Map<number, number>()
  const addAt = new Map<number, number>()
  lines.forEach((l, i) => {
    if (l.kind === 'del' && l.oldNo != null) delAt.set(l.oldNo, i)
    if (l.kind === 'add' && l.newNo != null) addAt.set(l.newNo, i)
  })
  const pair = new Map<number, number>()
  for (const [o, n] of res.aligned_lines ?? []) {
    if (o == null || n == null) continue
    const d = delAt.get(o + 1)
    const a = addAt.get(n + 1)
    if (d != null && a != null) {
      pair.set(d, a)
      pair.set(a, d)
    }
  }
  const marks = new Map<number, Range[]>()
  const state = new Map<number, LineState>()
  const novel = new Map<number, Range[] | null>()
  lines.forEach((l, i) => {
    if (l.kind === 'ctx') return
    const changes = l.kind === 'del' ? lhs.get(l.oldNo ?? 0) : rhs.get(l.newNo ?? 0)
    const ranges = changes && changes.length ? toRanges(l.text, changes) : []
    novel.set(i, ranges.length ? ranges : null)
  })
  for (const [i, ranges] of novel) {
    if (base.state.get(i) === 'moved') {
      state.set(i, 'moved')
      const m = base.marks.get(i)
      if (m) marks.set(i, m)
      continue
    }
    if (!ranges) {
      const p = pair.get(i)
      if (lines[i].text.trim() === '' || p == null || !novel.get(p)) state.set(i, 'reformat')
      continue
    }
    if (!coversLine(lines[i].text, ranges)) marks.set(i, ranges)
    else {
      const m = base.marks.get(i)
      if (m) marks.set(i, m)
    }
  }
  for (const [i, p] of base.pair) if (!pair.has(i) && base.state.get(i) === 'moved') pair.set(i, p)
  return { marks, state, pair, moved: base.moved }
}

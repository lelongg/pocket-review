/// <reference lib="webworker" />
import { checkSupport, createKernel, MemoryFs, type KernelHandle, type Subprocess } from 'unkernel/web'
import kernelUrl from 'unkernel/unkernel.wasm?url'
import { fetchBundle } from './bundles'
import { gunzip, packTar, untarInto } from './tar'
import type { HostEvent, HostRequest, LspServerSpec } from './types'

type Mount = { fs: MemoryFs; readOnly: boolean; ready: Promise<void>; bundles: Set<string> }

const post = (e: HostEvent, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(e, transfer)
const enc = new TextEncoder()
const dec = new TextDecoder()

let kernel: Promise<KernelHandle> | null = null
let kernelMemory = 0
const mounts = new Map<string, Mount>()
const servers = new Map<number, { proc: Subprocess; writer: WritableStreamDefaultWriter<Uint8Array | string>; mounts: string[] }>()
const bundleLoads = new Map<string, Promise<void>>()

function boot(memoryMiB: number): Promise<KernelHandle> {
  if (!kernel) {
    kernelMemory = memoryMiB
    kernel = createKernel({ kernel: kernelUrl, memoryMiB, worker: false, log: () => undefined })
    kernel.catch(() => {
      kernel = null
    })
  }
  return kernel
}

async function mountAt(vm: KernelHandle, path: string, readOnly: boolean, replace: boolean): Promise<Mount> {
  const existing = mounts.get(path)
  if (existing && !replace) {
    await existing.ready
    return existing
  }
  const fs = new MemoryFs()
  const m: Mount = {
    fs,
    readOnly,
    bundles: new Set(),
    ready: (async () => {
      if (existing) {
        await existing.ready.catch(() => undefined)
        const handle = mountHandles.get(path)
        mountHandles.delete(path)
        await handle?.unmount().catch(() => undefined)
      }
      mountHandles.set(path, await vm.mount(path, fs, { readOnly, requestTimeout: 0 }))
    })(),
  }
  mounts.set(path, m)
  await m.ready
  return m
}

const mountHandles = new Map<string, { unmount(): Promise<void> }>()

function loadBundle(vm: KernelHandle, sid: number, base: string, name: string, mount: string): Promise<void> {
  const key = `${mount}\0${name}`
  let p = bundleLoads.get(key)
  if (!p) {
    p = (async () => {
      const data = await fetchBundle(base, name, (loaded, total) => post({ t: 'progress', sid, progress: { stage: 'download', name, loaded, total } }))
      post({ t: 'progress', sid, progress: { stage: 'unpack' } })
      const tar = await gunzip(data)
      const m = await mountAt(vm, mount, true, false)
      untarInto(m.fs, tar)
      m.bundles.add(name)
    })()
    p.catch(() => bundleLoads.delete(key))
    bundleLoads.set(key, p)
  }
  return p
}

function frame(msg: unknown): Uint8Array {
  const body = enc.encode(JSON.stringify(msg))
  const head = enc.encode(`Content-Length: ${body.length}\r\n\r\n`)
  const out = new Uint8Array(head.length + body.length)
  out.set(head)
  out.set(body, head.length)
  return out
}

async function pumpMessages(sid: number, stream: ReadableStream<Uint8Array>) {
  let buf = new Uint8Array(0)
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    const next = new Uint8Array(buf.length + value.length)
    next.set(buf)
    next.set(value, buf.length)
    buf = next
    for (;;) {
      let sep = -1
      for (let i = 0; i + 3 < buf.length; i++) {
        if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) {
          sep = i
          break
        }
      }
      if (sep < 0) break
      const header = dec.decode(buf.subarray(0, sep))
      const m = /content-length:\s*(\d+)/i.exec(header)
      const len = m ? Number(m[1]) : 0
      if (buf.length < sep + 4 + len) break
      const body = dec.decode(buf.subarray(sep + 4, sep + 4 + len))
      buf = buf.slice(sep + 4 + len)
      try {
        post({ t: 'msg', sid, msg: JSON.parse(body) })
      } catch {
        void 0
      }
    }
  }
}

const stderrTails = new Map<number, string>()

async function collect(sid: number, stream: ReadableStream<Uint8Array>, limit: number): Promise<string> {
  let text = ''
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text
    text = (text + dec.decode(value, { stream: true })).slice(-limit)
    stderrTails.set(sid, text)
  }
}

async function start(sid: number, spec: LspServerSpec, base: string) {
  post({ t: 'progress', sid, progress: { stage: 'boot' } })
  const want = spec.memoryMiB ?? 1024
  const vm = await boot(Math.max(want, kernelMemory || 0))
  await Promise.all(spec.bundles.map((b) => loadBundle(vm, sid, base, b.name, b.mount)))
  const used: string[] = []
  if (spec.files) {
    const ws = await mountAt(vm, '/ws', false, false)
    for (const [path, data] of Object.entries(spec.files)) ws.fs.writeFile('/' + path.replace(/^\/+/, ''), data)
    used.push('/ws')
  }
  const fresh = new Set<string>()
  for (const a of spec.archives ?? []) {
    const raw = a.bundle
      ? await fetchBundle(base, a.bundle, (loaded, total) => post({ t: 'progress', sid, progress: { stage: 'download', name: a.bundle, loaded, total } }))
      : a.data
    if (!raw) continue
    post({ t: 'progress', sid, progress: { stage: 'unpack' } })
    const tar = await gunzip(raw)
    const m = await mountAt(vm, a.mount, false, !fresh.has(a.mount))
    fresh.add(a.mount)
    untarInto(m.fs, tar)
    used.push(a.mount)
  }
  for (const [path, data] of Object.entries(spec.writes ?? {})) {
    const r = resolveMount(normalizePath(path))
    if (r && !r.m.readOnly) r.m.fs.writeFile(r.rel, data)
  }
  post({ t: 'progress', sid, progress: { stage: 'start' } })
  const proc = await vm.spawn(spec.cmd, spec.args, { pty: false, user: 'root', cwd: spec.cwd, env: spec.env })
  const writer = proc.stdin.getWriter()
  servers.set(sid, { proc, writer, mounts: used })
  const stderr = collect(sid, proc.stderr, 8000)
  void pumpMessages(sid, proc.stdout)
  proc.ended.then(
    async (end) => {
      servers.delete(sid)
      post({ t: 'exit', sid, exit: { code: end.type === 'exit' ? end.code : null, stderr: await stderr.catch(() => '') } })
    },
    () => {
      servers.delete(sid)
      post({ t: 'exit', sid, exit: { code: null, stderr: '' } })
    },
  )
  post({ t: 'started', sid })
}

function resolveMount(path: string): { m: Mount; rel: string } | null {
  let best: string | null = null
  for (const k of mounts.keys()) {
    if ((path === k || path.startsWith(k + '/')) && (!best || k.length > best.length)) best = k
  }
  if (!best) return null
  return { m: mounts.get(best)!, rel: path.slice(best.length) || '/' }
}

function normalizePath(path: string): string {
  const out: string[] = []
  for (const p of path.split('/')) {
    if (!p || p === '.') continue
    if (p === '..') out.pop()
    else out.push(p)
  }
  return '/' + out.join('/')
}

function readGuestFile(path: string): Uint8Array | null {
  let current = normalizePath(path)
  for (let hops = 0; hops < 16; hops++) {
    const r = resolveMount(current)
    if (!r) return null
    const st = r.m.fs.stat(r.rel)
    if (!st) return null
    if (st.type === 'file') return r.m.fs.readFile(r.rel)
    if (st.type !== 'symlink') return null
    const target = r.m.fs.readlink(r.rel)
    current = normalizePath(target.startsWith('/') ? target : current.slice(0, current.lastIndexOf('/') + 1) + target)
  }
  return null
}

async function handle(req: HostRequest) {
  switch (req.t) {
    case 'stderr': {
      post({ t: 'reply', rid: req.rid, ok: true, result: stderrTails.get(req.sid) ?? '' })
      return
    }
    case 'support': {
      const s = await checkSupport().catch((e) => ({ ok: false, problems: [String(e)] }))
      post({ t: 'reply', rid: req.rid, ok: true, result: s.ok ? [] : s.problems.length ? s.problems : ['unsupported browser'] })
      return
    }
    case 'exec': {
      try {
        if (!kernel) throw new Error('No kernel running')
        const vm = await kernel
        const r = await vm.exec(req.cmd, req.args, { user: 'root', encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 })
        post({ t: 'reply', rid: req.rid, ok: true, result: r }, [r.stdout.buffer as ArrayBuffer])
      } catch (e) {
        post({ t: 'reply', rid: req.rid, ok: false, error: e instanceof Error ? e.message : String(e) })
      }
      return
    }
    case 'pack': {
      const r = resolveMount(normalizePath(req.path))
      if (!r || r.m.fs.stat(r.rel)?.type !== 'dir') {
        post({ t: 'reply', rid: req.rid, ok: true, result: null })
        return
      }
      const tar = packTar(r.m.fs, r.rel, r.rel.slice(1))
      post({ t: 'reply', rid: req.rid, ok: true, result: tar }, [tar.buffer as ArrayBuffer])
      return
    }
    case 'start':
      try {
        await start(req.sid, req.spec, req.base)
      } catch (e) {
        post({ t: 'failed', sid: req.sid, error: e instanceof Error ? e.message : String(e) })
      }
      return
    case 'send': {
      const s = servers.get(req.sid)
      if (s) await s.writer.write(frame(req.msg)).catch(() => undefined)
      return
    }
    case 'stop': {
      const s = servers.get(req.sid)
      if (!s) return
      s.proc.kill('SIGKILL')
      await s.proc.close().catch(() => undefined)
      return
    }
    case 'write': {
      try {
        let path = req.path
        if (!path.startsWith('/')) {
          if (!kernel) throw new Error('No kernel running')
          await mountAt(await kernel, '/ws', false, false)
          path = '/ws/' + path
        }
        const r = resolveMount(normalizePath(path))
        if (!r || r.m.readOnly) throw new Error(`Not writable: ${req.path}`)
        r.m.fs.writeFile(r.rel, req.data)
        post({ t: 'reply', rid: req.rid, ok: true })
      } catch (e) {
        post({ t: 'reply', rid: req.rid, ok: false, error: e instanceof Error ? e.message : String(e) })
      }
      return
    }
    case 'read': {
      const data = readGuestFile(req.path)
      post({ t: 'reply', rid: req.rid, ok: true, result: data }, data ? [data.buffer as ArrayBuffer] : [])
      return
    }
  }
}

self.onmessage = (e: MessageEvent<HostRequest>) => {
  void handle(e.data)
}

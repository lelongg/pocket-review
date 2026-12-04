import type { MemoryFs } from 'unkernel/web'

export async function gunzip(data: ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

function field(buf: Uint8Array, off: number, len: number): string {
  let end = off
  while (end < off + len && buf[end] !== 0) end++
  return new TextDecoder().decode(buf.subarray(off, end))
}

function octal(buf: Uint8Array, off: number, len: number): number {
  if (buf[off] & 0x80) {
    let n = 0
    for (let i = off + 1; i < off + len; i++) n = n * 256 + buf[i]
    return n
  }
  const s = field(buf, off, len).trim()
  return s ? parseInt(s, 8) : 0
}

function paxRecords(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  let i = 0
  while (i < text.length) {
    const sp = text.indexOf(' ', i)
    if (sp < 0) break
    const len = parseInt(text.slice(i, sp), 10)
    if (!len) break
    const rec = text.slice(sp + 1, i + len - 1)
    const eq = rec.indexOf('=')
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1)
    i += len
  }
  return out
}

function normalize(base: string, name: string): string | null {
  const parts: string[] = []
  for (const p of `${base}/${name}`.split('/')) {
    if (!p || p === '.') continue
    if (p === '..') return null
    parts.push(p)
  }
  return '/' + parts.join('/')
}

export interface TarEntry {
  path: string
  type: 'file' | 'dir' | 'symlink' | 'hardlink'
  mode: number
  data: Uint8Array
  link: string
}

export function* readTar(tar: Uint8Array, base = '/'): Generator<TarEntry> {
  let off = 0
  let longName: string | null = null
  let longLink: string | null = null
  let pax: Record<string, string> = {}
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512)
    if (h.every((b) => b === 0)) break
    const size = octal(h, 124, 12)
    const type = String.fromCharCode(h[156] || 48)
    const prefix = field(h, 345, 155)
    let name = field(h, 0, 100)
    if (prefix && field(h, 257, 6).startsWith('ustar')) name = `${prefix}/${name}`
    const body = tar.subarray(off + 512, off + 512 + size)
    off += 512 + Math.ceil(size / 512) * 512
    if (type === 'L') {
      longName = field(body, 0, body.length)
      continue
    }
    if (type === 'K') {
      longLink = field(body, 0, body.length)
      continue
    }
    if (type === 'x') {
      pax = paxRecords(new TextDecoder().decode(body))
      continue
    }
    if (type === 'g') continue
    name = pax.path ?? longName ?? name
    const link = pax.linkpath ?? longLink ?? field(h, 157, 100)
    longName = null
    longLink = null
    pax = {}
    const path = normalize(base, name)
    if (!path || path === '/') continue
    const mode = octal(h, 100, 8) & 0o7777
    if (type === '5') yield { path, type: 'dir', mode: mode || 0o755, data: body, link }
    else if (type === '2') yield { path, type: 'symlink', mode, data: body, link }
    else if (type === '0' || type === '7') yield { path, type: 'file', mode: mode || 0o644, data: body, link }
    else if (type === '1') yield { path, type: 'hardlink', mode: mode || 0o644, data: body, link: normalize(base, link) ?? '' }
  }
}

export function untarInto(fs: MemoryFs, tar: Uint8Array, base = '/'): number {
  let files = 0
  for (const e of readTar(tar, base)) {
    if (e.type === 'dir') fs.mkdirp(e.path, { mode: e.mode })
    else if (e.type === 'symlink') fs.writeLink(e.path, e.link)
    else if (e.type === 'file') {
      fs.writeFile(e.path, e.data, { mode: e.mode })
      files++
    } else if (e.link && fs.exists(e.link)) fs.writeFile(e.path, fs.readFile(e.link), { mode: e.mode })
  }
  return files
}

function header(name: string, size: number, type: string, mode: number): Uint8Array {
  const h = new Uint8Array(512)
  const enc = new TextEncoder()
  const put = (off: number, len: number, value: string) => h.set(enc.encode(value).subarray(0, len), off)
  const num = (off: number, len: number, n: number) => put(off, len, n.toString(8).padStart(len - 1, '0') + '\0')
  let prefix = ''
  let short = name
  if (enc.encode(name).length > 100) {
    const cut = name.lastIndexOf('/', name.length - 1)
    prefix = name.slice(0, cut)
    short = name.slice(cut + 1)
  }
  put(0, 100, short)
  num(100, 8, mode)
  num(108, 8, 0)
  num(116, 8, 0)
  num(124, 12, size)
  num(136, 12, 0)
  put(148, 8, '        ')
  put(156, 1, type)
  put(257, 6, 'ustar\0')
  put(263, 2, '00')
  put(345, 155, prefix)
  let sum = 0
  for (const b of h) sum += b
  put(148, 8, sum.toString(8).padStart(6, '0') + '\0 ')
  return h
}

export function packFiles(files: Iterable<[string, Uint8Array, number?]>): Uint8Array {
  const parts: Uint8Array[] = []
  for (const [name, data, mode] of files) {
    parts.push(header(name, data.length, '0', mode ?? 0o644), data)
    if (data.length % 512) parts.push(new Uint8Array(512 - (data.length % 512)))
  }
  parts.push(new Uint8Array(1024))
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

export function packTar(fs: MemoryFs, dir: string, prefix: string): Uint8Array {
  const files: [string, Uint8Array, number][] = []
  const walk = (path: string, name: string) => {
    const st = fs.stat(path)
    if (!st) return
    if (st.type === 'dir') {
      for (const child of fs.list(path).sort()) walk(`${path}/${child}`, `${name}/${child}`)
    } else if (st.type === 'file') files.push([name, fs.readFile(path), st.mode ?? 0o644])
  }
  walk(dir, prefix)
  return packFiles(files)
}

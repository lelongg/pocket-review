import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const CACHE = 'https://cache.nixos.org'
const PART = 24 * 1024 * 1024

const [name, root, ...extra] = process.argv.slice(2)
if (!name || !root?.startsWith('/nix/store/')) {
  console.error('usage: node scripts/nix-closure-bundle.mjs <name> /nix/store/<hash>-<pkg> [relative/bin ...] [--out dir]')
  process.exit(2)
}
const outIdx = extra.indexOf('--out')
const outDir = outIdx >= 0 ? extra.splice(outIdx, 2)[1] : '.'
const bins = extra.length ? extra : null

async function narinfo(hash) {
  const res = await fetch(`${CACHE}/${hash}.narinfo`)
  if (!res.ok) throw new Error(`narinfo ${hash}: HTTP ${res.status}`)
  const info = {}
  for (const line of (await res.text()).split('\n')) {
    const i = line.indexOf(': ')
    if (i > 0) info[line.slice(0, i)] = line.slice(i + 2)
  }
  return info
}

async function closure(rootHash) {
  const seen = new Map()
  let todo = [rootHash]
  while (todo.length) {
    const infos = await Promise.all(todo.map(async (h) => [h, await narinfo(h)]))
    todo = []
    for (const [h, info] of infos) {
      seen.set(h, info)
      for (const ref of (info.References || '').split(' ').filter(Boolean)) {
        const rh = ref.split('-')[0]
        if (!seen.has(rh) && !todo.includes(rh)) todo.push(rh)
      }
    }
  }
  return [...seen.values()]
}

function unpackNar(buf, base, tree) {
  let o = 0
  const bytes = () => {
    const n = Number(buf.readBigUInt64LE(o))
    o += 8
    const s = buf.subarray(o, o + n)
    o += n + ((8 - (n % 8)) % 8)
    return s
  }
  const str = () => bytes().toString()
  const expect = (s) => {
    const got = str()
    if (got !== s) throw new Error(`NAR: expected ${s}, got ${got}`)
  }
  const node = (path) => {
    expect('(')
    expect('type')
    const type = str()
    if (type === 'regular') {
      let exec = false
      let k = str()
      if (k === 'executable') {
        exec = true
        str()
        k = str()
      }
      if (k !== 'contents') throw new Error(`NAR: unexpected ${k}`)
      tree.set(path, { type: 'file', exec, data: Buffer.from(bytes()) })
      expect(')')
    } else if (type === 'symlink') {
      expect('target')
      tree.set(path, { type: 'link', target: str() })
      expect(')')
    } else if (type === 'directory') {
      tree.set(path, { type: 'dir' })
      for (;;) {
        const k = str()
        if (k === ')') break
        expect('(')
        expect('name')
        const n = str()
        expect('node')
        node(`${path}/${n}`)
        expect(')')
      }
    } else throw new Error(`NAR: unknown type ${type}`)
  }
  expect('nix-archive-1')
  node(base)
}

function decompress(raw, kind) {
  if (kind === 'zstd') return zstdDecompressSync(raw)
  if (kind === 'xz') return execFileSync('xz', ['-dc'], { input: raw, maxBuffer: 4e9 })
  if (kind === 'none' || !kind) return raw
  throw new Error(`unsupported compression ${kind}`)
}

function elfInfo(data) {
  if (data.length < 64 || data.readUInt32BE(0) !== 0x7f454c46 || data[4] !== 2 || data[5] !== 1) return null
  const phoff = Number(data.readBigUInt64LE(32))
  const shoff = Number(data.readBigUInt64LE(40))
  const phentsize = data.readUInt16LE(54)
  const phnum = data.readUInt16LE(56)
  const shentsize = data.readUInt16LE(58)
  const shnum = data.readUInt16LE(60)
  let interp = null
  for (let i = 0; i < phnum; i++) {
    const p = phoff + i * phentsize
    if (data.readUInt32LE(p) === 3) {
      const off = Number(data.readBigUInt64LE(p + 8))
      const size = Number(data.readBigUInt64LE(p + 32))
      interp = data.subarray(off, off + size).toString().replace(/\0.*$/s, '')
    }
  }
  const needed = []
  const runpath = []
  for (let i = 0; i < shnum; i++) {
    const s = shoff + i * shentsize
    if (data.readUInt32LE(s + 4) !== 6) continue
    const off = Number(data.readBigUInt64LE(s + 24))
    const size = Number(data.readBigUInt64LE(s + 32))
    const link = data.readUInt32LE(s + 40)
    const strOff = Number(data.readBigUInt64LE(shoff + link * shentsize + 24))
    const cstr = (at) => {
      const end = data.indexOf(0, strOff + at)
      return data.subarray(strOff + at, end).toString()
    }
    for (let e = off; e + 16 <= off + size; e += 16) {
      const tag = Number(data.readBigInt64LE(e))
      const val = Number(data.readBigUInt64LE(e + 8))
      if (tag === 0) break
      if (tag === 1) needed.push(cstr(val))
      if (tag === 15 || tag === 29) runpath.push(...cstr(val).split(':').filter(Boolean))
    }
  }
  return { interp, needed, runpath }
}

function resolveLink(tree, path, depth = 0) {
  const entry = tree.get(path)
  if (!entry || entry.type !== 'link' || depth > 32) return path
  const target = entry.target.startsWith('/') ? entry.target.replace(/^\/nix\//, '') : posix.normalize(posix.join(posix.dirname(path), entry.target))
  return resolveLink(tree, target, depth + 1)
}

function prune(tree, starts) {
  const keep = new Set()
  const libDirs = [...tree.keys()].filter((p) => /^store\/[^/]+\/lib$/.test(p) && tree.get(p).type === 'dir')
  const addPath = (path) => {
    let p = path
    for (let guard = 0; guard < 32; guard++) {
      for (let d = posix.dirname(p); d !== 'store' && d !== '.'; d = posix.dirname(d)) keep.add(d)
      if (keep.has(p) && tree.get(p)?.type !== 'link') return p
      keep.add(p)
      const e = tree.get(p)
      if (!e) return null
      if (e.type !== 'link') return p
      p = e.target.startsWith('/') ? e.target.replace(/^\/nix\//, '') : posix.normalize(posix.join(posix.dirname(p), e.target))
    }
    return null
  }
  const queue = []
  for (const s of starts) {
    const real = addPath(s)
    if (!real) throw new Error(`missing ${s}`)
    queue.push(real)
  }
  const visited = new Set()
  while (queue.length) {
    const path = queue.pop()
    if (visited.has(path)) continue
    visited.add(path)
    const entry = tree.get(path)
    if (entry?.type !== 'file') continue
    const elf = elfInfo(entry.data)
    if (!elf) continue
    if (elf.interp) {
      const real = addPath(elf.interp.replace(/^\/nix\//, ''))
      if (real) queue.push(real)
    }
    const origin = posix.dirname(path)
    const dirs = [...elf.runpath.map((r) => r.replace('$ORIGIN', `/nix/${origin}`).replace(/^\/nix\//, '')), ...libDirs]
    for (const lib of elf.needed) {
      const hit = dirs.map((d) => posix.normalize(`${d}/${lib}`)).find((p) => tree.has(p) && tree.get(resolveLink(tree, p))?.type === 'file')
      if (!hit) {
        console.warn(`warning: ${lib} needed by ${path} not found in closure`)
        continue
      }
      const real = addPath(hit)
      if (real) queue.push(real)
    }
  }
  return keep
}

const infos = await closure(root.split('/').pop().split('-')[0])
const tree = new Map()
let downloaded = 0
for (const info of infos) {
  const res = await fetch(`${CACHE}/${info.URL}`)
  if (!res.ok) throw new Error(`${info.URL}: HTTP ${res.status}`)
  const raw = Buffer.from(await res.arrayBuffer())
  downloaded += raw.length
  unpackNar(decompress(raw, info.Compression), info.StorePath.replace(/^\/nix\//, ''), tree)
}

const rootRel = root.replace(/^\/nix\//, '')
const starts = bins ? bins.map((b) => `${rootRel}/${b}`) : [...tree.keys()].filter((p) => p.startsWith(`${rootRel}/bin/`))
const keep = prune(tree, starts)

const stage = mkdtempSync(join(tmpdir(), `bundle-${name}-`))
let unpacked = 0
const paths = [...keep].sort()
for (const p of paths) {
  const e = tree.get(p)
  const dest = join(stage, p.replace(/^store\//, ''))
  if (e.type === 'dir') mkdirSync(dest, { recursive: true })
}
for (const p of paths) {
  const e = tree.get(p)
  const dest = join(stage, p.replace(/^store\//, ''))
  mkdirSync(dirname(dest), { recursive: true })
  if (e.type === 'file') {
    writeFileSync(dest, e.data)
    chmodSync(dest, e.exec ? 0o555 : 0o444)
    unpacked += e.data.length
  } else if (e.type === 'link') symlinkSync(e.target, dest)
}

mkdirSync(outDir, { recursive: true })
const tarPath = join(outDir, `${name}.tar.gz`)
const tops = [...new Set(paths.map((p) => p.split('/')[1]))].sort()
execFileSync('tar', ['--sort=name', '--owner=0', '--group=0', '--numeric-owner', '--mtime=@1', '-C', stage, '-cf', `${tarPath}.tar`, ...tops])
execFileSync('gzip', ['-9', '-n', '-f', `${tarPath}.tar`])
execFileSync('mv', [`${tarPath}.tar.gz`, tarPath])
rmSync(stage, { recursive: true, force: true })

const data = readFileSync(tarPath)
const parts = []
if (data.length > PART) {
  for (let i = 0; i * PART < data.length; i++) {
    const chunk = data.subarray(i * PART, (i + 1) * PART)
    const file = `${name}.tar.gz.${String(i).padStart(2, '0')}`
    writeFileSync(join(outDir, file), chunk)
    parts.push({ file, size: chunk.length, sha256: createHash('sha256').update(chunk).digest('hex') })
  }
  rmSync(tarPath)
}

const meta = {
  name,
  root,
  cmd: starts.map((s) => `/nix/${s}`),
  file: parts.length ? null : `${name}.tar.gz`,
  parts,
  size: data.length,
  sha256: createHash('sha256').update(data).digest('hex'),
  unpacked,
  storePaths: tops,
}
writeFileSync(join(outDir, `${name}.json`), `${JSON.stringify(meta, null, 2)}\n`)
console.log(JSON.stringify({ name, downloadedMB: +(downloaded / 1e6).toFixed(1), unpackedMB: +(unpacked / 1e6).toFixed(1), bundleMB: +(data.length / 1e6).toFixed(1), files: paths.length, parts: parts.length }))

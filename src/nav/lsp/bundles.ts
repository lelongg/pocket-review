import type { BundleIndex } from './types'

const CACHE = 'lsp-bundles'
let index: Promise<BundleIndex> | null = null

export function bundleIndex(base: string): Promise<BundleIndex> {
  index ??= fetch(new URL('bundles.json', base), { cache: 'no-cache' }).then((r) => {
    if (!r.ok) throw new Error(`Language server bundles unavailable (HTTP ${r.status})`)
    return r.json() as Promise<BundleIndex>
  })
  index.catch(() => {
    index = null
  })
  return index
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function openCache(): Promise<Cache | null> {
  try {
    return await caches.open(CACHE)
  } catch {
    return null
  }
}

async function download(url: string, onBytes: (n: number) => void): Promise<Uint8Array> {
  const res = await fetch(url)
  if (!res.ok || !res.body) throw new Error(`Download failed: ${url} (HTTP ${res.status})`)
  const chunks: Uint8Array[] = []
  const reader = res.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    onBytes(value.length)
  }
  const total = chunks.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    out.set(c, off)
    off += c.length
  }
  return out
}

export async function bundlesCached(base: string, names: string[]): Promise<boolean> {
  try {
    const idx = await bundleIndex(base)
    const cache = await openCache()
    if (!cache) return false
    for (const name of names) {
      const entry = idx.bundles[name]
      if (!entry || !(await cache.match(new URL(`bundle/${name}/${entry.sha256}`, base).href))) return false
    }
    return true
  } catch {
    return false
  }
}

export async function fetchBundle(base: string, name: string, onProgress: (loaded: number, total: number) => void): Promise<Uint8Array> {
  const idx = await bundleIndex(base)
  const entry = idx.bundles[name]
  if (!entry) throw new Error(`Unknown language server bundle: ${name}`)
  const key = new URL(`bundle/${name}/${entry.sha256}`, base).href
  const cache = await openCache()
  const hit = await cache?.match(key)
  if (hit) return new Uint8Array(await hit.arrayBuffer())
  let loaded = 0
  onProgress(0, entry.size)
  const parts = await Promise.all(
    entry.parts.map((p) =>
      download(new URL(p.url, base).href, (n) => {
        loaded += n
        onProgress(loaded, entry.size)
      }),
    ),
  )
  const data = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let off = 0
  for (const p of parts) {
    data.set(p, off)
    off += p.length
  }
  const digest = hex(await crypto.subtle.digest('SHA-256', data))
  if (digest !== entry.sha256) throw new Error(`Bundle ${name} failed its integrity check`)
  await cache
    ?.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.url.includes(`/bundle/${name}/`) && k.url !== key).map((k) => cache.delete(k))))
    .catch(() => undefined)
  await cache?.put(key, new Response(data as BlobPart)).catch(() => undefined)
  return data
}

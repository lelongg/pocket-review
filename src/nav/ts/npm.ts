export interface NpmEndpoints {
  data: string
  cdn: string
}

export const JSDELIVR: NpmEndpoints = {
  data: 'https://data.jsdelivr.com/v1/packages/npm',
  cdn: 'https://cdn.jsdelivr.net/npm',
}

const CACHE = 'pocket-review-npm-v1'
const RANGE_TTL = 24 * 3600 * 1000
const EXACT = /^\d+\.\d+\.\d+(-[\w.]+)?(\+[\w.]+)?$/

export interface PackageListing {
  version: string
  files: Set<string>
}

async function openCache(): Promise<Cache | null> {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(CACHE)
  } catch {
    return null
  }
}

export class NpmClient {
  private endpoints: NpmEndpoints
  private cache: Promise<Cache | null>
  private versions = new Map<string, Promise<string | null>>()
  private listings = new Map<string, Promise<PackageListing | null>>()
  private texts = new Map<string, Promise<string | null>>()

  constructor(endpoints: NpmEndpoints = JSDELIVR) {
    this.endpoints = endpoints
    this.cache = openCache()
  }

  private async get(url: string, ttl?: number): Promise<Response | null> {
    const cache = await this.cache
    if (cache) {
      const hit = await cache.match(url).catch(() => undefined)
      const at = Number(hit?.headers.get('x-pr-at') ?? 0)
      if (hit && (!ttl || Date.now() - at < ttl)) return hit.status === 200 ? hit : null
    }
    let res: Response
    try {
      res = await fetch(url)
    } catch {
      return null
    }
    if (res.status !== 200 && res.status !== 404) return null
    if (cache) {
      const body = res.status === 200 ? await res.clone().arrayBuffer() : null
      const headers = new Headers({ 'content-type': res.headers.get('content-type') ?? 'text/plain', 'x-pr-at': String(Date.now()) })
      cache.put(url, new Response(body, { status: res.status, headers })).catch(() => undefined)
    }
    return res.status === 200 ? res : null
  }

  resolve(name: string, spec: string): Promise<string | null> {
    if (EXACT.test(spec)) return Promise.resolve(spec)
    const key = `${name}@${spec}`
    let p = this.versions.get(key)
    if (!p) {
      p = (async () => {
        const res = await this.get(`${this.endpoints.data}/${name}/resolved?specifier=${encodeURIComponent(spec || 'latest')}`, RANGE_TTL)
        if (!res) return null
        const json = (await res.json().catch(() => null)) as { version?: string | null } | null
        return json?.version ?? null
      })()
      this.versions.set(key, p)
    }
    return p
  }

  listing(name: string, version: string): Promise<PackageListing | null> {
    const key = `${name}@${version}`
    let p = this.listings.get(key)
    if (!p) {
      p = (async () => {
        const res = await this.get(`${this.endpoints.data}/${name}@${version}?structure=flat`)
        if (!res) return null
        const json = (await res.json().catch(() => null)) as { files?: { name: string }[] } | null
        if (!json?.files) return null
        return { version, files: new Set(json.files.map((f) => f.name.replace(/^\//, ''))) }
      })()
      this.listings.set(key, p)
    }
    return p
  }

  file(name: string, version: string, path: string): Promise<string | null> {
    const key = `${name}@${version}/${path}`
    let p = this.texts.get(key)
    if (!p) {
      p = (async () => {
        const res = await this.get(`${this.endpoints.cdn}/${key}`)
        return res ? res.text() : null
      })()
      this.texts.set(key, p)
      p.then(() => this.texts.delete(key))
    }
    return p
  }
}

export function lockVersions(path: string, text: string): Map<string, string> {
  const out = new Map<string, string>()
  const base = path.slice(path.lastIndexOf('/') + 1)
  try {
    if (base === 'package-lock.json' || base === 'npm-shrinkwrap.json') {
      const json = JSON.parse(text) as { packages?: Record<string, { version?: string }>; dependencies?: Record<string, { version?: string }> }
      for (const [key, v] of Object.entries(json.packages ?? {})) {
        const m = key.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)$/)
        if (m && v.version && !out.has(m[1])) out.set(m[1], v.version)
      }
      for (const [name, v] of Object.entries(json.dependencies ?? {})) if (v.version && !out.has(name)) out.set(name, v.version)
    } else if (base === 'yarn.lock') {
      const re = /^"?((?:@[^@/\s"]+\/)?[^@\s",]+)@[^\n]*:\n(?:[ \t]+[^\n]*\n)*?[ \t]+version:? "?([^"\s]+)"?/gm
      for (const m of text.matchAll(re)) if (!out.has(m[1])) out.set(m[1], m[2])
    } else if (base === 'pnpm-lock.yaml') {
      const re = /^ {2}'?\/?((?:@[^@/\s']+\/)?[^@\s'(]+)[@/](\d[^(:'\s]*)/gm
      for (const m of text.matchAll(re)) if (!out.has(m[1])) out.set(m[1], m[2])
    } else if (base === 'bun.lock') {
      const re = /"((?:@[^@/"]+\/)?[^@"]+)": \["\1@([^"]+)"/g
      for (const m of text.matchAll(re)) if (!out.has(m[1])) out.set(m[1], m[2])
    }
  } catch {
    return out
  }
  return out
}

export function splitPackage(rest: string): { name: string; sub: string } | null {
  const parts = rest.split('/')
  if (!parts[0]) return null
  if (parts[0].startsWith('@')) {
    if (parts.length < 2 || !parts[1]) return null
    return { name: `${parts[0]}/${parts[1]}`, sub: parts.slice(2).join('/') }
  }
  return { name: parts[0], sub: parts.slice(1).join('/') }
}

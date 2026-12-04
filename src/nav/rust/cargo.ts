import { parse } from 'smol-toml'
import { readTar } from '../lsp/tar.ts'

export const WORK = '/rg/work'
export const DEPS = '/rg/deps'
const PAD = '/rg/pad'
const PAD_TOTAL = 512
const CRATES_IO = 'registry+https://github.com/rust-lang/crates.io-index'

const CFG = new Set([
  'unix',
  'debug_assertions',
  'panic=unwind',
  'target_arch=aarch64',
  'target_endian=little',
  'target_env=gnu',
  'target_family=unix',
  'target_os=linux',
  'target_pointer_width=64',
  'target_vendor=unknown',
  'target_abi=',
  'target_feature=neon',
  ...['8', '16', '32', '64', '128', 'ptr'].map((w) => `target_has_atomic=${w}`),
])
const TRIPLE = 'aarch64-unknown-linux-gnu'

type Toml = Record<string, unknown>

export interface CargoTarget {
  kind: string[]
  crate_types: string[]
  name: string
  src_path: string
  edition: string
  doc: boolean
  doctest: boolean
  test: boolean
}

interface DepDecl {
  key: string
  name: string
  kind: 'normal' | 'build' | 'dev'
  optional: boolean
  defaultFeatures: boolean
  features: string[]
  path?: string
}

interface Pkg {
  id: string
  name: string
  version: string
  edition: string
  source: string | null
  dir: string
  member: boolean
  targets: CargoTarget[]
  features: Record<string, string[]>
  deps: DepDecl[]
  lockDeps: Map<string, string>
}

export interface LockPackage {
  name: string
  version: string
  source?: string
  checksum?: string
  dependencies?: string[]
}

export interface WorkspaceSource {
  root: string
  paths: string[]
  read(path: string): Promise<string | null>
  fetchCrate(name: string, version: string, checksum?: string): Promise<Uint8Array>
  maxCrates?: number
  focus?: string[]
  focusAbove?: number
  onCrates?(done: number, total: number): void
}

export interface WorkspacePlan {
  metadata: unknown
  writes: Record<string, string | Uint8Array>
  missing: string[]
  memberDirs: { dir: string; included: boolean }[]
  members: number
  focused: number
}

function cfgEval(expr: string): boolean {
  let i = 0
  const s = expr.trim()
  const ws = () => {
    while (i < s.length && /\s/.test(s[i])) i++
  }
  const ident = () => {
    ws()
    const m = /^[A-Za-z_][\w]*/.exec(s.slice(i))
    if (!m) throw new Error('cfg')
    i += m[0].length
    return m[0]
  }
  const expect = (c: string) => {
    ws()
    if (s[i] !== c) throw new Error('cfg')
    i++
  }
  const pred = (): boolean => {
    const id = ident()
    ws()
    if (id === 'all' || id === 'any' || id === 'not') {
      expect('(')
      const vals: boolean[] = []
      ws()
      while (s[i] !== ')') {
        vals.push(pred())
        ws()
        if (s[i] === ',') i++
        ws()
      }
      expect(')')
      if (id === 'not') return !vals[0]
      return id === 'all' ? vals.every(Boolean) : vals.some(Boolean)
    }
    if (s[i] === '=') {
      i++
      ws()
      const m = /^"([^"]*)"/.exec(s.slice(i))
      if (!m) throw new Error('cfg')
      i += m[0].length
      return CFG.has(`${id}=${m[1]}`)
    }
    return CFG.has(id)
  }
  try {
    if (s.startsWith('cfg(') && s.endsWith(')')) {
      i = 4
      const v = pred()
      return v
    }
    return s === TRIPLE
  } catch {
    return false
  }
}

const asRecord = (v: unknown): Toml => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Toml) : {})
const asString = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const libName = (name: string) => name.replace(/-/g, '_')

function joinPath(dir: string, rel: string): string {
  const out: string[] = []
  for (const p of `${dir}/${rel}`.split('/')) {
    if (!p || p === '.') continue
    if (p === '..') out.pop()
    else out.push(p)
  }
  return out.join('/')
}

function inherit(value: unknown, ws: Toml, key: string): unknown {
  if (value && typeof value === 'object' && (value as Toml).workspace === true) return asRecord(ws.package)[key]
  return value
}

function depDecls(manifest: Toml, ws: Toml): DepDecl[] {
  const out: DepDecl[] = []
  const wsDeps = asRecord(asRecord(ws).dependencies)
  const add = (table: unknown, kind: DepDecl['kind']) => {
    for (const [key, raw] of Object.entries(asRecord(table))) {
      let spec: Toml = typeof raw === 'string' ? { version: raw } : asRecord(raw)
      if (spec.workspace === true) {
        const base = wsDeps[key]
        const baseSpec: Toml = typeof base === 'string' ? { version: base } : asRecord(base)
        spec = {
          ...baseSpec,
          ...spec,
          features: [...((baseSpec.features as string[]) ?? []), ...((spec.features as string[]) ?? [])],
          path: baseSpec.path !== undefined ? `@ws/${baseSpec.path}` : undefined,
        }
      }
      out.push({
        key,
        name: asString(spec.package) ?? key,
        kind,
        optional: spec.optional === true,
        defaultFeatures: spec['default-features'] !== false && spec.default_features !== false,
        features: Array.isArray(spec.features) ? (spec.features as string[]) : [],
        path: asString(spec.path),
      })
    }
  }
  add(manifest.dependencies, 'normal')
  add(manifest['build-dependencies'] ?? manifest.build_dependencies, 'build')
  for (const [cfg, t] of Object.entries(asRecord(manifest.target))) {
    if (!cfgEval(cfg)) continue
    add(asRecord(t).dependencies, 'normal')
    add(asRecord(t)['build-dependencies'], 'build')
  }
  return out
}

function memberTargets(manifest: Toml, name: string, dir: string, has: (p: string) => boolean, edition: string, under: (prefix: string) => string[] = () => []): CargoTarget[] {
  const targets: CargoTarget[] = []
  const pkg = asRecord(manifest.package)
  const lib = asRecord(manifest.lib)
  const mk = (kind: string, tname: string, rel: string, types = [kind]): CargoTarget => ({
    kind: [kind],
    crate_types: types,
    name: tname,
    src_path: `${WORK}/${joinPath(dir, rel)}`,
    edition: asString((kind === 'bin' ? undefined : lib.edition)) ?? edition,
    doc: true,
    doctest: kind === 'lib',
    test: true,
  })
  const libPath = asString(lib.path) ?? (has(joinPath(dir, 'src/lib.rs')) ? 'src/lib.rs' : undefined)
  if (libPath && has(joinPath(dir, libPath))) {
    const proc = lib['proc-macro'] === true || lib.proc_macro === true
    targets.push(mk(proc ? 'proc-macro' : 'lib', asString(lib.name) ?? libName(name), libPath, proc ? ['proc-macro'] : ['lib']))
  }
  const bins = new Map<string, string>()
  if (pkg.autobins !== false) {
    if (has(joinPath(dir, 'src/main.rs'))) bins.set(name, 'src/main.rs')
    const binDir = joinPath(dir, 'src/bin') + '/'
    for (const p of under(binDir)) {
      const rest = p.slice(binDir.length)
      const m = /^([^/]+)\.rs$/.exec(rest) ?? /^([^/]+)\/main\.rs$/.exec(rest)
      if (m && !bins.has(m[1])) bins.set(m[1], `src/bin/${rest}`)
    }
  }
  for (const b of Array.isArray(manifest.bin) ? (manifest.bin as Toml[]) : []) {
    const bname = asString(b.name)
    if (!bname) continue
    const guesses = [`src/bin/${bname}.rs`, `src/bin/${bname}/main.rs`, ...(bname === name ? ['src/main.rs'] : [])]
    const path = asString(b.path) ?? guesses.find((g) => has(joinPath(dir, g))) ?? bins.get(bname)
    if (path) bins.set(bname, path)
  }
  for (const [bname, path] of bins) if (has(joinPath(dir, path))) targets.push(mk('bin', bname, path, ['bin']))
  return targets
}

function lockKey(name: string, version: string) {
  return `${name} ${version}`
}

const unpacked = new WeakMap<Uint8Array, Promise<{ manifest: Toml | null; files: [string, Uint8Array][] }>>()

function unpackCrate(gz: Uint8Array, dirName: string): Promise<{ manifest: Toml | null; files: [string, Uint8Array][] }> {
  let hit = unpacked.get(gz)
  if (hit) return hit
  hit = (async () => {
    const tar = new Uint8Array(await new Response(new Blob([gz as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
    let manifest: Toml | null = null
    const files: [string, Uint8Array][] = []
    for (const e of readTar(tar)) {
      if (e.type !== 'file') continue
      const parts = e.path.split('/')
      if (parts[1] !== dirName) continue
      const inner = parts.slice(2).join('/')
      if (inner === 'Cargo.toml') manifest = parse(new TextDecoder().decode(e.data)) as Toml
      if (inner === 'Cargo.toml' || (inner.endsWith('.rs') && !/^(tests|benches|examples)\//.test(inner)) || inner.endsWith('.md')) files.push([inner, e.data.slice()])
    }
    return { manifest, files }
  })()
  unpacked.set(gz, hit)
  return hit
}

export async function planWorkspace(src: WorkspaceSource): Promise<WorkspacePlan> {
  const root = src.root
  const pathSet = new Set(src.paths)
  const has = (p: string) => pathSet.has(p)
  const rel = (p: string) => (root ? `${root}/${p}` : p)
  const readToml = async (path: string): Promise<Toml | null> => {
    const text = await src.read(path)
    if (text === null) return null
    try {
      return parse(text) as Toml
    } catch {
      return null
    }
  }

  const rootManifest = (await readToml(rel('Cargo.toml'))) ?? {}
  const ws = asRecord(rootManifest.workspace)
  const memberDirs = new Set<string>()
  if (rootManifest.package) memberDirs.add('')
  const globs = Array.isArray(ws.members) ? (ws.members as string[]) : []
  const excludes = Array.isArray(ws.exclude) ? (ws.exclude as string[]) : []
  const toRe = (g: string) => new RegExp('^' + g.replace(/\/+$/, '').split('/').map((seg) => (seg === '**' ? '.*' : seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]'))).join('/') + '$')
  const prefix = root ? root + '/' : ''
  const manifests = src.paths.filter((p) => p.startsWith(prefix) && p.endsWith('/Cargo.toml')).map((p) => p.slice(prefix.length, -'/Cargo.toml'.length))
  for (const g of globs) {
    const re = toRe(g)
    for (const d of manifests) if (re.test(d) && !excludes.some((e) => toRe(e).test(d))) memberDirs.add(d)
  }

  const lockText = (await src.read(rel('Cargo.lock'))) ?? ''
  let lock: LockPackage[] = []
  try {
    lock = (asRecord(parse(lockText)).package as LockPackage[]) ?? []
  } catch {
    lock = []
  }
  const lockByKey = new Map<string, LockPackage>()
  const lockByName = new Map<string, LockPackage[]>()
  for (const l of lock) {
    lockByKey.set(lockKey(l.name, l.version), l)
    lockByName.set(l.name, [...(lockByName.get(l.name) ?? []), l])
  }
  const lockDepsOf = (l: LockPackage | undefined) => {
    const m = new Map<string, string>()
    for (const d of l?.dependencies ?? []) {
      const [n, v] = d.split(' ')
      const version = v ?? lockByName.get(n)?.[0]?.version
      if (version) m.set(n, version)
    }
    return m
  }

  const pkgs = new Map<string, Pkg>()
  const byNameVersion = new Map<string, Pkg>()
  const writes: Record<string, string | Uint8Array> = {}
  const missing: string[] = []

  const localPkg = async (dir: string, member: boolean): Promise<Pkg | null> => {
    const manifest = await readToml(rel(joinPath(dir, 'Cargo.toml')))
    if (!manifest?.package) return null
    const p = asRecord(manifest.package)
    const name = asString(p.name)
    if (!name) return null
    const version = asString(inherit(p.version, ws, 'version')) ?? '0.0.0'
    const edition = asString(inherit(p.edition, ws, 'edition')) ?? '2015'
    const guestDir = dir ? `${WORK}/${dir}` : WORK
    const pkg: Pkg = {
      id: `path+file://${guestDir}#${name}@${version}`,
      name,
      version,
      edition,
      source: null,
      dir: guestDir,
      member,
      targets: memberTargets(manifest, name, dir, (x) => has(rel(x)), edition, (x) => src.paths.filter((p) => p.startsWith(rel(x))).map((p) => p.slice(rel('').length))),
      features: Object.fromEntries(Object.entries(asRecord(manifest.features)).map(([k, v]) => [k, Array.isArray(v) ? (v as string[]) : []])),
      deps: depDecls(manifest, ws).map((d) => (d.path?.startsWith('@ws/') ? { ...d, path: joinPath('', d.path.slice(4)) } : d.path !== undefined ? { ...d, path: joinPath(dir, d.path) } : d)),
      lockDeps: lockDepsOf(lockByKey.get(lockKey(name, version))),
    }
    pkgs.set(pkg.id, pkg)
    byNameVersion.set(lockKey(name, version), pkg)
    return pkg
  }

  for (const d of memberDirs) await localPkg(d, true)
  const localDirs = new Map<string, Pkg>([...pkgs.values()].map((p) => [p.dir, p]))

  const crates = new Map<string, Promise<Pkg | null>>()
  const maxCrates = src.maxCrates ?? 400
  let started = 0
  let done = 0
  const cratePkg = (name: string, version: string): Promise<Pkg | null> => {
    const key = lockKey(name, version)
    let p = crates.get(key)
    if (p) return p
    const entry = lockByKey.get(key)
    if (!entry?.source?.startsWith('registry+') && !entry?.source?.startsWith('sparse+')) {
      missing.push(key)
      return Promise.resolve(null)
    }
    if (started >= maxCrates) {
      missing.push(key)
      return Promise.resolve(null)
    }
    started++
    p = (async () => {
      try {
        const gz = await src.fetchCrate(name, version, entry.checksum)
        const dirName = `${name}-${version}`
        const guestDir = `${DEPS}/${dirName}`
        const { manifest, files } = await unpackCrate(gz, dirName)
        for (const [inner, data] of files) writes[`${guestDir}/${inner}`] = data
        if (!manifest) return null
        const pk = asRecord(manifest.package)
        const edition = asString(pk.edition) ?? '2015'
        const lib = asRecord(manifest.lib)
        const libPath = asString(lib.path) ?? 'src/lib.rs'
        const proc = lib['proc-macro'] === true || lib.proc_macro === true
        const targets: CargoTarget[] = writes[`${guestDir}/${joinPath('', libPath)}`]
          ? [
              {
                kind: [proc ? 'proc-macro' : 'lib'],
                crate_types: [proc ? 'proc-macro' : 'lib'],
                name: asString(lib.name) ?? libName(name),
                src_path: `${guestDir}/${joinPath('', libPath)}`,
                edition: asString(lib.edition) ?? edition,
                doc: true,
                doctest: false,
                test: false,
              },
            ]
          : []
        const pkg: Pkg = {
          id: `${entry.source}#${name}@${version}`,
          name,
          version,
          edition,
          source: entry.source ?? CRATES_IO,
          dir: guestDir,
          member: false,
          targets,
          features: Object.fromEntries(Object.entries(asRecord(manifest.features)).map(([k, v]) => [k, Array.isArray(v) ? (v as string[]) : []])),
          deps: depDecls(manifest, {}),
          lockDeps: lockDepsOf(entry),
        }
        pkgs.set(pkg.id, pkg)
        byNameVersion.set(key, pkg)
        return pkg
      } catch {
        missing.push(key)
        return null
      } finally {
        done++
        src.onCrates?.(done, started)
      }
    })()
    crates.set(key, p)
    return p
  }

  const resolveDep = async (from: Pkg, d: DepDecl): Promise<Pkg | null> => {
    if (d.path !== undefined && from.source === null) {
      const local = localDirs.get(d.path ? `${WORK}/${d.path}` : WORK)
      if (local) return local
      const p = await localPkg(d.path, false)
      if (p) localDirs.set(p.dir, p)
      return p
    }
    const version = from.lockDeps.get(d.name) ?? lockByName.get(d.name)?.[0]?.version
    if (!version) return null
    const local = byNameVersion.get(lockKey(d.name, version))
    if (local) return local
    return cratePkg(d.name, version)
  }

  const features = new Map<string, Set<string>>()
  const enabledDeps = new Map<string, Map<string, Pkg>>()
  const allMembers = [...pkgs.values()].filter((p) => p.member)
  const memberOf = (path: string) => {
    const guest = `${WORK}/${path.startsWith(prefix) ? path.slice(prefix.length) : path}`
    return allMembers.filter((p) => guest.startsWith(p.dir + '/')).sort((a, b) => b.dir.length - a.dir.length)[0]
  }
  const focused = new Set((src.focus ?? []).map(memberOf).filter((p): p is Pkg => !!p))
  const roots = allMembers.length > (src.focusAbove ?? 8) && focused.size ? allMembers.filter((p) => focused.has(p)) : allMembers
  const queue: [Pkg, string[], boolean][] = roots.map((p) => [p, [], true])

  const optionalExplicit = (p: Pkg) => {
    const s = new Set<string>()
    for (const vals of Object.values(p.features)) for (const v of vals) if (v.startsWith('dep:')) s.add(v.slice(4))
    return s
  }

  while (queue.length) {
    const batch = queue.splice(0, queue.length)
    await Promise.all(
      batch.map(async ([pkg, requested, defaults]) => {
        const fset = features.get(pkg.id) ?? new Set<string>()
        features.set(pkg.id, fset)
        const deps = enabledDeps.get(pkg.id) ?? new Map<string, Pkg>()
        const firstVisit = !enabledDeps.has(pkg.id)
        enabledDeps.set(pkg.id, deps)
        const explicit = optionalExplicit(pkg)
        const depFeatures = new Map<string, string[]>()
        const activeOptional = new Set<string>()
        const weak: [string, string][] = []
        const todo = [...requested, ...(defaults && pkg.features.default ? ['default'] : [])]
        let changed = firstVisit
        while (todo.length) {
          const f = todo.pop()!
          if (f.startsWith('dep:')) {
            activeOptional.add(f.slice(4))
            continue
          }
          const slash = f.indexOf('/')
          if (slash > 0) {
            const depKey = f.slice(0, slash).replace(/\?$/, '')
            const feat = f.slice(slash + 1)
            if (f[slash - 1] === '?') weak.push([depKey, feat])
            else {
              activeOptional.add(depKey)
              const optional = pkg.deps.some((d) => d.key === depKey && d.optional)
              if (optional && !explicit.has(depKey) && pkg.features[depKey] === undefined && !fset.has(depKey)) {
                fset.add(depKey)
                changed = true
              }
              depFeatures.set(depKey, [...(depFeatures.get(depKey) ?? []), feat])
            }
            continue
          }
          if (fset.has(f)) continue
          if (pkg.features[f] !== undefined) {
            fset.add(f)
            changed = true
            todo.push(...pkg.features[f])
          } else if (pkg.deps.some((d) => d.key === f && d.optional) && !explicit.has(f)) {
            fset.add(f)
            changed = true
            activeOptional.add(f)
          }
        }
        for (const f of fset) {
          for (const v of pkg.features[f] ?? []) {
            if (v.startsWith('dep:')) activeOptional.add(v.slice(4))
            else if (v.includes('/') && !v.includes('?/')) activeOptional.add(v.slice(0, v.indexOf('/')))
          }
          if (pkg.deps.some((d) => d.key === f && d.optional) && !explicit.has(f)) activeOptional.add(f)
        }
        for (const [k, feat] of weak) if (activeOptional.has(k)) depFeatures.set(k, [...(depFeatures.get(k) ?? []), feat])
        const active = pkg.deps.filter((d) => d.kind !== 'dev' && (!d.optional || activeOptional.has(d.key)))
        await Promise.all(
          active.map(async (d) => {
            const target = await resolveDep(pkg, d)
            if (!target || target === pkg) return
            const isNew = !deps.has(d.key)
            deps.set(d.key, target)
            const want = [...d.features, ...(depFeatures.get(d.key) ?? [])]
            const tset = features.get(target.id)
            const need = isNew || changed || want.some((w) => !tset?.has(w)) || !enabledDeps.has(target.id)
            if (need) queue.push([target, want, d.defaultFeatures])
          }),
        )
      }),
    )
  }

  const ordered = [...pkgs.values()].filter((p) => enabledDeps.has(p.id))
  const packages: unknown[] = []
  const nodes: unknown[] = []
  for (const p of ordered) {
    packages.push({
      name: p.name,
      version: p.version,
      id: p.id,
      license: null,
      license_file: null,
      description: null,
      source: p.source,
      dependencies: [],
      targets: p.targets,
      features: p.features,
      manifest_path: `${p.dir}/Cargo.toml`,
      metadata: null,
      publish: null,
      authors: [],
      categories: [],
      keywords: [],
      readme: null,
      repository: null,
      homepage: null,
      documentation: null,
      edition: p.edition,
      links: null,
      default_run: null,
      rust_version: null,
    })
    const deps = [...(enabledDeps.get(p.id) ?? new Map<string, Pkg>()).entries()]
      .map(([key, target]) => {
        const decl = p.deps.find((d) => d.key === key)
        const lib = target.targets.find((t: CargoTarget) => t.kind[0] === 'lib' || t.kind[0] === 'proc-macro')
        if (!lib) return null
        const name = key !== target.name ? libName(key) : lib.name
        return { name, pkg: target.id, dep_kinds: [{ kind: decl?.kind === 'build' ? 'build' : null, target: null }] }
      })
      .filter(Boolean)
    nodes.push({ id: p.id, dependencies: [...new Set(deps.map((d) => d!.pkg))], deps, features: [...(features.get(p.id) ?? [])].sort() })
  }
  for (let i = 0; packages.length < PAD_TOTAL; i++) {
    const name = `pocket-review-pad-${String(i).padStart(4, '0')}`
    const dir = `${PAD}/${name}`
    const id = `path+file://${dir}#${name}@0.0.0`
    writes[`${dir}/Cargo.toml`] = `[package]\nname = "${name}"\nversion = "0.0.0"\nedition = "2021"\n`
    writes[`${dir}/src/lib.rs`] = ''
    packages.push({
      name,
      version: '0.0.0',
      id,
      license: null,
      license_file: null,
      description: null,
      source: null,
      dependencies: [],
      targets: [{ kind: ['lib'], crate_types: ['lib'], name: libName(name), src_path: `${dir}/src/lib.rs`, edition: '2021', doc: true, doctest: false, test: false }],
      features: {},
      manifest_path: `${dir}/Cargo.toml`,
      metadata: null,
      publish: null,
      authors: [],
      categories: [],
      keywords: [],
      readme: null,
      repository: null,
      homepage: null,
      documentation: null,
      edition: '2021',
      links: null,
      default_run: null,
      rust_version: null,
    })
    nodes.push({ id, dependencies: [], deps: [], features: [] })
  }
  const members = ordered.filter((p) => p.member).map((p) => p.id)
  const metadata = {
    packages,
    workspace_members: members,
    workspace_default_members: members,
    resolve: { nodes, root: rootManifest.package ? (members[0] ?? null) : null },
    target_directory: `${WORK}/target`,
    build_directory: `${WORK}/target`,
    version: 1,
    workspace_root: WORK,
    metadata: null,
  }
  const memberInfo = allMembers.map((p) => ({ dir: joinPath(root, p.dir.slice(WORK.length + 1)), included: enabledDeps.has(p.id) }))
  return { metadata, writes, missing: [...new Set(missing)], memberDirs: memberInfo, members: allMembers.length, focused: roots.length }
}

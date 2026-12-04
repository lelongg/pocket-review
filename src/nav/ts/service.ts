import ts from 'typescript-js'
import { joinPath, langForPath } from '../engine/paths.ts'
import type { PeekResult, RefGroup, RefHit, Side, SymbolKind } from '../protocol.ts'
import type { TsDefinition, TsLoc, TsPosition, TsReferences, TsScope } from './messages.ts'
import { lockVersions, NpmClient, splitPackage } from './npm.ts'

export type ReadRepo = (side: Side, paths: string[]) => Promise<(string | null)[]>

type MatchFiles = (
  path: string,
  extensions: readonly string[] | undefined,
  excludes: readonly string[] | undefined,
  includes: readonly string[] | undefined,
  useCaseSensitiveFileNames: boolean,
  currentDirectory: string,
  depth: number | undefined,
  getFileSystemEntries: (path: string) => { files: readonly string[]; directories: readonly string[] },
  realpath: (path: string) => string,
) => string[]

const internals = ts as unknown as {
  libMap: Map<string, string>
  matchFiles: MatchFiles
  getTokenAtPosition(sf: ts.SourceFile, pos: number): ts.Node
}

const LIB_DIR = '/__lib/'
const LIB_DISPLAY = 'node_modules/typescript/lib/'
const MAX_BYTES = 96 * 1024 * 1024
const MAX_ROUNDS = 60
const MAX_DTS_ROOTS = 40
const MAX_ROOTS = 800
const MAX_REFS = 400
const LOCKS = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock']
const TS_EXT = /\.(d\.)?[cm]?[tj]sx?$/

type Pkg =
  | { kind: 'npm'; name: string; version: string; files: Set<string>; dirs: Set<string>; deps: Record<string, string> }
  | { kind: 'workspace'; dir: string }
  | { kind: 'absent' }

interface Misses {
  repo: Set<string>
  pkgs: Set<string>
  npm: Set<string>
  libs: Set<string>
}

const newMisses = (): Misses => ({ repo: new Set(), pkgs: new Set(), npm: new Set(), libs: new Set() })

type Where =
  | { at: 'lib'; name: string }
  | { at: 'npm'; name: string; sub: string }
  | { at: 'repo'; path: string }
  | { at: 'none' }

function where(p: string): Where {
  if (p.startsWith(LIB_DIR)) return { at: 'lib', name: p.slice(LIB_DIR.length) }
  if (p.startsWith('/node_modules/')) {
    const s = splitPackage(p.slice('/node_modules/'.length))
    return s && !s.name.endsWith('node_modules') ? { at: 'npm', ...s } : { at: 'none' }
  }
  const path = p.replace(/^\/+/, '').replace(/\/+$/, '')
  if (path === 'node_modules' || path.includes('/node_modules/') || path.endsWith('/node_modules') || path.startsWith('node_modules/')) return { at: 'none' }
  return { at: 'repo', path }
}

function libYear(name: string): number {
  const m = name.match(/^lib\.es(5|6|20\d\d|next)\b/)
  if (!m) return 0
  return m[1] === 'next' ? 9999 : m[1] === '5' ? 2009 : m[1] === '6' ? 2015 : Number(m[1])
}

function libChain(name: string): string[] {
  const year = libYear(name)
  if (!year) return []
  const all = new Set(internals.libMap.values())
  return [...all].filter((f) => {
    const y = libYear(f)
    return (y && y <= year && !f.includes('.full.')) || (year >= 2015 && f.startsWith('lib.decorators'))
  })
}

function parentDirs(path: string, into: Set<string>) {
  let i = path.lastIndexOf('/')
  while (i > 0) {
    const d = path.slice(0, i)
    if (into.has(d)) break
    into.add(d)
    i = d.lastIndexOf('/')
  }
}

function listingDirs(files: Set<string>): Set<string> {
  const dirs = new Set<string>()
  for (const f of files) parentDirs(f, dirs)
  return dirs
}

class SideFs {
  side: Side
  paths = new Set<string>()
  dirs = new Set<string>([''])
  children = new Map<string, { files: string[]; directories: string[] }>()
  repo = new Map<string, string | null>()
  pkgs = new Map<string, Pkg>()
  locked = new Map<string, string>()
  declared = new Map<string, string>()
  workspaces = new Map<string, string>()
  manifests: Promise<void> | null = null
  configs = new Map<string, ts.ParsedCommandLine | null>()
  hasTree = false

  constructor(side: Side) {
    this.side = side
  }

  setTree(paths: string[]) {
    this.paths = new Set(paths)
    this.dirs = new Set([''])
    for (const p of paths) parentDirs(p, this.dirs)
    this.children.clear()
    this.hasTree = true
  }

  entries(dir: string) {
    if (!this.children.size) {
      for (const p of this.paths) {
        const i = p.lastIndexOf('/')
        this.child(i < 0 ? '' : p.slice(0, i)).files.push(p.slice(i + 1))
      }
      for (const d of this.dirs) {
        if (!d) continue
        const i = d.lastIndexOf('/')
        this.child(i < 0 ? '' : d.slice(0, i)).directories.push(d.slice(i + 1))
      }
    }
    return this.children.get(dir) ?? { files: [], directories: [] }
  }

  private child(dir: string) {
    let c = this.children.get(dir)
    if (!c) this.children.set(dir, (c = { files: [], directories: [] }))
    return c
  }
}

interface Project {
  key: string
  fs: SideFs
  options: ts.CompilerOptions
  roots: Set<string>
  rootsVersion: number
  ls: ts.LanguageService
  used: number
}

const KINDS = new Map<string, SymbolKind>([
  [ts.ScriptElementKind.scriptElement, 'file'],
  [ts.ScriptElementKind.moduleElement, 'module'],
  [ts.ScriptElementKind.externalModuleName, 'module'],
  [ts.ScriptElementKind.classElement, 'class'],
  [ts.ScriptElementKind.localClassElement, 'class'],
  [ts.ScriptElementKind.interfaceElement, 'interface'],
  [ts.ScriptElementKind.typeElement, 'type'],
  [ts.ScriptElementKind.typeParameterElement, 'type'],
  [ts.ScriptElementKind.enumElement, 'enum'],
  [ts.ScriptElementKind.enumMemberElement, 'variant'],
  [ts.ScriptElementKind.variableElement, 'variable'],
  [ts.ScriptElementKind.localVariableElement, 'variable'],
  [ts.ScriptElementKind.letElement, 'variable'],
  [ts.ScriptElementKind.variableUsingElement, 'variable'],
  [ts.ScriptElementKind.variableAwaitUsingElement, 'variable'],
  [ts.ScriptElementKind.constElement, 'const'],
  [ts.ScriptElementKind.functionElement, 'function'],
  [ts.ScriptElementKind.localFunctionElement, 'function'],
  [ts.ScriptElementKind.memberFunctionElement, 'method'],
  [ts.ScriptElementKind.constructorImplementationElement, 'method'],
  [ts.ScriptElementKind.callSignatureElement, 'method'],
  [ts.ScriptElementKind.constructSignatureElement, 'method'],
  [ts.ScriptElementKind.indexSignatureElement, 'property'],
  [ts.ScriptElementKind.memberGetAccessorElement, 'property'],
  [ts.ScriptElementKind.memberSetAccessorElement, 'property'],
  [ts.ScriptElementKind.memberVariableElement, 'property'],
  [ts.ScriptElementKind.memberAccessorVariableElement, 'property'],
  [ts.ScriptElementKind.jsxAttribute, 'property'],
  [ts.ScriptElementKind.parameterElement, 'parameter'],
  [ts.ScriptElementKind.alias, 'import'],
  [ts.ScriptElementKind.directory, 'file'],
])

const DEFAULT_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.ReactJSX,
  strict: true,
  esModuleInterop: true,
  resolveJsonModule: true,
  allowImportingTsExtensions: true,
  allowArbitraryExtensions: true,
}

export function displayPath(fileName: string): string {
  if (fileName.startsWith(LIB_DIR)) return LIB_DISPLAY + fileName.slice(LIB_DIR.length)
  return fileName.replace(/^\/+/, '')
}

function vfsPath(display: string): string {
  if (display.startsWith(LIB_DISPLAY) && /^lib\.[\w.-]*d\.ts$/.test(display.slice(LIB_DISPLAY.length))) return LIB_DIR + display.slice(LIB_DISPLAY.length)
  return '/' + display
}

function isRepoFile(fileName: string): boolean {
  return where(fileName).at === 'repo'
}

function textLine(text: string, line: number): string {
  let start = 0
  for (let i = 0; i < line; i++) {
    const n = text.indexOf('\n', start)
    if (n < 0) return ''
    start = n + 1
  }
  const end = text.indexOf('\n', start)
  return text.slice(start, end < 0 ? text.length : end).replace(/\r$/, '')
}

export class Service {
  private readRepo: ReadRepo
  private npm: NpmClient
  private sides: Record<Side, SideFs> = { LEFT: new SideFs('LEFT'), RIGHT: new SideFs('RIGHT') }
  private npmText = new Map<string, string | null>()
  private libText = new Map<string, string | null>()
  private bytes = 0
  private misses = newMisses()
  private dataVersion = 0
  private projects = new Map<string, Project>()
  private registry = ts.createDocumentRegistry(true, '/')
  private clock = 0

  constructor(readRepo: ReadRepo, npm: NpmClient) {
    this.readRepo = readRepo
    this.npm = npm
  }

  reset(npm?: NpmClient) {
    for (const p of this.projects.values()) p.ls.dispose()
    this.projects.clear()
    this.sides = { LEFT: new SideFs('LEFT'), RIGHT: new SideFs('RIGHT') }
    this.registry = ts.createDocumentRegistry(true, '/')
    if (npm) this.npm = npm
    if (this.bytes > MAX_BYTES / 2) {
      this.npmText.clear()
      this.bytes = 0
    }
    this.dataVersion++
  }

  setTree(side: Side, paths: string[]) {
    const fs = this.sides[side]
    if (fs.hasTree) return
    fs.setTree(paths)
  }

  stats() {
    return { rounds: this.rounds, bytes: this.bytes, npmFiles: this.npmText.size, projects: this.projects.size }
  }

  private account(text: string | null) {
    if (text) this.bytes += text.length * 2
  }

  private full() {
    return this.bytes > MAX_BYTES
  }

  private pkgFor(fs: SideFs, name: string): Pkg | undefined {
    const pkg = fs.pkgs.get(name)
    if (!pkg && !fs.pkgs.has(name)) this.misses.pkgs.add(name)
    return pkg
  }

  private exists(fs: SideFs, p: string): boolean {
    const w = where(p)
    switch (w.at) {
      case 'lib':
        return /^lib\.[\w.-]*d\.ts$/.test(w.name) && this.libText.get(w.name) !== null
      case 'npm': {
        if (!w.sub) return false
        const pkg = this.pkgFor(fs, w.name)
        if (!pkg || pkg.kind === 'absent') return false
        if (pkg.kind === 'workspace') return fs.paths.has(pkg.dir ? `${pkg.dir}/${w.sub}` : w.sub)
        return pkg.files.has(w.sub) && this.npmText.get(`${pkg.name}@${pkg.version}/${w.sub}`) !== null
      }
      case 'repo':
        return fs.paths.has(w.path) && fs.repo.get(w.path) !== null
      default:
        return false
    }
  }

  private dirExists(fs: SideFs, p: string): boolean {
    const d = p.replace(/\/+$/, '') || '/'
    if (d === '/' || d === '/node_modules' || d === '/node_modules/@types' || d + '/' === LIB_DIR) return true
    if (/^\/node_modules\/@[^/]+$/.test(d)) return true
    const w = where(d)
    if (w.at === 'npm') {
      const pkg = this.pkgFor(fs, w.name)
      if (!pkg || pkg.kind === 'absent') return false
      if (pkg.kind === 'workspace') return fs.dirs.has(pkg.dir ? (w.sub ? `${pkg.dir}/${w.sub}` : pkg.dir) : w.sub)
      return !w.sub || pkg.dirs.has(w.sub)
    }
    return w.at === 'repo' && fs.dirs.has(w.path)
  }

  private read(fs: SideFs, p: string): string | undefined {
    const w = where(p)
    switch (w.at) {
      case 'lib': {
        const t = this.libText.get(w.name)
        if (t === undefined) this.misses.libs.add(w.name)
        return t ?? undefined
      }
      case 'npm': {
        const pkg = this.pkgFor(fs, w.name)
        if (!pkg || pkg.kind === 'absent') return undefined
        if (pkg.kind === 'workspace') return this.read(fs, '/' + (pkg.dir ? `${pkg.dir}/${w.sub}` : w.sub))
        if (!pkg.files.has(w.sub)) return undefined
        const key = `${pkg.name}@${pkg.version}/${w.sub}`
        const t = this.npmText.get(key)
        if (t === undefined) this.misses.npm.add(key)
        return t ?? undefined
      }
      case 'repo': {
        if (!fs.paths.has(w.path)) return undefined
        const t = fs.repo.get(w.path)
        if (t === undefined) this.misses.repo.add(w.path)
        return t ?? undefined
      }
      default:
        return undefined
    }
  }

  private directories(fs: SideFs, p: string): string[] {
    const d = p.replace(/\/+$/, '')
    if (d === '/node_modules/@types') return [...fs.declared.keys()].filter((n) => n.startsWith('@types/')).map((n) => n.slice(7))
    const w = where(d)
    if (w.at === 'repo') return [...fs.entries(w.path).directories]
    return []
  }

  private realpath(fs: SideFs, p: string): string {
    const w = where(p)
    if (w.at === 'npm') {
      const pkg = fs.pkgs.get(w.name)
      if (pkg?.kind === 'workspace') return '/' + [pkg.dir, w.sub].filter(Boolean).join('/')
    }
    return p
  }

  private readDirectory(fs: SideFs, root: string, extensions?: readonly string[], excludes?: readonly string[], includes?: readonly string[], depth?: number) {
    return internals.matchFiles(root, extensions, excludes, includes, true, '/', depth, (dir) => {
      const w = where(dir)
      if (w.at !== 'repo') return { files: [], directories: [] }
      return fs.entries(w.path)
    }, (x) => x)
  }

  private async loadManifests(fs: SideFs) {
    fs.manifests ??= (async () => {
      const manifests = [...fs.paths]
        .filter((p) => (p === 'package.json' || p.endsWith('/package.json')) && where('/' + p).at === 'repo')
        .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
        .slice(0, 120)
      const locks = [...fs.paths]
        .filter((p) => LOCKS.some((l) => p === l || p.endsWith('/' + l)) && p.split('/').length <= 3 && where('/' + p).at === 'repo')
        .sort((a, b) => a.split('/').length - b.split('/').length)
        .slice(0, 3)
      const texts = await this.readRepo(fs.side, [...manifests, ...locks])
      manifests.forEach((path, i) => {
        const text = texts[i]
        fs.repo.set(path, text)
        this.account(text)
        if (!text) return
        try {
          const json = JSON.parse(text) as Record<string, unknown>
          const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
          if (dir && typeof json.name === 'string' && !fs.workspaces.has(json.name)) fs.workspaces.set(json.name, dir)
          for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
            const deps = json[field]
            if (!deps || typeof deps !== 'object') continue
            for (const [name, spec] of Object.entries(deps as Record<string, string>)) if (!fs.declared.has(name)) fs.declared.set(name, String(spec))
          }
        } catch {
          return
        }
      })
      locks.forEach((path, i) => {
        const text = texts[manifests.length + i]
        if (!text) return
        for (const [name, version] of lockVersions(path, text)) if (!fs.locked.has(name)) fs.locked.set(name, version)
      })
    })()
    return fs.manifests
  }

  private specFor(fs: SideFs, name: string): string {
    const locked = fs.locked.get(name)
    if (locked) return locked
    const declared = fs.declared.get(name)
    if (declared) return declared
    for (const pkg of fs.pkgs.values()) if (pkg.kind === 'npm' && pkg.deps[name]) return pkg.deps[name]
    return 'latest'
  }

  private installable(fs: SideFs, name: string): boolean {
    if (fs.workspaces.has(name)) return true
    if (fs.locked.size < Math.min(fs.declared.size, 20) / 2) return true
    return fs.locked.has(name) || fs.declared.has(name)
  }

  private async loadPackage(fs: SideFs, name: string): Promise<Pkg> {
    const ws = fs.workspaces.get(name)
    if (ws !== undefined) return { kind: 'workspace', dir: ws }
    if (this.full() || name.endsWith('/node_modules') || !this.installable(fs, name)) return { kind: 'absent' }
    let real = name
    let spec = this.specFor(fs, name)
    const alias = spec.match(/^npm:((?:@[^@/]+\/)?[^@]+)(?:@(.*))?$/)
    if (alias) {
      real = alias[1]
      spec = alias[2] || 'latest'
    }
    if (/^(workspace|file|link|portal|git|github|https?|catalog):|\//.test(spec)) spec = 'latest'
    let version = await this.npm.resolve(real, spec)
    if (!version && spec !== 'latest') version = await this.npm.resolve(real, 'latest')
    if (!version) return { kind: 'absent' }
    const [listing, manifest] = await Promise.all([this.npm.listing(real, version), this.npmFile(`${real}@${version}/package.json`)])
    if (!listing) return { kind: 'absent' }
    const files = new Set([...listing.files].filter((f) => !f.includes('node_modules/')))
    let deps: Record<string, string> = {}
    try {
      const json = JSON.parse(manifest ?? '{}') as Record<string, Record<string, string> | undefined>
      deps = { ...json.peerDependencies, ...json.optionalDependencies, ...json.dependencies }
    } catch {
      deps = {}
    }
    return { kind: 'npm', name: real, version, files, dirs: listingDirs(files), deps }
  }

  private npmFile(key: string): Promise<string | null> {
    const hit = this.npmText.get(key)
    if (hit !== undefined) return Promise.resolve(hit)
    if (this.full()) {
      this.npmText.set(key, null)
      return Promise.resolve(null)
    }
    const at = key.indexOf('@', 1)
    const slash = key.indexOf('/', at)
    return this.npm
      .file(key.slice(0, at), key.slice(at + 1, slash), key.slice(slash + 1))
      .catch(() => null)
      .then((t) => {
        if (!this.npmText.has(key)) {
          this.npmText.set(key, t)
          this.account(t)
        }
        return t
      })
  }

  private async fetchMisses(fs: SideFs) {
    const m = this.misses
    this.misses = newMisses()
    const waves: Promise<unknown>[] = []
    const asked = { repo: new Set<string>(), pkgs: new Set<string>(), npm: new Set<string>(), libs: new Set<string>() }
    let repoBatch: string[] = []

    const wantLib = (name: string, chain = true) => {
      if (asked.libs.has(name) || this.libText.has(name)) return
      asked.libs.add(name)
      if (chain) for (const dep of libChain(name)) wantLib(dep, false)
      waves.push(
        this.npm
          .file('typescript', ts.version, `lib/${name}`)
          .catch(() => null)
          .then((t) => {
            this.libText.set(name, t)
            this.account(t)
            if (t) scan(t, { kind: 'lib' })
          }),
      )
    }
    const wantNpm = (key: string) => {
      if (asked.npm.has(key) || this.npmText.has(key)) return
      asked.npm.add(key)
      const slash = key.indexOf('/', key.indexOf('@', 1))
      const pkgKey = key.slice(0, slash)
      waves.push(
        this.npmFile(key).then((t) => {
          const pkg = [...fs.pkgs.values()].find((p) => p.kind === 'npm' && `${p.name}@${p.version}` === pkgKey)
          if (t && pkg?.kind === 'npm') scan(t, { kind: 'npm', pkg, sub: key.slice(slash + 1) })
        }),
      )
    }
    const wantRepo = (path: string) => {
      if (asked.repo.has(path) || fs.repo.has(path) || !fs.paths.has(path)) return
      asked.repo.add(path)
      repoBatch.push(path)
    }
    const wantPkg = (name: string, sub?: string) => {
      const loaded = fs.pkgs.get(name)
      if (loaded?.kind === 'npm' && sub !== undefined) {
        const entry = this.entry(loaded, sub)
        if (entry) wantNpm(`${loaded.name}@${loaded.version}/${entry}`)
      }
      if (asked.pkgs.has(name) || loaded) return
      asked.pkgs.add(name)
      fs.pkgs.set(name, { kind: 'absent' })
      waves.push(
        this.loadPackage(fs, name)
          .catch((): Pkg => ({ kind: 'absent' }))
          .then((pkg) => {
            fs.pkgs.set(name, pkg)
            const entry = pkg.kind === 'npm' && sub !== undefined ? this.entry(pkg, sub) : null
            if (entry && pkg.kind === 'npm') wantNpm(`${pkg.name}@${pkg.version}/${entry}`)
          }),
      )
    }
    const wantBare = (spec: string) => {
      if (spec.startsWith('node:') || spec.startsWith('/') || spec.includes(':')) return
      const split = splitPackage(spec)
      if (!split) return
      if (fs.pkgs.has(split.name) || this.installable(fs, split.name)) wantPkg(split.name, split.sub)
      const types = '@types/' + (split.name.startsWith('@') ? split.name.slice(1).replace('/', '__') : split.name)
      if (fs.locked.has(types) || fs.declared.has(types)) wantPkg(types, split.sub)
    }
    const scan = (text: string, from: { kind: 'lib' } | { kind: 'repo'; path: string } | { kind: 'npm'; pkg: Extract<Pkg, { kind: 'npm' }>; sub: string }) => {
      if (this.full()) return
      const info = ts.preProcessFile(text, true, true)
      for (const l of info.libReferenceDirectives) wantLib(`lib.${l.fileName.toLowerCase()}.d.ts`)
      if (from.kind === 'lib') return
      for (const t of info.typeReferenceDirectives) wantBare(t.fileName)
      const dir = from.kind === 'repo' ? from.path : from.sub
      const base = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : ''
      for (const ref of [...info.importedFiles, ...info.referencedFiles]) {
        const spec = ref.fileName
        if (!spec.startsWith('.')) {
          wantBare(spec)
          continue
        }
        const target = joinPath(base, spec)
        if (target === null) continue
        const stem = target.replace(/\.([cm]?)[jt]sx?$/, '')
        if (from.kind === 'npm') {
          const ext = from.sub.match(/\.d\.([cm]?)ts$/)?.[1] ?? ''
          const pick = [target, `${stem}.d.${ext}ts`, `${stem}.d.ts`, `${target}/index.d.${ext}ts`, `${target}/index.d.ts`].find(
            (c) => from.pkg.files.has(c) && /\.d\.[cm]?ts$/.test(c),
          )
          if (pick) wantNpm(`${from.pkg.name}@${from.pkg.version}/${pick}`)
        } else {
          const pick = [target, `${stem}.ts`, `${stem}.tsx`, `${stem}.d.ts`, `${target}/index.ts`, `${target}/index.tsx`].find((c) => TS_EXT.test(c) && fs.paths.has(c))
          if (pick) wantRepo(pick)
        }
      }
    }

    for (const p of m.repo) wantRepo(p)
    for (const name of m.pkgs) wantPkg(name)
    for (const key of m.npm) wantNpm(key)
    for (const name of m.libs) wantLib(name)
    while (waves.length || repoBatch.length) {
      if (repoBatch.length) {
        const paths = repoBatch
        repoBatch = []
        waves.push(
          this.readRepo(fs.side, paths).then((texts) =>
            paths.forEach((p, i) => {
              const t = this.full() ? null : texts[i]
              fs.repo.set(p, t)
              this.account(t)
              if (t && TS_EXT.test(p)) scan(t, { kind: 'repo', path: p })
            }),
          ),
        )
      }
      const batch = waves.splice(0)
      await Promise.all(batch)
    }
    this.dataVersion++
  }

  private entry(pkg: Extract<Pkg, { kind: 'npm' }>, sub: string): string | null {
    let json: Record<string, unknown> = {}
    try {
      json = JSON.parse(this.npmText.get(`${pkg.name}@${pkg.version}/package.json`) ?? '{}') as Record<string, unknown>
    } catch {
      json = {}
    }
    const dts = (v: unknown): string | null => {
      if (typeof v !== 'string') return null
      const f = v.replace(/^\.\//, '')
      return [f, f.replace(/\.([cm]?)js$/, '.d.$1ts'), `${f}.d.ts`, `${f}/index.d.ts`].find((c) => pkg.files.has(c) && /\.d\.[cm]?ts$/.test(c)) ?? null
    }
    const pick = (v: unknown, depth: number): string | null => {
      if (depth > 5 || !v) return null
      if (typeof v === 'string') return dts(v)
      if (Array.isArray(v)) return v.map((x) => pick(x, depth + 1)).find(Boolean) ?? null
      if (typeof v !== 'object') return null
      const o = v as Record<string, unknown>
      for (const k of ['types', 'import', 'module', 'browser', 'default', 'require', 'node']) {
        const r = k in o ? pick(o[k], depth + 1) : null
        if (r) return r
      }
      return null
    }
    const exp = json.exports
    const key = sub ? `./${sub}` : '.'
    if (exp && typeof exp === 'object' && !Array.isArray(exp)) {
      const o = exp as Record<string, unknown>
      const hasDots = Object.keys(o).some((k) => k.startsWith('.'))
      const r = pick(hasDots ? o[key] : sub ? null : o, 0)
      if (r) return r
    } else if (!sub && exp) {
      const r = pick(exp, 0)
      if (r) return r
    }
    if (sub) return dts(sub)
    return dts(json.types) ?? dts(json.typings) ?? dts(json.main) ?? dts('index.d.ts')
  }

  rounds = 0

  private async settle<T>(fs: SideFs, run: () => T, deadline: number): Promise<T> {
    for (let round = 0; ; round++) {
      this.rounds++
      this.misses = newMisses()
      const out = run()
      const m = this.misses
      if ((!m.repo.size && !m.pkgs.size && !m.npm.size && !m.libs.size) || round >= MAX_ROUNDS || Date.now() > deadline) {
        this.misses = newMisses()
        return out
      }
      await this.fetchMisses(fs)
    }
  }

  private parseHost(fs: SideFs): ts.ParseConfigHost {
    return {
      useCaseSensitiveFileNames: true,
      fileExists: (p) => this.exists(fs, p),
      readFile: (p) => this.read(fs, p),
      readDirectory: (root, ext, exc, inc, depth) => this.readDirectory(fs, root, ext, exc, inc, depth),
    }
  }

  private async config(fs: SideFs, path: string, deadline: number): Promise<ts.ParsedCommandLine | null> {
    if (fs.configs.has(path)) return fs.configs.get(path)!
    const host = this.parseHost(fs)
    const parsed = await this.settle(
      fs,
      () => {
        const file = '/' + path
        const json = ts.readConfigFile(file, (p) => this.read(fs, p))
        if (!json.config) return null
        return ts.parseJsonConfigFileContent(json.config, host, file.slice(0, file.lastIndexOf('/')) || '/', undefined, file)
      },
      deadline,
    )
    fs.configs.set(path, parsed)
    return parsed
  }

  private async configFor(fs: SideFs, path: string, deadline: number): Promise<{ key: string; parsed: ts.ParsedCommandLine | null }> {
    let dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    let found: string | null = null
    for (;;) {
      for (const name of ['tsconfig.json', 'jsconfig.json']) {
        const candidate = dir ? `${dir}/${name}` : name
        if (fs.paths.has(candidate)) {
          found = candidate
          break
        }
      }
      if (found || !dir) break
      dir = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : ''
    }
    if (!found) return { key: '', parsed: null }
    const file = '/' + path
    const first = await this.config(fs, found, deadline)
    if (!first || first.fileNames.includes(file) || !first.projectReferences?.length) return { key: found, parsed: first }
    const queue = first.projectReferences.map((r) => ts.resolveProjectReferencePath(r))
    const seen = new Set<string>([found])
    while (queue.length) {
      const ref = queue.shift()!.replace(/^\/+/, '')
      if (seen.has(ref) || seen.size > 12) continue
      seen.add(ref)
      const parsed = await this.config(fs, ref, deadline)
      if (!parsed) continue
      if (parsed.fileNames.includes(file)) return { key: ref, parsed }
      for (const r of parsed.projectReferences ?? []) queue.push(ts.resolveProjectReferencePath(r))
    }
    return { key: found, parsed: first }
  }

  private async project(side: Side, path: string, deadline: number): Promise<Project> {
    const fs = this.sides[side]
    await this.loadManifests(fs)
    const { key: configKey, parsed } = await this.configFor(fs, path, deadline)
    const key = `${side}:${configKey}`
    let project = this.projects.get(key)
    if (!project) {
      const options: ts.CompilerOptions = { ...(parsed?.options ?? DEFAULT_OPTIONS), allowJs: true, noEmit: true, maxNodeModuleJsDepth: 0 }
      delete options.composite
      delete options.incremental
      delete options.tsBuildInfoFile
      delete options.plugins
      const roots = new Set((parsed?.fileNames ?? []).filter((f) => /\.d\.[cm]?ts$/.test(f) && isRepoFile(f)).slice(0, MAX_DTS_ROOTS))
      const p: Project = { key, fs, options, roots, rootsVersion: 0, used: 0, ls: null as unknown as ts.LanguageService }
      p.ls = ts.createLanguageService(this.lsHost(p), this.registry)
      project = p
      this.projects.set(key, project)
      this.evict()
    }
    project.used = ++this.clock
    return project
  }

  private evict() {
    if (this.projects.size <= 3) return
    const oldest = [...this.projects.values()].sort((a, b) => a.used - b.used)[0]
    oldest.ls.dispose()
    this.projects.delete(oldest.key)
  }

  private lsHost(p: Project): ts.LanguageServiceHost {
    const fs = p.fs
    return {
      getCompilationSettings: () => p.options,
      getScriptFileNames: () => [...p.roots],
      getScriptVersion: () => '1',
      getProjectVersion: () => `${this.dataVersion}:${p.rootsVersion}`,
      getScriptSnapshot: (f) => {
        const t = this.read(fs, f)
        return t === undefined ? undefined : ts.ScriptSnapshot.fromString(t)
      },
      getCurrentDirectory: () => '/',
      getDefaultLibFileName: (o) => LIB_DIR + ts.getDefaultLibFileName(o),
      fileExists: (f) => this.exists(fs, f),
      readFile: (f) => this.read(fs, f),
      directoryExists: (d) => this.dirExists(fs, d),
      getDirectories: (d) => this.directories(fs, d),
      realpath: (f) => this.realpath(fs, f),
      readDirectory: (root, ext, exc, inc, depth) => this.readDirectory(fs, root, ext, exc, inc, depth),
      useCaseSensitiveFileNames: () => true,
    }
  }

  private addRoots(p: Project, paths: string[]) {
    let added = false
    for (const path of paths) {
      const f = '/' + path
      if (p.roots.has(f) || !TS_EXT.test(f)) continue
      if (p.roots.size >= MAX_ROOTS) break
      p.roots.add(f)
      added = true
    }
    if (added) p.rootsVersion++
  }

  private async program(at: TsPosition, extra: string[], budget: number) {
    const deadline = Date.now() + budget
    const p = await this.project(at.side, at.path, deadline)
    this.addRoots(p, [at.path, ...extra])
    const program = await this.settle(p.fs, () => p.ls.getProgram(), deadline)
    const file = '/' + at.path
    const sf = program?.getSourceFile(file)
    if (!program || !sf) return null
    return { p, program, sf, file, pos: this.position(sf, at) }
  }

  private position(sf: ts.SourceFile, at: TsPosition): number {
    const row = Math.max(0, Math.min(at.line - 1, sf.getLineStarts().length - 1))
    const text = textLine(sf.text, row)
    let col = Math.min(at.column, text.length)
    if (at.word && text.slice(col, col + at.word.length) !== at.word) {
      let best = -1
      for (let i = text.indexOf(at.word); i >= 0; i = text.indexOf(at.word, i + 1)) {
        if (i <= at.column && at.column <= i + at.word.length) {
          best = i
          break
        }
        if (best < 0 || Math.abs(i - at.column) < Math.abs(best - at.column)) best = i
      }
      if (best >= 0) col = best
    }
    return sf.getPositionOfLineAndCharacter(row, col)
  }

  private loc(program: ts.Program, fileName: string, span: ts.TextSpan, name: string, kind: string, container: string): TsLoc | null {
    const sf = program.getSourceFile(fileName)
    if (!sf) return null
    const start = sf.getLineAndCharacterOfPosition(span.start)
    const end = sf.getLineAndCharacterOfPosition(span.start + span.length)
    const isFile = (kind === ts.ScriptElementKind.moduleElement || kind === ts.ScriptElementKind.scriptElement) && span.start === 0 && ts.isExternalModule(sf) && span.length === 0
    const lines: string[] = []
    if (!isFile) {
      for (let i = start.line; i < start.line + 3; i++) {
        const l = textLine(sf.text, i)
        if (i > start.line && !l.trim()) break
        lines.push(l.length > 400 ? l.slice(0, 400) : l)
      }
    }
    return {
      path: displayPath(fileName),
      line: start.line + 1,
      column: start.character,
      endColumn: end.line === start.line ? end.character : start.character + name.length,
      name,
      kind: isFile ? 'file' : (KINDS.get(kind) ?? 'variable'),
      container: container && !container.startsWith('"') ? container : undefined,
      snippet: { start: start.line + 1, lines },
    }
  }

  async warm(at: TsPosition, budget: number): Promise<null> {
    await this.program(at, [], budget)
    return null
  }

  async definition(at: TsPosition, budget: number): Promise<TsDefinition | null> {
    const ctx = await this.program(at, [], budget)
    if (!ctx) return null
    const { p, program, file, pos } = ctx
    const defs = p.ls.getDefinitionAtPosition(file, pos) ?? []
    const info = p.ls.getQuickInfoAtPosition(file, pos)
    const definitions: TsLoc[] = []
    const seen = new Set<string>()
    for (const d of defs) {
      const loc = this.loc(program, d.fileName, d.textSpan, d.name, d.kind, d.containerName)
      if (!loc) continue
      const k = `${loc.path}:${loc.line}:${loc.column}`
      if (seen.has(k)) continue
      seen.add(k)
      definitions.push(loc)
    }
    let hover: TsDefinition['hover']
    if (info) {
      const signature = ts.displayPartsToString(info.displayParts)
      const docs = [
        ts.displayPartsToString(info.documentation),
        ...(info.tags ?? []).map((t) => `@${t.name} ${ts.displayPartsToString(t.text)}`.trim()),
      ]
        .filter(Boolean)
        .join('\n')
      if (signature) hover = { signature: signature.slice(0, 4000), docs: docs ? docs.slice(0, 4000) : undefined }
    }
    return { name: definitions[0]?.name ?? at.word, kind: definitions[0]?.kind, definitions, hover }
  }

  async scope(at: TsPosition, budget: number): Promise<TsScope | null> {
    const ctx = await this.program(at, [], budget)
    if (!ctx) return null
    const checker = ctx.program.getTypeChecker()
    const token = internals.getTokenAtPosition(ctx.sf, ctx.pos)
    let sym = checker.getSymbolAtLocation(token)
    const names = new Set<string>()
    if (at.word) names.add(at.word)
    if (!sym) return { local: false, names: [...names] }
    if (sym.flags & ts.SymbolFlags.Alias) {
      names.add(sym.name)
      try {
        sym = checker.getAliasedSymbol(sym)
      } catch {
        return { local: false, names: [...names] }
      }
    }
    names.add(sym.name)
    const parent = (sym as unknown as { parent?: ts.Symbol }).parent
    const decls = sym.declarations ?? []
    const local =
      !parent &&
      decls.length > 0 &&
      decls.every((d) => {
        const sf = d.getSourceFile()
        return isRepoFile(sf.fileName) && ts.isExternalModule(sf) && !(ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Export)
      })
    return { local, names: [...names].filter((n) => /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(n) && n !== 'default') }
  }

  async references(at: TsPosition, extra: string[], budget: number): Promise<TsReferences | null> {
    const ctx = await this.program(at, extra, budget)
    if (!ctx) return null
    const { p, program, file, pos } = ctx
    const symbols = p.ls.findReferences(file, pos) ?? []
    const byPath = new Map<string, RefHit[]>()
    const seen = new Set<string>()
    let total = 0
    let truncated = false
    for (const s of symbols) {
      const own = s.definition.kind !== ts.ScriptElementKind.alias
      for (const r of s.references) {
        if (!isRepoFile(r.fileName)) continue
        const sf = program.getSourceFile(r.fileName)
        if (!sf) continue
        const k = `${r.fileName}:${r.textSpan.start}`
        if (seen.has(k)) continue
        seen.add(k)
        if (total >= MAX_REFS) {
          truncated = true
          break
        }
        const lc = sf.getLineAndCharacterOfPosition(r.textSpan.start)
        const text = textLine(sf.text, lc.line)
        const path = displayPath(r.fileName)
        let hits = byPath.get(path)
        if (!hits) byPath.set(path, (hits = []))
        hits.push({
          line: lc.line + 1,
          column: lc.character,
          endColumn: lc.character + r.textSpan.length,
          text: text.length > 300 ? text.slice(0, 300) : text,
          isDefinition: own && (!!r.isDefinition || (r.fileName === s.definition.fileName && r.textSpan.start === s.definition.textSpan.start)),
        })
        total++
      }
    }
    const groups: RefGroup[] = [...byPath.entries()].map(([path, hits]) => ({ path, hits: hits.sort((a, b) => a.line - b.line || a.column - b.column) }))
    groups.sort((a, b) => Number(b.path === at.path) - Number(a.path === at.path) || a.path.localeCompare(b.path))
    return { groups, total, truncated }
  }

  peek(side: Side, path: string, line: number, before: number, after: number): PeekResult | null {
    if (!path.startsWith('node_modules/')) return null
    const text = this.read(this.sides[side], vfsPath(path))
    this.misses = newMisses()
    if (text === undefined) return null
    const lines = text.split('\n').map((l) => l.replace(/\r$/, ''))
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
    const start = Math.max(1, line - before)
    const end = Math.min(lines.length, line + after)
    return { path, side, lang: langForPath(path), start, lines: lines.slice(start - 1, end), total: lines.length }
  }
}

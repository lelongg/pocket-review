export type Side = 'LEFT' | 'RIGHT'

export type LangId = 'typescript' | 'tsx' | 'javascript' | 'rust' | 'nix' | 'nu'

export type SymbolKind =
  | 'function'
  | 'method'
  | 'class'
  | 'struct'
  | 'enum'
  | 'variant'
  | 'trait'
  | 'interface'
  | 'type'
  | 'const'
  | 'static'
  | 'variable'
  | 'parameter'
  | 'field'
  | 'property'
  | 'module'
  | 'namespace'
  | 'macro'
  | 'impl'
  | 'import'
  | 'attribute'
  | 'command'
  | 'alias'
  | 'file'

export interface TapRequest {
  path: string
  side: Side
  line: number
  column: number
  word: string
}

export interface Snippet {
  start: number
  lines: string[]
}

export interface Loc {
  side: Side
  path: string
  line: number
  column: number
  endColumn: number
  name: string
  kind: SymbolKind
  container?: string
  snippet: Snippet
}

export type ResolutionVia = 'local' | 'file' | 'import' | 'member' | 'index' | 'path' | 'lsp'

export interface RefTarget {
  name: string
  side: Side
  lang: LangId
  local?: { path: string; line: number; column: number }
  at?: { path: string; line: number; column: number }
}

export interface Hover {
  path?: string
  signature: string
  docs?: string
}

export interface Resolution {
  name: string
  kind?: SymbolKind
  lang: LangId
  precise: boolean
  via: ResolutionVia | null
  definitions: Loc[]
  candidates: Loc[]
  partial: boolean
  target: RefTarget
  hover?: Hover
}

export interface RefHit {
  line: number
  column: number
  endColumn: number
  text: string
  isDefinition: boolean
}

export interface RefGroup {
  path: string
  hits: RefHit[]
}

export interface References {
  groups: RefGroup[]
  total: number
  truncated: boolean
  partial: boolean
}

export interface PeekResult {
  path: string
  side: Side
  lang: LangId | null
  start: number
  lines: string[]
  total: number
}

export interface ChangedFile {
  filename: string
  previous_filename?: string
  status: string
}

export interface IndexProgress {
  side: Side
  indexed: number
  total: number
  running: boolean
  error?: string
}

export type WarmMode = 'full' | 'cached' | 'off'

export type EngineState = 'download' | 'starting' | 'indexing' | 'ready' | 'failed'

export interface EngineStatus {
  id: string
  label: string
  langs: LangId[]
  state: EngineState
  loaded?: number
  total?: number
  detail?: string
}

export interface InitParams {
  token: string | null
  owner: string
  repo: string
  headSha: string
  baseSha: string
  changed: ChangedFile[]
  warm?: WarmMode
}

export type WorkerRequest =
  | { id: number; type: 'init'; params: InitParams }
  | { id: number; type: 'changed'; changed: ChangedFile[] }
  | { id: number; type: 'resolve'; tap: TapRequest; wordOnly?: boolean }
  | { id: number; type: 'references'; target: RefTarget }
  | { id: number; type: 'peek'; side: Side; path: string; line: number; before: number; after: number }
  | { id: number; type: 'crawl'; side: Side }

export type WorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string }
  | { type: 'progress'; progress: IndexProgress }
  | { type: 'engine'; status: EngineStatus }

import type { Hover, PeekResult, RefGroup, Side, SymbolKind } from '../protocol.ts'
import type { NpmEndpoints } from './npm.ts'

export interface TsLoc {
  path: string
  line: number
  column: number
  endColumn: number
  name: string
  kind: SymbolKind
  container?: string
  snippet: { start: number; lines: string[] }
}

export interface TsPosition {
  side: Side
  path: string
  line: number
  column: number
  word: string
}

export interface TsDefinition {
  name: string
  kind?: SymbolKind
  definitions: TsLoc[]
  hover?: Hover
}

export interface TsScope {
  local: boolean
  names: string[]
}

export interface TsReferences {
  groups: RefGroup[]
  total: number
  truncated: boolean
}

export type TsRequest =
  | { id: number; type: 'reset'; endpoints?: NpmEndpoints }
  | { id: number; type: 'tree'; side: Side; paths: string[] }
  | ({ id: number; type: 'warm' } & TsPosition)
  | ({ id: number; type: 'definition' } & TsPosition)
  | ({ id: number; type: 'scope' } & TsPosition)
  | ({ id: number; type: 'references'; extra: string[] } & TsPosition)
  | { id: number; type: 'peek'; side: Side; path: string; line: number; before: number; after: number }
  | { type: 'files'; reqId: number; texts: (string | null)[] }

export type TsResponse =
  | { id: number; ok: true; result: TsDefinition | TsScope | TsReferences | PeekResult | null }
  | { id: number; ok: false; error: string }
  | { type: 'read'; reqId: number; side: Side; paths: string[] }

import type { LspProgress } from '../../lsp/types.ts'

export type WorkerRequest =
  | { t: 'start'; base: string; bundles: string[]; writes: Record<string, string | Uint8Array>; cached?: ArrayBuffer }
  | { t: 'lsp'; msg: unknown }
  | { t: 'read'; rid: number; path: string }
  | { t: 'stderr'; rid: number }
  | { t: 'pack'; rid: number }

export type WorkerEvent =
  | { t: 'started' }
  | { t: 'failed'; error: string }
  | { t: 'progress'; progress: LspProgress }
  | { t: 'msg'; msg: unknown }
  | { t: 'note'; text: string }
  | { t: 'reply'; rid: number; result: unknown }

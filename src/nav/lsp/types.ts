export interface BundleRef {
  name: string
  mount: string
}

export interface ArchiveMount {
  mount: string
  data?: ArrayBuffer
  bundle?: string
}

export interface LspServerSpec {
  id: string
  bundles: BundleRef[]
  cmd: string
  args: string[]
  env?: Record<string, string>
  cwd?: string
  files?: Record<string, string | Uint8Array>
  archives?: ArchiveMount[]
  writes?: Record<string, string | Uint8Array>
  memoryMiB?: number
}

export type LspStage = 'download' | 'boot' | 'unpack' | 'start' | 'ready'

export interface LspProgress {
  stage: LspStage
  name?: string
  loaded?: number
  total?: number
}

export interface LspExit {
  code: number | null
  stderr: string
}

export interface LspConnection {
  request<T = unknown>(method: string, params: unknown, opts?: { timeoutMs?: number }): Promise<T>
  notify(method: string, params: unknown): void
  onNotification(fn: (method: string, params: unknown) => void): () => void
  onRequest(method: string, fn: (params: unknown) => unknown): void
  writeFile(path: string, data: string | Uint8Array): Promise<void>
  readFile(path: string): Promise<Uint8Array | null>
  stderr(): Promise<string>
  exited: Promise<LspExit>
  dispose(): void
}

export interface BundleIndex {
  tag: string
  bundles: Record<string, { sha256: string; size: number; parts: { url: string; size: number }[] }>
}

export type HostRequest =
  | { t: 'start'; sid: number; spec: LspServerSpec; base: string }
  | { t: 'send'; sid: number; msg: unknown }
  | { t: 'stop'; sid: number }
  | { t: 'write'; rid: number; path: string; data: string | Uint8Array }
  | { t: 'read'; rid: number; path: string }
  | { t: 'support'; rid: number }
  | { t: 'stderr'; rid: number; sid: number }
  | { t: 'exec'; rid: number; cmd: string; args: string[] }
  | { t: 'pack'; rid: number; path: string }

export type HostEvent =
  | { t: 'started'; sid: number }
  | { t: 'failed'; sid: number; error: string }
  | { t: 'msg'; sid: number; msg: unknown }
  | { t: 'exit'; sid: number; exit: LspExit }
  | { t: 'progress'; sid: number; progress: LspProgress }
  | { t: 'reply'; rid: number; ok: boolean; result?: unknown; error?: string }

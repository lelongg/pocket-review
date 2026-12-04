import { ConsoleStdout, Directory, File, OpenFile, PreopenDirectory, WASI, type Inode } from '@bjorn3/browser_wasi_shim'

export interface GlancerExports {
  memory: WebAssembly.Memory
  rg_alloc(len: number): number
  rg_call(ptr: number, len: number): bigint
}

export interface GlancerInstance {
  call<T = unknown>(request: Record<string, unknown>): T
  memoryBytes(): number
}

export class GlancerError extends Error {}

export function dir(entries: Map<string, Inode> = new Map()): Directory {
  return new Directory(entries)
}

export function child(root: Directory, path: string, create: boolean): Inode | null {
  let node: Inode = root
  for (const part of path.split('/').filter(Boolean)) {
    if (!(node instanceof Directory)) return null
    let next: Inode | undefined = node.contents.get(part)
    if (!next) {
      if (!create) return null
      next = new Directory(new Map())
      node.contents.set(part, next)
    }
    node = next
  }
  return node
}

export function writeFile(root: Directory, path: string, data: Uint8Array | string) {
  const parts = path.split('/').filter(Boolean)
  const name = parts.pop()
  if (!name) return
  const parent = child(root, parts.join('/'), true)
  if (!(parent instanceof Directory)) return
  const file = new File(new ArrayBuffer(0))
  file.data = typeof data === 'string' ? new TextEncoder().encode(data) : data
  parent.contents.set(name, file)
}

export function readFile(root: Directory, path: string): Uint8Array | null {
  const node = child(root, path, false)
  return node instanceof File ? node.data : null
}

export function* walk(root: Directory, prefix = ''): Generator<[string, Uint8Array]> {
  for (const [name, node] of [...root.contents.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const path = prefix ? `${prefix}/${name}` : name
    if (node instanceof Directory) yield* walk(node, path)
    else if (node instanceof File) yield [path, node.data]
  }
}

export async function instantiate(module: WebAssembly.Module, mounts: Record<string, Directory>, log: (line: string) => void = () => undefined): Promise<GlancerInstance> {
  const wasi = new WASI(
    [],
    [],
    [
      new OpenFile(new File([])),
      ConsoleStdout.lineBuffered(log),
      ConsoleStdout.lineBuffered(log),
      ...Object.entries(mounts).map(([path, d]) => new PreopenDirectory(path, d.contents)),
    ],
    { debug: false },
  )
  const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: wasi.wasiImport })
  wasi.initialize(instance as unknown as { exports: { memory: WebAssembly.Memory; _initialize?: () => unknown } })
  const ex = instance.exports as unknown as GlancerExports
  return {
    call<T>(request: Record<string, unknown>): T {
      const bytes = new TextEncoder().encode(JSON.stringify(request))
      const ptr = ex.rg_alloc(bytes.length)
      new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes)
      const packed = ex.rg_call(ptr, bytes.length)
      const at = Number(packed >> 32n)
      const len = Number(packed & 0xffffffffn)
      const reply = JSON.parse(new TextDecoder().decode(new Uint8Array(ex.memory.buffer, at, len))) as { result?: T; error?: string }
      if (reply.error !== undefined) throw new GlancerError(reply.error)
      return reply.result as T
    },
    memoryBytes: () => ex.memory.buffer.byteLength,
  }
}

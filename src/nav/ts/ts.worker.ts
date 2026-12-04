import type { Side } from '../protocol.ts'
import type { TsRequest, TsResponse } from './messages.ts'
import { NpmClient } from './npm.ts'
import { Service } from './service.ts'

const post = (msg: TsResponse) => (self as unknown as Worker).postMessage(msg)
const reads = new Map<number, (texts: (string | null)[]) => void>()
let seq = 0

const readRepo = (side: Side, paths: string[]) =>
  new Promise<(string | null)[]>((resolve) => {
    const reqId = ++seq
    reads.set(reqId, resolve)
    post({ type: 'read', reqId, side, paths })
  })

const service = new Service(readRepo, new NpmClient())
let queue: Promise<unknown> = Promise.resolve()

async function handle(req: Exclude<TsRequest, { type: 'files' }>) {
  switch (req.type) {
    case 'reset':
      service.reset(new NpmClient(req.endpoints))
      return null
    case 'tree':
      service.setTree(req.side, req.paths)
      return null
    case 'warm':
      return service.warm(req, 60000)
    case 'definition':
      return service.definition(req, 20000)
    case 'scope':
      return service.scope(req, 20000)
    case 'references':
      return service.references(req, req.extra, 40000)
    case 'peek':
      return service.peek(req.side, req.path, req.line, req.before, req.after)
  }
}

self.onmessage = (e: MessageEvent<TsRequest>) => {
  const req = e.data
  if (req.type === 'files') {
    reads.get(req.reqId)?.(req.texts)
    reads.delete(req.reqId)
    return
  }
  const run = queue.then(() => handle(req))
  queue = run.catch(() => undefined)
  run.then(
    (result) => post({ id: req.id, ok: true, result }),
    (err) => post({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) }),
  )
}

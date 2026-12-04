import type { EngineState, EngineStatus, LangId } from '../protocol.ts'
import type { ProviderHost } from './provider.ts'

export interface StageProgress {
  stage: string
  name?: string
  loaded?: number
  total?: number
}

export interface StatusReporter {
  set(state: EngineState, detail?: string): void
  progress(p: StageProgress): void
  note(state: EngineState, detail: string, percent?: number): void
}

export function statusReporter(host: ProviderHost, id: string, label: string, langs: LangId[]): StatusReporter {
  const bytes = new Map<string, { loaded: number; total: number }>()
  let last: EngineStatus | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = () => {
    if (timer) clearTimeout(timer)
    timer = null
    if (last) host.status?.(last)
  }
  const set = (state: EngineState, detail?: string) => {
    if (state !== 'download') bytes.clear()
    if (last?.state === state && last.detail === detail && state !== 'download') return
    last = { id, label, langs, state, detail }
    flush()
  }
  return {
    set,
    note(state, detail, percent) {
      if (state !== 'download') bytes.clear()
      last = { id, label, langs, state, detail, ...(percent !== undefined ? { loaded: percent, total: 100 } : {}) }
      timer ??= setTimeout(flush, 300)
    },
    progress(p) {
      if (p.stage === 'download') {
        bytes.set(p.name ?? '', { loaded: p.loaded ?? 0, total: p.total ?? 0 })
        let loaded = 0
        let total = 0
        for (const b of bytes.values()) {
          loaded += b.loaded
          total += b.total
        }
        const entering = last?.state !== 'download'
        last = { id, label, langs, state: 'download', loaded, total }
        if (entering) flush()
        else timer ??= setTimeout(flush, 300)
        return
      }
      if ([...bytes.values()].some((b) => b.loaded < b.total)) return
      if (!last || last.state === 'download') set('starting')
    },
  }
}

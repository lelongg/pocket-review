import { computeFolds, type FoldSource } from './engine.ts'

self.onmessage = async (e: MessageEvent<{ id: number; src: FoldSource }>) => {
  const { id, src } = e.data
  try {
    self.postMessage({ id, ranges: await computeFolds(src) })
  } catch (err) {
    self.postMessage({ id, ranges: null, error: String(err) })
  }
}

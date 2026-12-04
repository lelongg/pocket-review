import { computeSemDiff, type InputLine } from './engine'

self.onmessage = (e: MessageEvent<{ id: number; lines: InputLine[] }>) => {
  let result = null
  try {
    result = computeSemDiff(e.data.lines)
  } catch {
    result = null
  }
  ;(self as unknown as Worker).postMessage({ id: e.data.id, result })
}

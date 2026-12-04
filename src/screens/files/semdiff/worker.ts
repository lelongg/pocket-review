import { difftastic, type DifftasticInput } from './difftastic'
import { computeSemDiff, type InputLine, type SemDiff } from './engine'

interface Request {
  id: number
  lines: InputLine[]
  structural: DifftasticInput | null
}

let queue = Promise.resolve()

self.onmessage = (e: MessageEvent<Request>) => {
  const { id, lines, structural } = e.data
  queue = queue.then(async () => {
    let result: SemDiff | null = null
    let structuralDone = false
    try {
      result = computeSemDiff(lines)
      if (structural) {
        const s = await difftastic(lines, structural, result).catch(() => null)
        if (s) {
          result = s
          structuralDone = true
        }
      }
    } catch {
      result = null
    }
    ;(self as unknown as Worker).postMessage({ id, result, structural: structuralDone })
  })
}

import { useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { Side } from '../../review/store'
import type { LineFocus } from './DiffView'

export function parseLineFocus(line: string | null, side: string | null): LineFocus | null {
  const n = Number(line)
  if (!line || !Number.isInteger(n) || n < 1) return null
  return { line: n, side: side === 'L' || side === 'LEFT' ? 'LEFT' : 'RIGHT' }
}

export function fileLineParams(path: string, line?: number, side: Side = 'RIGHT'): URLSearchParams {
  const p = new URLSearchParams({ file: path })
  if (line) {
    p.set('line', String(line))
    p.set('side', side === 'LEFT' ? 'L' : 'R')
  }
  return p
}

export function useOpenInReader(): (path: string, line?: number, side?: Side) => void {
  const [params, setParams] = useSearchParams()
  const inReader = params.has('file')
  return useCallback(
    (path, line, side = 'RIGHT') =>
      setParams(
        (cur) => {
          const n = new URLSearchParams(cur)
          for (const [k, v] of fileLineParams(path, line, side)) n.set(k, v)
          if (!line) {
            n.delete('line')
            n.delete('side')
          }
          return n
        },
        { replace: inReader },
      ),
    [setParams, inReader],
  )
}

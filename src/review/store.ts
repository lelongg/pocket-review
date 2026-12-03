import type { PrRef } from '../api/types'

export interface DraftComment {
  id: string
  path: string
  line: number
  side: 'LEFT' | 'RIGHT'
  startLine?: number
  startSide?: 'LEFT' | 'RIGHT'
  body: string
}

export function usePendingReview(_ref: PrRef): { comments: DraftComment[] } {
  return { comments: [] }
}

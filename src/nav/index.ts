import type { PrRef } from '../api/types'

export interface CodeTap {
  path: string
  side: 'LEFT' | 'RIGHT'
  line: number
  column: number
  word: string
}

export interface NavContext {
  prRef: PrRef
  baseSha: string
  headSha: string
}

export function useCodeNavigation(_ctx: NavContext): { onCodeTap: (tap: CodeTap) => boolean; sheet: React.ReactNode } {
  return { onCodeTap: () => false, sheet: null }
}

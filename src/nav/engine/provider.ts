import type { LangId, RefTarget, References, Resolution, Side, TapRequest } from '../protocol.ts'
import type { Analysis, Parsed } from './core.ts'

export interface ProviderHost {
  side(side: Side): {
    exists(path: string): boolean
    paths(): string[]
    source(path: string): Promise<string | null>
    analysis(path: string): Promise<Analysis | null>
    parse(path: string): Promise<Parsed | null>
  }
}

export interface NavProvider {
  id: string
  handles(lang: LangId): boolean
  definition(tap: TapRequest, lang: LangId): Promise<Resolution | null>
  references?(target: RefTarget): Promise<References | null>
}

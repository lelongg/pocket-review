import type { ChangedFile, EngineStatus, InitParams, LangId, PeekResult, RefTarget, References, Resolution, Side, TapRequest, WarmMode } from '../protocol.ts'
import type { Analysis, Parsed } from './core.ts'

export interface ProviderHost {
  side(side: Side): {
    exists(path: string): boolean
    paths(): string[]
    source(path: string): Promise<string | null>
    analysis(path: string): Promise<Analysis | null>
    parse(path: string): Promise<Parsed | null>
  }
  status?(status: EngineStatus): void
}

export interface NavProvider {
  id: string
  handles(lang: LangId): boolean
  definition(tap: TapRequest, lang: LangId): Promise<Resolution | null>
  references?(target: RefTarget): Promise<References | null>
  init?(params: InitParams): void
  warm?(mode: WarmMode, changed: ChangedFile[]): void
  setChanged?(changed: ChangedFile[]): void
  peek?(side: Side, path: string, line: number, before: number, after: number): Promise<PeekResult | null>
}

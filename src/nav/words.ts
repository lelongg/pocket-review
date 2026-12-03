import { langForPath } from './engine/paths.ts'
import type { LangId } from './protocol'

const TS_KEYWORDS =
  'abstract any as async await bigint boolean break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in infer instanceof interface is keyof let module namespace never new null number object of package private protected public readonly return satisfies set static string super switch symbol this throw true try type typeof undefined unique unknown var void while with yield'

const RUST_KEYWORDS =
  'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self static struct super trait true type unsafe use where while bool char str u8 u16 u32 u64 u128 usize i8 i16 i32 i64 i128 isize f32 f64'

const NIX_KEYWORDS = 'assert else if in inherit let or rec then with true false null'

const NU_KEYWORDS = 'def export let mut const if else for in while loop match return break continue use module alias extern do try catch true false null and or not'

const KEYWORDS: Record<string, Set<string>> = {
  ts: new Set(TS_KEYWORDS.split(' ')),
  rust: new Set(RUST_KEYWORDS.split(' ')),
  nix: new Set(NIX_KEYWORDS.split(' ')),
  nu: new Set(NU_KEYWORDS.split(' ')),
}

export function family(lang: LangId): 'ts' | 'rust' | 'nix' | 'nu' {
  return lang === 'rust' || lang === 'nix' || lang === 'nu' ? lang : 'ts'
}

export const TOKEN_RE: Record<'ts' | 'rust' | 'nix' | 'nu', RegExp> = {
  ts: /[A-Za-z_$][\w$]*/g,
  rust: /[A-Za-z_][\w]*/g,
  nix: /[A-Za-z_][\w'-]*/g,
  nu: /[A-Za-z_][\w-]*/g,
}

const PATHLIKE = /^\.{0,2}\/?[\w@~.-]+(\/[\w@.-]+)*$/

export function navigable(path: string, word: string): LangId | null {
  const lang = langForPath(path)
  if (!lang || !word || word.length > 200) return null
  const fam = family(lang)
  const w = fam === 'rust' && word.endsWith('!') ? word.slice(0, -1) : word
  if (KEYWORDS[fam].has(w)) return null
  if (/^\d/.test(w)) return null
  const re = new RegExp(`^(?:${TOKEN_RE[fam].source})$`)
  if (re.test(w)) return lang
  if ((w.includes('/') || w.startsWith('.')) && PATHLIKE.test(w)) return lang
  if (fam === 'nu' && /^\$?[\w-]+$/.test(w)) return lang
  return null
}

export function isKeyword(lang: LangId, word: string): boolean {
  return KEYWORDS[family(lang)].has(word)
}

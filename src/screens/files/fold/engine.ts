import { Language, Parser } from 'web-tree-sitter'
import runtimeUrl from 'web-tree-sitter/web-tree-sitter.wasm?url'
import javascriptUrl from '../../../nav/grammars/tree-sitter-javascript.wasm?url'
import nixUrl from '../../../nav/grammars/tree-sitter-nix.wasm?url'
import nuUrl from '../../../nav/grammars/tree-sitter-nu.wasm?url'
import rustUrl from '../../../nav/grammars/tree-sitter-rust.wasm?url'
import tsxUrl from '../../../nav/grammars/tree-sitter-tsx.wasm?url'
import typescriptUrl from '../../../nav/grammars/tree-sitter-typescript.wasm?url'
import type { LangId } from '../../../nav/protocol'
import type { FoldRange } from './ranges.ts'
import { foldsFromText } from './text.ts'
import { foldsFromTree } from './tree.ts'

export type FoldSource = { kind: 'tree'; grammar: LangId; text: string } | { kind: 'html'; lang: string; html: string[] }

const GRAMMARS: Record<LangId, string> = {
  typescript: typescriptUrl,
  tsx: tsxUrl,
  javascript: javascriptUrl,
  rust: rustUrl,
  nix: nixUrl,
  nu: nuUrl,
}

let ready: Promise<void> | null = null
const languages = new Map<LangId, Promise<Language>>()
let parser: Parser | null = null

function language(id: LangId): Promise<Language> {
  let p = languages.get(id)
  if (!p) {
    ready ??= Parser.init({ locateFile: () => runtimeUrl })
    p = ready.then(() => Language.load(GRAMMARS[id]))
    languages.set(id, p)
    p.catch(() => languages.delete(id))
  }
  return p
}

export async function computeFolds(src: FoldSource): Promise<FoldRange[]> {
  if (src.kind === 'html') return foldsFromText(src.lang, src.html)
  const lang = await language(src.grammar)
  parser ??= new Parser()
  parser.setLanguage(lang)
  const tree = parser.parse(src.text)
  if (!tree) return []
  try {
    return foldsFromTree(tree, src.text.split('\n'))
  } finally {
    tree.delete()
  }
}

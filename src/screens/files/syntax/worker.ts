import { highlightLines } from './engine'
import type { SyntaxLang } from './languages'

interface Request {
  id: number
  lang: SyntaxLang
  text: string
}

self.onmessage = async (e: MessageEvent<Request>) => {
  const { id, lang, text } = e.data
  try {
    const lines = await highlightLines(lang, text)
    self.postMessage({ id, lines })
  } catch (err) {
    self.postMessage({ id, lines: null, error: String(err) })
  }
}

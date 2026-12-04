export interface Token {
  line: number
  start: number
  end: number
  text: string
}

const TOKEN_RE =
  /[\p{L}\p{N}_$]+|=>|->|<-|::|\.\.\.?=?|===?|!==?|<=>|<=|>=|&&=?|\|\|=?|\?\?=?|\?\.|\+\+|--|<<=?|>>>?=?|\*\*=?|[-+*/%^&|]=|\S/gu

export function tokenizeLine(text: string, line: number, out: Token[]): void {
  TOKEN_RE.lastIndex = 0
  for (let m = TOKEN_RE.exec(text); m; m = TOKEN_RE.exec(text)) {
    out.push({ line, start: m.index, end: m.index + m[0].length, text: m[0] })
  }
}

const TRIVIAL = /^[\s{}()[\];,]*$/

export function isTrivialLine(text: string): boolean {
  return TRIVIAL.test(text)
}

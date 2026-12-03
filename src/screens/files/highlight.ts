import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import css from 'highlight.js/lib/languages/css'
import diff from 'highlight.js/lib/languages/diff'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import go from 'highlight.js/lib/languages/go'
import graphql from 'highlight.js/lib/languages/graphql'
import ini from 'highlight.js/lib/languages/ini'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import kotlin from 'highlight.js/lib/languages/kotlin'
import makefile from 'highlight.js/lib/languages/makefile'
import markdown from 'highlight.js/lib/languages/markdown'
import nix from 'highlight.js/lib/languages/nix'
import php from 'highlight.js/lib/languages/php'
import python from 'highlight.js/lib/languages/python'
import ruby from 'highlight.js/lib/languages/ruby'
import rust from 'highlight.js/lib/languages/rust'
import scss from 'highlight.js/lib/languages/scss'
import sql from 'highlight.js/lib/languages/sql'
import swift from 'highlight.js/lib/languages/swift'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
import type { DiffLine, Hunk } from './patch'

const languages = {
  bash, c, cpp, csharp, css, diff, dockerfile, go, graphql, ini, java, javascript, json, kotlin,
  makefile, markdown, nix, php, python, ruby, rust, scss, sql, swift, typescript, xml, yaml,
}
for (const [name, def] of Object.entries(languages)) hljs.registerLanguage(name, def)

const BY_EXT: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  json: 'json', jsonc: 'json', json5: 'json',
  css: 'css', scss: 'scss', sass: 'scss', less: 'scss',
  html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', vue: 'xml', svelte: 'xml', plist: 'xml', csproj: 'xml',
  md: 'markdown', mdx: 'markdown', markdown: 'markdown',
  py: 'python', pyi: 'python',
  rs: 'rust', go: 'go', java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', m: 'c', mm: 'cpp',
  cs: 'csharp', rb: 'ruby', rake: 'ruby', gemspec: 'ruby', php: 'php',
  sh: 'bash', bash: 'bash', zsh: 'bash', fish: 'bash',
  yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', cfg: 'ini', conf: 'ini', properties: 'ini', editorconfig: 'ini',
  sql: 'sql', nix: 'nix', graphql: 'graphql', gql: 'graphql', diff: 'diff', patch: 'diff', mk: 'makefile',
}

const BY_NAME: Record<string, string> = {
  dockerfile: 'dockerfile', containerfile: 'dockerfile', makefile: 'makefile', gnumakefile: 'makefile',
  gemfile: 'ruby', rakefile: 'ruby', podfile: 'ruby', '.bashrc': 'bash', '.zshrc': 'bash', '.env': 'bash',
  'cargo.lock': 'ini', 'flake.lock': 'json', '.gitignore': 'bash',
}

export function languageFor(path: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  if (BY_NAME[name]) return BY_NAME[name]
  if (name.startsWith('dockerfile')) return 'dockerfile'
  const dot = name.lastIndexOf('.')
  if (dot < 0) return null
  return BY_EXT[name.slice(dot + 1)] ?? null
}

const TOKEN_RE = /<span[^>]*>|<\/span>|\n|[^<\n]+/g

function splitLines(html: string): string[] {
  const out: string[] = []
  const stack: string[] = []
  let cur = ''
  for (const [tok] of html.matchAll(TOKEN_RE)) {
    if (tok === '\n') {
      out.push(cur + '</span>'.repeat(stack.length))
      cur = stack.join('')
    } else if (tok === '</span>') {
      stack.pop()
      cur += tok
    } else if (tok.startsWith('<span')) {
      stack.push(tok)
      cur += tok
    } else {
      cur += tok
    }
  }
  out.push(cur)
  return out
}

const MAX_CHARS = 200_000

function highlightBlock(lines: DiffLine[], language: string): string[] | null {
  const text = lines.map((l) => l.text).join('\n')
  if (text.length > MAX_CHARS) return null
  try {
    const out = splitLines(hljs.highlight(text, { language, ignoreIllegals: true }).value)
    return out.length === lines.length ? out : null
  } catch {
    return null
  }
}

export function highlightHunks(hunks: Hunk[], language: string): Map<number, string> {
  const html = new Map<number, string>()
  for (const hunk of hunks) {
    const newSide = hunk.lines.filter((l) => l.kind !== 'del')
    const oldSide = hunk.lines.filter((l) => l.kind === 'del')
    const oldCtx = hunk.lines.filter((l) => l.kind !== 'add')
    const a = highlightBlock(newSide, language)
    a?.forEach((h, i) => html.set(newSide[i].index, h))
    if (oldSide.length) {
      const b = highlightBlock(oldCtx, language)
      b?.forEach((h, i) => {
        if (oldCtx[i].kind === 'del') html.set(oldCtx[i].index, h)
      })
    }
  }
  return html
}

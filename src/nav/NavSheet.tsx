import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import { BottomSheet } from '../components/BottomSheet'
import { Icon } from '../components/Icon'
import type { Hover, IndexProgress, LangId, Loc, PeekResult, RefGroup, RefHit, References, Resolution, Side, SymbolKind, TapRequest } from './protocol'
import { family, isKeyword, TOKEN_RE } from './words'
import './NavSheet.css'

export interface SymbolView {
  kind: 'symbol'
  key: number
  tap: TapRequest
  tab: 'def' | 'refs'
  res?: Resolution
  error?: string
  refs?: References
  refsError?: string
}

export interface PeekView {
  kind: 'peek'
  key: number
  side: Side
  path: string
  line: number
  column?: number
  endColumn?: number
  before: number
  after: number
  data?: PeekResult
  error?: string
}

export type NavView = SymbolView | PeekView

type Target = Pick<Loc, 'side' | 'path' | 'line'> & { column?: number; endColumn?: number }

export interface NavActions {
  inPr(side: Side, path: string): boolean
  open(loc: Target, peek?: boolean): void
  goTo(side: Side, path: string, line: number): void
  tap(tap: TapRequest): void
  back(): void
  close(): void
  setTab(key: number, tab: 'def' | 'refs'): void
  more(view: PeekView, dir: 'up' | 'down'): void
  retry(view: SymbolView): void
}

const KIND_LABEL: Partial<Record<SymbolKind, string>> = {
  function: 'function',
  method: 'method',
  class: 'class',
  struct: 'struct',
  enum: 'enum',
  variant: 'variant',
  trait: 'trait',
  interface: 'interface',
  type: 'type',
  const: 'const',
  static: 'static',
  variable: 'variable',
  parameter: 'parameter',
  field: 'field',
  property: 'property',
  module: 'module',
  namespace: 'namespace',
  macro: 'macro',
  import: 'import',
  attribute: 'attribute',
  command: 'command',
  alias: 'alias',
  file: 'file',
}

function splitPath(path: string) {
  const i = path.lastIndexOf('/')
  return { dir: i < 0 ? '' : path.slice(0, i + 1), base: i < 0 ? path : path.slice(i + 1) }
}

function PathLabel({ path, line }: { path: string; line?: number }) {
  const { dir, base } = splitPath(path)
  return (
    <span className="nav-path">
      {dir && <span className="nav-path-dir">{dir}</span>}
      <span className="nav-path-base">{base}</span>
      {line !== undefined && line > 0 && <span className="nav-path-line">:{line}</span>}
    </span>
  )
}

function Highlight({ text, from, to }: { text: string; from?: number; to?: number }) {
  if (from === undefined || to === undefined || to <= from || from >= text.length) return <>{text || ' '}</>
  return (
    <>
      {text.slice(0, from)}
      <mark className="nav-mark">{text.slice(from, to)}</mark>
      {text.slice(to)}
    </>
  )
}

function dedent(lines: string[]): { lines: string[]; cut: number } {
  let cut = Infinity
  for (const l of lines) {
    if (!l.trim()) continue
    const m = l.match(/^[ \t]*/)![0].length
    cut = Math.min(cut, m)
  }
  if (!Number.isFinite(cut)) cut = 0
  return { lines: lines.map((l) => l.slice(cut)), cut }
}

function Snippet({ loc }: { loc: Loc }) {
  if (!loc.snippet.lines.length) return null
  const { lines, cut } = dedent(loc.snippet.lines)
  return (
    <div className="nav-snippet">
      {lines.map((l, i) => (
        <div className="nav-snippet-line" key={i}>
          <span className="nav-ln">{loc.snippet.start + i}</span>
          <code>{i === 0 ? <Highlight text={l} from={loc.column - cut} to={loc.endColumn - cut} /> : l || ' '}</code>
        </div>
      ))}
    </div>
  )
}

function ResultCard({ loc, actions }: { loc: Loc; actions: NavActions }) {
  const inPr = actions.inPr(loc.side, loc.path)
  return (
    <div className="nav-card">
      <button type="button" className="nav-card-main" onClick={() => actions.open(loc)}>
        <div className="nav-card-head">
          <PathLabel path={loc.path} line={loc.kind === 'file' ? undefined : loc.line} />
          {inPr && <span className="nav-chip nav-chip-pr">In PR</span>}
        </div>
        <div className="nav-card-meta">
          {KIND_LABEL[loc.kind] ?? loc.kind}
          {loc.container ? <> in <span className="mono">{loc.container}</span></> : null}
        </div>
        <Snippet loc={loc} />
      </button>
      {inPr && (
        <button type="button" className="icon-btn nav-peek-btn" aria-label="Peek" onClick={() => actions.open(loc, true)}>
          <Icon name="eye" size={20} />
        </button>
      )}
    </div>
  )
}

function HoverCard({ hover }: { hover: Hover }) {
  return (
    <div className="nav-hover">
      <pre className="nav-hover-sig">{hover.signature}</pre>
      {hover.docs && <p className="nav-hover-docs">{hover.docs}</p>}
    </div>
  )
}

function DefinitionTab({ view, actions }: { view: SymbolView; actions: NavActions }) {
  const res = view.res
  if (view.error) {
    return (
      <div className="nav-empty">
        <p className="fg-danger">{view.error}</p>
        <button type="button" className="btn" onClick={() => actions.retry(view)}>
          Retry
        </button>
      </div>
    )
  }
  if (!res) return <Loading label="Resolving…" />
  const single = res.definitions.length === 1 ? res.definitions[0] : null
  const singleInPr = single && actions.inPr(single.side, single.path)
  return (
    <div className="nav-list">
      {res.hover && <HoverCard hover={res.hover} />}
      {single && singleInPr && (
        <button type="button" className="btn btn-primary btn-block nav-go" onClick={() => actions.goTo(single.side, single.path, single.line)}>
          Go to definition
          <Icon name="chevronRight" size={18} />
        </button>
      )}
      {res.definitions.map((d) => (
        <ResultCard key={`${d.path}:${d.line}:${d.column}`} loc={d} actions={actions} />
      ))}
      {!res.definitions.length && res.candidates.length > 0 && (
        <div className="nav-note">
          <Icon name="search" size={16} />
          <span>
            {res.candidates.length === 1 ? 'Possible definition' : `${res.candidates.length} possible definitions`}, matched by name
          </span>
        </div>
      )}
      {!res.definitions.length &&
        res.candidates.map((d) => <ResultCard key={`${d.path}:${d.line}:${d.column}`} loc={d} actions={actions} />)}
      {!res.definitions.length && !res.candidates.length && (
        <div className="nav-empty">
          <p>No definition found{res.partial ? ' yet' : ''}.</p>
          <p className="muted">{res.partial ? 'The repository is still being indexed; results will refresh.' : 'It may come from a dependency or the standard library.'}</p>
        </div>
      )}
    </div>
  )
}

function RefLine({ hit, onClick }: { hit: RefHit; onClick: () => void }) {
  const lead = hit.text.match(/^[ \t]*/)![0].length
  const text = hit.text.slice(lead)
  return (
    <button type="button" className={`nav-ref${hit.isDefinition ? ' nav-ref-def' : ''}`} onClick={onClick}>
      <span className="nav-ln">{hit.line}</span>
      <code>
        <Highlight text={text} from={hit.column - lead} to={hit.endColumn - lead} />
      </code>
    </button>
  )
}

function RefGroupView({ group, side, actions }: { group: RefGroup; side: Side; actions: NavActions }) {
  const inPr = actions.inPr(side, group.path)
  return (
    <section className="nav-ref-group">
      <header className="nav-ref-head">
        <PathLabel path={group.path} />
        {inPr && <span className="nav-chip nav-chip-pr">In PR</span>}
        <span className="badge">{group.hits.length}</span>
      </header>
      {group.hits.map((h) => (
        <RefLine key={`${h.line}:${h.column}`} hit={h} onClick={() => actions.open({ side, path: group.path, line: h.line, column: h.column, endColumn: h.endColumn })} />
      ))}
    </section>
  )
}

function ReferencesTab({ view, actions }: { view: SymbolView; actions: NavActions }) {
  if (view.refsError) return <div className="nav-empty fg-danger">{view.refsError}</div>
  if (!view.refs) return <Loading label="Finding references…" />
  const { groups, total, truncated, partial } = view.refs
  if (!total) return <div className="nav-empty muted">No references found{partial ? ' in the files indexed so far' : ''}.</div>
  return (
    <div className="nav-list">
      {groups.map((g) => (
        <RefGroupView key={g.path} group={g} side={view.tap.side} actions={actions} />
      ))}
      {(truncated || partial) && (
        <p className="muted nav-small">{truncated ? `Showing the first ${total} references.` : 'Some files are still being indexed.'}</p>
      )}
    </div>
  )
}

function Loading({ label }: { label: string }) {
  return (
    <div className="nav-loading" role="status">
      <span className="skeleton" style={{ height: 14, width: '55%' }} />
      <span className="skeleton" style={{ height: 52, width: '100%' }} />
      <span className="muted nav-small">{label}</span>
    </div>
  )
}

function SymbolBody({ view, actions }: { view: SymbolView; actions: NavActions }) {
  const refsCount = view.refs ? view.refs.total : null
  return (
    <>
      <div className="nav-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={view.tab === 'def'} className={`nav-tab${view.tab === 'def' ? ' active' : ''}`} onClick={() => actions.setTab(view.key, 'def')}>
          Definition
        </button>
        <button type="button" role="tab" aria-selected={view.tab === 'refs'} className={`nav-tab${view.tab === 'refs' ? ' active' : ''}`} onClick={() => actions.setTab(view.key, 'refs')}>
          References{refsCount !== null ? ` (${refsCount}${view.refs?.truncated ? '+' : ''})` : ''}
        </button>
      </div>
      {view.tab === 'def' ? <DefinitionTab view={view} actions={actions} /> : <ReferencesTab view={view} actions={actions} />}
    </>
  )
}

function PeekBody({ view, actions }: { view: PeekView; actions: NavActions }) {
  const targetRef = useRef<HTMLDivElement>(null)
  const scrolled = useRef(false)
  useEffect(() => {
    if (view.data && !scrolled.current && targetRef.current) {
      scrolled.current = true
      targetRef.current.scrollIntoView({ block: 'center' })
    }
  }, [view.data])
  if (view.error) return <div className="nav-empty fg-danger">{view.error}</div>
  if (!view.data) return <Loading label="Loading file…" />
  const { lines, start, total, lang } = view.data
  const inPr = actions.inPr(view.side, view.path)
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-c]')
    if (!el) return
    const row = el.closest<HTMLElement>('[data-l]')
    if (!row) return
    actions.tap({ path: view.path, side: view.side, line: Number(row.dataset.l), column: Number(el.dataset.c), word: el.textContent ?? '' })
  }
  return (
    <>
      {inPr && (
        <button type="button" className="btn btn-block nav-go" onClick={() => actions.goTo(view.side, view.path, view.line)}>
          Open in PR at line {view.line}
          <Icon name="chevronRight" size={18} />
        </button>
      )}
      <div className="nav-peek">
        {start > 1 && (
          <button type="button" className="nav-more" onClick={() => actions.more(view, 'up')}>
            Show more above
          </button>
        )}
        <div className="nav-peek-code" onClick={onClick}>
          {lines.map((text, i) => {
            const n = start + i
            const isTarget = n === view.line
            return (
              <div key={n} data-l={n} ref={isTarget ? targetRef : undefined} className={`nav-peek-line${isTarget ? ' target' : ''}`}>
                <span className="nav-ln">{n}</span>
                <code>{lang ? <Tokens text={text} lang={lang} mark={isTarget ? [view.column, view.endColumn] : undefined} /> : text || ' '}</code>
              </div>
            )
          })}
        </div>
        {start + lines.length - 1 < total && (
          <button type="button" className="nav-more" onClick={() => actions.more(view, 'down')}>
            Show more below
          </button>
        )}
      </div>
    </>
  )
}

function Tokens({ text, lang, mark }: { text: string; lang: LangId; mark?: [number | undefined, number | undefined] }) {
  if (!text) return <> </>
  const re = new RegExp(TOKEN_RE[family(lang)].source, 'g')
  const out: ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0
    if (i > last) out.push(text.slice(last, i))
    const word = m[0]
    const marked = mark && mark[0] === i
    if (isKeyword(lang, word) || (i > 0 && /[\d]/.test(text[i - 1]))) out.push(word)
    else
      out.push(
        <span key={i} data-c={i} className={`nav-tok${marked ? ' nav-mark' : ''}`}>
          {word}
        </span>,
      )
    last = i + word.length
  }
  if (last < text.length) out.push(text.slice(last))
  return <>{out}</>
}

function ProgressBar({ progress }: { progress?: IndexProgress }) {
  if (!progress) return null
  if (progress.error) return <div className="nav-progress muted">Index paused: {progress.error}</div>
  if (!progress.total) return null
  const pct = Math.round((progress.indexed / progress.total) * 100)
  return (
    <div className="nav-progress muted" aria-live="polite">
      {progress.running ? (
        <>
          <span>
            Indexing {progress.indexed}/{progress.total} files
          </span>
          <span className="nav-progress-bar">
            <span style={{ width: `${pct}%` }} />
          </span>
        </>
      ) : (
        <span>{progress.indexed} files indexed</span>
      )}
    </div>
  )
}

function Title({ view, depth, actions }: { view: NavView; depth: number; actions: NavActions }) {
  let main: ReactNode
  if (view.kind === 'symbol') {
    const name = view.res?.name ?? view.tap.word
    const kind = view.res?.kind
    main = (
      <div className="nav-title-text">
        <span className="nav-title-name mono">{name}</span>
        {kind && <span className="nav-chip">{KIND_LABEL[kind] ?? kind}</span>}
        {view.res?.via === 'lsp' && <span className="nav-chip nav-chip-pr">LSP</span>}
        {view.res && !view.res.precise && view.res.candidates.length > 0 && <span className="nav-chip nav-chip-warn">candidates</span>}
      </div>
    )
  } else {
    main = (
      <div className="nav-title-text">
        <PathLabel path={view.path} line={view.line} />
        {view.side === 'LEFT' && <span className="nav-chip">base</span>}
      </div>
    )
  }
  return (
    <div className="nav-title">
      {depth > 1 ? (
        <button type="button" className="icon-btn" aria-label="Back" onClick={actions.back}>
          <Icon name="chevronRight" size={22} style={{ transform: 'rotate(180deg)' }} />
        </button>
      ) : null}
      {main}
      <button type="button" className="icon-btn" aria-label="Close" onClick={actions.close}>
        <Icon name="x" size={20} />
      </button>
    </div>
  )
}

export function NavSheet({ stack, actions, progress }: { stack: NavView[]; actions: NavActions; progress?: IndexProgress }) {
  const view = stack[stack.length - 1]
  const bodyRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const scroller = bodyRef.current?.parentElement
    if (scroller) scroller.scrollTop = 0
  }, [view.key])
  return (
    <BottomSheet open onClose={actions.close} title={<Title view={view} depth={stack.length} actions={actions} />}>
      <div className="nav-body" key={view.key} ref={bodyRef}>
        {view.kind === 'symbol' ? <SymbolBody view={view} actions={actions} /> : <PeekBody view={view} actions={actions} />}
        <ProgressBar progress={progress} />
      </div>
    </BottomSheet>
  )
}

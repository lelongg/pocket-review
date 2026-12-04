import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { BottomSheet } from '../components/BottomSheet'
import { Icon } from '../components/Icon'
import { Markdown } from '../components/Markdown'
import { CodeText, CodeView } from '../screens/files/CodeView'
import { codeSource, useCodeHtml, type CodeSource } from '../screens/files/codeSource'
import { docParts } from './hoverDocs'
import type { CodeTap } from './index'
import type { EngineStatus, Hover, IndexProgress, LangId, Loc, RefGroup, RefHit, References, Resolution, Side, SymbolKind, TapRequest } from './protocol'
import './NavSheet.css'
import '../screens/files/syntax/syntax.css'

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
  src?: CodeSource
  error?: string
}

export type NavView = SymbolView | PeekView

type Target = Pick<Loc, 'side' | 'path' | 'line'> & { column?: number; endColumn?: number }

export interface NavActions {
  inPr(side: Side, path: string): boolean
  open(loc: Target, peek?: boolean): void
  goTo(side: Side, path: string, line: number): void
  tap(tap: CodeTap): boolean
  source(side: Side, path: string): Promise<CodeSource>
  back(): void
  close(): void
  setTab(key: number, tab: 'def' | 'refs'): void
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

function PathLabel({ path, line, expandable }: { path: string; line?: number; expandable?: boolean }) {
  const { dir, base } = splitPath(path)
  const [open, setOpen] = useState(false)
  const toggle = expandable
    ? {
        role: 'button',
        tabIndex: 0,
        'aria-expanded': open,
        onClick: () => setOpen((o) => !o),
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setOpen((o) => !o)
          }
        },
      }
    : {}
  return (
    <span className={`nav-path${expandable ? ' nav-path-toggle' : ''}${open ? ' is-open' : ''}`} title={path} {...toggle}>
      {dir && (
        <span className="nav-path-dir path-tail">
          <bdi>{dir}</bdi>
        </span>
      )}
      <span className="nav-path-base">{base}</span>
      {line !== undefined && line > 0 && <span className="nav-path-line">:{line}</span>}
    </span>
  )
}

function useSource(actions: NavActions, side: Side, path: string): CodeSource | null {
  const [state, setState] = useState<{ id: string; src: CodeSource | null } | null>(null)
  const id = `${side}:${path}`
  useEffect(() => {
    let alive = true
    actions.source(side, path).then(
      (src) => alive && setState({ id, src }),
      () => alive && setState({ id, src: null }),
    )
    return () => {
      alive = false
    }
  }, [actions, side, path, id])
  return state?.id === id ? state.src : null
}

function indentOf(lines: string[]): number {
  let cut = Infinity
  for (const l of lines) {
    if (!l.trim()) continue
    cut = Math.min(cut, l.match(/^[ \t]*/)![0].length)
  }
  return Number.isFinite(cut) ? cut : 0
}

function Snippet({ loc, actions }: { loc: Loc; actions: NavActions }) {
  const src = useSource(actions, loc.side, loc.path)
  const html = useCodeHtml(src)
  if (!loc.snippet.lines.length) return null
  const rows = loc.snippet.lines.map((text, i) => {
    const n = loc.snippet.start + i
    const own = src?.lines[n - 1]
    return { n, text: own ?? text, html: own !== undefined ? html?.[n - 1] : undefined }
  })
  const cut = indentOf(rows.map((r) => r.text))
  return (
    <div className="nav-snippet code-hl">
      {rows.map((r, i) => (
        <div className="nav-snippet-line" key={r.n}>
          <span className="nav-ln">{r.n}</span>
          <CodeText text={r.text} html={r.html} column={i === 0 ? loc.column : undefined} endColumn={i === 0 ? loc.endColumn : undefined} dedent={cut} />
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
        <Snippet loc={loc} actions={actions} />
      </button>
      {inPr && (
        <button type="button" className="icon-btn nav-peek-btn" aria-label="Peek" onClick={() => actions.open(loc, true)}>
          <Icon name="eye" size={20} />
        </button>
      )}
    </div>
  )
}

const HOVER_EXT: Record<LangId, string> = { typescript: 'ts', tsx: 'tsx', javascript: 'js', rust: 'rs', nix: 'nix', nu: 'nu' }

function HoverCard({ hover, lang }: { hover: Hover; lang: LangId }) {
  const src = useMemo(() => codeSource('hover', `hover.${HOVER_EXT[lang]}`, hover.signature), [hover.signature, lang])
  const html = useCodeHtml(src)
  return (
    <div className="nav-hover">
      {hover.path && <div className="nav-hover-path">{hover.path}</div>}
      {html ? (
        <pre className="nav-hover-sig code-hl" dangerouslySetInnerHTML={{ __html: html.join('\n') }} />
      ) : (
        <pre className="nav-hover-sig">{hover.signature}</pre>
      )}
      {hover.docs && <HoverDocs docs={hover.docs} lang={lang} />}
    </div>
  )
}

const FENCE_EXT: Record<string, string> = { ...HOVER_EXT, rs: 'rs', ts: 'ts', js: 'js', sh: 'sh', bash: 'sh', toml: 'toml', json: 'json' }

function DocCode({ text, lang }: { text: string; lang: string }) {
  const ext = FENCE_EXT[lang]
  const src = useMemo(() => (ext ? codeSource('hover-doc', `doc.${ext}`, text) : null), [ext, text])
  const html = useCodeHtml(src)
  return html ? <pre className="nav-hover-code code-hl" dangerouslySetInnerHTML={{ __html: html.join('\n') }} /> : <pre className="nav-hover-code">{text}</pre>
}

function HoverDocs({ docs, lang }: { docs: string; lang: LangId }) {
  const parts = useMemo(() => docParts(docs, lang), [docs, lang])
  return (
    <div className="nav-hover-docs">
      {parts.map((p, i) => (p.kind === 'code' ? <DocCode key={i} text={p.text} lang={p.lang} /> : <Markdown key={i} source={p.text} breaks={false} />))}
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
      {res.hover && <HoverCard hover={res.hover} lang={res.lang} />}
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

function RefLine({ hit, src, html, onClick }: { hit: RefHit; src: CodeSource | null; html: string[] | null; onClick: () => void }) {
  const own = src?.lines[hit.line - 1]
  const text = own ?? hit.text
  const lead = text.match(/^[ \t]*/)![0].length
  return (
    <button type="button" className={`nav-ref${hit.isDefinition ? ' nav-ref-def' : ''}`} onClick={onClick}>
      <span className="nav-ln">{hit.line}</span>
      <CodeText text={text} html={own !== undefined ? html?.[hit.line - 1] : undefined} column={hit.column} endColumn={hit.endColumn} dedent={lead} />
    </button>
  )
}

function RefGroupView({ group, side, actions }: { group: RefGroup; side: Side; actions: NavActions }) {
  const inPr = actions.inPr(side, group.path)
  const src = useSource(actions, side, group.path)
  const html = useCodeHtml(src)
  return (
    <section className="nav-ref-group code-hl">
      <header className="nav-ref-head">
        <PathLabel path={group.path} expandable />
        {inPr && <span className="nav-chip nav-chip-pr">In PR</span>}
        <span className="badge">{group.hits.length}</span>
      </header>
      {group.hits.map((h) => (
        <RefLine key={`${h.line}:${h.column}`} hit={h} src={src} html={html} onClick={() => actions.open({ side, path: group.path, line: h.line, column: h.column, endColumn: h.endColumn })} />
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
  if (view.error) return <div className="nav-empty fg-danger">{view.error}</div>
  if (!view.src) return <Loading label="Loading file…" />
  const inPr = actions.inPr(view.side, view.path)
  return (
    <>
      {inPr && (
        <button type="button" className="btn btn-block nav-go" onClick={() => actions.goTo(view.side, view.path, view.line)}>
          Open in PR at line {view.line}
          <Icon name="chevronRight" size={18} />
        </button>
      )}
      <CodeView src={view.src} side={view.side} focus={{ line: view.line, column: view.column, endColumn: view.endColumn }} onCodeTap={actions.tap} />
    </>
  )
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

function mb(n: number) {
  return (n / 1048576).toFixed(n < 10485760 ? 1 : 0)
}

function EngineLine({ engine }: { engine?: EngineStatus }) {
  if (!engine || engine.state === 'ready') return null
  if (engine.state === 'failed')
    return (
      <div className="nav-progress muted">
        {engine.label} unavailable{engine.detail ? ` (${engine.detail})` : ''}, answers are approximate
      </div>
    )
  const pct = (engine.state === 'download' || engine.state === 'indexing') && engine.total ? Math.round(((engine.loaded ?? 0) / engine.total) * 100) : null
  const text =
    engine.state === 'download'
      ? `Downloading ${engine.label}${engine.total ? ` ${mb(engine.loaded ?? 0)}/${mb(engine.total)} MB` : '…'}`
      : engine.state === 'starting'
        ? `Starting ${engine.label}${engine.detail ? ` (${engine.detail})` : ''}…`
        : `${engine.label} is indexing the project${engine.detail ? ` (${engine.detail})` : ''}`
  return (
    <div className="nav-progress muted" aria-live="polite">
      <span>{text}</span>
      <span className={`nav-progress-bar ${pct === null ? 'is-busy' : ''}`}>
        <span style={pct === null ? undefined : { width: `${pct}%` }} />
      </span>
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
        <PathLabel path={view.path} line={view.line} expandable />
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

export function NavSheet({ stack, actions, progress, engine }: { stack: NavView[]; actions: NavActions; progress?: IndexProgress; engine?: EngineStatus }) {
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
        <div className="nav-status">
          <EngineLine engine={engine} />
          <ProgressBar progress={progress} />
        </div>
      </div>
    </BottomSheet>
  )
}

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../../components/Icon'
import { stepText, type LogLine, type LogStep } from './log'

const WRAP_KEY = 'pocket-review.log-wrap'
const MAX_LINES = 1500

function loadWrap(): boolean {
  try {
    return localStorage.getItem(WRAP_KEY) !== 'off'
  } catch {
    return true
  }
}

function initialOpen(steps: LogStep[], failed: boolean): Set<number> {
  const withErrors = steps.filter((s) => s.errors > 0).map((s) => s.id)
  if (withErrors.length) return new Set(withErrors)
  if (!failed) return new Set()
  const last = [...steps].reverse().find((s) => s.title.startsWith('Run '))
  return new Set(last ? [last.id] : [])
}

function Line({ line, mark }: { line: LogLine; mark: '' | ' is-match' | ' is-current' }) {
  return (
    <div id={`log-${line.index}`} className={`lg-line kind-${line.kind}${mark}`}>
      {line.kind === 'error' && <span className="lg-tag">Error</span>}
      {line.kind === 'warning' && <span className="lg-tag">Warning</span>}
      {line.spans.length === 0
        ? ' '
        : line.spans.map((s, i) => (
            <span key={i} className={s.cls} style={s.style}>
              {s.text}
            </span>
          ))}
    </div>
  )
}

export function LogView({ steps, failed }: { steps: LogStep[]; failed: boolean }) {
  const [openSteps, setOpenSteps] = useState(() => initialOpen(steps, failed))
  const [openGroups, setOpenGroups] = useState<Set<number>>(new Set())
  const [full, setFull] = useState<Set<number>>(new Set())
  const [wrap, setWrap] = useState(loadWrap)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(-1)
  const [copied, setCopied] = useState<number | null>(null)
  const scrollTo = useRef<number | null>(null)

  const stepOf = useMemo(() => {
    const m = new Map<number, LogStep>()
    for (const s of steps) for (const l of s.lines) m.set(l.index, s)
    return m
  }, [steps])

  const groupStarts = useMemo(() => {
    const out = new Set<number>()
    for (const s of steps)
      s.lines.forEach((l, i) => {
        if (l.group >= 0 && (i === 0 || s.lines[i - 1].group !== l.group)) out.add(l.index)
      })
    return out
  }, [steps])

  const q = query.trim().toLowerCase()
  const targets = useMemo(() => {
    const out: LogLine[] = []
    for (const s of steps)
      for (const l of s.lines) if (q ? l.text.toLowerCase().includes(q) : l.kind === 'error') out.push(l)
    return out
  }, [steps, q])
  const matchSet = useMemo(() => new Set(q ? targets.map((l) => l.index) : []), [targets, q])
  const current = cursor >= 0 ? targets[cursor] : undefined

  useEffect(() => {
    const target = scrollTo.current
    if (target === null) return
    scrollTo.current = null
    requestAnimationFrame(() =>
      document.getElementById(`log-${target}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }),
    )
  })

  function jump(delta: number) {
    if (!targets.length) return
    const next = (cursor + delta + targets.length) % targets.length
    const line = targets[next]
    const step = stepOf.get(line.index)!
    setCursor(next)
    setOpenSteps((s) => new Set(s).add(step.id))
    if (line.group >= 0) setOpenGroups((g) => new Set(g).add(line.group))
    setFull((f) => new Set(f).add(step.id))
    scrollTo.current = line.index
  }

  function toggle<T>(set: Set<T>, value: T): Set<T> {
    const n = new Set(set)
    if (n.has(value)) n.delete(value)
    else n.add(value)
    return n
  }

  function setWrapPref(v: boolean) {
    setWrap(v)
    try {
      localStorage.setItem(WRAP_KEY, v ? 'on' : 'off')
    } catch {
      void 0
    }
  }

  async function copy(step: LogStep) {
    try {
      await navigator.clipboard.writeText(stepText(step))
      setCopied(step.id)
      setTimeout(() => setCopied((c) => (c === step.id ? null : c)), 1500)
    } catch {
      setCopied(null)
    }
  }

  const label = q ? 'match' : 'error'

  return (
    <section className={`lg${wrap ? ' is-wrap' : ''}`}>
      <div className="lg-steps">
        {steps.map((step) => {
          const open = openSteps.has(step.id)
          const visible = step.lines.filter((l) => l.group < 0 || openGroups.has(l.group) || groupStarts.has(l.index))
          const hidden = !full.has(step.id) && visible.length > MAX_LINES ? visible.length - MAX_LINES : 0
          const shown = hidden ? visible.slice(hidden) : visible
          const stepMatches = q ? step.lines.filter((l) => matchSet.has(l.index)).length : 0
          let prevGroup = -1
          return (
            <div key={step.id} className={`lg-step${step.errors ? ' has-errors' : ''}`}>
              <button className="lg-step-head" aria-expanded={open} onClick={() => setOpenSteps((s) => toggle(s, step.id))}>
                <Icon name="chevronRight" size={18} className={`lg-chevron${open ? ' is-open' : ''}`} />
                <span className="lg-step-title">{step.title}</span>
                {step.errors > 0 && <span className="lg-count is-error">{step.errors}</span>}
                {step.warnings > 0 && <span className="lg-count is-warning">{step.warnings}</span>}
                {stepMatches > 0 && <span className="lg-count is-match">{stepMatches}</span>}
              </button>
              {open && (
                <div className="lg-lines">
                  <button className="lg-copy" onClick={() => copy(step)} aria-label="Copy step log">
                    <Icon name={copied === step.id ? 'check' : 'copy'} size={16} />
                  </button>
                  {hidden > 0 && (
                    <button className="lg-more" onClick={() => setFull((f) => new Set(f).add(step.id))}>
                      Show {hidden.toLocaleString()} earlier lines
                    </button>
                  )}
                  {shown.map((line) => {
                    const header =
                      line.group >= 0 && line.group !== prevGroup ? step.groups.find((g) => g.id === line.group) : undefined
                    prevGroup = line.group
                    const groupOpen = line.group < 0 || openGroups.has(line.group)
                    const mark = current?.index === line.index ? ' is-current' : matchSet.has(line.index) ? ' is-match' : ''
                    return (
                      <Fragment key={line.index}>
                        {header && (
                          <button
                            className="lg-group"
                            aria-expanded={groupOpen}
                            onClick={() => setOpenGroups((g) => toggle(g, header.id))}
                          >
                            <Icon name="chevronRight" size={14} className={`lg-chevron${groupOpen ? ' is-open' : ''}`} />
                            {header.title}
                          </button>
                        )}
                        {groupOpen && <Line line={line} mark={mark} />}
                      </Fragment>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>

      <div className="lg-bar">
        <label className="lg-search">
          <Icon name="search" size={18} className="fg-muted" />
          <input
            type="search"
            placeholder="Search log"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setCursor(-1)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                jump(e.shiftKey ? -1 : 1)
              }
            }}
            enterKeyHint="search"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
        </label>
        <span className="lg-counter muted">
          {targets.length === 0
            ? q
              ? 'No match'
              : 'No errors'
            : cursor >= 0
              ? `${cursor + 1}/${targets.length}`
              : `${targets.length} ${label}${targets.length === 1 ? '' : label === 'match' ? 'es' : 's'}`}
        </span>
        <button className="icon-btn" aria-label={`Previous ${label}`} disabled={!targets.length} onClick={() => jump(-1)}>
          <Icon name="chevronDown" size={22} className="lg-up" />
        </button>
        <button className="icon-btn" aria-label={`Next ${label}`} disabled={!targets.length} onClick={() => jump(1)}>
          <Icon name="chevronDown" size={22} />
        </button>
        <button
          className={`icon-btn lg-wrap${wrap ? ' is-on' : ''}`}
          aria-label="Wrap long lines"
          aria-pressed={wrap}
          onClick={() => setWrapPref(!wrap)}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 6h18M3 12h15a3 3 0 0 1 0 6h-4M3 18h7M16 16l-2 2 2 2" />
          </svg>
        </button>
      </div>
    </section>
  )
}


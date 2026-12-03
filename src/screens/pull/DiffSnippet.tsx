export function DiffSnippet({ hunk, lines = 4 }: { hunk: string; lines?: number }) {
  const all = hunk.split('\n')
  const body = all.filter((l) => !l.startsWith('@@'))
  const shown = body.slice(-lines)
  return (
    <pre className="tl-diff" aria-label="Diff context">
      {shown.map((l, i) => {
        const cls = l.startsWith('+') ? 'is-add' : l.startsWith('-') ? 'is-del' : ''
        return (
          <div key={i} className={`tl-diff-line ${cls}`}>
            <span className="tl-diff-sign">{l[0] === '+' || l[0] === '-' ? l[0] : ' '}</span>
            <span>{l.slice(1) || ' '}</span>
          </div>
        )
      })}
    </pre>
  )
}

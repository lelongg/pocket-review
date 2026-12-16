import { useEffect, useState } from 'react'
import { isTypingTarget, sheetIsOpen } from '../lib/hotkeys'
import './ShortcutsHelp.css'

type Entry = [keys: string[], sep: string, label: string]

const GROUPS: { title: string; keys: Entry[] }[] = [
  {
    title: 'Inbox',
    keys: [
      [['j', 'k'], '/', 'Next / previous pull request'],
      [['o', 'Enter'], 'or', 'Open the selected pull request'],
      [['1', '9'], '–', 'Switch tab'],
      [['/'], '', 'Search'],
    ],
  },
  {
    title: 'Pull request',
    keys: [
      [['1', '2', '3', '4'], '/', 'Overview / Files / Checks / Activity'],
      [['u'], '', 'Back to the inbox'],
    ],
  },
  {
    title: 'Files',
    keys: [
      [['j', 'k'], '/', 'Next / previous file'],
      [['n', 'p'], '/', 'Next / previous change'],
      [['v'], '', 'Mark viewed and go to the next file'],
      [['x'], '', 'Toggle viewed'],
      [['o'], 'hold', 'Hold to show the old code'],
      [['b'], '', 'Show or hide the file tree'],
      [['w'], '', 'Soft wrap'],
      [['r'], '', 'Finish review'],
      [['/', 'f'], 'or', 'Filter files'],
    ],
  },
  {
    title: 'Checks',
    keys: [[['j', 'k'], '/', 'Next / previous job']],
  },
  {
    title: 'Everywhere',
    keys: [
      [['?'], '', 'Show this help'],
      [['Esc'], '', 'Close a panel, leave a field'],
    ],
  },
]

export function ShortcutsHelp() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (open) {
          setOpen(false)
          return
        }
        if (isTypingTarget(e.target) && !sheetIsOpen()) (e.target as HTMLElement).blur()
        return
      }
      if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return
      if (!open && sheetIsOpen()) return
      e.preventDefault()
      setOpen((o) => !o)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  if (!open) return null
  return (
    <div className="shortcuts-backdrop" onClick={() => setOpen(false)}>
      <div className="shortcuts" role="dialog" aria-label="Keyboard shortcuts" onClick={(e) => e.stopPropagation()}>
        <div className="shortcuts-title">Keyboard shortcuts</div>
        <div className="shortcuts-grid">
          {GROUPS.map((g) => (
            <section key={g.title}>
              <h3>{g.title}</h3>
              {g.keys.map(([keys, sep, label]) => (
                <div key={label} className="shortcuts-row">
                  <span className="shortcuts-keys">
                    {keys.length === 1 && sep && <span className="muted">{sep} </span>}
                    {keys.map((k, i) => (
                      <span key={k}>
                        {i > 0 && <span className="muted"> {sep} </span>}
                        <kbd>{k}</kbd>
                      </span>
                    ))}
                  </span>
                  <span>{label}</span>
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}

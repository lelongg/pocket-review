import { BottomSheet } from '../../components/BottomSheet'
import { Icon } from '../../components/Icon'
import type { InboxView } from './views'
import './InboxFilters.css'

export function TabsSheet({
  open,
  views,
  onChange,
  onRestore,
  onClose,
}: {
  open: boolean
  views: InboxView[]
  onChange: (v: InboxView[]) => void
  onRestore: () => void
  onClose: () => void
}) {
  const shown = views.filter((v) => !v.hidden).length
  const move = (i: number, j: number) => {
    const next = [...views]
    ;[next[i], next[j]] = [next[j], next[i]]
    onChange(next)
  }
  const toggle = (id: string) => onChange(views.map((v) => (v.id === id ? { ...v, hidden: v.hidden ? undefined : true } : v)))
  return (
    <BottomSheet open={open} onClose={onClose} title="Tabs">
      <div className="ifl-sheet">
        <div className="ifl-levels">
          {views.map((v, i) => (
            <div key={v.id} className={`ifl-level tabs-row${v.hidden ? ' is-off' : ''}`}>
              <button
                type="button"
                className="icon-btn"
                aria-label={v.hidden ? `Show ${v.name}` : `Hide ${v.name}`}
                aria-pressed={!v.hidden}
                disabled={!v.hidden && shown <= 1}
                onClick={() => toggle(v.id)}
              >
                <Icon name={v.hidden ? 'eyeOff' : 'eye'} size={18} />
              </button>
              <span className="ifl-level-name">{v.name}</span>
              <button type="button" className="icon-btn" aria-label="Move up" disabled={i === 0} onClick={() => move(i, i - 1)}>
                <Icon name="chevronUp" size={18} />
              </button>
              <button type="button" className="icon-btn" aria-label="Move down" disabled={i === views.length - 1} onClick={() => move(i, i + 1)}>
                <Icon name="chevronDown" size={18} />
              </button>
            </div>
          ))}
        </div>
        <p className="view-hint muted">Every tab is a view: its filters are the ones shown under the search field. Tap the open tab to rename or delete it.</p>
        <div className="ifl-sheet-actions">
          <button type="button" className="btn" onClick={onRestore}>
            Restore default tabs
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </BottomSheet>
  )
}

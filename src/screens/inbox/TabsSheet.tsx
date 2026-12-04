import { BottomSheet } from '../../components/BottomSheet'
import { Icon } from '../../components/Icon'
import type { TabLayout } from './tabs'
import './InboxFilters.css'

export function TabsSheet({
  open,
  tabs,
  layout,
  onChange,
  onClose,
}: {
  open: boolean
  tabs: { id: string; label: string; view: boolean }[]
  layout: TabLayout
  onChange: (l: TabLayout) => void
  onClose: () => void
}) {
  const hidden = new Set(layout.hidden)
  const shown = tabs.filter((t) => !hidden.has(t.id)).length
  const move = (i: number, j: number) => {
    const ids = tabs.map((t) => t.id)
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    onChange({ ...layout, order: ids })
  }
  const toggle = (id: string) =>
    onChange({ ...layout, hidden: hidden.has(id) ? layout.hidden.filter((x) => x !== id) : [...layout.hidden, id] })
  return (
    <BottomSheet open={open} onClose={onClose} title="Tabs">
      <div className="ifl-sheet">
        <div className="ifl-levels">
          {tabs.map((t, i) => {
            const off = hidden.has(t.id)
            return (
              <div key={t.id} className={`ifl-level tabs-row${off ? ' is-off' : ''}`}>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={off ? `Show ${t.label}` : `Hide ${t.label}`}
                  aria-pressed={!off}
                  disabled={!off && shown <= 1}
                  onClick={() => toggle(t.id)}
                >
                  <Icon name={off ? 'eyeOff' : 'eye'} size={18} />
                </button>
                <span className="ifl-level-name">{t.label}</span>
                {t.view && <span className="tabs-kind muted">View</span>}
                <button type="button" className="icon-btn" aria-label="Move up" disabled={i === 0} onClick={() => move(i, i - 1)}>
                  <Icon name="chevronUp" size={18} />
                </button>
                <button type="button" className="icon-btn" aria-label="Move down" disabled={i === tabs.length - 1} onClick={() => move(i, i + 1)}>
                  <Icon name="chevronDown" size={18} />
                </button>
              </div>
            )
          })}
        </div>
        <p className="view-hint muted">Hidden tabs keep their filters. Tap an open view’s tab to rename or delete it.</p>
        <div className="ifl-sheet-actions">
          <button type="button" className="btn" onClick={() => onChange({ order: [], hidden: [] })}>
            Reset
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </BottomSheet>
  )
}

import { useState } from 'react'
import { SECTIONS, type SectionId } from '../../api/inbox'
import { BottomSheet } from '../../components/BottomSheet'
import './InboxFilters.css'

export function ViewSheet({
  open,
  title,
  initialName,
  initialBase,
  onSave,
  onClose,
  onDelete,
  onMove,
}: {
  open: boolean
  title: string
  initialName: string
  initialBase: SectionId
  onSave: (name: string, base: SectionId) => void
  onClose: () => void
  onDelete?: () => void
  onMove?: (dir: -1 | 1) => void
}) {
  const [name, setName] = useState(initialName)
  const [base, setBase] = useState<SectionId>(initialBase)
  const [confirm, setConfirm] = useState(false)
  const save = () => {
    if (!name.trim()) return
    onSave(name.trim(), base)
    onClose()
  }
  return (
    <BottomSheet open={open} onClose={onClose} title={title}>
      <div className="ifl-sheet">
        <section>
          <h3>Name</h3>
          <input
            className="view-name"
            placeholder="e.g. Release blockers"
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && save()}
          />
        </section>
        <section>
          <h3>Starts from</h3>
          <div className="ifl-seg" role="radiogroup">
            {SECTIONS.map((s) => (
              <button
                key={s.id}
                type="button"
                role="radio"
                aria-checked={base === s.id}
                className={`ifl-seg-btn${base === s.id ? ' is-on' : ''}`}
                onClick={() => setBase(s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>
          <p className="view-hint muted">The view keeps the search, repositories, filters, grouping and sort you set while it is open.</p>
        </section>
        {onMove && (
          <section className="view-row">
            <button type="button" className="btn" onClick={() => onMove(-1)}>
              Move left
            </button>
            <button type="button" className="btn" onClick={() => onMove(1)}>
              Move right
            </button>
          </section>
        )}
        <div className="ifl-sheet-actions">
          {onDelete && (
            <button type="button" className="btn btn-danger-ghost" onClick={() => (confirm ? (onDelete(), onClose()) : setConfirm(true))}>
              {confirm ? 'Tap to delete' : 'Delete'}
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={save} disabled={!name.trim()}>
            Save
          </button>
        </div>
      </div>
    </BottomSheet>
  )
}

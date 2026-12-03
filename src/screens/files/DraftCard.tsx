import { useState } from 'react'
import { Markdown } from '../../components/Markdown'
import type { DraftComment, NewDraft } from '../../review/store'
import { Composer } from './Composer'
import { rangeLabel } from './format'
import { EditIcon, TrashIcon } from './icons'
import './comments.css'

export function DraftCard({
  draft,
  onUpdate,
  onRemove,
}: {
  draft: DraftComment
  onUpdate: (patch: Partial<NewDraft>) => void
  onRemove: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(draft.body)

  if (editing) {
    const save = () => {
      if (!text.trim()) return
      onUpdate({ body: text })
      setEditing(false)
    }
    return (
      <div className="thread card draft">
        <Composer value={text} onChange={setText} onSubmit={save} autoFocus hint={<span className="pill pending-pill">Pending</span>}>
          <button
            className="btn btn-ghost"
            onClick={() => {
              setText(draft.body)
              setEditing(false)
            }}
          >
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={!text.trim()}>
            Save
          </button>
        </Composer>
      </div>
    )
  }

  return (
    <div className="thread card draft">
      <div className="cmt">
        <div className="cmt-head">
          <span className="pill pending-pill">Pending</span>
          <span className="muted cmt-range mono">{rangeLabel(draft)}</span>
          <span className="cmt-spacer" />
          <button className="icon-btn" aria-label="Edit comment" onClick={() => setEditing(true)}>
            <EditIcon size={18} />
          </button>
          <button
            className="icon-btn danger-icon"
            aria-label="Delete comment"
            onClick={() => {
              if (confirm('Delete this pending comment?')) onRemove()
            }}
          >
            <TrashIcon size={18} />
          </button>
        </div>
        <Markdown source={draft.body} className="cmt-body" />
      </div>
    </div>
  )
}

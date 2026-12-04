import { FoldChevron } from '../icons'

export type FoldMark = { at: number; folded: boolean } | null

export function FoldCell({ mark, onFold }: { mark: FoldMark | undefined; onFold: (at: number) => void }) {
  if (mark === undefined) return null
  return (
    <span className="dl-fold">
      {mark && (
        <button
          type="button"
          className={`dl-fold-btn${mark.folded ? ' folded' : ''}`}
          onClick={() => onFold(mark.at)}
          aria-expanded={!mark.folded}
          aria-label={mark.folded ? `Unfold block at line ${mark.at}` : `Fold block at line ${mark.at}`}
        >
          <FoldChevron size={14} />
        </button>
      )}
    </span>
  )
}

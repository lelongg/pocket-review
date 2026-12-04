import type { ReactNode } from 'react'
import type { PullFile } from '../../api/types'

type P = { size?: number }

function Svg({ size = 20, children, stroke = 2 }: P & { children: ReactNode; stroke?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}

export const ChevronLeft = (p: P) => <Svg {...p} stroke={2.2}><path d="M15 18l-6-6 6-6" /></Svg>
export const ChevronRight = (p: P) => <Svg {...p} stroke={2.2}><path d="M9 18l6-6-6-6" /></Svg>
export const ListIcon = (p: P) => <Svg {...p}><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" /></Svg>
export const SearchIcon = (p: P) => <Svg {...p}><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></Svg>
export const CloseIcon = (p: P) => <Svg {...p}><path d="M18 6L6 18M6 6l12 12" /></Svg>
export const CheckIcon = (p: P) => <Svg {...p} stroke={3}><path d="M20 6L9 17l-5-5" /></Svg>
export const ChatIcon = (p: P) => <Svg {...p}><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></Svg>
export const WrapIcon = (p: P) => <Svg {...p}><path d="M3 6h18M3 12h15a3 3 0 0 1 0 6h-4m0 0l2-2m-2 2l2 2M3 18h7" /></Svg>
export const NoWrapIcon = (p: P) => <Svg {...p}><path d="M3 6h18M3 12h18M3 18h18M17 9l3 3-3 3" /></Svg>
export const ExternalIcon = (p: P) => <Svg {...p}><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></Svg>
export const SuggestIcon = (p: P) => <Svg {...p}><path d="M4 7h10M4 12h7M4 17h5M14 17l7-7-3-3-7 7v3h3z" /></Svg>
export const TrashIcon = (p: P) => <Svg {...p}><path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></Svg>
export const EditIcon = (p: P) => <Svg {...p}><path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" /></Svg>
export const FileIcon = (p: P) => <Svg {...p}><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8l-5-5zM14 3v5h5" /></Svg>
export const ExpandUpIcon = (p: P) => <Svg {...p}><path d="M12 15V4M7 9l5-5 5 5M4 20h16" /></Svg>
export const ExpandDownIcon = (p: P) => <Svg {...p}><path d="M12 9v11M7 15l5 5 5-5M4 4h16" /></Svg>
export const ExpandAllIcon = (p: P) => <Svg {...p}><path d="M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4" /></Svg>
export const FoldChevron = (p: P) => <Svg {...p} stroke={2.4}><path d="M6 9l6 6 6-6" /></Svg>
export const FoldAllIcon = (p: P) => <Svg {...p}><path d="M8 3l4 4 4-4M8 21l4-4 4 4M4 12h16" /></Svg>
export const UnfoldAllIcon = (p: P) => <Svg {...p}><path d="M8 7l4-4 4 4M8 17l4 4 4-4M4 12h16" /></Svg>
export const ArrowRight = (p: P) => <Svg {...p}><path d="M5 12h14M13 6l6 6-6 6" /></Svg>

const STATUS: Record<string, { label: string; cls: string; path: string }> = {
  added: { label: 'Added', cls: 'st-added', path: 'M12 8v8M8 12h8' },
  removed: { label: 'Removed', cls: 'st-removed', path: 'M8 12h8' },
  renamed: { label: 'Renamed', cls: 'st-renamed', path: 'M8 12h8M13 9l3 3-3 3' },
  copied: { label: 'Copied', cls: 'st-renamed', path: 'M8 12h8M13 9l3 3-3 3' },
}

export function StatusIcon({ status, size = 18 }: { status: PullFile['status']; size?: number }) {
  const s = STATUS[status] ?? { label: 'Modified', cls: 'st-modified', path: '' }
  return (
    <span className={`status-icon ${s.cls}`} title={s.label} aria-label={s.label}>
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
        {s.path ? <path d={s.path} /> : <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />}
      </svg>
    </span>
  )
}
export const HistoryIcon = (p: P) => <Svg {...p}><path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 3" /></Svg>

import type { CSSProperties, ReactNode } from 'react'

const paths: Record<string, ReactNode> = {
  plus: <path d="M12 5v14M5 12h14" />,
  more: (
    <>
      <circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  external: <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  play: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M10.2 8.8v6.4l5-3.2z" />
    </>
  ),
  x: <path d="M6 6l12 12M18 6L6 18" />,
  flow: (
    <>
      <circle cx="5" cy="12" r="2.2" />
      <circle cx="12" cy="12" r="2.2" />
      <circle cx="19" cy="12" r="2.2" />
      <path d="M7.2 12h2.6M14.2 12h2.6" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  comment: <path d="M4.5 5.5h15a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H11l-4.5 3.5V16.5h-2a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z" />,
  chevronDown: <path d="M6 9l6 6 6-6" />,
  chevronUp: <path d="M6 15l6-6 6 6" />,
  chevronRight: <path d="M9 6l6 6-6 6" />,
  send: <path d="M4.5 12L20 4.5 16.5 20l-4-6.5-8-1.5zM12.5 13.5L20 4.5" />,
  refresh: <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4" />,
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
      <path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" />
    </>
  ),
  file: <path d="M13.5 3.5H7a1.5 1.5 0 0 0-1.5 1.5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8.5l-5-5zM13.5 3.5v5h5" />,
  branch: (
    <>
      <circle cx="7" cy="5.5" r="2" />
      <circle cx="7" cy="18.5" r="2" />
      <circle cx="17" cy="7.5" r="2" />
      <path d="M7 7.5v9M17 9.5c0 4-10 2.5-10 7" />
    </>
  ),
  pr: (
    <>
      <circle cx="6.5" cy="5.5" r="2.25" />
      <circle cx="6.5" cy="18.5" r="2.25" />
      <circle cx="17.5" cy="18.5" r="2.25" />
      <path d="M6.5 7.75v8.5M17.5 16.25V9.5a2.5 2.5 0 0 0-2.5-2.5h-4M13 4.5L10.5 7 13 9.5" />
    </>
  ),
  prDraft: (
    <>
      <circle cx="6.5" cy="5.5" r="2.25" />
      <circle cx="6.5" cy="18.5" r="2.25" />
      <circle cx="17.5" cy="18.5" r="2.25" />
      <path d="M6.5 7.75v8.5M17.5 13.5v-.5M17.5 9.5V9M17.5 5.5V5" />
    </>
  ),
  merged: (
    <>
      <circle cx="6.5" cy="5.5" r="2.25" />
      <circle cx="6.5" cy="18.5" r="2.25" />
      <circle cx="17.5" cy="13" r="2.25" />
      <path d="M6.5 7.75v8.5M6.5 7.75c0 3 2 5.25 5 5.25h3.75" />
    </>
  ),
  prClosed: (
    <>
      <circle cx="6.5" cy="5.5" r="2.25" />
      <circle cx="6.5" cy="18.5" r="2.25" />
      <circle cx="17.5" cy="18.5" r="2.25" />
      <path d="M6.5 7.75v8.5M17.5 16.25V12M15 4l5 5M20 4l-5 5" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.75" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5c1.6 0 3 .5 4.2 1.1M21.5 12s-3.5 6.5-9.5 6.5c-1.6 0-3-.5-4.2-1.1" />
      <path d="M4 20L20 4" />
    </>
  ),
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  commit: (
    <>
      <circle cx="12" cy="12" r="3.5" />
      <path d="M2.5 12h6M15.5 12h6" />
    </>
  ),
  dot: <circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none" />,
  alert: <path d="M12 4.5L21 19.5H3L12 4.5zM12 10v4M12 16.8v.2" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M4.6 4.6L6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4" />
    </>
  ),
  moon: <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />,
  device: (
    <>
      <rect x="7" y="2.5" width="10" height="19" rx="2" />
      <path d="M11 18.5h2" />
    </>
  ),
  inbox: <path d="M3.5 13.5l2.5-8h12l2.5 8v5a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-5zM3.5 13.5H8l1.5 2.5h5l1.5-2.5h4.5" />,
  reply: <path d="M10 8.5L5 13l5 4.5M5 13h9a5 5 0 0 1 5 5v1" />,
  trash: <path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13" />,
  tag: (
    <>
      <path d="M3.5 12.6V4.5a1 1 0 0 1 1-1h8.1a1 1 0 0 1 .7.3l7.4 7.4a1 1 0 0 1 0 1.4l-8.1 8.1a1 1 0 0 1-1.4 0l-7.4-7.4a1 1 0 0 1-.3-.7z" />
      <circle cx="8" cy="8" r="1.4" />
    </>
  ),
  edit: <path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" />,
  filter: <path d="M4 6h16M7 12h10M10 18h4" />,
  repo: <path d="M5 18.5V5a2 2 0 0 1 2-2h12v13.5H7A2 2 0 0 0 5 18.5zm0 0A2 2 0 0 0 7 20.5h12M9 7h6" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
}

export type IconName = keyof typeof paths

export function Icon({
  name,
  size = 20,
  className,
  style,
  strokeWidth = 1.9,
}: {
  name: IconName
  size?: number
  className?: string
  style?: CSSProperties
  strokeWidth?: number
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={{ flexShrink: 0, ...style }}
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  )
}

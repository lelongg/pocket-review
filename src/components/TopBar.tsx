import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { OfflineChip } from '../offline/OfflineChip'
import './TopBar.css'

export function TopBar({
  title,
  subtitle,
  back,
  actions,
  children,
}: {
  title: ReactNode
  subtitle?: ReactNode
  back?: string | boolean
  actions?: ReactNode
  children?: ReactNode
}) {
  const navigate = useNavigate()
  return (
    <header className="topbar">
      <div className="topbar-row">
        {back && (
          <button
            className="icon-btn"
            aria-label="Back"
            onClick={() => (typeof back === 'string' ? navigate(back) : navigate(-1))}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 18l-6-6 6-6" />
            </svg>
          </button>
        )}
        <div className="topbar-title">
          <div className="topbar-main">{title}</div>
          {subtitle && <div className="topbar-sub">{subtitle}</div>}
        </div>
        <OfflineChip />
        {actions && <div className="topbar-actions">{actions}</div>}
      </div>
      {children}
    </header>
  )
}

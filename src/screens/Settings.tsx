import { setToken } from '../api/client'
import { useViewer } from '../api/viewer'
import { Avatar } from '../components/Avatar'
import { TopBar } from '../components/TopBar'

export function Settings() {
  const viewer = useViewer()
  return (
    <>
      <TopBar title="Settings" back="/" />
      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
        {viewer.data && (
          <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 16 }}>
            <Avatar src={viewer.data.avatar_url} size={48} />
            <div>
              <div style={{ fontWeight: 650 }}>{viewer.data.name ?? viewer.data.login}</div>
              <div className="muted">@{viewer.data.login}</div>
            </div>
          </div>
        )}
        <button
          className="btn btn-danger btn-block"
          onClick={() => {
            setToken(null)
            window.location.hash = '#/'
            window.location.reload()
          }}
        >
          Sign out
        </button>
      </div>
    </>
  )
}

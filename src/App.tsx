import { Navigate, Route, Routes } from 'react-router-dom'
import { getToken } from './api/client'
import { Login } from './screens/Login'
import { Inbox } from './screens/Inbox'
import { PullScreen } from './screens/PullScreen'
import { CheckScreen } from './screens/check/CheckScreen'
import { Settings } from './screens/Settings'
import { ShortcutsHelp } from './components/ShortcutsHelp'

export default function App() {
  if (!getToken()) {
    return (
      <Routes>
        <Route path="*" element={<Login />} />
      </Routes>
    )
  }
  return (
    <>
    <ShortcutsHelp />
    <Routes>
      <Route path="/" element={<Inbox />} />
      <Route path="/settings" element={<Settings />} />
      <Route path="/:owner/:repo/pull/:number/checks/:checkId" element={<CheckScreen />} />
      <Route path="/:owner/:repo/pull/:number/*" element={<PullScreen />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </>
  )
}

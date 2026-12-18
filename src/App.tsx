import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { getToken } from './api/client'
import { Login } from './screens/Login'
import { Inbox } from './screens/Inbox'
import { PullScreen } from './screens/PullScreen'
import { ActionsScreen } from './screens/actions/ActionsScreen'
import { RepoPicker } from './screens/actions/RepoPicker'
import { RunScreen } from './screens/actions/RunScreen'
import { CheckScreen } from './screens/check/CheckScreen'
import { Settings } from './screens/Settings'
import { ShortcutsHelp } from './components/ShortcutsHelp'

const FlowScreen = lazy(() => import('./screens/flow/FlowScreen').then((m) => ({ default: m.FlowScreen })))
const SchedulingScreen = lazy(() => import('./screens/actions/SchedulingScreen').then((m) => ({ default: m.SchedulingScreen })))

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
      <Route path="/actions" element={<RepoPicker />} />
      <Route path="/flow" element={<Suspense fallback={null}><FlowScreen /></Suspense>} />
      <Route path="/flow/:name" element={<Suspense fallback={null}><FlowScreen /></Suspense>} />
      <Route path="/flow/:name/:number" element={<Suspense fallback={null}><FlowScreen /></Suspense>} />
      <Route path="/:owner/:repo/actions" element={<ActionsScreen />} />
      <Route path="/:owner/:repo/actions/scheduling" element={<Suspense fallback={null}><SchedulingScreen /></Suspense>} />
      <Route path="/:owner/:repo/actions/runs/:runId" element={<RunScreen />} />
      <Route path="/:owner/:repo/actions/jobs/:checkId" element={<CheckScreen />} />
      <Route path="/:owner/:repo/pull/:number/checks/:checkId" element={<CheckScreen />} />
      <Route path="/:owner/:repo/pull/:number/*" element={<PullScreen />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </>
  )
}

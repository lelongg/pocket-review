import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { HashRouter } from 'react-router-dom'
import App from './App.tsx'
import { GitHubError, setToken } from './api/client'
import { completeOAuth } from './api/oauth'
import { applyCodePrefs } from './lib/codePrefs'
import { applyTheme, getTheme } from './lib/theme'
import './index.css'

applyTheme(getTheme())
applyCodePrefs()

function onError(error: unknown) {
  if (error instanceof GitHubError && error.status === 401) {
    setToken(null)
    window.location.hash = '#/'
    window.location.reload()
  }
}

const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      retry: (count, error) =>
        !(error instanceof GitHubError && [401, 403, 404, 422].includes(error.status)) && count < 1,
    },
  },
})

await completeOAuth()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <HashRouter>
        <App />
      </HashRouter>
    </QueryClientProvider>
  </StrictMode>,
)

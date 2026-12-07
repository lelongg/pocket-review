import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { rest, setToken } from '../api/client'
import { useViewer } from '../api/viewer'
import { Avatar } from '../components/Avatar'
import { ErrorBox } from '../components/ErrorBox'
import { Icon, type IconName } from '../components/Icon'
import { TopBar } from '../components/TopBar'
import {
  DEFAULT_CODE_PREFS,
  DIFF_LAYOUTS,
  type DiffLayout,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  FONT_SIZE_STEP,
  NAV_STARTS,
  TAB_SIZES,
  type NavStart,
  resetCodePrefs,
  setCodePrefs,
  useCodePrefs,
} from '../lib/codePrefs'
import { getTheme, setTheme, type Theme } from '../lib/theme'
import './files/DiffView.css'
import './Settings.css'

interface RateResource {
  limit: number
  remaining: number
  used: number
  reset: number
}

const THEMES: { id: Theme; label: string; icon: IconName }[] = [
  { id: 'system', label: 'System', icon: 'device' },
  { id: 'light', label: 'Light', icon: 'sun' },
  { id: 'dark', label: 'Dark', icon: 'moon' },
]

const LAYOUT_LABEL: Record<DiffLayout, string> = { auto: 'Auto', unified: 'Unified', split: 'Side by side' }

const LAYOUT_HINT: Record<DiffLayout, string> = {
  auto: 'Old and new side by side on wide screens (1200 px and more), one column on phones. Hold to see old code keeps one column.',
  unified: 'Always one column, removed lines above added ones.',
  split: 'Always old on the left and new on the right, even on narrow screens, unless Hold to see old code is on. Long lines wrap.',
}

const NAV_START_LABEL: Record<NavStart, string> = { auto: 'Auto', always: 'Always', tap: 'On tap' }

const NAV_START_HINT: Record<NavStart, string> = {
  auto: 'Starts in the background when a PR opens. On mobile data or in data saver, only what is already downloaded starts. On low battery, it waits for your tap.',
  always: 'Starts in the background when a PR opens, downloading what it needs on any network.',
  tap: 'Starts only when you tap a symbol.',
}

const RESOURCES: { id: string; label: string }[] = [
  { id: 'core', label: 'REST API' },
  { id: 'graphql', label: 'GraphQL' },
  { id: 'search', label: 'Search' },
]

const PREVIEW: { kind: 'ctx' | 'add' | 'del'; o?: number; n?: number; text: string }[] = [
  { kind: 'ctx', o: 41, n: 41, text: 'export function total(items: Item[]): number {' },
  { kind: 'del', o: 42, text: '\treturn items.reduce((sum, item) => sum + item.price, 0)' },
  { kind: 'add', n: 42, text: '\treturn items.reduce((sum, item) => sum + item.price * item.quantity, 0)' },
  { kind: 'ctx', o: 43, n: 43, text: '}' },
]

function CodePreview({ wrap }: { wrap: boolean }) {
  return (
    <div className={`diff code-hl ${wrap ? 'diff-wrap' : 'diff-nowrap'} settings-preview`} style={{ ['--num-w' as string]: '2ch' }} aria-hidden="true">
      <div className="diff-scroll">
        <div className="diff-inner">
          {PREVIEW.map((l, i) => (
            <div key={i} className={`dl dl-${l.kind}`}>
              <span className="dl-num">
                <span>{l.o ?? ''}</span>
                <span>{l.n ?? ''}</span>
              </span>
              <span className="dl-sign">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
              <span className="dl-code">{l.text}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function CodeSettings() {
  const prefs = useCodePrefs()
  const isDefault =
    prefs.fontSize === DEFAULT_CODE_PREFS.fontSize &&
    prefs.wrap === DEFAULT_CODE_PREFS.wrap &&
    prefs.tabSize === DEFAULT_CODE_PREFS.tabSize &&
    prefs.flip === DEFAULT_CODE_PREFS.flip &&
    prefs.navStart === DEFAULT_CODE_PREFS.navStart &&
    prefs.layout === DEFAULT_CODE_PREFS.layout
  return (
    <section>
      <div className="settings-heading-row">
        <h2 className="settings-heading">Code viewer</h2>
        <button className="btn btn-ghost settings-reset" onClick={resetCodePrefs} disabled={isDefault}>
          Reset
        </button>
      </div>
      <div className="card settings-code">
        <CodePreview wrap={prefs.wrap} />
        <div className="settings-row">
          <span className="settings-row-label">Font size</span>
          <div className="settings-stepper">
            <button
              className="icon-btn settings-step settings-step-down"
              aria-label="Smaller code font"
              disabled={prefs.fontSize <= FONT_SIZE_MIN}
              onClick={() => setCodePrefs({ fontSize: prefs.fontSize - FONT_SIZE_STEP })}
            >
              A
            </button>
            <span className="settings-size" aria-live="polite">
              {prefs.fontSize} px
            </span>
            <button
              className="icon-btn settings-step settings-step-up"
              aria-label="Larger code font"
              disabled={prefs.fontSize >= FONT_SIZE_MAX}
              onClick={() => setCodePrefs({ fontSize: prefs.fontSize + FONT_SIZE_STEP })}
            >
              A
            </button>
          </div>
        </div>
        <div className="settings-row settings-row-slider">
          <input
            type="range"
            className="settings-slider"
            min={FONT_SIZE_MIN}
            max={FONT_SIZE_MAX}
            step={FONT_SIZE_STEP}
            value={prefs.fontSize}
            aria-label="Code font size"
            onChange={(e) => setCodePrefs({ fontSize: Number(e.target.value) })}
          />
        </div>
        <label className="settings-row">
          <span className="settings-row-label">
            Soft wrap long lines
            <span className="settings-row-hint muted">Off scrolls long lines sideways</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="settings-switch"
            checked={prefs.wrap}
            onChange={(e) => setCodePrefs({ wrap: e.target.checked })}
          />
        </label>
        <div className="settings-row settings-row-stack">
          <span className="settings-row-label">
            Diff layout
            <span className="settings-row-hint muted">{LAYOUT_HINT[prefs.layout]}</span>
          </span>
          <div className="settings-seg" role="radiogroup" aria-label="Diff layout">
            {DIFF_LAYOUTS.map((m) => (
              <button
                key={m}
                role="radio"
                aria-checked={prefs.layout === m}
                className={`settings-seg-opt ${prefs.layout === m ? 'is-active' : ''}`}
                onClick={() => setCodePrefs({ layout: m })}
              >
                {LAYOUT_LABEL[m]}
              </button>
            ))}
          </div>
        </div>
        <label className="settings-row">
          <span className="settings-row-label">
            Hold to see old code
            <span className="settings-row-hint muted">Show only the new version of changed lines. Hold the Old button at the bottom of a file to see what they replaced. Takes priority over the side-by-side layout.</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="settings-switch"
            checked={prefs.flip}
            onChange={(e) => setCodePrefs({ flip: e.target.checked })}
          />
        </label>
        <div className="settings-row">
          <span className="settings-row-label">Tab width</span>
          <div className="settings-seg" role="radiogroup" aria-label="Tab width">
            {TAB_SIZES.map((t) => (
              <button
                key={t}
                role="radio"
                aria-checked={prefs.tabSize === t}
                className={`settings-seg-opt ${prefs.tabSize === t ? 'is-active' : ''}`}
                onClick={() => setCodePrefs({ tabSize: t })}
              >
                {t}
              </button>
            ))}
          </div>
        </div>
        <div className="settings-row settings-row-stack">
          <span className="settings-row-label">
            Precise navigation
            <span className="settings-row-hint muted">{NAV_START_HINT[prefs.navStart]}</span>
          </span>
          <div className="settings-seg" role="radiogroup" aria-label="Start precise navigation">
            {NAV_STARTS.map((m) => (
              <button
                key={m}
                role="radio"
                aria-checked={prefs.navStart === m}
                className={`settings-seg-opt ${prefs.navStart === m ? 'is-active' : ''}`}
                onClick={() => setCodePrefs({ navStart: m })}
              >
                {NAV_START_LABEL[m]}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

function RateRow({ label, r }: { label: string; r: RateResource }) {
  const pct = r.limit ? r.remaining / r.limit : 0
  const mins = Math.max(0, Math.ceil((r.reset * 1000 - Date.now()) / 60000))
  const cls = pct < 0.1 ? 'is-low' : pct < 0.3 ? 'is-mid' : ''
  return (
    <div className="rate-row">
      <div className="rate-top">
        <span className="rate-label">{label}</span>
        <span className="rate-value">
          {r.remaining.toLocaleString()} <span className="muted">/ {r.limit.toLocaleString()}</span>
        </span>
      </div>
      <div className={`rate-bar ${cls}`}>
        <span style={{ width: `${pct * 100}%` }} />
      </div>
      <div className="rate-reset muted">Resets in {mins < 1 ? 'under a minute' : `${mins} min`}</div>
    </div>
  )
}

export function Settings() {
  const viewer = useViewer()
  const [theme, setThemeState] = useState<Theme>(getTheme)
  const rate = useQuery({
    queryKey: ['rate-limit'],
    queryFn: () => rest<{ resources: Record<string, RateResource> }>('/rate_limit'),
    staleTime: 0,
  })

  return (
    <>
      <TopBar title="Settings" back="/" />
      <div className="settings">
        <section className="card settings-account">
          {viewer.data ? (
            <>
              <Avatar src={viewer.data.avatar_url} size={52} />
              <div className="settings-account-text">
                <div className="settings-name">{viewer.data.name ?? viewer.data.login}</div>
                <div className="muted">@{viewer.data.login}</div>
              </div>
            </>
          ) : (
            <>
              <span className="skeleton" style={{ width: 52, height: 52, borderRadius: 26 }} />
              <span className="skeleton" style={{ width: 140, height: 16 }} />
            </>
          )}
        </section>

        <section>
          <h2 className="settings-heading">Appearance</h2>
          <div className="settings-theme" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <button
                key={t.id}
                role="radio"
                aria-checked={theme === t.id}
                className={`settings-theme-opt ${theme === t.id ? 'is-active' : ''}`}
                onClick={() => {
                  setTheme(t.id)
                  setThemeState(t.id)
                }}
              >
                <Icon name={t.icon} size={22} />
                {t.label}
              </button>
            ))}
          </div>
        </section>

        <CodeSettings />

        <section>
          <div className="settings-heading-row">
            <h2 className="settings-heading">API rate limit</h2>
            <button className="icon-btn" aria-label="Refresh rate limit" onClick={() => rate.refetch()}>
              <Icon name="refresh" size={18} className={rate.isFetching ? 'settings-spin' : ''} />
            </button>
          </div>
          {rate.isError ? (
            <ErrorBox error={rate.error} onRetry={() => rate.refetch()} title="Couldn’t load rate limit" />
          ) : (
            <div className="card settings-rate">
              {RESOURCES.map(({ id, label }) =>
                rate.data?.resources[id] ? (
                  <RateRow key={id} label={label} r={rate.data.resources[id]} />
                ) : (
                  <div key={id} className="rate-row">
                    <span className="skeleton" style={{ width: '40%', height: 14 }} />
                    <span className="skeleton" style={{ width: '100%', height: 6, marginTop: 10 }} />
                  </div>
                ),
              )}
            </div>
          )}
        </section>

        <button
          className="btn btn-danger btn-block settings-signout"
          onClick={() => {
            setToken(null)
            window.location.hash = '#/'
            window.location.reload()
          }}
        >
          Sign out
        </button>
        <p className="settings-foot muted">Your token is stored only on this device.</p>
      </div>
    </>
  )
}

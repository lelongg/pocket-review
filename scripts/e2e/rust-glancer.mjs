import { chromium, devices } from 'playwright'

const BASE = process.env.E2E_BASE ?? 'http://localhost:4173/'
const TOKEN = process.env.GITHUB_TOKEN
const TIMEOUT_MS = Number(process.env.E2E_TIMEOUT_MS ?? 240000)
const PR = '#/lelongg/pocket-review/pull/11/files?file=.github/rust-index/fixture/src/main.rs'

const t0 = Date.now()
const stamp = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`
const logs = []

const browser = await chromium.launch()
const context = await browser.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block' })
await context.route('https://api.github.com/**', async (route) => {
  const req = route.request()
  const url = new URL(req.url())
  if (url.pathname === '/graphql') {
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { repository: { pullRequest: null } } }) })
  }
  if (req.method() !== 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  const res = await fetch(url, {
    headers: {
      Accept: req.headers()['accept'] ?? 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
    },
  })
  await route.fulfill({
    status: res.status,
    body: Buffer.from(await res.arrayBuffer()),
    headers: { 'content-type': res.headers.get('content-type') ?? 'application/json', 'access-control-allow-origin': '*' },
  })
})
await context.addInitScript(() => localStorage.setItem('pocket-review.token', 'e2e'))

const page = await context.newPage()
page.on('worker', (w) => w.on('console', (m) => logs.push(`${stamp()} ${m.text()}`)))
page.on('pageerror', (e) => logs.push(`${stamp()} page error: ${e.message}`))

let ok = false
try {
  await page.goto(new URL(PR, BASE).href)
  await page.locator('.dl-code', { hasText: 'regex::Regex::new' }).first().waitFor({ timeout: 60000 })
  const handle = await page.waitForFunction(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.textContent !== 'Regex') continue
      n.parentElement.scrollIntoView({ block: 'center' })
      const range = document.createRange()
      range.setStart(n, 1)
      range.setEnd(n, 3)
      const r = range.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    }
    return null
  }, null, { timeout: 60000 })
  const point = await handle.jsonValue()
  await page.mouse.click(point.x, point.y)
  await page.locator('.nav-chip-pr', { hasText: 'LSP' }).waitFor({ timeout: TIMEOUT_MS })
  const body = await page.locator('.nav-body').innerText()
  if (!body.includes('@crates/regex-')) throw new Error(`Definition is not in the regex crate:\n${body}`)
  ok = true
  console.log(`Rust Glancer answered Regex precisely after ${stamp()}`)
} catch (e) {
  console.error(`Rust Glancer check failed after ${stamp()}: ${e.message}`)
  await page.screenshot({ path: 'e2e-rust-glancer.png' }).catch(() => undefined)
} finally {
  if (!ok) console.error(logs.slice(-80).join('\n'))
  await browser.close()
}
process.exit(ok ? 0 : 1)

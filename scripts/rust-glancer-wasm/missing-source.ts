import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Directory } from '@bjorn3/browser_wasi_shim'
import { child, instantiate, writeFile, type GlancerInstance } from '../../src/nav/rust/wasm/runtime.ts'

const [wasmPath] = process.argv.slice(2)
if (!wasmPath) {
  console.error('usage: node missing-source.ts <rust-glancer.wasm>')
  process.exit(2)
}

const files: Record<string, string> = {
  'Cargo.toml': '[workspace]\nmembers = ["app", "core", "idle"]\nresolver = "2"\n',
  'app/Cargo.toml': '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\ncore = { path = "../core" }\n',
  'app/src/lib.rs': 'pub fn run() -> u32 {\n    core::answer()\n}\n',
  'core/Cargo.toml': '[package]\nname = "core"\nversion = "0.1.0"\nedition = "2021"\n',
  'core/src/lib.rs': 'pub fn answer() -> u32 {\n    42\n}\n',
  'idle/Cargo.toml': '[package]\nname = "idle"\nversion = "0.1.0"\nedition = "2021"\n',
  'idle/src/lib.rs': 'pub fn idle() {}\n',
  'idle/src/main.rs': 'fn main() {\n    idle::idle();\n}\n',
}

const host = mkdtempSync(join(tmpdir(), 'rg-missing-'))
for (const [path, text] of Object.entries(files)) {
  mkdirSync(dirname(join(host, path)), { recursive: true })
  writeFileSync(join(host, path), text)
}
const raw = execFileSync('cargo', ['metadata', '--format-version', '1', '--offline', '--manifest-path', join(host, 'Cargo.toml')], { encoding: 'utf8' })
const metadata = () => JSON.parse(raw.split(host).join('/rg/work'))
const module = await WebAssembly.compile(readFileSync(wasmPath))

let failures = 0
function check(name: string, ok: boolean, detail: unknown) {
  console.log(`${ok ? 'ok' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(detail)}`}`)
  if (!ok) failures++
}

async function session(rg: Directory, omit: string[]): Promise<{ glancer: GlancerInstance; result: { skipped: string[]; reusedCache: boolean } | Error }> {
  for (const [path, text] of Object.entries(files)) if (!omit.includes(path)) writeFile(rg, `work/${path}`, text)
  for (const path of omit) (child(rg, `work/${dirname(path)}`, false) as Directory | null)?.contents.delete(path.split('/').pop()!)
  const glancer = await instantiate(module, { '/rg': rg })
  try {
    return { glancer, result: glancer.call({ method: 'load', metadata: metadata(), cfg: '', reuseCache: true }) }
  } catch (e) {
    return { glancer, result: e as Error }
  }
}

const definition = (g: GlancerInstance, path: string, line: number, character: number) =>
  (g.call<{ path: string }[] | null>({ method: 'definition', path, line, character }) ?? []).map((l) => l.path)

const rg = new Directory(new Map())
const first = await session(rg, ['idle/src/lib.rs'])
check('loads with an untouched member whose lib.rs is absent', !(first.result instanceof Error), String(first.result))
if (!(first.result instanceof Error)) {
  check('reports the skipped target', first.result.skipped.includes('/rg/work/idle/src/lib.rs'), first.result.skipped)
  check('navigates in the rest of the workspace', definition(first.glancer, '/rg/work/app/src/lib.rs', 1, 11).includes('/rg/work/core/src/lib.rs'), null)
}

const second = await session(rg, [])
check('loads once the file appears, over the saved index', !(second.result instanceof Error), String(second.result))
if (!(second.result instanceof Error)) {
  check('navigates into the restored member', definition(second.glancer, '/rg/work/idle/src/main.rs', 1, 11).includes('/rg/work/idle/src/lib.rs'), null)
}

const third = await session(rg, ['core/src/lib.rs'])
check('loads when a dependency loses its lib.rs, over the saved index', !(third.result instanceof Error), String(third.result))
if (!(third.result instanceof Error)) check('reports the dependency as skipped', third.result.skipped.includes('/rg/work/core/src/lib.rs'), third.result.skipped)

const high = new Directory(new Map())
for (const [path, text] of Object.entries(files)) writeFile(high, `work/${path}`, text)
const big = await instantiate(module, { '/rg': high }, () => undefined, { reserveBytes: 2200 * 1048576 })
try {
  const r = big.call<{ stats: string }>({ method: 'load', metadata: metadata(), cfg: '', reuseCache: true })
  check('loads with wasm memory above 2 GiB', big.memoryBytes() > 2 ** 31 && !!r.stats, big.memoryBytes())
  check('navigates with wasm memory above 2 GiB', definition(big, '/rg/work/app/src/lib.rs', 1, 11).includes('/rg/work/core/src/lib.rs'), null)
} catch (e) {
  check('loads with wasm memory above 2 GiB', false, String(e))
}

process.exit(failures ? 1 : 0)

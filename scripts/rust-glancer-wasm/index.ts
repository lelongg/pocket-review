import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { Directory, File } from '@bjorn3/browser_wasi_shim'
import { instantiate, walk } from '../../src/nav/rust/wasm/runtime.ts'

const [wasmPath, rgDir, sysrootDir] = process.argv.slice(2)
if (!wasmPath || !rgDir || !sysrootDir) {
  console.error('usage: node index.ts <rust-glancer.wasm> <rg dir> <sysroot dir>')
  process.exit(2)
}

function load(path: string): Directory {
  const entries = new Map()
  for (const e of readdirSync(path, { withFileTypes: true })) {
    const p = join(path, e.name)
    if (e.isDirectory()) entries.set(e.name, load(p))
    else if (e.isFile()) entries.set(e.name, new File(readFileSync(p)))
  }
  return new Directory(entries)
}

const rg = load(rgDir)
const module = await WebAssembly.compile(readFileSync(wasmPath))
const glancer = await instantiate(module, { '/rg': rg, '/sysroot': load(sysrootDir) }, (line) => console.error(line))
const metadata = JSON.parse(readFileSync(join(rgDir, 'meta', 'cargo-metadata.json'), 'utf8'))
const cfg = readFileSync(join(rgDir, 'meta', 'rustc-cfg.txt'), 'utf8')
const t0 = performance.now()
const stats = glancer.call({ method: 'load', metadata, cfg, sysroot: '/sysroot/lib/rustlib/src/rust/library', reuseCache: true })
const elapsed = Math.round(performance.now() - t0)
console.error(`indexed in ${elapsed} ms, ${(glancer.memoryBytes() / 1048576).toFixed(0)} MiB of wasm memory: ${JSON.stringify(stats)}`)
const target = rg.contents.get('work') instanceof Directory ? (rg.contents.get('work') as Directory).contents.get('target') : undefined
if (target instanceof Directory) {
  for (const [path, data] of walk(target)) {
    const out = join(rgDir, 'work', 'target', path)
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, data)
  }
}
console.log(elapsed)

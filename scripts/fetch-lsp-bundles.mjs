import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const PART = 20 * 1024 * 1024
const root = new URL('..', import.meta.url).pathname
const config = JSON.parse(await readFile(join(root, 'lsp-bundles.json'), 'utf8'))
const out = join(root, 'public', 'lsp')
const local = process.env.LSP_BUNDLES_DIR

await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })

async function load(name) {
  if (local) {
    const file = join(local, `${name}.tar.gz`)
    await stat(file)
    return readFile(file)
  }
  const url = `https://github.com/${config.repo}/releases/download/${config.tag}/${name}.tar.gz`
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
      return Buffer.from(await res.arrayBuffer())
    } catch (e) {
      if (attempt >= 4) throw e
      console.warn(`lsp bundle ${name}: ${e.message}, retrying`)
      await new Promise((resolve) => setTimeout(resolve, attempt * 10_000))
    }
  }
}

const index = { tag: config.tag, bundles: {} }
for (const name of config.bundles) {
  try {
    const data = await load(name)
    const sha256 = createHash('sha256').update(data).digest('hex')
    const parts = []
    for (let off = 0, i = 0; off < data.length; off += PART, i++) {
      const file = `${name}-${sha256.slice(0, 12)}.${i}.bin`
      await writeFile(join(out, file), data.subarray(off, off + PART))
      parts.push({ url: file, size: Math.min(PART, data.length - off) })
    }
    index.bundles[name] = { sha256, size: data.length, parts }
    console.log(`lsp bundle ${name}: ${(data.length / 1048576).toFixed(1)} MiB in ${parts.length} part(s)`)
  } catch (e) {
    console.warn(`lsp bundle ${name} skipped: ${e.message}`)
  }
}
await writeFile(join(out, 'bundles.json'), JSON.stringify(index, null, 2) + '\n')

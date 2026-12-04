class ByteReader {
  private reader: ReadableStreamDefaultReader<Uint8Array>
  private chunks: Uint8Array[] = []
  private buffered = 0
  private done = false
  total = 0

  constructor(stream: ReadableStream<Uint8Array>) {
    this.reader = stream.getReader()
  }

  private async fill(n: number): Promise<boolean> {
    while (this.buffered < n && !this.done) {
      const { done, value } = await this.reader.read()
      if (done) this.done = true
      else if (value.length) {
        this.chunks.push(value)
        this.buffered += value.length
        this.total += value.length
      }
    }
    return this.buffered >= n
  }

  async read(n: number): Promise<Uint8Array | null> {
    if (!(await this.fill(n))) return null
    const out = new Uint8Array(n)
    let off = 0
    while (off < n) {
      const c = this.chunks[0]
      const take = Math.min(c.length, n - off)
      out.set(c.subarray(0, take), off)
      off += take
      if (take === c.length) this.chunks.shift()
      else this.chunks[0] = c.subarray(take)
    }
    this.buffered -= n
    return out
  }

  async skip(n: number): Promise<boolean> {
    while (n > 0) {
      if (!this.buffered && !(await this.fill(1))) return false
      const c = this.chunks[0]
      const take = Math.min(c.length, n)
      if (take === c.length) this.chunks.shift()
      else this.chunks[0] = c.subarray(take)
      this.buffered -= take
      n -= take
    }
    return true
  }

  cancel() {
    void this.reader.cancel().catch(() => undefined)
  }
}

const dec = new TextDecoder()

function field(buf: Uint8Array, off: number, len: number): string {
  let end = off
  while (end < off + len && buf[end] !== 0) end++
  return dec.decode(buf.subarray(off, end))
}

function octal(buf: Uint8Array, off: number, len: number): number {
  if (buf[off] & 0x80) {
    let n = 0
    for (let i = off + 1; i < off + len; i++) n = n * 256 + buf[i]
    return n
  }
  const s = field(buf, off, len).trim()
  return s ? parseInt(s, 8) : 0
}

function paxPath(body: Uint8Array): string | null {
  const text = dec.decode(body)
  let i = 0
  while (i < text.length) {
    const sp = text.indexOf(' ', i)
    if (sp < 0) break
    const len = parseInt(text.slice(i, sp), 10)
    if (!len) break
    const rec = text.slice(sp + 1, i + len - 1)
    if (rec.startsWith('path=')) return rec.slice(5)
    i += len
  }
  return null
}

export async function extractTarGz(
  stream: ReadableStream<Uint8Array>,
  keep: (path: string) => boolean,
  onBytes?: (n: number) => void,
): Promise<Map<string, string>> {
  const r = new ByteReader((stream as ReadableStream<BufferSource>).pipeThrough(new DecompressionStream('gzip')) as ReadableStream<Uint8Array>)
  const out = new Map<string, string>()
  let longName: string | null = null
  try {
    for (;;) {
      const h = await r.read(512)
      if (!h || h.every((b) => b === 0)) break
      const size = octal(h, 124, 12)
      const padded = Math.ceil(size / 512) * 512
      const type = String.fromCharCode(h[156] || 48)
      let name = field(h, 0, 100)
      const prefix = field(h, 345, 155)
      if (prefix && field(h, 257, 6).startsWith('ustar')) name = `${prefix}/${name}`
      if (type === 'L' || type === 'x') {
        const body = await r.read(padded)
        if (!body) break
        longName = type === 'L' ? field(body, 0, size) : (paxPath(body.subarray(0, size)) ?? longName)
        continue
      }
      const full = longName ?? name
      longName = null
      const path = full.slice(full.indexOf('/') + 1)
      if ((type === '0' || type === '7') && path && keep(path)) {
        const body = await r.read(padded)
        if (!body) break
        out.set(path, dec.decode(body.subarray(0, size)))
      } else if (!(await r.skip(padded))) break
      onBytes?.(r.total)
    }
  } finally {
    r.cancel()
  }
  return out
}

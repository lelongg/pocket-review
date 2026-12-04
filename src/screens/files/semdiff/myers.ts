export function matchSequences<T>(a: T[], b: T[], maxCost = 1500): Int32Array | null {
  const match = new Int32Array(a.length).fill(-1)
  let lo = 0
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) {
    match[lo] = lo
    lo++
  }
  let ea = a.length
  let eb = b.length
  while (ea > lo && eb > lo && a[ea - 1] === b[eb - 1]) {
    ea--
    eb--
    match[ea] = eb
  }
  const n = ea - lo
  const m = eb - lo
  if (n === 0 || m === 0) return match
  const max = Math.min(n + m, maxCost)
  const off = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []
  let found = -1
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1
      let y = x - k
      while (x < n && y < m && a[lo + x] === b[lo + y]) {
        x++
        y++
      }
      v[off + k] = x
      if (x >= n && y >= m) {
        found = d
        break
      }
    }
  }
  if (found < 0) return null
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const pv = trace[d]
    const base = d + 1
    const k = x - y
    const prevK = k === -d || (k !== d && pv[base + k - 1] < pv[base + k + 1]) ? k + 1 : k - 1
    const px = pv[base + prevK]
    const py = px - prevK
    while (x > px && y > py) {
      x--
      y--
      match[lo + x] = lo + y
    }
    x = px
    y = py
  }
  while (x > 0 && y > 0) {
    x--
    y--
    match[lo + x] = lo + y
  }
  return match
}

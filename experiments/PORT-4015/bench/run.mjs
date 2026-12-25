// Usage: node run.mjs <bundled case.js> [repeats]. Interleaves modes, one fresh process per sample, reports medians.
import { spawnSync } from 'node:child_process'
const [bundle, repeats = '5'] = process.argv.slice(2)
const HEAP_MIB = 1024 // V8 old-space cap; typed arrays live outside it, so peak RSS is reported too
const cases = [
  ['erc20-revert', 0, ['bare', 'noop', 'shipped', 'shipped#5', 'improved', 'candidate']],
  ['loop', 10_000, ['bare', 'noop', 'shipped', 'shipped#5', 'improved', 'candidate']],
  ['loop', 100_000, ['bare', 'noop', 'shipped', 'shipped#5', 'improved', 'candidate']],
  ['loop', 1_000_000, ['bare', 'noop', 'shipped', 'improved', 'candidate']],
  ['loop', 4_000_000, ['shipped', 'improved', 'candidate']],
  ['fill', 1000, ['bare', 'noop', 'shipped', 'improved', 'candidate']],
  ['fill', 4000, ['noop', 'shipped', 'improved', 'candidate']],
]
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1]
for (const [workload, size, modes] of cases) {
  const samples = Object.fromEntries(modes.map((m) => [m, []]))
  const failed = {}
  for (let r = 0; r < Number(repeats); r++) for (const m of r % 2 ? [...modes].reverse() : modes) {
    if (failed[m]) continue
    const p = spawnSync(process.execPath, ['--expose-gc', `--max-old-space-size=${HEAP_MIB}`, bundle, m, workload, String(size)], { encoding: 'utf8', timeout: 90_000 })
    const line = p.stdout?.trim().split('\n').at(-1)
    if (p.status === 0 && line?.startsWith('{')) samples[m].push(JSON.parse(line))
    else failed[m] = p.error?.code === 'ETIMEDOUT' ? 'TIMEOUT 90s' : /heap out of memory|heap limit/.test(p.stderr) ? 'OUT OF MEMORY' : p.stderr.match(/\w*Error: .*/)?.[0] ?? `exit ${p.status} ${p.signal}`
  }
  for (const m of modes) {
    if (failed[m]) { console.log(JSON.stringify({ workload, size, mode: m, failed: failed[m] })); continue }
    const s = samples[m], out = { ...s[0], n: s.length }
    for (const k of Object.keys(out)) if (typeof out[k] === 'number' && s[0][k] !== undefined) out[k] = median(s.map((x) => x[k]))
    out.msRange = [Math.min(...s.map((x) => x.ms)), Math.max(...s.map((x) => x.ms))]
    console.log(JSON.stringify(out))
  }
}

// Usage: node browser.mjs <dist dir> <chrome> <profile dir> [screenshot dir] [workloads] [repeats]. Talks CDP directly; no browser library needed.
import { spawn } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
const [dist, chrome, profiles, shots, only = 'erc20-revert,loop:10000,loop:100000,loop:1000000,fill:1000', repeats = '3'] = process.argv.slice(2)
const THROTTLE = 4 // CDP CPU slowdown: an emulated phone, not a real one
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const server = http.createServer((q, r) => {
  const file = path.join(path.resolve(dist), path.normalize(new URL(q.url, 'http://x').pathname))
  if (!existsSync(file)) return r.writeHead(404).end()
  r.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' }); createReadStream(file).pipe(r)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}/experiments/PORT-4015/demo`
let id = 0
async function session(page, name) {
  const dir = path.join(profiles, `p${process.pid}-${++id}`); mkdirSync(dir, { recursive: true })
  const p = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--window-size=390,844', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  const ws = await new Promise((ok, no) => { let s = ''; p.stderr.on('data', (d) => { s += d; const m = s.match(/ws:\/\/\S+/); if (m) ok(m[0]) }); p.on('exit', () => no(new Error(s))) })
  const sock = new WebSocket(ws); await new Promise((r) => { sock.onopen = r })
  const waiting = new Map(); let n = 0, sid, crashed
  const crash = new Promise((_, no) => { crashed = no }); crash.catch(() => {})
  sock.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.method === 'Inspector.targetCrashed' || m.method === 'Target.targetCrashed') crashed(new Error('TAB CRASHED')); const w = waiting.get(m.id); if (w) { waiting.delete(m.id); m.error ? w[1](new Error(m.error.message)) : w[0](m.result) } }
  const send = (method, params = {}) => new Promise((ok, no) => { waiting.set(++n, [ok, no]); sock.send(JSON.stringify({ id: n, method, params, sessionId: sid })) })
  await send('Target.setDiscoverTargets', { discover: true })
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  sid = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
  await send('Inspector.enable'); await send('Page.enable'); await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
  await send('Page.navigate', { url: `${base}/${page}` })
  const limit = (ms) => new Promise((_, no) => setTimeout(() => no(new Error(`TIMEOUT ${ms / 1000}s`)), ms).unref())
  const evaluate = async (expression, ms = 60_000) => {
    const r = await Promise.race([send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }), crash, limit(ms)])
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n')[0] ?? r.exceptionDetails.text)
    return r.result.value
  }
  const shot = async () => { if (shots) writeFileSync(path.join(shots, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')) }
  return { send, evaluate, shot, close: () => { sock.close(); p.kill() } }
}
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1]
const modes = [['shipped', 'shipped.html'], ['improved', 'index.html'], ['candidate', 'index.html']]
for (const workload of only.split(',')) for (const [mode, page] of modes) {
  const runs = []; let error
  for (let k = 0; k < Number(repeats) && !error; k++) {
    const s = await session(page, `${mode}-${workload.replace(':', '-')}`)
    try {
      await s.evaluate(`new Promise((r) => { const f = () => window.bench ? bench.ready.then(() => r(1)) : setTimeout(f, 20); f() })`)
      await s.evaluate(`bench.run('loop:2000', '${mode}').then(() => 1)`)
      await s.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE })
      const r = await s.evaluate(`bench.run('${workload}', '${mode}')`, 90_000)
      if (mode !== 'shipped') r.scrub = await s.evaluate('bench.scrub(100)')
      await s.send('Emulation.setCPUThrottlingRate', { rate: 1 })
      await s.send('HeapProfiler.collectGarbage')
      const h = await s.send('Runtime.getHeapUsage')
      r.heapMiB = (h.usedSize + (h.embedderHeapUsedSize ?? 0) + (h.backingStorageSize ?? 0)) / 2 ** 20
      if (k === 0) await s.shot()
      runs.push(r)
    } catch (e) { error = e.message } finally { s.close() }
  }
  const pick = (f) => +median(runs.map(f)).toFixed(1)
  console.log(JSON.stringify(error ? { workload, mode, failed: error, completedRuns: runs.length } : { workload, mode, n: runs.length, steps: runs[0].steps, readyMs: pick((r) => r.readyMs), captureMs: pick((r) => r.captureMs), domNodes: runs[0].domNodes, heapMiB: pick((r) => r.heapMiB), ...(runs[0].scrub ? { scrubP50: pick((r) => r.scrub.p50), scrubP95: pick((r) => r.scrub.p95) } : {}) }))
}
server.close()

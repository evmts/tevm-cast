import { calls, paramsOf, setup, type Call } from '../bench/fixtures'
import { explainStack, format, whyFailed } from '../src/explain'
import { improvedCall } from '../src/improved'
import { recordCall } from '../src/record'
import { mountViewer, type Source } from './viewer'

const $ = (id: string) => document.getElementById(id)!
const ready = setup()
const parse = (name: string): Call => { const [w, n] = name.split(':'); return w === 'loop' ? calls.loop(+n) : w === 'fill' ? calls.fill(+n) : calls.transferTooMuch() }
const painted = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r)))
let viewer: ReturnType<typeof mountViewer>
let kept: unknown // only the trace on screen stays alive

async function run(name: string, mode = 'candidate') {
  const { vm } = await ready
  kept = undefined
  const t = performance.now()
  let src: Source, start = 0, headline = ''
  if (mode === 'candidate') {
    const { trace } = await recordCall(vm, paramsOf(parse(name)))
    src = { length: trace.length, row: (i) => trace.row(i), state: (i) => trace.state(i), explain: (i, n) => format(explainStack(trace, i, n)) }
    const why = whyFailed(trace)
    if (why) {
      start = why.branch?.step ?? 0
      headline = `Failed: ${why.error} in ${why.address}` + (why.branch ? `\nLast branch before failing (step ${why.branch.step}, pc ${why.branch.pc}) depended on:\n${format(why.branch.condition)}` : '')
    }
    kept = trace
  } else {
    const { steps } = await improvedCall(vm, paramsOf(parse(name)))
    src = { length: steps.length, row: (i) => ({ ...steps[i], gas: Number(steps[i].gas), gasCost: Number(steps[i].gasCost) }), state: (i) => steps[i] }
    kept = steps
  }
  const captured = performance.now()
  viewer = mountViewer($('viewer'), src, start, headline)
  await painted()
  $('status').textContent = `${src.length.toLocaleString()} steps ready in ${Math.round(performance.now() - t)} ms`
  return { steps: src.length, captureMs: captured - t, readyMs: performance.now() - t, domNodes: document.querySelectorAll('*').length }
}
async function scrub(n: number) {
  const max = Number(document.querySelector<HTMLInputElement>('input[type=range]')!.max), out: number[] = []
  let seed = 7
  for (let i = 0; i < n; i++) { seed = (seed * 48271) % 2147483647; const t = performance.now(); viewer.go(seed % max); document.body.offsetHeight; out.push(performance.now() - t) }
  out.sort((a, b) => a - b)
  return { p50: out[n >> 1], p95: out[Math.floor(n * 0.95)] }
}
$('run').addEventListener('click', () => void run(($('workload') as HTMLSelectElement).value))
Object.assign(window, { bench: { ready, run, scrub } })

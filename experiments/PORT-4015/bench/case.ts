/** One measurement in one process: case.js <mode> <workload> <size>. Prints a JSON line. */
import { calls, commandOf, paramsOf, setup } from './fixtures'
import { recordCall } from '../src/record'
import { improvedCall } from '../src/improved'
import { explainStack, whyFailed } from '../src/explain'
import { CallHandler } from '../../../src/CallHandler'

const [mode, workload, size] = process.argv.slice(2)
const { node, vm } = await setup()
const make = (n: number) => (workload === 'erc20-revert' ? calls.transferTooMuch() : workload === 'fill' ? calls.fill(n) : calls.loop(n))
const call = make(Number(size))
const gc = (globalThis as any).gc as () => void
const used = async () => { for (let i = 0; i < 4; i++) { gc(); await new Promise((r) => setTimeout(r, 20)) } const m = process.memoryUsage(); return m.heapUsed + m.external }
const runs: Record<string, (c: typeof call) => Promise<any>> = {
  bare: async (c) => { await vm.evm.journal.checkpoint(); try { return await vm.evm.runCall(paramsOf(c)) } finally { await vm.evm.journal.revert() } },
  noop: async (c) => { const f = (_: any) => {}; vm.evm.events!.on('step', f); try { return await runs.bare(c) } finally { vm.evm.events!.off('step', f) } },
  shipped: (c) => CallHandler.handleCallCommand(node, commandOf(c)),
  improved: (c) => improvedCall(vm, paramsOf(c)),
  candidate: (c) => recordCall(vm, paramsOf(c)),
}
const [name, nth] = mode.split('#')
// Warm the JIT without leaving the shipped handler's listeners behind, then make calls 1..n-1 of the session.
const run = runs[name]
for (let i = 0; i < 3; i++) {
  await run(calls.loop(5000))
  if (name === 'shipped') { vm.evm.events!.removeAllListeners('step'); vm.evm.events!.removeAllListeners('afterMessage') }
}
for (let i = 1; i < Number(nth ?? 1); i++) await run(call)
const before = await used()
const t = performance.now()
const kept = await run(call)
const ms = performance.now() - t
if (kept instanceof Error) throw kept
const mib = (n: number) => +(n / 2 ** 20).toFixed(1)
const out: any = { mode, workload, size: Number(size), ms: +ms.toFixed(1), retainedMiB: mib((await used()) - before), peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024) }
if (name === 'candidate') {
  const { trace } = kept
  Object.assign(out, { steps: trace.length, traceMiB: mib(trace.bytes), bytesPerStep: +(trace.bytes / trace.length).toFixed(1), keyframes: trace.keyframeCount })
  const q: number[] = []
  let seed = 1
  for (let i = 0; i < 300; i++) {
    seed = (seed * 48271) % 2147483647
    const s = performance.now(); trace.state(seed % trace.length); q.push(performance.now() - s)
  }
  q.sort((a, b) => a - b)
  out.seekP50 = +q[150].toFixed(3); out.seekP95 = +q[285].toFixed(3)
  const s = performance.now()
  whyFailed(trace) ?? explainStack(trace, trace.length - 1, 0)
  out.explainMs = +(performance.now() - s).toFixed(1)
} else out.steps = kept.trace?.structLogs.length ?? kept.steps?.length
console.log(JSON.stringify(out))

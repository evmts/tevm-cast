/** The shipped markup, Html renderer and CallHandler, unmodified, fed the same local calls. */
import shell from '../../../index.html?raw'
import { CallHandler } from '../../../src/CallHandler'
import { Html } from '../../../src/Html'
import { calls, commandOf, setup } from '../bench/fixtures'

const page = new DOMParser().parseFromString(shell, 'text/html')
page.querySelectorAll('script').forEach((s) => s.remove())
document.body.prepend(...page.body.children)
const html = new Html()
const ready = setup()
const run = async (name: string) => {
  const { node } = await ready
  const [w, n] = name.split(':')
  const call = w === 'loop' ? calls.loop(+n) : w === 'fill' ? calls.fill(+n) : calls.transferTooMuch()
  const t = performance.now()
  const { trace, ...result } = await CallHandler.handleCallCommand(node, commandOf(call)) as any
  const captured = performance.now()
  html.renderCommandResult(JSON.stringify(result, (_, v) => (typeof v === 'bigint' ? String(v) : v), 2), trace)
  await new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r)))
  return { steps: trace.structLogs.length, captureMs: captured - t, readyMs: performance.now() - t, domNodes: document.querySelectorAll('*').length }
}
Object.assign(window, { bench: { ready, run } })

import { OP, operandCount } from './ops'
import type { Trace } from './trace'

/** Where a value came from: the opcode that produced it and, recursively, what fed that opcode. */
export type Origin = { step: number; op: string; value: bigint; note?: string; from: Origin[] }
export type Why = { frame: number; address: string; error: string; branch?: { step: number; pc: number; condition: Origin } }

const LIMIT = 48

export function explainStack(trace: Trace, step: number, fromTop: number, budget = { left: LIMIT }): Origin {
  const s = trace.state(step)
  const k = s.stack.length - 1 - fromTop
  if (k < 0) throw new RangeError(`stack at step ${step} has no item ${fromTop}`)
  return explainProduced(trace, s.src[k], s.stack[k], budget)
}

function explainProduced(trace: Trace, step: number, value: bigint, budget: { left: number }): Origin {
  const { code, op } = trace.row(step)
  const node: Origin = { step, op, value, from: [] }
  if (budget.left-- <= 0) { node.note = 'truncated'; return node }
  const s = trace.state(step)
  const top = (n: number) => s.stack[s.stack.length - 1 - n]
  if (code === OP.SLOAD) node.note = `slot 0x${top(0).toString(16)}`
  if (code === OP.CALLDATALOAD) node.note = `calldata[${top(0)}..${top(0) + 32n}]`
  if (code === OP.SLOAD || code === OP.CALLDATALOAD) node.from.push(explainStack(trace, step, 0, budget))
  else if (code === OP.MLOAD) node.from.push(...memoryOrigins(trace, step, Number(top(0)), 32, budget))
  else if (code === OP.KECCAK256) node.from.push(...memoryOrigins(trace, step, Number(top(0)), Number(top(1)), budget))
  else for (let n = 0; n < operandCount(code); n++) node.from.push(explainStack(trace, step, n, budget))
  return node
}

function memoryOrigins(trace: Trace, step: number, offset: number, length: number, budget: { left: number }): Origin[] {
  const out: Origin[] = []
  const seen = new Set<number>()
  for (let at = offset; at < offset + length && budget.left > 0; at += 32) {
    const by = trace.memoryWriter(step, at)
    if (by < 0 || seen.has(by)) continue
    seen.add(by)
    const { code, op } = trace.row(by)
    if (code === OP.MSTORE || code === OP.MSTORE8) out.push(explainStack(trace, by, 1, budget))
    else out.push({ step: by, op, value: 0n, note: `wrote memory at ${at}`, from: [] })
  }
  return out
}

/** For a failed call, find the innermost failing frame and the last branch it took before giving up. */
export function whyFailed(trace: Trace): Why | undefined {
  if (!trace.frames[0]?.error) return undefined
  let f = trace.frames[0]
  // Follow failure inwards only through the callee that ran last and failed too: that is what was bubbled up.
  for (;;) {
    const last = trace.frames.filter((c) => c.parent === f.id).at(-1)
    if (!last?.error || last.lastStep < 0) break
    f = last
  }
  const why: Why = { frame: f.id, address: f.address, error: f.error! }
  for (let i = f.lastStep; i >= f.firstStep; i--) {
    const r = trace.row(i)
    if (r.frame === f.id && r.code === OP.JUMPI) {
      why.branch = { step: i, pc: r.pc, condition: explainStack(trace, i, 1) }
      break
    }
  }
  return why
}

const show = (v: bigint) => (v < 1_000_000n ? v.toString() : `0x${v.toString(16)}`)
export function format(o: Origin, indent = ''): string {
  const line = `${indent}${o.op} = ${show(o.value)}  @${o.step}${o.note ? `  (${o.note})` : ''}`
  return [line, ...o.from.map((c) => format(c, indent + '  '))].join('\n')
}

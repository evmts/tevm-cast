import { beforeAll, describe, expect, it } from 'bun:test'
import type { Vm } from 'tevm/vm'
import type { TevmNode } from 'tevm'
import { calls, commandOf, paramsOf, setup, type Call } from '../bench/fixtures'
import { recordCall } from '../src/record'
import { improvedCall } from '../src/improved'
import { explainStack, format, whyFailed } from '../src/explain'
import { Trace } from '../src/trace'
import { CallHandler } from '../../../src/CallHandler'

let node: TevmNode, vm: Vm
beforeAll(async () => { ({ node, vm } = await setup()) })

/** Record with the candidate while an independent listener keeps a full copy of every step. */
async function withOracle(call: Call, extra: object = {}) {
  const oracle: any[] = []
  const spy = (e: any) => { oracle.push({ pc: e.pc, op: e.opcode.name, gas: Number(e.gasLeft), depth: e.depth, address: e.address.toString(), stack: [...e.stack], memory: Uint8Array.from(e.memory) }) }
  vm.evm.events!.on('step', spy)
  try { return { ...(await recordCall(vm, paramsOf(call, extra))), oracle } } finally { vm.evm.events!.off('step', spy) }
}
function mismatch(trace: Trace, oracle: any[], stride = 1): string | undefined {
  if (trace.length !== oracle.length) return `length ${trace.length} != ${oracle.length}`
  for (let i = 0; i < oracle.length; i += stride) {
    const o = oracle[i], r = trace.row(i), s = trace.state(i)
    for (const k of ['pc', 'op', 'gas', 'depth', 'address'] as const) if (r[k] !== o[k]) return `step ${i} ${k}: ${r[k]} != ${o[k]}`
    if (s.stack.length !== o.stack.length || s.stack.some((v, k) => v !== o.stack[k])) return `step ${i} stack`
    if (s.src.length !== s.stack.length) return `step ${i} provenance length`
    if (Buffer.compare(s.memory, o.memory)) return `step ${i} memory after ${oracle[i - 1]?.op}`
  }
}

const ERROR_CALLS = ['errorOutOfGas', 'errorWithInvalidOpcode', 'panicWithArithmeticOverflow', 'panicWithArrayOutOfBounds', 'panicWithAssertFailure',
  'panicWithDivisionByZero', 'revertWithCustomErrorMultipleParams', 'revertWithCustomErrorSingleParam', 'revertWithRequireAndMessage',
  'revertWithRequireNoMessage', 'revertWithSimpleCustomError', 'revertWithStringError', 'revertWithoutMessage']

describe('every step is reconstructed exactly', () => {
  const cases: [string, () => Call, object?][] = [
    ['ERC20 balanceOf', calls.balanceOf], ['ERC20 approve', calls.approve], ['router -> ERC20 revert', calls.transferTooMuch],
    ['loop', () => calls.loop(3000)], ['memory fill', () => calls.fill(120)], ['recursion', () => calls.deep(60)],
    ['memory/stack corner cases', calls.ops],
    ['delegatecall', () => calls.advanced('delegateCallMathHelper(uint256)', 7n)], ['external call', () => calls.advanced('callMathHelper(uint256)', 7n)],
    ['strings', () => calls.advanced('getAllValues()')],
    ...ERROR_CALLS.map((n): [string, () => Call, object] => [n, () => calls.error(n), { gasLimit: 60_000n }]),
  ]
  for (const [name, call, extra] of cases) it(name, async () => {
    const { trace, oracle } = await withOracle(call(), extra)
    expect(oracle.length).toBeGreaterThan(0)
    expect(mismatch(trace, oracle)).toBeUndefined()
  })

  it('stays exact across keyframes and typed-array chunks', async () => {
    const { trace, oracle } = await withOracle(calls.loop(140_000))
    expect(trace.length).toBeGreaterThan(2 * 65536)
    expect(trace.keyframeCount).toBeGreaterThan(2)
    expect(mismatch(trace, oracle, 7919)).toBeUndefined()
    for (const i of [65535, 65536, 65537, 131071, 131072, trace.length - 1]) expect(trace.state(i).stack).toEqual(oracle[i].stack)
  })

  it('negative control: the comparison detects one altered byte, stack item or gas value', async () => {
    const { trace, oracle } = await withOracle(calls.fill(20))
    oracle[150].memory[40 * 8] ^= 1
    expect(mismatch(trace, oracle)).toContain('step 150 memory')
    oracle[90].stack[0] += 1n
    expect(mismatch(trace, oracle)).toBe('step 90 stack')
    oracle[10].gas -= 1
    expect(mismatch(trace, oracle)).toContain('step 10 gas')
  })
})

describe('against the shipped handler on identical input', () => {
  for (const [name, call] of [['balanceOf', calls.balanceOf], ['revert', calls.transferTooMuch], ['corner cases', calls.ops]] as const) it(name, async () => {
    const mine = await recordCall(vm, paramsOf(call()))
    const { node: fresh } = await setup() // a node no earlier call has attached listeners to
    const theirs: any = await CallHandler.handleCallCommand(fresh, commandOf(call()))
    const better = await improvedCall(vm, paramsOf(call()))
    const logs = theirs.trace.structLogs
    expect(mine.trace.length).toBe(logs.length)
    expect(better.steps.length).toBe(logs.length)
    expect(mine.result.execResult.executionGasUsed.toString()).toBe(theirs.executionGasUsed)
    logs.forEach((l: any, i: number) => {
      const s = mine.trace.state(i)
      expect([mine.trace.row(i).pc, mine.trace.row(i).op, String(mine.trace.row(i).gas), s.stack.map((v) => `0x${v.toString(16)}`), `0x${Buffer.from(s.memory).toString('hex')}`])
        .toEqual([l.pc, l.op, l.gas, l.stack, l.memory])
      expect([better.steps[i].stack, Buffer.compare(better.steps[i].memory, s.memory)]).toEqual([s.stack, 0])
    })
  })

  it('gas costs add up to the gas used; the shipped ones do not', async () => {
    const { trace, result } = await recordCall(vm, paramsOf(calls.balanceOf()))
    let sum = 0
    for (let i = 0; i < trace.length; i++) sum += trace.gasCost(i)
    expect(sum).toBe(Number(result.execResult.executionGasUsed))
    const { node: fresh } = await setup()
    const theirs: any = await CallHandler.handleCallCommand(fresh, commandOf(calls.balanceOf()))
    const shipped = theirs.trace.structLogs.reduce((n: number, l: any) => n + Number(l.gasCost), 0)
    expect(shipped).toBeGreaterThan(sum)
  })

  it('leaves no listeners behind; the shipped handler adds two per call', async () => {
    const { node: fresh, vm: v } = await setup()
    const count = () => v.evm.events!.listenerCount('step') + v.evm.events!.listenerCount('afterMessage') + v.evm.events!.listenerCount('beforeMessage')
    const before = count()
    await recordCall(v, paramsOf(calls.balanceOf()))
    await recordCall(v, paramsOf(calls.transferTooMuch()))
    expect(count()).toBe(before)
    for (let i = 0; i < 3; i++) await CallHandler.handleCallCommand(fresh, commandOf(calls.balanceOf()))
    expect(count()).toBe(before + 6)
  })

  it('a call does not change state', async () => {
    const { vm: v } = await setup()
    const run = async () => BigInt(`0x${Buffer.from((await recordCall(v, paramsOf(calls.counter()))).result.execResult.returnValue).toString('hex')}`)
    expect([await run(), await run(), await run()]).toEqual([1n, 1n, 1n])
  })
})

describe('explain', () => {
  it('traces a bubbled revert to the failing comparison and its inputs', async () => {
    const { trace } = await recordCall(vm, paramsOf(calls.transferTooMuch()))
    const why = whyFailed(trace)!
    expect(why.frame).toBe(1)
    expect(why.error).toBe('revert')
    const text = format(why.branch!.condition)
    expect(text).toContain('SLOAD')
  })
  it('follows values through memory, DUP and SWAP to their producer', async () => {
    const { trace } = await recordCall(vm, paramsOf(calls.fill(3)))
    // step before the last MSTORE: the value being stored came from SUB, seeded by CALLDATALOAD
    let i = trace.length - 1
    while (trace.row(i).op !== 'MSTORE') i--
    const o = explainStack(trace, i, 1)
    expect(o.op).toBe('SUB')
    expect(o.value).toBe(1n)
    expect(format(o)).toContain('CALLDATALOAD = 3')
  })
  it('memoryWriter agrees with a brute-force scan', async () => {
    const { trace } = await recordCall(vm, paramsOf(calls.fill(300)))
    const at = trace.length - 1
    for (const w of [1, 2, 150, 300]) {
      let expected = -1
      for (let i = 0; i < at; i++) if (trace.row(i).op === 'MSTORE' && trace.state(i).stack.at(-1) === BigInt(w * 32)) expected = i
      expect(trace.memoryWriter(at, w * 32 + 5)).toBe(expected)
    }
    expect(trace.memoryWriter(at, 3)).toBe(-1)
  })
  it('has nothing to explain for a call that succeeds', async () => {
    expect(whyFailed((await recordCall(vm, paramsOf(calls.balanceOf()))).trace)).toBeUndefined()
  })
  it('rejects steps outside the trace', async () => {
    const { trace } = await recordCall(vm, paramsOf(calls.balanceOf()))
    expect(() => trace.state(trace.length)).toThrow(RangeError)
    expect(() => trace.row(-1)).toThrow(RangeError)
    expect(() => trace.state(1.5)).toThrow(RangeError)
  })
})

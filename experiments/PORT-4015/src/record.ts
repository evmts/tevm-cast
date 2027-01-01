import type { Vm } from 'tevm/vm'
import type { EvmRunCallOpts, EvmResult } from 'tevm/evm'
import { Trace, type StepEvent } from './trace'

const describeError = (e: unknown) => (e as { error?: string } | undefined)?.error ?? (e === undefined ? undefined : String(e))

/** Run a read-only call and record it. Listeners never outlive the call and state changes are rolled back. */
export async function recordCall(vm: Vm, params: EvmRunCallOpts): Promise<{ trace: Trace; result: EvmResult }> {
  const trace = new Trace()
  const { events, journal } = vm.evm
  if (!events) throw new Error('this EVM does not emit trace events')
  // One-argument listeners are synchronous in @ethereumjs/evm; a two-argument one costs a Promise per step.
  const onStep = (e: StepEvent) => trace.step(e)
  const onEnter = (m: any) => trace.enter({
    depth: m.depth, address: (m.to ?? '').toString(), caller: m.caller.toString(), input: m.data, value: m.value,
    kind: m.to === undefined ? 'create' : m.delegatecall ? 'delegatecall' : m.isStatic ? 'staticcall' : 'call',
  })
  const onExit = (r: EvmResult) => trace.exit(r.execResult.returnValue, describeError(r.execResult.exceptionError))
  events.on('beforeMessage', onEnter)
  events.on('step', onStep as any)
  events.on('afterMessage', onExit)
  await journal.checkpoint()
  try {
    return { trace, result: await vm.evm.runCall(params) }
  } finally {
    await journal.revert()
    events.off('beforeMessage', onEnter)
    events.off('step', onStep as any)
    events.off('afterMessage', onExit)
  }
}

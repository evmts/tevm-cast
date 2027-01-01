import type { Vm } from 'tevm/vm'
import type { EvmRunCallOpts } from 'tevm/evm'

/**
 * The best straightforward repair of the current one-object-per-step design, used as a fair competitor:
 * listeners are removed, state is rolled back, gas cost is right, stacks stay bigint, and the memory
 * snapshot is shared between steps that cannot have changed it.
 */
export async function improvedCall(vm: Vm, params: EvmRunCallOpts) {
  const steps: { pc: number; op: string; gas: bigint; gasCost: bigint; depth: number; address: string; stack: bigint[]; memory: Uint8Array }[] = []
  const last: { memory: Uint8Array; dirty: boolean }[] = []
  const touches = new Set(['MSTORE', 'MSTORE8', 'CALLDATACOPY', 'CODECOPY', 'EXTCODECOPY', 'RETURNDATACOPY', 'MCOPY', 'CALL', 'CALLCODE', 'DELEGATECALL', 'STATICCALL'])
  const onStep = (e: any) => {
    last.length = Math.min(last.length, e.depth + 1)
    const prev = last[e.depth]
    const memory = prev && !prev.dirty && prev.memory.length === e.memory.length ? prev.memory : e.memory
    last[e.depth] = { memory, dirty: touches.has(e.opcode.name) }
    steps.push({ pc: e.pc, op: e.opcode.name, gas: e.gasLeft, gasCost: e.opcode.dynamicFee, depth: e.depth, address: e.address.toString(), stack: e.stack, memory })
  }
  vm.evm.events!.on('step', onStep)
  await vm.evm.journal.checkpoint()
  try {
    return { steps, result: await vm.evm.runCall(params) }
  } finally {
    await vm.evm.journal.revert()
    vm.evm.events!.off('step', onStep)
  }
}

/** Opcode facts the recorder needs: does it push, and which memory range may it write? */
export const OP = {
  ADDRESS: 0x30, CALLDATALOAD: 0x35, CALLDATACOPY: 0x37, CODECOPY: 0x39, EXTCODECOPY: 0x3c, RETURNDATACOPY: 0x3e,
  KECCAK256: 0x20, MLOAD: 0x51, MSTORE: 0x52, MSTORE8: 0x53, SLOAD: 0x54, SSTORE: 0x55, JUMPI: 0x57, MCOPY: 0x5e,
  CREATE: 0xf0, CALL: 0xf1, CALLCODE: 0xf2, RETURN: 0xf3, DELEGATECALL: 0xf4, CREATE2: 0xf5, STATICCALL: 0xfa, REVERT: 0xfd,
} as const

export const isPush = (op: number) => op >= 0x5f && op <= 0x7f
export const isDup = (op: number) => op >= 0x80 && op <= 0x8f
export const isSwap = (op: number) => op >= 0x90 && op <= 0x9f
export const isCall = (op: number) => op === OP.CALL || op === OP.CALLCODE || op === OP.DELEGATECALL || op === OP.STATICCALL

const NO_PUSH = new Set([0x00, 0x37, 0x39, 0x3c, 0x3e, 0x50, 0x52, 0x53, 0x55, 0x56, 0x57, 0x5b, 0x5d, 0x5e,
  0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xf3, 0xfd, 0xfe, 0xff])
/** Opcodes whose stack effect is exactly "pop k, push 0 or 1". Anything else is diffed in full. */
export const pushes = (op: number): 0 | 1 | -1 => {
  if (NO_PUSH.has(op)) return 0
  if (op <= 0x7f || (op >= 0xf0 && op <= 0xf5) || op === OP.STATICCALL) return 1
  return -1
}

/** Operand counts for the value-producing opcodes that `explain` walks through. */
const ARITY: Record<number, number> = { 0x08: 3, 0x09: 3, 0x15: 1, 0x19: 1, 0x1e: 1, 0x31: 1, 0x3b: 1, 0x3f: 1, 0x40: 1, 0x49: 1, 0x5c: 1 }
export const operandCount = (op: number): number => {
  if (op in ARITY) return ARITY[op]
  if (op >= 0x01 && op <= 0x1d) return 2
  return 0
}

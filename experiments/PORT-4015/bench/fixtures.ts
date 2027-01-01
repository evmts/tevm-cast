import { AdvancedContract, ERC20, ErrorContract } from 'tevm/contract'
import { createTevmNode } from 'tevm/node'
import { createAddress } from 'tevm/address'
import { encodeFunctionData, hexToBytes, type Hex } from 'viem'

export type Call = { to: Hex; data: Hex; sig: string; args: string[] }
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Hex
const word = (n: bigint) => n.toString(16).padStart(64, '0')

export const TOKEN = addr(0xc0de01), LOOP = addr(0xc0de02), FILL = addr(0xc0de03), ROUTER = addr(0xc0de04)
export const OPS = addr(0xc0de05), COUNTER = addr(0xc0de06), ERRORS = addr(0xc0de07), DEEP = addr(0xc0de08), ADVANCED = addr(0xc0de09)
/** Default `cast call` sender: the zero address. */
export const SENDER = addr(0)

/** Minimal assembler: hex byte tokens and `:label` / `@label` (two-byte jump targets). */
export function asm(src: string): Hex {
  const labels: Record<string, number> = {}
  const parts = src.replace(/;.*$/gm, '').trim().split(/\s+/)
  let at = 0
  for (const p of parts) p[0] === ':' ? (labels[p.slice(1)] = at) : (at += p[0] === '@' ? 3 : p.length / 2)
  return `0x${parts.filter((p) => p[0] !== ':').map((p) => (p[0] === '@' ? `61${labels[p.slice(1)].toString(16).padStart(4, '0')}` : p)).join('')}`
}
const push20 = (a: Hex) => `73${a.slice(2)}`

// n iterations of a 10-opcode counter loop with one word of memory
const loop = asm(`6004 35 :top 5b 80 6000 52 6001 90 03 80 @top 57 00`)
// writes words n..1 downwards from offset n*32, so memory is large from the first write on
const fill = asm(`6004 35 :top 5b 80 80 6020 02 52 6001 90 03 80 @top 57 00`)
// forwards transfer(to, amount) to the token and bubbles its revert data
const router = asm(`36 6000 6000 37 6000 6000 36 6000 6000 ${push20(TOKEN)} 5a f1 @ok 57 3d 6000 6000 3e 3d 6000 fd :ok 5b 6020 6000 f3`)
// counter: slot0 += 1, returns the new value
const counter = asm(`6000 54 6001 01 80 6000 55 6000 52 6020 6000 f3`)
// recurses calldata[4] times
const deep = asm(`6004 35 80 @go 57 00 :go 5b 6001 90 03 6004 52 6000 6000 6024 6000 6000 30 5a f1 6000 52 6020 6000 f3`)
// memory/stack corner cases: identity precompile with short output, MCOPY, MSTORE8, SWAP/DUP, CREATE, EXTCODECOPY, MSIZE growth by MLOAD,
// call without enough balance, call to an empty account, STATICCALL whose output is longer than what is returned
const ops = asm(`
  7f${word(0x1122334455667788n)} 6000 52
  6040 6080 6004 601c 6000 6004 5a f1 50          ; identity(4 bytes) into a 64-byte window
  60ff 6003 53  6010 6001 6005 5e                 ; MSTORE8, overlapping MCOPY
  6001 6002 6003 6004 91 90 92 82 93 50 50 50 50 50
  610200 51 50                                    ; MLOAD grows memory without writing
  6040 6000 6100a0 ${push20(TOKEN)} 3c             ; EXTCODECOPY
  6010 6005 6100e0 39                              ; CODECOPY
  6020 610100 6000 6000 7f${'ff'.repeat(16).padStart(64, '0')} ${push20(LOOP)} 5a f1 50  ; value transfer without funds
  6020 610120 6000 6000 6000 ${push20(addr(0xdead99))} 5a f1 50
  6040 610140 6000 6000 ${push20(COUNTER)} 5a fa 50    ; static call that fails on SSTORE
  6005 6000 6000 f0 50                             ; CREATE whose init code is whatever memory holds
  6000 6000 f3`)

export async function setup() {
  const node = await createTevmNode({})
  const vm = await node.getVm()
  const install = (a: Hex, code: Hex) => vm.stateManager.putCode(createAddress(a), hexToBytes(code))
  await install(TOKEN, ERC20.deployedBytecode as Hex)
  await install(ERRORS, ErrorContract.deployedBytecode as Hex)
  await install(ADVANCED, AdvancedContract.deployedBytecode as Hex)
  for (const [a, c] of [[LOOP, loop], [FILL, fill], [ROUTER, router], [COUNTER, counter], [DEEP, deep], [OPS, ops]] as const) await install(a, c)
  return { node, vm }
}

const call = (to: Hex, sig: string, ...args: (bigint | Hex)[]): Call => {
  const [, name, types] = sig.match(/^(\w+)\((.*)\)$/)!
  const inputs = types.split(',').filter(Boolean).map((type) => ({ type, name: '' }))
  return { to, sig, args: args.map(String), data: encodeFunctionData({ abi: [{ type: 'function', name, inputs, outputs: [], stateMutability: 'nonpayable' }] as any, functionName: name, args: args as any }) }
}
export const calls = {
  loop: (steps: number) => call(LOOP, 'f(uint256)', BigInt(Math.max(1, Math.round(steps / 10)))),
  fill: (words: number) => call(FILL, 'f(uint256)', BigInt(words)),
  balanceOf: () => call(TOKEN, 'balanceOf(address)', TOKEN),
  transferTooMuch: () => call(ROUTER, 'transfer(address,uint256)', TOKEN, 1000n),
  approve: () => call(TOKEN, 'approve(address,uint256)', TOKEN, 5n),
  counter: () => call(COUNTER, 'f()'),
  deep: (n: number) => call(DEEP, 'f(uint256)', BigInt(n)),
  ops: () => call(OPS, 'f()'),
  error: (name: string) => call(ERRORS, `${name}()`),
  advanced: (sig: string, ...args: any[]) => call(ADVANCED, sig, ...args),
}
export const commandOf = (c: Call) => `cast call ${c.to} ${c.sig} ${c.args.join(' ')} --trace`.replace(/ {2,}/g, ' ')
export const paramsOf = (c: Call, extra: object = {}) => ({ data: hexToBytes(c.data), to: createAddress(c.to), ...extra })

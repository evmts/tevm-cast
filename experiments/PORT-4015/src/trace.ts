import { OP, isDup, isSwap, pushes } from './ops'

/**
 * Columnar EVM trace. Each step stores fixed-width columns (pc, opcode, gas, frame) and the *effect* of the
 * previous step of the same frame as a small binary delta. Keyframes make any step reachable without replaying
 * the EVM. A value also carries the step that produced it, which is what makes `explain` possible.
 */
const CHUNK = 1 << 16
const LOG_CHUNK = 1 << 18
const MAX_KEYFRAME_GAP = 1 << 16
const NONE = 0xffffffff

class Column<T extends Uint8Array | Uint32Array | Float64Array> {
  private readonly chunks: T[] = []
  constructor(private readonly make: () => T) {}
  set(i: number, v: number) {
    const c = i >>> 16
    if (c === this.chunks.length) this.chunks.push(this.make())
    this.chunks[c][i & (CHUNK - 1)] = v
  }
  get(i: number): number { return this.chunks[i >>> 16][i & (CHUNK - 1)] }
  get bytes() { return this.chunks.reduce((n, c) => n + c.byteLength, 0) }
}

/** Append-only byte log. Records may straddle chunks, so every accessor is byte-addressed. */
class ByteLog {
  private readonly chunks: Uint8Array[] = []
  length = 0
  u8(v: number) {
    const c = Math.floor(this.length / LOG_CHUNK)
    if (c === this.chunks.length) this.chunks.push(new Uint8Array(LOG_CHUNK))
    this.chunks[c][this.length % LOG_CHUNK] = v
    this.length++
  }
  varint(v: number) {
    while (v >= 128) { this.u8((v % 128) | 128); v = Math.floor(v / 128) }
    this.u8(v)
  }
  raw(src: Uint8Array) {
    let done = 0
    while (done < src.length) {
      const at = this.length % LOG_CHUNK
      const c = Math.floor(this.length / LOG_CHUNK)
      if (c === this.chunks.length) this.chunks.push(new Uint8Array(LOG_CHUNK))
      const n = Math.min(src.length - done, LOG_CHUNK - at)
      this.chunks[c].set(src.subarray(done, done + n), at)
      done += n
      this.length += n
    }
  }
  at(i: number): number { return this.chunks[Math.floor(i / LOG_CHUNK)][i % LOG_CHUNK] }
  copy(at: number, out: Uint8Array, to: number, n: number) {
    while (n > 0) {
      const c = this.chunks[Math.floor(at / LOG_CHUNK)]
      const o = at % LOG_CHUNK
      const k = Math.min(n, LOG_CHUNK - o)
      out.set(c.subarray(o, o + k), to)
      at += k; to += k; n -= k
    }
  }
  get bytes() { return this.chunks.length * LOG_CHUNK }
}

export type Frame = {
  id: number; parent: number; depth: number; address: string; caller: string; input: Uint8Array; value: bigint
  kind: 'call' | 'delegatecall' | 'staticcall' | 'create'
  firstStep: number; lastStep: number; returnValue: Uint8Array; error?: string; endFee: number
}

/** The subset of the @ethereumjs/evm step event that is used. `stack` and `memory` must be fresh copies. */
export type StepEvent = {
  pc: number; gasLeft: bigint; depth: number; address: { toString(): string }; stack: bigint[]; memory: Uint8Array
  opcode: { name: string; code: number; dynamicFee?: bigint }
}

type Live = { id: number; stack: bigint[]; src: number[]; mem: Uint8Array; last: number; op: number; childReturn: number }
type Keyframe = { step: number; logAt: number; live: { id: number; stack: bigint[]; src: Uint32Array; mem: Uint8Array; last: number }[] }
export type MemoryWrite = { by: number; frame: number; offset: number; length: number }
export type State = { step: number; frame: number; stack: bigint[]; src: number[]; memory: Uint8Array }

const K_NONE = 0, K_ONE = 1, K_DUP = 2, K_SWAP = 3, K_MANY = 4
const F_SIZE = 8, F_WRITE = 16
const scratch = new Uint8Array(32)
const view = new DataView(scratch.buffer)

export class Trace {
  readonly frames: Frame[] = []
  length = 0
  readonly names: string[] = []
  private readonly pcs = new Column(() => new Uint32Array(CHUNK))
  private readonly ops = new Column(() => new Uint8Array(CHUNK))
  private readonly gases = new Column(() => new Float64Array(CHUNK))
  private readonly frameIds = new Column(() => new Uint32Array(CHUNK))
  private readonly log = new ByteLog()
  private readonly keyframes: Keyframe[] = []
  private readonly live: Live[] = []

  // ---- recording ----

  enter(f: Omit<Frame, 'id' | 'parent' | 'firstStep' | 'lastStep' | 'returnValue' | 'endFee'>) {
    const id = this.frames.length
    this.frames.push({ ...f, id, parent: this.live.at(-1)?.id ?? -1, firstStep: this.length, lastStep: -1, returnValue: new Uint8Array(), endFee: 0 })
    this.live.push({ id, stack: [], src: [], mem: new Uint8Array(), last: -1, op: 0, childReturn: 0 })
  }

  exit(returnValue: Uint8Array, error?: string) {
    const done = this.live.pop()
    if (!done) throw new Error('unbalanced frame exit')
    const frame = this.frames[done.id]
    frame.returnValue = returnValue
    frame.error = error
    const parent = this.live.at(-1)
    if (parent) parent.childReturn = returnValue.length
  }

  step(e: StepEvent) {
    const cur = this.live.at(-1)
    if (!cur) throw new Error('step outside a frame')
    const i = this.length
    const op = e.opcode.code
    this.names[op] ??= e.opcode.name
    if (this.keyframeDue(i)) this.keyframe(i)
    this.effect(cur, e)
    this.pcs.set(i, e.pc)
    this.ops.set(i, op)
    this.gases.set(i, Number(e.gasLeft))
    this.frameIds.set(i, cur.id)
    const frame = this.frames[cur.id]
    if (!frame.address) frame.address = e.address.toString() // a CREATE target is unknown until its code runs
    frame.lastStep = i
    frame.endFee = Number(e.opcode.dynamicFee ?? 0n)
    cur.last = i
    cur.op = op
    cur.childReturn = 0
    this.length = i + 1
  }

  /** Log what the previous step of this frame did, by looking at the state before the current one. */
  private effect(cur: Live, e: StepEvent) {
    const { log } = this
    if (cur.last < 0) { log.u8(K_NONE); cur.stack = e.stack; cur.mem = e.memory; return }
    const op = cur.op, was = cur.stack, now = e.stack, src = cur.src
    const range = memoryWrite(op, was, cur.childReturn)
    const grew = e.memory.length !== cur.mem.length
    const flags = (grew ? F_SIZE : 0) | (range ? F_WRITE : 0)
    const p = pushes(op)
    if (isDup(op)) {
      const n = op - 0x7f
      log.u8(K_DUP | flags); log.u8(n)
      src.push(src[src.length - n])
    } else if (isSwap(op)) {
      const n = op - 0x8f, a = src.length - 1, b = a - n
      log.u8(K_SWAP | flags); log.u8(n)
      const t = src[a]; src[a] = src[b]; src[b] = t
    } else if (p >= 0) {
      const keep = now.length - p
      const pops = was.length - keep
      if (p === 0 && pops === 0) log.u8(K_NONE | flags)
      else if (p === 1) {
        log.u8(K_ONE | flags); log.u8(pops); this.value(now[keep])
        src.length = keep; src.push(cur.last)
      } else {
        log.u8(K_MANY | flags); log.varint(pops); log.varint(0)
        src.length = keep
      }
    } else {
      let keep = 0
      const max = Math.min(was.length, now.length)
      while (keep < max && was[keep] === now[keep]) keep++
      log.u8(K_MANY | flags); log.varint(was.length - keep); log.varint(now.length - keep)
      src.length = keep
      for (let k = keep; k < now.length; k++) { this.value(now[k]); src.push(cur.last) }
    }
    if (grew) log.varint(e.memory.length)
    if (range) {
      log.varint(range[0]); log.varint(range[1])
      log.raw(e.memory.subarray(range[0], range[0] + range[1]))
    }
    cur.stack = now
    // Unchanged memory keeps its old reference, so keyframes share one buffer.
    if (grew || range) cur.mem = e.memory
  }

  private value(v: bigint) {
    if (v < 0x100000000n) {
      const n = Number(v)
      const len = n === 0 ? 0 : n < 0x100 ? 1 : n < 0x10000 ? 2 : n < 0x1000000 ? 3 : 4
      this.log.u8(len)
      for (let k = len - 1; k >= 0; k--) this.log.u8((n >>> (8 * k)) & 255)
      return
    }
    view.setBigUint64(0, v >> 192n)
    view.setBigUint64(8, BigInt.asUintN(64, v >> 128n))
    view.setBigUint64(16, BigInt.asUintN(64, v >> 64n))
    view.setBigUint64(24, BigInt.asUintN(64, v))
    let z = 0
    while (scratch[z] === 0) z++
    this.log.u8(32 - z)
    this.log.raw(scratch.subarray(z))
  }

  /** Pay for a keyframe only once the log since the last one is as big as the state it would save. */
  private keyframeDue(i: number) {
    const last = this.keyframes.at(-1)
    if (!last) return true
    if ((i & 255) !== 0) return false
    const gap = i - last.step
    if (gap >= MAX_KEYFRAME_GAP) return true
    let size = 1 << 15
    for (const f of this.live) size += f.mem.length + f.stack.length * 40
    return this.log.length - last.logAt + gap * 8 >= size
  }

  private keyframe(step: number) {
    this.keyframes.push({
      step, logAt: this.log.length,
      live: this.live.map((f) => ({ id: f.id, stack: f.stack, src: Uint32Array.from(f.src), mem: f.mem, last: f.last < 0 ? NONE : f.last })),
    })
  }

  // ---- reading ----

  row(i: number) {
    this.check(i)
    const frame = this.frames[this.frameIds.get(i)]
    return { step: i, pc: this.pcs.get(i), op: this.names[this.ops.get(i)], code: this.ops.get(i), gas: this.gases.get(i), gasCost: this.gasCost(i), depth: frame.depth, frame: frame.id, address: frame.address }
  }

  /** Gas actually spent before the frame's next step; for calls this includes the callee. */
  gasCost(i: number) {
    const frame = this.frames[this.frameIds.get(i)]
    if (i === frame.lastStep) return frame.endFee
    let next = i + 1
    while (this.frameIds.get(next) !== frame.id) next = this.childEnd(next, frame.id)
    return this.gases.get(i) - this.gases.get(next)
  }

  private childEnd(step: number, parent: number) {
    let f = this.frames[this.frameIds.get(step)]
    while (f.parent !== parent) f = this.frames[f.parent]
    // The last step of the subtree is the child's own last step: a frame resumes after its callees.
    return f.lastStep + 1
  }

  /** Exact stack and memory immediately before step `i` executes. */
  state(i: number): State {
    this.check(i)
    const d = this.replay(this.keyframeBefore(i), i)
    const f = d.frames.at(-1)!
    return { step: i, frame: f.id, stack: f.stack, src: f.src, memory: f.mem.slice(0, f.size) }
  }

  /** The step that last wrote a byte of this frame's memory before step `i`, or -1 if it was never written. */
  memoryWriter(i: number, offset: number): number {
    const frame = this.frameIds.get(i)
    for (let k = this.keyframeBefore(i), end = i; k >= 0; k--) {
      let by = -1
      this.replay(k, end, (w) => { if (w.frame === frame && offset >= w.offset && offset < w.offset + w.length) by = w.by })
      if (by >= 0) return by
      end = this.keyframes[k].step - 1
      if (end < this.frames[frame].firstStep) break
    }
    return -1
  }

  get bytes() {
    const seen = new Set<Uint8Array>()
    let n = this.pcs.bytes + this.ops.bytes + this.gases.bytes + this.frameIds.bytes + this.log.bytes
    for (const k of this.keyframes) for (const f of k.live) {
      n += f.src.byteLength + f.stack.length * 40
      if (!seen.has(f.mem)) { seen.add(f.mem); n += f.mem.byteLength }
    }
    return n
  }
  get keyframeCount() { return this.keyframes.length }

  private check(i: number) {
    if (!Number.isInteger(i) || i < 0 || i >= this.length) throw new RangeError(`step ${i} is outside 0..${this.length - 1}`)
  }

  private keyframeBefore(i: number) {
    let lo = 0, hi = this.keyframes.length - 1
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.keyframes[m].step <= i) lo = m; else hi = m - 1 }
    return lo
  }

  private replay(k: number, to: number, onWrite?: (w: MemoryWrite) => void) {
    const { log } = this
    const key = this.keyframes[k]
    const frames = key.live.map((f) => ({ id: f.id, stack: f.stack.slice(), src: Array.from(f.src), mem: f.mem.slice(), size: f.mem.length, last: f.last === NONE ? -1 : f.last }))
    let at = key.logAt
    const varint = () => { let v = 0, m = 1, b; do { b = log.at(at++); v += (b & 127) * m; m *= 128 } while (b & 128); return v }
    const value = () => {
      const n = log.at(at++)
      if (n <= 6) { let v = 0; for (let j = 0; j < n; j++) v = v * 256 + log.at(at++); return BigInt(v) }
      scratch.fill(0)
      log.copy(at, scratch, 32 - n, n)
      at += n
      return (view.getBigUint64(0) << 192n) | (view.getBigUint64(8) << 128n) | (view.getBigUint64(16) << 64n) | view.getBigUint64(24)
    }
    for (let i = key.step; i <= to; i++) {
      const id = this.frameIds.get(i)
      const depth = this.frames[id].depth
      while (frames.length && (frames.at(-1)!.id !== id) && this.frames[frames.at(-1)!.id].depth >= depth) frames.pop()
      if (frames.at(-1)?.id !== id) frames.push({ id, stack: [], src: [], mem: new Uint8Array(), size: 0, last: -1 })
      const f = frames.at(-1)!
      const tag = log.at(at++)
      const { stack, src } = f
      switch (tag & 7) {
        case K_ONE: { const pops = log.at(at++); stack.length -= pops; src.length -= pops; stack.push(value()); src.push(f.last); break }
        case K_DUP: { const n = log.at(at++); stack.push(stack[stack.length - n]); src.push(src[src.length - n]); break }
        case K_SWAP: {
          const n = log.at(at++), a = stack.length - 1, b = a - n
          const v = stack[a]; stack[a] = stack[b]; stack[b] = v
          const s = src[a]; src[a] = src[b]; src[b] = s
          break
        }
        case K_MANY: {
          const pops = varint(), n = varint()
          stack.length -= pops; src.length -= pops
          for (let j = 0; j < n; j++) { stack.push(value()); src.push(f.last) }
        }
      }
      if (tag & F_SIZE) {
        const size = varint()
        if (size > f.mem.length) { const m = new Uint8Array(Math.max(size, f.mem.length * 2)); m.set(f.mem); f.mem = m }
        f.size = size
      }
      if (tag & F_WRITE) {
        const offset = varint(), length = varint()
        log.copy(at, f.mem, offset, length)
        at += length
        onWrite?.({ by: f.last, frame: id, offset, length })
      }
      f.last = i
    }
    return { frames }
  }
}

function memoryWrite(op: number, s: bigint[], childReturn: number): [number, number] | undefined {
  const top = (n: number) => Number(s[s.length - 1 - n])
  let offset: number, length: number
  switch (op) {
    case OP.MSTORE: return [top(0), 32]
    case OP.MSTORE8: return [top(0), 1]
    case OP.CALLDATACOPY: case OP.CODECOPY: case OP.RETURNDATACOPY: case OP.MCOPY: offset = top(0); length = top(2); break
    case OP.EXTCODECOPY: offset = top(1); length = top(3); break
    case OP.CALL: case OP.CALLCODE: offset = top(5); length = Math.min(top(6), childReturn); break
    case OP.DELEGATECALL: case OP.STATICCALL: offset = top(4); length = Math.min(top(5), childReturn); break
    default: return undefined
  }
  return length > 0 ? [offset, length] : undefined
}

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { it } from 'node:test';
import type { EvmResult } from 'tevm/evm';
import type { Vm } from 'tevm/vm';
import { errorMessage, formatAccessList, formatLogs, getBlock, stringify, withTrace } from './execution';

const bytes = (...values: number[]) => new Uint8Array(values);
const encoded = (value: unknown) => JSON.parse(stringify(value));

it('renders nested negative bigints without losing precision', () =>
  assert.deepEqual(encoded({ fees: [-(2n ** 128n)] }), {
    fees: ['-340282366920938463463374607431768211456'],
  }));
it('renders a byte subarray without the unused backing buffer', () =>
  assert.equal(encoded(bytes(7, 0, 1, 8).subarray(1, 3)), '0x0001'));
it('keeps ordinary byte-like arrays numeric', () => assert.deepEqual(encoded([0, 255]), [0, 255]));
it('preserves the server message from a plain RPC object', () =>
  assert.equal(errorMessage({ code: 1, message: 'missing block' }), 'missing block'));
it('does not replace an empty error message', () => assert.equal(errorMessage({ message: '' }), ''));
it('has a fallback when the rejection has no message', () => assert.equal(errorMessage(null), 'null'));
it('distinguishes unavailable logs from a successful call with no logs', () => {
  assert.equal(formatLogs(undefined), undefined);
  assert.deepEqual(formatLogs([]), []);
});
it('preserves topic order and leading zeroes in receipt logs', () => {
  assert.deepEqual(formatLogs([[bytes(1), [bytes(0, 3), bytes(2)], bytes(4)]]), [
    { address: '0x01', topics: ['0x0003', '0x02'], data: '0x04' },
  ]);
});
it('allows anonymous empty-data logs', () =>
  assert.deepEqual(formatLogs([[bytes(0), [], bytes()]]), [{ address: '0x00', topics: [], data: '0x' }]));
it('normalizes mixed raw and prefixed storage keys', () =>
  assert.deepEqual(formatAccessList([{ address: 'aa', storageKeys: ['00', '0x01'] }]), [
    { address: '0xaa', storageKeys: ['0x00', '0x01'] },
  ]));
it('retains accounts which touched no slots', () =>
  assert.deepEqual(formatAccessList([{ address: '0x00', storageKeys: new Set() }]), [
    { address: '0x00', storageKeys: [] },
  ]));
it('materializes a single-use access list without sorting it', () => {
  function* source() {
    yield { address: 'bb', storageKeys: new Set(['03']) };
    yield { address: 'aa', storageKeys: new Set<string>() };
  }
  assert.deepEqual(
    formatAccessList(source()).map((row) => row.address),
    ['0xbb', '0xaa'],
  );
});

function chain(failure?: Error) {
  const head = { header: { number: 12n } };
  const blocksByTag = new Map([
    ['latest', head],
    ['forked', head],
  ]);
  const blockchain = {
    blocksByTag,
    getCanonicalHeadBlock: async () => head,
    async getBlockByTag(tag: unknown) {
      blocksByTag.set('latest', { header: { number: 1n } });
      if (failure) throw failure;
      return tag;
    },
  };
  return { vm: { blockchain } as unknown as Vm, blocksByTag, head };
}
it('restores the exact head object after reading older state', async () => {
  const { vm, blocksByTag, head } = chain();
  assert.equal(await getBlock(vm, '10'), 10n);
  assert.equal(blocksByTag.get('latest'), head);
});
it('restores the head even on a failed read', async () => {
  const { vm, blocksByTag, head } = chain(new Error('gone'));
  await assert.rejects(getBlock(vm, '9'), /gone/);
  assert.equal(blocksByTag.get('latest'), head);
});
it('retains the underlying cause when explaining a future block', async () => {
  const cause = new Error('future');
  await assert.rejects(
    getBlock(chain(cause).vm, '13'),
    (e: Error) => e.cause === cause && /newer than the forked block 12/.test(e.message),
  );
});
it('leaves failures at the exact fork height unchanged', async () => {
  const cause = new Error('offline');
  await assert.rejects(getBlock(chain(cause).vm, '12'), (e) => e === cause);
});
it('does not reclassify unrelated block hash errors as future heights', async () => {
  const cause = new Error('missing hash');
  await assert.rejects(getBlock(chain(cause).vm, '0x' + 'ab'.repeat(32)), (e) => e === cause);
});
it('recognizes a future hash when the upstream identifies it', async () => {
  const cause = new Error('higher block height than the forked block');
  await assert.rejects(getBlock(chain(cause).vm, '0x' + 'ff'.repeat(32)), /newer than the forked block 12/);
});

const step = () => ({
  address: '0x12',
  pc: 2,
  opcode: { name: 'ADD', fee: 3 },
  gasLeft: 2n ** 70n,
  stack: [0n, 16n],
  memory: bytes(0, 4),
  depth: 1,
});
const result = (exceptionError?: Error) =>
  ({
    execResult: { executionGasUsed: 7n, returnValue: bytes(0, 2), exceptionError },
  }) as unknown as Pick<EvmResult, 'execResult'>;
function fixture() {
  const events = new EventEmitter();
  const vm = { evm: { events } } as unknown as Vm;
  const run = (record: (events: EventEmitter) => void, value = result()) =>
    withTrace(vm, async () => {
      record(events);
      return value;
    });
  return { events, vm, run };
}
it('keeps the original result alongside a trace for a no-op', async () => {
  const value = result();
  const out = await fixture().run(() => {}, value);
  assert.equal(out.result, value);
  assert.deepEqual(out.trace, { gas: '7', returnValue: '0x0002', structLogs: [], failed: false });
});
it('records large remaining gas as decimal text', async () => {
  const { trace } = await fixture().run((e) => e.emit('step', step()));
  assert.equal(trace.structLogs[0].gas, (2n ** 70n).toString());
});
it('uses the base fee when there is no dynamic cost', async () => {
  const { trace } = await fixture().run((e) => e.emit('step', step()));
  assert.equal(trace.structLogs[0].gasCost, '3');
});
it('does not replace an explicit zero dynamic fee with the base cost', async () => {
  const { trace } = await fixture().run((e) =>
    e.emit('step', { ...step(), opcode: { ...step().opcode, dynamicFee: 0n } }),
  );
  assert.equal(trace.structLogs[0].gasCost, '0');
});
it('snapshots the stack and memory before the caller mutates them', async () => {
  const x = step();
  const { trace } = await fixture().run((e) => {
    e.emit('step', x);
    x.stack.pop();
    x.memory.fill(1);
  });
  assert.deepEqual(trace.structLogs[0].stack, ['0x0', '0x10']);
  assert.equal(trace.structLogs[0].memory, '0x0004');
});
it('attaches a nested failure only to the last executed opcode', async () => {
  const error = new Error('revert');
  const { trace } = await fixture().run((e) => {
    e.emit('step', step());
    e.emit('step', { ...step(), depth: 2 });
    e.emit('afterMessage', result(error));
  });
  assert.equal(trace.structLogs[0].error, undefined);
  assert.equal(trace.structLogs[1].error, error);
  assert.equal(trace.failed, false);
});

it('limits trace rows without interrupting the VM or marking an earlier step as failed', async () => {
  let continued = 0;
  const event = step();
  const { trace } = await fixture().run(e => {
    for (let i = 0; i < 10_002; i++) e.emit('step', event, () => continued++);
    e.emit('afterMessage', result(new Error('later failure')), () => continued++);
  });
  assert.equal(continued, 10_003);
  assert.equal(trace.truncated, true);
  assert.equal(trace.structLogs.length, 10_000);
  assert.equal(trace.structLogs.at(-1)?.error, undefined);
  assert.equal(trace.gas, '7');
  assert.equal(trace.returnValue, '0x0002');
});

it('limits total stack and memory bytes before copying a large snapshot', async () => {
  const { trace } = await fixture().run(e => {
    e.emit('step', step());
    e.emit('step', { ...step(), memory: new Uint8Array(4 * 1024 * 1024 - 64) });
    e.emit('step', step());
  });
  assert.equal(trace.truncated, true);
  assert.equal(trace.structLogs.length, 1);
});
it('reports top-level failure even when no opcode was observed', async () => {
  const failure = result(new Error('insufficient gas'));
  const { trace } = await fixture().run((e) => e.emit('afterMessage', failure), failure);
  assert.equal(trace.failed, true);
  assert.deepEqual(trace.structLogs, []);
});
it('continues both types of VM hooks exactly once', async () => {
  let count = 0;
  await fixture().run((e) => {
    e.emit('step', step(), () => count++);
    e.emit('afterMessage', result(), () => count++);
  });
  assert.equal(count, 2);
});
it('cleans up listeners on rejection without removing another subscriber', async () => {
  const { events, vm } = fixture();
  const listener = () => {};
  events.on('step', listener);
  await assert.rejects(
    withTrace(vm, async () => {
      throw new Error('interrupted');
    }),
    /interrupted/,
  );
  assert.deepEqual(events.listeners('step'), [listener]);
  assert.equal(events.listenerCount('afterMessage'), 0);
});
it('isolates traces across two commands sharing a VM', async () => {
  const { run } = fixture();
  const first = await run((e) => e.emit('step', step()));
  const second = await run((e) => e.emit('step', { ...step(), pc: 4 }));
  assert.deepEqual(
    first.trace.structLogs.map((row) => row.pc),
    [2],
  );
  assert.deepEqual(
    second.trace.structLogs.map((row) => row.pc),
    [4],
  );
});

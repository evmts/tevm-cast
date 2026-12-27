// bun bench/commands.ts
import assert from 'node:assert/strict';
import { CLIParser as cli } from '../src/CliParser';
import { formatAccessList, formatLogs, stringify } from '../src/execution';

const cases: { name: string; run: () => number; samples: number[] }[] = [];
function measure(name: string, expected: number, run: () => number) {
  assert.equal(run(), expected, name);
  cases.push({ name, run, samples: [] });
}

const words = Array.from({ length: 64 }, (_, i) => '"token ' + i + '"').join(' ');
const call = ['-f', 'alice', 'recipient', '--gas=60000', '--trace', 'a b'];
const spec = { flags: ['trace'], values: ['from', 'gas'], short: { '-f': 'from' } };
const slots = Array.from({ length: 64 }, (_, i) => i.toString(16).padStart(64, '0'));
const entries = [{ address: '00'.repeat(20), storageKeys: new Set(slots) }];
const logs = Array.from({ length: 16 }, (): [Uint8Array, Uint8Array[], Uint8Array] => [
  new Uint8Array(20),
  [new Uint8Array(32), new Uint8Array(32)],
  new Uint8Array(128),
]);
const receipt = { gas: 1234567890123456789n, data: new Uint8Array(256).fill(255) };
const expected = JSON.stringify({ gas: '1234567890123456789', data: '0x' + 'ff'.repeat(256) }, null, 2);
assert.equal(stringify(receipt), expected);
measure(
  'expand short command',
  'cast storage a 0'.length,
  () => cli.normalizeCommand('  cast st  a 0 ').length,
);
measure('tokenize quoted arguments', 64, () => cli.tokenize(words).length);
measure('route mixed options', 60000, () => Number(cli.parseArguments(call, spec).options.get('gas')));
measure('parse historical block', 54321, () => Number(cli.parseStateQuery(['abc', '-B', '54321'], 1).block));
measure(
  'parse ABI signature',
  2,
  () => cli.parseFunction('quote(uint256,address) returns (uint256)').inputs.length,
);
measure('format touched slots', 66, () => formatAccessList(entries)[0]!.storageKeys[63]!.length);
measure('format receipt logs', 258, () => formatLogs(logs)![15]!.data.length);
measure('serialize wide values', expected.length, () => stringify(receipt).length);

const iterations = 500;
let checksum = 0;
for (let round = 0; round < 9; round++) {
  for (let i = 0; i < cases.length; i++) {
    const item = cases[(round + i) % cases.length]!;
    const start = performance.now();
    for (let j = 0; j < iterations; j++) checksum += item.run();
    if (round >= 2) item.samples.push(((performance.now() - start) * 1e6) / iterations);
  }
}
for (const { name, samples } of cases) {
  const median = samples.sort((a, b) => a - b)[3]!;
  console.log(name, Math.round(median), 'ns/op');
}
console.log('checksum', checksum);

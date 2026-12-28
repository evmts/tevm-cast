import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { FetchFunctionSignature } from './FetchFunctionSig';

const lookup = new FetchFunctionSignature();
const original = globalThis.fetch;
const selector = '0x12345678';
afterEach(() => { globalThis.fetch = original; });

it('distinguishes a failed or malformed lookup from an empty result', async () => {
  for (const body of [
    { ok: false, result: {} },
    { ok: true, result: {} },
    { ok: true, result: { function: { [selector]: [{}] } } },
  ]) {
    globalThis.fetch = async () => Response.json(body);
    assert.match(await lookup.run4Byte([selector]), /^Error fetching function signatures:/);
  }
});

it('accepts an empty lookup and ignores filtered signatures', async () => {
  for (const matches of [null, [], [{ name: 'hidden()', filtered: true }]]) {
    globalThis.fetch = async () => Response.json({ ok: true, result: { function: { [selector]: matches } } });
    assert.equal(await lookup.run4Byte([selector]), 'No matching function signatures found.');
  }
  globalThis.fetch = async () => Response.json({ ok: true, result: { function: {
    [selector]: [{ name: 'hidden()', filtered: true }, { name: 'visible()', filtered: false }],
  } } });
  assert.equal(await lookup.run4Byte([selector]), 'visible()');
});

it('bounds stalled requests and reports timeouts', async () => {
  const timeout = AbortSignal.timeout;
  const controller = new AbortController();
  let duration = 0;
  try {
    AbortSignal.timeout = (ms) => {
      duration = ms;
      return controller.signal;
    };
    globalThis.fetch = async (_, options) => {
      if (options?.signal !== controller.signal) throw new Error('no deadline');
      controller.abort(new DOMException('deadline reached', 'TimeoutError'));
      throw controller.signal.reason;
    };
    assert.match(await lookup.run4Byte([selector]), /timed out/i);
    assert.ok(duration > 0 && duration <= 30_000);
  } finally {
    AbortSignal.timeout = timeout;
  }
});

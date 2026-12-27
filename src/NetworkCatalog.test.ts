import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { LazyTevm, type CommonNetwork } from './LazyTevm';
import { Nodes } from './Nodes';
import { Storage } from './Storage';

it('loads distinct chain metadata and usable default URL formats without connecting', async () => {
  // A handler can exist even when its lazy module or named export is wrong.
  const ids = new Map<number, string>();
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const menu = html.match(/<select id="networkSelect">([\s\S]*?)<\/select>/)?.[1] ?? '';
  for (const [, value] of menu.matchAll(/<option value="([^"]+)"/g)) {
    if (value === 'custom') continue;
    const name = value as CommonNetwork;
    const chain = await LazyTevm.getCommon(name);
    assert.ok(Number.isSafeInteger(chain.id) && chain.id > 0, name);
    assert.ok(!ids.has(chain.id), `${name} shares chain ID ${chain.id} with ${ids.get(chain.id)}`);
    ids.set(chain.id, name);
    if (name !== 'tevmDefault') {
      const url = new URL(chain.rpcUrls.default.http[0]!);
      assert.match(url.protocol, /^https?:$/, name);
    }
  }
  assert.equal(ids.get(1), 'mainnet');
  assert.equal(ids.get(11155111), 'sepolia');
});

it('shares one local VM until explicitly cleared, then creates a fresh one', async () => {
  const nodes = new Nodes(new Storage(), 'tevmDefault');
  const [first, second] = await Promise.all([nodes.tevmDefault(), nodes.tevmDefault()]);
  await first.node.ready();
  assert.equal(first.node, second.node);
  assert.equal((await first.node.getVm()).common.id, first.common.id);
  nodes.clearNode('tevmDefault');
  assert.equal(nodes.getCachedNode('tevmDefault'), undefined);
  const next = await nodes.tevmDefault();
  await next.node.ready();
  assert.notEqual(next.node, first.node);
  assert.notEqual(await next.node.getVm(), await first.node.getVm());
});

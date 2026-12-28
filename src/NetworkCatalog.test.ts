import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { LazyTevm, type CommonNetwork } from './LazyTevm';
import { Nodes } from './Nodes';
import { Storage } from './Storage';

it('regenerates the named common exports as ES modules without changing their names', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cast-networks-'));
  try {
    const source = new URL('./networks/', import.meta.url);
    const script = join(directory, '__generate__.ts');
    writeFileSync(join(directory, 'package.json'), '{"type":"module"}');
    copyFileSync(new URL('__generate__.ts', source), script);
    execFileSync('node', [script]);
    // Ape uses a custom chain definition instead of a named export.
    const generated = readdirSync(source).filter(name => !['__generate__.ts', 'ape.ts'].includes(name));
    for (const name of generated) {
      assert.equal(readFileSync(join(directory, name), 'utf8'), readFileSync(new URL(name, source), 'utf8'), name);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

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

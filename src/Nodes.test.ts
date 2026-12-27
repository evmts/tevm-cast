import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Nodes } from './Nodes';
import type { Storage } from './Storage';

describe('Nodes under concurrent use', () => {
  const originalCreateTevmNode = Nodes.createTevmNode;
  let connections: { url: string; node: any; succeed: () => void; fail: () => void }[];
  let storedUrl: string;
  let nodes: Nodes;

  /** Waits for the nth connection attempt */
  const connection = async (index: number) => {
    while (!connections[index]) await new Promise((resolve) => setTimeout(resolve, 0));
    return connections[index];
  };

  beforeEach(() => {
    connections = [];
    storedUrl = 'http://old';
    Nodes.createTevmNode = (url) => new Promise((resolve, reject) => {
      const node: any = { url, ready: async () => true };
      connections.push({ url, node, succeed: () => resolve(node), fail: () => reject(new Error('unreachable')) });
    });
    nodes = new Nodes({
      getStoredUrl: async () => storedUrl,
      setStoredUrl: async (_: string, url: string) => { storedUrl = url; },
    } as unknown as Storage, 'custom');
  });

  afterEach(() => {
    Nodes.createTevmNode = originalCreateTevmNode;
  });

  it('shares one node between callers that connect at the same time', async () => {
    const entries = Promise.all([nodes.custom(), nodes.custom()]);
    const first = await connection(0);
    first.succeed();
    await new Promise((resolve) => setTimeout(resolve, 5));
    connections[1]?.succeed();
    const [a, b] = await entries;
    assert.equal(connections.length, 1);
    assert.equal(a.node, b.node);
    assert.equal((await nodes.custom()).node, a.node);
  });

  it('retries after a failed connection', async () => {
    const failed = assert.rejects(nodes.custom());
    (await connection(0)).fail();
    await failed;
    const retried = nodes.custom();
    (await connection(1)).succeed();
    assert.equal((await retried).node, connections[1].node);
  });

  it('keeps the new RPC node when an older connection finishes later', async () => {
    const stale = nodes.custom();
    const old = await connection(0);
    const update = nodes.updateRpcUrl('custom', 'http://new');
    const next = await connection(1);
    next.succeed();
    await update;
    old.succeed();
    await stale;
    assert.equal(storedUrl, 'http://new');
    assert.equal((await nodes.custom()).node, next.node);
  });

  it('runs commands against an RPC URL that is still being applied', async () => {
    const initial = nodes.custom();
    (await connection(0)).succeed();
    await initial;

    const update = nodes.updateRpcUrl('custom', 'http://new');
    const used = nodes.custom();
    const next = await connection(1);
    next.succeed();
    await update;
    assert.equal((await used).node, next.node);
  });

  for (const outcome of ['succeed', 'fail'] as const) {
    it(`waits for a superseding RPC edit to ${outcome} before running a queued command`, async () => {
      const initial = nodes.custom();
      (await connection(0)).succeed();
      const previous = await initial;

      const first = nodes.updateRpcUrl('custom', 'http://first');
      const used = nodes.custom();
      const latest = nodes.updateRpcUrl('custom', 'http://latest');
      (await connection(1)).succeed();
      await first;
      const next = await connection(2);
      // Let queued microtasks run before resolving the latest edit.
      const pending = new Promise<undefined>(resolve => setImmediate(() => resolve(undefined)));
      assert.equal(await Promise.race([used, pending]), undefined);
      next[outcome]();
      if (outcome === 'fail') await assert.rejects(latest, /unreachable/);
      else await latest;

      assert.equal((await used).node, outcome === 'fail' ? previous.node : next.node);
      assert.equal(storedUrl, outcome === 'fail' ? 'http://old' : 'http://latest');
    });
  }

  it('falls back to the previous node when the new RPC URL fails', async () => {
    const initial = nodes.custom();
    (await connection(0)).succeed();
    const previous = await initial;

    const update = assert.rejects(nodes.updateRpcUrl('custom', 'http://bad'));
    const used = nodes.custom();
    (await connection(1)).fail();
    await update;
    assert.equal((await used).node, previous.node);
    assert.equal(storedUrl, 'http://old');
  });
});

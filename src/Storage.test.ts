import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Storage } from './Storage';

describe('local storage', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = new Storage();

  beforeEach(() => {
    const items = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => items.set(key, value),
      },
    });
  });

  afterEach(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  for (const [network, legacy] of [
    ['mainnet', 'https://cloudflare-eth.com'],
    ['optimism', 'https://mainnet.optimism.io'],
    ['base', 'https://mainnet.base.org'],
  ] as const) {
    it(`migrates only the original ${network} default and leaves custom URLs intact`, async () => {
      const current = await storage.getStoredUrl(network);
      await storage.setStoredUrl(network, legacy);
      await storage.setStoredUrl('custom', legacy);
      storage.migrateLocalStorage();
      assert.equal(localStorage.getItem(`rpcUrl_${network}`), current);
      storage.migrateLocalStorage();
      assert.equal(await storage.getStoredUrl(network), current);
      assert.equal(await storage.getStoredUrl('custom'), legacy);

      for (const url of [legacy + '.example', legacy + '/private', legacy + '?key=mine', 'https://rpc.example/' + legacy]) {
        await storage.setStoredUrl(network, url);
        storage.migrateLocalStorage();
        assert.equal(await storage.getStoredUrl(network), url);
      }
    });
  }

  for (const raw of [null, '[', 'null', '{}', '["cast bn",42]']) {
    it(`repairs ${raw === null ? 'missing history' : raw} on startup`, () => {
      if (raw !== null) localStorage.setItem('commandHistory', raw);
      assert.deepEqual(storage.getStoredHistory(), ['cast --help']);
      assert.equal(localStorage.getItem('commandHistory'), '["cast --help"]');
    });
  }

  it('preserves valid command lists, including an empty list', () => {
    for (const history of [[], ['cast bn', 'cast age']]) {
      storage.setStoredHistory(history);
      assert.deepEqual(storage.getStoredHistory(), history);
    }
  });

  for (const blocked of ['access', 'writes']) {
    it(`keeps history and the active RPC in memory when storage blocks ${blocked}`, async () => {
      const fail = () => { throw new Error('storage unavailable'); };
      if (blocked === 'access') {
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: fail });
      } else {
        localStorage.setItem('commandHistory', '["cast bn"]');
        localStorage.setItem = fail;
      }
      const session = new Storage();
      session.migrateLocalStorage();
      assert.deepEqual(session.getStoredHistory(), [blocked === 'access' ? 'cast --help' : 'cast bn']);
      session.setStoredHistory(['cast age']);
      await session.setStoredUrl('custom', 'https://rpc.example');
      assert.deepEqual(session.getStoredHistory(), ['cast age']);
      assert.equal(await session.getStoredUrl('custom'), 'https://rpc.example');
    });
  }

  const commands = Array.from({ length: 302 }, (_, index) =>
    index % 7 === 0 ? 'cast call "repeated π"' : 'cast block ' + index,
  );

  it('stores exactly the most recent 100 commands without mutating caller history', () => {
    for (let n = 0; n <= commands.length; n++) {
      const history = commands.slice(0, n);
      const expected = history.filter((_, i) => i + 100 >= n);
      storage.setStoredHistory(history);
      assert.deepEqual(storage.getStoredHistory(), expected);
      assert.deepEqual(history, commands.slice(0, n));
      assert.deepEqual(JSON.parse(localStorage.getItem('commandHistory')!), expected);
    }
  });

  it('produces the same saved history across session boundaries as a single write', () => {
    for (const total of [0, 1, 99, 100, 101, 199, 200, 201, 302]) {
      const input = commands.slice(0, total);
      storage.setStoredHistory(input);
      const baseline = storage.getStoredHistory();
      for (let split = 0; split <= total; split++) {
        storage.setStoredHistory(input.slice(0, split));
        const restored = new Storage().getStoredHistory();
        storage.setStoredHistory(restored.concat(input.slice(split)));
        assert.deepEqual(storage.getStoredHistory(), baseline);
      }
    }
  });
});

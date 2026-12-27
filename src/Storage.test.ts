import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Storage } from './Storage';

describe('stored command history', () => {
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
});

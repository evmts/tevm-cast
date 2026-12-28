import assert from 'node:assert/strict';
import { it } from 'node:test';
import { LazyTevm } from './LazyTevm';

it('settles optional preload failures and leaves the normal loader available for retries', async () => {
  const original = LazyTevm.getCommon;
  const seen: string[] = [];
  try {
    LazyTevm.getCommon = async (name) => {
      seen.push(name);
      throw new Error('offline');
    };
    await LazyTevm.eagerlyLoad();
    assert.ok(seen.includes('mainnet'));
    assert.ok(seen.includes('polygon'));
    await assert.rejects(LazyTevm.getCommon('mainnet'), /offline/);
  } finally {
    LazyTevm.getCommon = original;
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mutate, prefetch, reload, clearResources } from '../ui/resource.js';

test('one request per key, a trailing rerun, and no stale answer over a local change', async () => {
  const calls = [];
  const fetcher = () => new Promise((resolve) => calls.push(resolve));
  const tick = () => new Promise((resolve) => setTimeout(resolve, 60));
  prefetch('k', fetcher);
  prefetch('k', fetcher);
  assert.equal(calls.length, 1);
  let done = false;
  const after = reload('k').then(() => (done = true));
  calls[0]({ n: 1 });
  await tick();
  // The request asked for during the first one starts only after it, and reload waits for it.
  assert.equal(calls.length, 2);
  assert.equal(done, false);
  mutate('k', () => ({ n: 9 }));
  calls[1]({ n: 2 });
  await tick();
  assert.equal(calls.length, 3, 'an answer older than the local change is discarded and refetched');
  assert.equal(done, false);
  calls[2]({ n: 3 });
  await after;
  clearResources();
});

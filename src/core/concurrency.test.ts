import assert from 'node:assert/strict';
import test from 'node:test';
import { ConcurrencyManager } from './concurrency';

test('aborted queued requests are removed and do not consume a slot', async () => {
  const queue = new ConcurrencyManager(1);
  const release = await queue.acquire();
  const controller = new AbortController();
  const pending = queue.acquire(controller.signal);

  assert.equal(queue.active, 1);
  assert.equal(queue.pending, 1);
  controller.abort();

  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(queue.pending, 0);
  assert.equal(queue.active, 1);
  release();
  assert.equal(queue.active, 0);
});

test('releasing a slot transfers it to the next queued request', async () => {
  const queue = new ConcurrencyManager(1);
  const releaseFirst = await queue.acquire();
  const secondRequest = queue.acquire();

  releaseFirst();
  const releaseSecond = await secondRequest;
  assert.equal(queue.active, 1);
  releaseSecond();
  assert.equal(queue.active, 0);
});

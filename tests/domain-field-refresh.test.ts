import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFieldRefresh } from '../src/lib/field-refresh.ts';

test('a burst of field refreshes shares one follow-up without cancelling the current read', async () => {
  const reads: { signal: AbortSignal; resolve: () => void }[] = [];
  const reader = createFieldRefresh(signal => new Promise<void>(resolve => reads.push({ signal, resolve })));
  const first = reader.refresh();
  const queued = reader.refresh();
  assert.equal(reader.refresh(), queued);
  await Promise.resolve();
  assert.equal(reads.length, 1);
  assert.equal(reads[0].signal.aborted, false);
  reads[0].resolve();
  await first;
  await Promise.resolve();
  assert.equal(reads.length, 2);
  reads[1].resolve();
  await queued;
  assert.equal(reads.length, 2);
});

test('leaving the field cancels the active read and discards its queued refresh', async () => {
  const reads: { signal: AbortSignal; resolve: () => void }[] = [];
  const reader = createFieldRefresh(signal => new Promise<void>(resolve => reads.push({ signal, resolve })));
  const first = reader.refresh();
  const queued = reader.refresh();
  await Promise.resolve();
  reader.stop();
  const restarted = reader.refresh();
  await Promise.resolve();
  assert.equal(reads[0].signal.aborted, true);
  assert.equal(reads[1].signal.aborted, false);
  reads[0].resolve();
  await Promise.all([first, queued]);
  reads[1].resolve();
  await restarted;
  assert.equal(reads.length, 2);
});

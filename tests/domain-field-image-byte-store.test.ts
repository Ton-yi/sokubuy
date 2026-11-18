import { strict as assert } from 'node:assert';
import test from 'node:test';
import { deleteFieldImageBytes, fieldImageByteEvictions, fieldImageByteLimits, readFieldImageBytes,
  retainFieldImageByteActor, writeFieldImageBytes } from '../src/lib/field-image-byte-store.ts';

const now = 200;
const MiB = 1024 * 1024;
function stored(id: string, size: number, lastUsed: number, expiresAt = now + 1) {
  return { id, size, lastUsed, expiresAt };
}

test('eviction first clears expired bodies and then the least recently used live images across scopes', () => {
  const full = Array.from({ length: 6 }, (_, index) => stored(String(index), 10 * MiB, index));
  full[0].lastUsed = 20;
  full.push(stored('expired-other-team', 3 * MiB, 30, now));
  assert.deepEqual(fieldImageByteEvictions(full, { id: 'new', size: 6 * MiB }, now), ['expired-other-team', '1']);
});

test('replacing cached bytes removes the old size before applying limits and keeps an exact fit', () => {
  const rows = Array.from({ length: 6 }, (_, index) => stored(String(index), 10 * MiB, index));
  rows.push(stored('replace', 2 * MiB, 17));
  assert.deepEqual(fieldImageByteEvictions(rows, { id: 'replace', size: 4 * MiB }, now), []);
  assert.deepEqual(fieldImageByteEvictions(rows, { id: 'replace', size: 4 * MiB + 1 }, now), ['0']);
});

test('small entries have their own count limit and replacements do not consume an extra slot', () => {
  const rows = Array.from({ length: fieldImageByteLimits.count }, (_, index) => stored(String(index), 1, index));
  assert.deepEqual(fieldImageByteEvictions(rows, { id: 'added', size: 1 }, now), ['0']);
  assert.deepEqual(fieldImageByteEvictions(rows, { id: '4', size: 50 }, now), []);
});

test('without IndexedDB the cache is optional for loading, saving and invalidation', async () => {
  const scope = { userId: 'a', teamId: 't', eventId: 'e' };
  await writeFieldImageBytes(scope, 'catalog-one', new Blob(['a']), 3600);
  assert.equal(await readFieldImageBytes(scope, 'catalog-one', 3600), undefined);
  await deleteFieldImageBytes(scope, 'catalog-one');
  await deleteFieldImageBytes(scope);
  await retainFieldImageByteActor(null);
});

import { strict as assert } from 'node:assert';
import test from 'node:test';
import {
  deleteFieldImageBytes,
  fieldImageByteEvictions,
  fieldImageByteId,
  fieldImageByteKeyHash,
  fieldImageByteLimits,
  readFieldImageBytes,
  readFieldImagePreloadManifest,
  retainFieldImageByteActor,
  summarizeFieldImageCacheRows,
  writeFieldImageBytes,
  writeFieldImagePreloadManifest,
} from '../src/lib/field-image-byte-store.ts';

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

test('manifest readiness intersects current valid cached IDs with authoritative manifest hashes only', async () => {
  const scope = { userId: 'u1', teamId: 't1', eventId: 'e1' };
  const idA = await fieldImageByteId(scope, '["stallrun-demand-images","old-a.png"]');
  const idB = await fieldImageByteId(scope, '["stallrun-demand-images","new-b.png"]');
  const hashB = await fieldImageByteKeyHash('["stallrun-demand-images","new-b.png"]');
  const manifest = { total: 1, hashes: [hashB], updatedAt: 100 };

  // Only stale image A is cached while manifest requires image B -> ready count must be 0, not 1.
  const staleOnly = summarizeFieldImageCacheRows(
    [{ id: idA, size: 1024, storedAt: 50, expiresAt: 500, preloaded: true }],
    scope,
    200,
    manifest,
  );
  assert.equal(staleOnly.count, 1);
  assert.equal(staleOnly.bytes, 1024);
  assert.equal(staleOnly.manifestTotal, 1);
  assert.equal(staleOnly.manifestReadyCount, 0);

  // Once image B is cached alongside A, ready count becomes 1 while count stays 2.
  const withCurrent = summarizeFieldImageCacheRows(
    [
      { id: idA, size: 1024, storedAt: 50, expiresAt: 500, preloaded: true },
      { id: idB, size: 2048, storedAt: 120, expiresAt: 500, preloaded: true },
    ],
    scope,
    200,
    manifest,
  );
  assert.equal(withCurrent.count, 2);
  assert.equal(withCurrent.bytes, 3072);
  assert.equal(withCurrent.manifestTotal, 1);
  assert.equal(withCurrent.manifestReadyCount, 1);
});

test('persisted preload manifest isolates actors and clears on scope/logout reset', async t => {
  const kv = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => kv.get(k) ?? null,
    setItem: (k: string, v: string) => { kv.set(k, v); },
    removeItem: (k: string) => { kv.delete(k); },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: mockStorage });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });

  const scopeA = { userId: 'user-a', teamId: 'team-1', eventId: 'event-1' };
  const scopeB = { userId: 'user-b', teamId: 'team-1', eventId: 'event-1' };
  await writeFieldImagePreloadManifest(scopeA, ['k1', 'k2', 'k1']);
  const readA = readFieldImagePreloadManifest(scopeA);
  assert.equal(readA?.total, 2);
  assert.equal(readA?.hashes?.length, 2);
  assert.equal(readFieldImagePreloadManifest(scopeB), undefined);

  await deleteFieldImageBytes(scopeA);
  assert.equal(readFieldImagePreloadManifest(scopeA), undefined);

  await writeFieldImagePreloadManifest(scopeA, ['k1']);
  await retainFieldImageByteActor(null);
  assert.equal(readFieldImagePreloadManifest(scopeA), undefined);
});

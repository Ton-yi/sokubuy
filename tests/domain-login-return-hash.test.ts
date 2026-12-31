import assert from 'node:assert/strict';
import test from 'node:test';
import { saveLoginHash, consumeLoginHash } from '../src/lib/login-return-hash.ts';
import { PENDING_CLEAN_ROUTE_TTL_MS } from '../src/lib/clean-routes.ts';

function session() {
  const data = new Map<string, string>();
  return {
    data, getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value), removeItem: (key: string) => data.delete(key),
  };
}
const team = '10000000-0000-4000-8000-000000000001';
const event = '10000000-0000-4000-8000-000000000002';
const map = '10000000-0000-4000-8000-000000000003';
const field = `#field/${team}/${event}/${map}?view=deferred&deferralKind=signing&lang=ja`;

test('verified login restores the exact field, event or task target once without exposing it to the OAuth provider', () => {
  const storage = session();
  for (const hash of [field, `#team/${team}`, `#event/${team}/${event}?lang=zh`,
    `#task-management/${team}/${event}?tab=log&lang=en`, `#team-maps/${team}`]) {
    assert.ok(saveLoginHash(storage, hash));
    assert.equal(consumeLoginHash(storage), hash);
    assert.equal(consumeLoginHash(storage), null);
  }
  saveLoginHash(storage, field, 0);
  assert.equal(consumeLoginHash(storage, PENDING_CLEAN_ROUTE_TTL_MS), null);
});

test('staff login never persists customer tokens or follows a malformed or poisoned return location', () => {
  const storage = session();
  for (const hash of ['#p/' + 'A'.repeat(43), '#intake=' + 'f'.repeat(64), '#code=secret',
    `#event/${team}/${event}?role=admin`, field + '&code=secret', '//evil.test/', '#field/not-a-route']) {
    assert.equal(saveLoginHash(storage, hash), false);
    assert.equal(storage.data.size, 0);
  }
  saveLoginHash(storage, field);
  const [key, value] = [...storage.data][0];
  storage.setItem(key, value.replace(field, 'https://example.test'));
  assert.equal(consumeLoginHash(storage), null);
  assert.equal(storage.data.size, 0);
});

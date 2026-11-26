import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { deleteMapDrawPreset, loadMapDrawPresets, saveMapDrawPreset, validDrawPreset, type SavedDrawPreset } from '../src/lib/map-draw-presets.ts';

const user = '10000000-0000-4000-8000-000000000001';
const other = '10000000-0000-4000-8000-000000000002';
const id = '10000000-0000-4000-8000-000000000003';
const updated = '2026-11-10T00:00:00Z';
const value = { prefix: 'A', shape: 'single' as const, width: .06, height: .08 };
const profile: SavedDrawPreset = { id, name: '標準', value };
const row = { user_id: user, id, name: '標準', preset: value, updated_at: updated };
type Response = { data: unknown; error: { code?: string } | null; count?: number | null };
type Call = { table: string; steps: { method: string; args: unknown[] }[] };
function fake(response: Response | ((call: Call) => Response), sessionUser = user) {
  const calls: Call[] = [];
  const headers: [string, string][] = [];
  let session: Promise<unknown> = Promise.resolve({ data: { session: { user: { id: sessionUser, is_anonymous: false }, access_token: 'owner-pinned-bearer' } }, error: null });
  const client = {
    auth: { getSession: () => session },
    from(table: string) {
      const call: Call = { table, steps: [] }; calls.push(call);
      const query = {
        then(resolve: (value: Response) => unknown, reject: (reason: unknown) => unknown) {
          return Promise.resolve(typeof response === 'function' ? response(call) : response).then(resolve, reject);
        },
      } as Record<string, unknown>;
      for (const method of ['select', 'eq', 'order', 'range', 'abortSignal', 'single', 'upsert', 'delete', 'setHeader']) {
        query[method] = (...args: unknown[]) => { call.steps.push({ method, args }); if (method === 'setHeader') headers.push(args as [string, string]); return query; };
      }
      return query;
    },
  } as unknown as SupabaseClient;
  return { client, calls, headers, setSession(value: Promise<unknown>) { session = value; } };
}

test('drawing profiles load the complete owner-only list and pin request authentication', async () => {
  const { client, calls, headers } = fake({ data: [row], error: null, count: 1 });
  assert.deepEqual(await loadMapDrawPresets(client, user), [{ ...profile, updatedAt: updated }]);
  assert.equal(calls[0].table, 'map_draw_presets');
  assert.ok(calls[0].steps.some(step => step.method === 'eq' && step.args[0] === 'user_id' && step.args[1] === user));
  assert.deepEqual(headers, [['Authorization', 'Bearer owner-pinned-bearer']]);
  assert.deepEqual(calls[0].steps.find(step => step.method === 'range')?.args, [0, 19]);
});

test('long Latin and kana drawing presets load together while Han and Hangul keep the 16-code-point limit', async () => {
  const prefixes = ['A'.repeat(20), 'あカ'.repeat(20), 'Aあ'.repeat(20), '𠀀'.repeat(16), '가'.repeat(16)];
  const rows = prefixes.map((prefix, i) => ({
    ...row, id: `10000000-0000-4000-8000-00000000001${i}`, name: prefix, preset: { ...value, prefix },
  }));
  const profiles = await loadMapDrawPresets(fake({ data: rows, count: rows.length, error: null }).client, user);
  assert.deepEqual(profiles.map(profile => profile.value.prefix), prefixes);
  for (const prefix of ['𠀀'.repeat(17), '가'.repeat(17), 'A'.repeat(16) + '東', 'あ'.repeat(41)]) {
    assert.equal(validDrawPreset({ ...value, prefix }), false);
  }
});

test('drawing profiles reject partial counts, foreign owners, malformed settings and repeated identities', async () => {
  for (const response of [
    { data: [row], count: 2, error: null },
    { data: [row], count: null, error: null },
    { data: [], count: 21, error: null },
    { data: [{ ...row, user_id: other }], count: 1, error: null },
    { data: [{ ...row, preset: { ...value, width: 0 } }], count: 1, error: null },
    { data: [row, row], count: 2, error: null },
  ]) await assert.rejects(loadMapDrawPresets(fake(response).client, user));
});

test('drawing profiles validate format before writes and only send one owned row', async () => {
  const { client, calls, headers } = fake({ data: { ...row, preset: { height: .08, width: .06, shape: 'single', prefix: 'A' } }, error: null });
  const saved = await saveMapDrawPreset(client, user, { ...profile, name: ' 標準 ', value: { ...value, prefix: ' Ａ ' } });
  assert.equal(saved.value.prefix, 'A');
  const upsert = calls[0].steps.find(step => step.method === 'upsert');
  assert.deepEqual(upsert?.args, [{ user_id: user, id, name: '標準', preset: value }, { onConflict: 'user_id,id' }]);
  assert.equal(headers[0][1], 'Bearer owner-pinned-bearer');
  await assert.rejects(saveMapDrawPreset(client, user, { ...profile, value: { ...value, width: 0 } }));
  assert.equal(calls.length, 1);
  assert.equal(validDrawPreset({ ...value, shape: ['single'] }), false);
  assert.equal(validDrawPreset({ ...value, extra: 'not portable' }), false);
  assert.equal(validDrawPreset({ ...value, prefix: 'A'.repeat(41) }), false);
});

test('drawing profile write snapshots survive an account-bearing await without accepting caller mutation', async () => {
  const { client, calls, setSession } = fake({ data: row, error: null });
  let release!: (value: unknown) => void;
  setSession(new Promise(resolve => { release = resolve; }));
  const input = { ...profile, value: { ...value } };
  const pending = saveMapDrawPreset(client, user, input);
  input.id = other; input.value.width = .99;
  release({ data: { session: { user: { id: user }, access_token: 'first-account' } }, error: null });
  assert.equal((await pending).id, id);
  assert.deepEqual(calls[0].steps.find(step => step.method === 'upsert')?.args[0], { user_id: user, id, name: '標準', preset: value });
});

test('drawing profile results must confirm the requested content and return useful conflict errors', async () => {
  await assert.rejects(saveMapDrawPreset(fake({ data: { ...row, preset: { ...value, width: .07 } }, error: null }).client, user, profile), /无法确认/);
  await assert.rejects(saveMapDrawPreset(fake({ data: null, error: { code: '23505' } }).client, user, profile), /同名/);
  await assert.rejects(saveMapDrawPreset(fake({ data: null, error: { code: '23514' } }).client, user, profile), /20/);
});

test('drawing profile requests stop before dispatch after account changes or abort', async () => {
  const { client, calls } = fake({ data: [], count: 0, error: null }, other);
  await assert.rejects(loadMapDrawPresets(client, user), /账号已变化/);
  await assert.rejects(saveMapDrawPreset(client, user, profile), /账号已变化/);
  await assert.rejects(deleteMapDrawPreset(client, user, id), /账号已变化/);
  assert.equal(calls.length, 0);
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(loadMapDrawPresets(client, user, aborted.signal), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});

test('drawing profile deletes filter both owner and row and permit already-absent retry', async () => {
  const { client, calls } = fake({ data: [{ user_id: user, id }], error: null });
  await deleteMapDrawPreset(client, user, id);
  assert.deepEqual(calls[0].steps.filter(step => step.method === 'eq').map(step => step.args), [['user_id', user], ['id', id]]);
  await deleteMapDrawPreset(fake({ data: [], error: null }).client, user, id);
  await assert.rejects(deleteMapDrawPreset(fake({ data: [{ user_id: other, id }], error: null }).client, user, id));
});

test('legacy kana expansion retains the bounded spelling on load and save', async () => {
  const prefix = '㌔'.repeat(21);
  const preset = { ...value, prefix };
  const stored = { ...row, preset };
  assert.equal([...prefix.normalize('NFKC')].length, 42);
  assert.equal(validDrawPreset(preset), true);
  assert.equal(validDrawPreset({ ...value, prefix: '東'.repeat(17) }), false);
  assert.equal(validDrawPreset({ ...value, prefix: '가'.repeat(17) }), false);
  const [loaded] = await loadMapDrawPresets(fake({ data: [stored], error: null, count: 1 }).client, user);
  const { client, calls } = fake({ data: stored, error: null });
  assert.equal((await saveMapDrawPreset(client, user, loaded)).value.prefix, prefix);
  assert.deepEqual(calls[0].steps.find(step => step.method === 'upsert')?.args[0],
    { user_id: user, id, name: profile.name, preset });
});

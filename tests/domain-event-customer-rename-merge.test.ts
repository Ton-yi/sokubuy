import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CustomerPortalConflictError, executeEventCustomerRenameMerge, previewEventCustomerRenameMerge } from '../src/lib/customer-portal.ts';
import { readLastSelectedCustomerName, syncRenamedCustomerSelectionMemory, writeLastSelectedCustomerName } from '../src/lib/customer-selection-memory.ts';

const scope = { teamId: crypto.randomUUID(), eventId: crypto.randomUUID(), userId: crypto.randomUUID() };
const sourceCustomerId = crypto.randomUUID();
const targetCustomerId = crypto.randomUUID();
const previewKey = 'a'.repeat(64);
const signal = new AbortController().signal;
const input = { sourceCustomerId, targetName: '　Target ' };
const plan = { sourceCustomerId, targetCustomerId, targetName: 'Target', previewKey,
  mode: 'merge', sourceTaskCount: 2, targetTaskCount: 1, linkAction: 'revoke' };

test('rename RPCs send the event, authenticated actor, normalized target and explicit merge confirmation', async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let data: unknown = plan;
  let error: { message: string; code: string } | null = null;
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: scope.userId }, access_token: 'staff-token' } }, error: null }) },
    rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      return { setHeader(header: string, value: string) {
        assert.equal(header, 'Authorization');
        assert.equal(value, 'Bearer staff-token');
        return { abortSignal: async () => ({ data, error }) };
      } };
    },
  } as unknown as SupabaseClient;
  const manager = { ...scope, client };
  assert.deepEqual(await previewEventCustomerRenameMerge(manager, input, signal), plan);
  const op = crypto.randomUUID();
  data = { ...plan, changedTaskCount: 2 };
  const result = await executeEventCustomerRenameMerge(manager, { ...input, allowMerge: true, previewKey }, op, signal);
  assert.equal(result.changedTaskCount, 2);
  const params = { p_team_id: scope.teamId, p_event_id: scope.eventId, p_source_customer_id: sourceCustomerId, p_target_name: 'Target' };
  assert.deepEqual(calls, [
    { name: 'preview_event_customer_rename_merge', args: params },
    { name: 'execute_event_customer_rename_merge', args: { ...params, p_operation_id: op, p_allow_merge: true, p_expected_preview_key: previewKey } },
  ]);
  for (const targetName of ['　', 'name\n', 'x'.repeat(201)]) {
    await assert.rejects(previewEventCustomerRenameMerge(manager, { ...input, targetName }, signal));
  }
  assert.equal(calls.length, 2);
  for (const linkAction of ['replace_expired', 'keep', 'unavailable']) {
    data = { ...plan, linkAction };
    assert.equal((await previewEventCustomerRenameMerge(manager, input, signal)).linkAction, linkAction);
  }
  data = { ...plan, sourceCustomerId: targetCustomerId };
  await assert.rejects(previewEventCustomerRenameMerge(manager, input, signal), /结果无效/);
  error = { code: '23505', message: 'TARGET_EXISTS_REQUIRES_MERGE_CONFIRM' };
  await assert.rejects(executeEventCustomerRenameMerge(manager, { ...input, allowMerge: false, previewKey }, op, signal), CustomerPortalConflictError);
});

test('a successful rename updates only the matching last selection for this user and event', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
  const other = { ...scope, eventId: crypto.randomUUID() };
  writeLastSelectedCustomerName(scope, ' Source ', storage);
  writeLastSelectedCustomerName(other, 'Source', storage);
  assert.equal(syncRenamedCustomerSelectionMemory(scope, 'unrelated', 'Target', storage), false);
  assert.equal(syncRenamedCustomerSelectionMemory(scope, 'Source', ' Target ', storage), true);
  assert.equal(readLastSelectedCustomerName(scope, storage), 'Target');
  assert.equal(readLastSelectedCustomerName(other, storage), 'Source');
});

test('PostgreSQL fixture exercises event-scoped customer rename and rolls back the entire fixture', async () => {
  const db = new PGlite({ extensions: { pgcrypto } });
  const root = new URL('../', import.meta.url);
  const migrations = new URL('supabase/migrations/', root);
  const migration = '20261128120000_event_customer_rename_merge.sql';
  try {
    const { loadFieldTestBaseline } = await import(new URL('scripts/field-test-database.mjs', root).href);
    await loadFieldTestBaseline(db);
    // The fresh baseline includes optional prices. The hosted push scheduler depends on pg_cron and pg_net.
    const skipped = new Set(['20261110133632_optional_purchase_prices.sql', '20261111022807_stallrun_schedule_field_notifications.sql']);
    assert.deepEqual(await readFile(new URL(migration, migrations)), await readFile(new URL('database/event-customer-rename-merge.sql', root)));
    for (const file of (await readdir(migrations)).filter(file => file.endsWith('.sql') && file <= migration && !skipped.has(file)).sort()) {
      await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    }
    const fixture = await readFile(new URL('database/verify-event-customer-rename-merge.sql', root), 'utf8');
    assert.ok(fixture.startsWith('begin;') && fixture.trimEnd().endsWith('rollback;'));
    const { beforeConflictMigration } = await import(new URL('scripts/historical-conflict-fixture.mjs', root).href);
    const results = await db.exec(beforeConflictMigration(fixture));
    assert.ok(results.some(result => result.rows.some(row => Boolean(row.verification))));
    assert.deepEqual((await db.query('select count(*)::int as teams from public.teams')).rows, [{ teams: 0 }]);
  } finally {
    await db.close();
  }
});

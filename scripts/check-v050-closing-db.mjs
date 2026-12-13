import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openFullMigratedDatabase } from './pglite-snapshot.mjs';

const migrations = new URL('../supabase/migrations/', import.meta.url);
let stage = 'migration encoding check';
let db;

try {
  const closingMigration = '20261210230000_v050_closing_media_and_location_guard.sql';
  const raw = await readFile(new URL(closingMigration, migrations));
  assert.ok(!raw.includes(13), 'v0.5.0 closing SQL migration requires LF line endings.');
  assert.ok(!raw.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'v0.5.0 closing SQL migration must omit the UTF-8 BOM.');
  stage = 'open migrated database';
  db = await openFullMigratedDatabase();

  stage = 'verify-v050-closing-media-and-location-guard.sql';
  const verifyBytes = await readFile(new URL('../database/verify-v050-closing-media-and-location-guard.sql', import.meta.url));
  assert.ok(!verifyBytes.includes(13), 'v0.5.0 closing verify SQL requires LF line endings.');
  assert.ok(!verifyBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'v0.5.0 closing verify SQL must omit the UTF-8 BOM.');
  const results = await db.exec(verifyBytes.toString('utf8'));
  assert.ok(results.some(({ rows }) => rows.some(row => row.verification)), 'Expected verification summary row.');

  // Verify no retryable 40001 / serialization_failure raises exist in public/private functions after all migrations.
  stage = 'check PT409 invariant';
  const badConflicts = await db.query(`
    select p.oid::regprocedure::text as signature
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prokind = 'f'
      and p.prosrc ~* '(?:\\merrcode\\s*(?::=|=)\\s*''|\\mraise\\s+(?:exception\\s+)?(?:sqlstate\\s+'')?)(?:40001|40P01|serialization_failure|deadlock_detected)\\M'
  `);
  assert.deepEqual(badConflicts.rows, [], 'Found non-PT409 business conflict raise after v0.5.0 closing migration.');

  console.log('v0.5.0 closing DB migration, media auth/retry, image preservation, and last venue/hall guards verified.');
} catch (error) {
  console.error(stage, error.code ?? '', error.message, error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally {
  if (db) await db.close();
}

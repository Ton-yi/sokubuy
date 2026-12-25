/** Local PGlite verification for Wave E3: Cross-Team Map Template Marketplace. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openFullMigratedDatabase } from './pglite-snapshot.mjs';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const migrationFiles = [
  '20261225150000_v080_map_template_marketplace.sql',
  '20261225200000_v081_map_template_org_and_market_polish.sql',
  '20261226010000_v082_marketplace_custom_series_tags.sql',
];
const verifyFile = new URL('../database/verify-map-marketplace.sql', import.meta.url);

let stage = 'migration encoding check';
let db;

try {
  for (const migrationFile of migrationFiles) {
    const migrationBytes = await readFile(new URL(migrationFile, migrations));
    assert.ok(!migrationBytes.includes(13), `${migrationFile} requires LF line endings.`);
    assert.ok(!migrationBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), `${migrationFile} must omit the UTF-8 BOM.`);
  }

  stage = 'verify SQL encoding check';
  const verifyBytes = await readFile(verifyFile);
  assert.ok(!verifyBytes.includes(13), 'verify-map-marketplace.sql requires LF line endings.');
  assert.ok(!verifyBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'verify-map-marketplace.sql must omit the UTF-8 BOM.');

  stage = 'open migrated database';
  db = await openFullMigratedDatabase();

  stage = 'verify-map-marketplace.sql';
  const results = await db.exec(verifyBytes.toString('utf8'));
  assert.ok(
    results.some(({ rows }) => rows.some(row => row.verification === 'v080_map_marketplace_verified')),
    'Expected verification summary row.',
  );

  stage = 'check PT409 invariant';
  const badConflicts = await db.query(`
    select p.oid::regprocedure::text as signature
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prokind = 'f'
      and p.prosrc ~* '(?:\\merrcode\\s*(?::=|=)\\s*''|\\mraise\\s+(?:exception\\s+)?(?:sqlstate\\s+'')?)(?:40001|40P01|serialization_failure|deadlock_detected)\\M'
  `);
  assert.deepEqual(badConflicts.rows, [], 'Found non-PT409 business conflict raise after Wave E3 migration.');

  console.log('v0.8.0 Wave E3 map template marketplace verified.');
} catch (error) {
  console.error(stage, error.code ?? '', error.message, error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally {
  if (db) await db.close();
}

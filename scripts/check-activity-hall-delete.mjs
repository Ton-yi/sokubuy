import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { loadFieldTestBaseline } from './field-test-database.mjs';

const db = new PGlite({ extensions: { pgcrypto } });
const migrations = new URL('../supabase/migrations/', import.meta.url);
// Optional prices are already in the baseline. The push scheduler needs hosted pg_cron and pg_net.
const skipped = new Set(['20261110133632_optional_purchase_prices.sql', '20261111022807_stallrun_schedule_field_notifications.sql']);
const dailySettlement = '20261111114403_stallrun_formal_daily_settlement.sql';
let stage = 'baseline';
try {
  await loadFieldTestBaseline(db);
  for (const file of (await readdir(migrations)).sort()) {
    if (!file.endsWith('.sql') || skipped.has(file)) continue;
    if (file === dailySettlement) {
      // Seed a genuinely finalized legacy ledger before the migration that stops accepting them.
      stage = 'legacy settlement';
      await db.exec(await readFile(new URL('fixtures/legacy-hall-settlement.sql', import.meta.url), 'utf8'));
    }
    stage = file;
    await db.exec(await readFile(new URL(file, migrations), 'utf8'));
  }
  stage = 'hall removal and background rename';
  const results = await db.exec(await readFile(new URL('../database/verify-activity-hall-delete-and-bg-rename.sql', import.meta.url), 'utf8'));
  assert.ok(results.some(({ rows }) => rows.some(row => row.verification)));
  stage = 'preserve the upgraded legacy settlement';
  await db.exec('select pg_temp.verify_legacy_hall_settlement()');
  console.log('Activity hall removal, frozen ledger protection and background renaming verified.');
} catch (error) {
  console.error(stage, error.code, error.message, error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally {
  await db.close();
}

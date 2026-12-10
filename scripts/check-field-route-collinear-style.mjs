/** Local PGlite verification for collinear route curve style whitelist & sync. */
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { loadFieldTestBaseline } from './field-test-database.mjs';

const db = new PGlite({ extensions: { pgcrypto } });
const migrationsDir = new URL('../supabase/migrations/', import.meta.url);
const optionalPrices = '20261110133632_optional_purchase_prices.sql';
const scheduler = '20261111022807_stallrun_schedule_field_notifications.sql';

let stage = 'baseline';
try {
  await loadFieldTestBaseline(db);
  const files = (await readdir(migrationsDir)).filter(file => file.endsWith('.sql')).sort();
  let checkedCollinearMigration = false;
  for (const file of files) {
    if (file === optionalPrices) continue;
    stage = file;
    const rawBytes = await readFile(new URL(file, migrationsDir));
    if (file.includes('field_route_collinear_style')) {
      assert.ok(!rawBytes.includes(13), `${file} requires LF line endings.`);
      assert.ok(!rawBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), `${file} must omit the UTF-8 BOM.`);
      checkedCollinearMigration = true;
    }
    let sql = new TextDecoder('utf-8', { fatal: true }).decode(rawBytes);
    if (file === scheduler) {
      await db.exec(`create schema net; create table net.http_request_queue(id bigint);
        create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer)
          returns bigint language sql as 'select 1::bigint';
        create schema cron; create table cron.job(jobid bigint, jobname text);
        create function cron.schedule(text,text,text) returns bigint language sql as 'select 1::bigint';`);
      sql = sql.replace(/^create extension if not exists (pg_cron|pg_net);$/gm, '');
    }
    await db.exec(sql);
  }
  assert.ok(checkedCollinearMigration, 'Expected field_route_collinear_style migration file.');

  stage = 'verify-field-route-collinear-style.sql';
  const verifyBytes = await readFile(new URL('../database/verify-field-route-collinear-style.sql', import.meta.url));
  assert.ok(!verifyBytes.includes(13), 'verify-field-route-collinear-style.sql requires LF line endings.');
  assert.ok(!verifyBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'verify-field-route-collinear-style.sql must omit the UTF-8 BOM.');
  const verifyResults = await db.exec(new TextDecoder('utf-8', { fatal: true }).decode(verifyBytes));
  const verification = verifyResults.find(result => result.rows?.[0]?.verification)?.rows[0]?.verification;
  assert.ok(verification && verification.includes('Field route collinear style verification passed'), 'Missing verification output.');

  stage = 'verify-field-shared-routes.sql (regression)';
  const sharedResults = await db.exec(await readFile(new URL('../database/verify-field-shared-routes.sql', import.meta.url), 'utf8'));
  assert.ok(sharedResults.some(result => result.rows?.[0]?.verification), 'Shared route regression verification must pass.');

  stage = 'rollback cleanliness';
  for (const table of [
    'public.field_routes',
    'public.field_route_changes',
    'public.field_route_user_preferences',
    'public.user_field_route_style_defaults',
    'private.field_route_command_receipts',
    'private.field_route_migration_items',
    'auth.users',
  ]) {
    const count = (await db.query(`select count(*)::int as count from ${table}`)).rows[0].count;
    assert.equal(count, 0, `${table} fixtures must all roll back.`);
  }

  console.log(verification);
} catch (error) {
  console.error(stage + ':', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await db.close();
}

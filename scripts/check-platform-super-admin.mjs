/** Local PGlite verification for Item 12: Platform Super Admin Panel & AI Governance. */
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { loadFieldTestBaseline } from './field-test-database.mjs';

const db = new PGlite({ extensions: { pgcrypto } });
const migrationsDir = new URL('../supabase/migrations/', import.meta.url);
const optionalPrices = '20261110133632_optional_purchase_prices.sql';
const scheduler = '20261111022807_stallrun_schedule_field_notifications.sql';

try {
  await loadFieldTestBaseline(db);
  for (const file of (await readdir(migrationsDir)).sort()) {
    if (!file.endsWith('.sql') || file === optionalPrices) continue;
    let sql = await readFile(new URL(file, migrationsDir), 'utf8');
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

  const verifySql = await readFile(new URL('../database/verify-platform-super-admin.sql', import.meta.url), 'utf8');
  const results = await db.exec(verifySql);
  const verification = results.find(result => result.rows?.[0]?.verification)?.rows[0]?.verification;
  assert.equal(verification, 'platform super admin verification passed');
  console.log(verification);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await db.close();
}

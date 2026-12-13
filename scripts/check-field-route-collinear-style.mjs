/** Local PGlite verification for collinear route curve style whitelist & sync. */
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { openFullMigratedDatabase } from './pglite-snapshot.mjs';

const migrationsDir = new URL('../supabase/migrations/', import.meta.url);

let stage = 'migration encoding check';
let db;
try {
  const files = (await readdir(migrationsDir)).filter(file => file.endsWith('.sql')).sort();
  const collinearFiles = files.filter(file => file.includes('field_route_collinear_style'));
  assert.ok(collinearFiles.length > 0, 'Expected field_route_collinear_style migration file.');
  for (const file of collinearFiles) {
    stage = file;
    const rawBytes = await readFile(new URL(file, migrationsDir));
    assert.ok(!rawBytes.includes(13), `${file} requires LF line endings.`);
    assert.ok(!rawBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), `${file} must omit the UTF-8 BOM.`);
    new TextDecoder('utf-8', { fatal: true }).decode(rawBytes);
  }
  stage = 'open migrated database';
  db = await openFullMigratedDatabase();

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
  if (db) await db.close();
}

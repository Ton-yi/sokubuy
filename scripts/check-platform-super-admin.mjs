/** Local PGlite verification for Item 12: Platform Super Admin Panel & AI Governance. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openFullMigratedDatabase } from './pglite-snapshot.mjs';

let db;
try {
  db = await openFullMigratedDatabase();

  const verifySql = await readFile(new URL('../database/verify-platform-super-admin.sql', import.meta.url), 'utf8');
  const results = await db.exec(verifySql);
  const verification = results.find(result => result.rows?.[0]?.verification)?.rows[0]?.verification;
  assert.equal(verification, 'platform super admin verification passed');
  console.log(verification);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  if (db) await db.close();
}

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openFullMigratedDatabase } from './pglite-snapshot.mjs';

const sql = await readFile(new URL('../database/verify-portal-intake-scope.sql', import.meta.url), 'utf8');
const db = await openFullMigratedDatabase();
try {
  const results = await db.exec(sql);
  assert.ok(results.some(({ rows }) => rows.some(row => row.verification === 'wave_k_portal_intake_scope_verified')),
    'Portal intake scope verification did not complete.');
  for (const { rows } of results) {
    for (const row of rows) if (row.metric) console.log(row.metric, row.elapsed_ms, 'ms');
  }
} catch (error) {
  console.error(error.code, error.message, error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally {
  await db.close();
}

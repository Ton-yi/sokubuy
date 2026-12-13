import assert from 'node:assert/strict';
import { parentPort, workerData } from 'node:worker_threads';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const { snapshot, stage, file, sql } = workerData;

const db = new PGlite({
  loadDataDir: new Blob([snapshot]),
  extensions: { pgcrypto },
});

try {
  await db.waitReady;
  const results = await db.exec(sql);
  const verification = results.find(result => result.rows?.[0]?.verification)?.rows[0].verification;
  assert.ok(verification, `${file}: Integration fixture must report success.`);

  // Confirm the rollback-only fixture did not leak rows into its isolated database.
  for (const table of ['auth.users', 'public.teams', 'public.booth_tasks']) {
    const { rows } = await db.query(`select count(*)::int as count from ${table}`);
    assert.equal(rows[0].count, 0, `${file}: ${table} must roll back cleanly.`);
  }

  parentPort.postMessage({ ok: true, stage, file, verification });
} catch (error) {
  const details = [error?.message, error?.detail, error?.where].filter(Boolean).join('\n');
  parentPort.postMessage({ ok: false, stage, file, error: details || String(error) });
  process.exitCode = 1;
} finally {
  await db.close();
}

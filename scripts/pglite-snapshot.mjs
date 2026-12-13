import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { loadFieldTestBaseline } from './field-test-database.mjs';

export const FULL_SNAPSHOT_ENV = 'SOKUBUY_PGLITE_FULL_SNAPSHOT';
const OPTIONAL_PRICES_MIGRATION = '20261110133632_optional_purchase_prices.sql';
const SCHEDULER_MIGRATION = '20261111022807_stallrun_schedule_field_notifications.sql';
const MIGRATIONS_DIR = new URL('../supabase/migrations/', import.meta.url);

/**
 * Boot a fresh PGlite instance with the local service doubles, original baseline SQL,
 * and every timestamped migration applied in sorted order.
 *
 * For the hosted push scheduler migration, only the real `private.kick_field_push()`
 * definition and its ACL revocation are installed (matching `domain-v050-nano-sql-perf-db.test.ts`
 * so `net.http_post` / `pg_cron` are never pre-populated or invoked).
 */
export async function buildFullMigratedDatabase() {
  const db = new PGlite({ extensions: { pgcrypto } });
  try {
    await loadFieldTestBaseline(db);
    const files = (await readdir(MIGRATIONS_DIR)).filter(file => file.endsWith('.sql')).sort();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    for (const file of files) {
      if (file === OPTIONAL_PRICES_MIGRATION) continue;
      const rawBytes = await readFile(new URL(file, MIGRATIONS_DIR));
      const sql = decoder.decode(rawBytes);
      if (file === SCHEDULER_MIGRATION) {
        const definition = sql.match(
          /create or replace function private\.kick_field_push\(\)[\s\S]+?revoke all on function private\.kick_field_push\(\)[^;]+;/i,
        );
        assert.ok(definition, 'Historical scheduler definition missing.');
        await db.exec(definition[0]);
      } else {
        await db.exec(sql);
      }
    }
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}

/**
 * Build a fresh full-migration PGlite database once and dump its immutable
 * uncompressed data directory tarball to `outputPath`.
 */
export async function writeFullMigratedSnapshot(outputPath) {
  const db = await buildFullMigratedDatabase();
  try {
    const tarball = await db.dumpDataDir('none');
    const bytes = new Uint8Array(await tarball.arrayBuffer());
    await writeFile(outputPath, bytes);
    return bytes.byteLength;
  } finally {
    await db.close();
  }
}

/**
 * Open a completely isolated PGlite instance at the latest migrated schema.
 * When `SOKUBUY_PGLITE_FULL_SNAPSHOT` points to a fresh run-scoped tarball
 * produced by `scripts/run-checks.mjs`, loads from that immutable tarball;
 * otherwise replays baseline + all migrations from scratch (standalone mode).
 */
export async function openFullMigratedDatabase() {
  const snapshotPath = process.env[FULL_SNAPSHOT_ENV];
  if (snapshotPath) {
    const bytes = await readFile(snapshotPath);
    const db = new PGlite({
      loadDataDir: new Blob([bytes]),
      extensions: { pgcrypto },
    });
    await db.waitReady;
    return db;
  }
  return buildFullMigratedDatabase();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outputPath = process.argv[2];
  if (!outputPath) {
    console.error('Usage: node scripts/pglite-snapshot.mjs <output-tar-path>');
    process.exit(1);
  }
  const started = performance.now();
  const size = await writeFullMigratedSnapshot(outputPath);
  const seconds = ((performance.now() - started) / 1000).toFixed(2);
  console.log(`Built full-migration PGlite snapshot (${Math.round(size / 1024)} KiB) in ${seconds}s.`);
}

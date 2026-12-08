import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { loadFieldTestBaseline } from './field-test-database.mjs';

const db = new PGlite({ extensions: { pgcrypto } });
const migrations = new URL('../supabase/migrations/', import.meta.url);
const cutover = '20261208160000_replace_conflict_40001_with_pt409.sql';
// The fresh baseline already contains the optional-price upgrade; its legacy path has a separate test.
const optionalPrices = '20261110133632_optional_purchase_prices.sql';
const scheduler = '20261111022807_stallrun_schedule_field_notifications.sql';

async function functions() {
  return (await db.query(`
    select p.oid::regprocedure::text as signature, to_jsonb(p) - 'prosrc' as metadata, p.prosrc as body
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prokind = 'f' order by p.oid
  `)).rows;
}

try {
  await loadFieldTestBaseline(db);
  for (const file of (await readdir(migrations)).sort()) {
    if (!file.endsWith('.sql') || file === optionalPrices) continue;
    let sql = await readFile(new URL(file, migrations), 'utf8');
    if (file === scheduler) {
      // Install the real kick_field_push definition, with local no-op versions of the two hosted extensions.
      await db.exec(`create schema net; create table net.http_request_queue(id bigint);
        create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer)
          returns bigint language sql as 'select 1::bigint';
        create schema cron; create table cron.job(jobid bigint, jobname text);
        create function cron.schedule(text,text,text) returns bigint language sql as 'select 1::bigint';`);
      sql = sql.replace(/^create extension if not exists (pg_cron|pg_net);$/gm, '');
    }
    if (file === cutover) {
      const before = await functions();
      await db.exec(sql);
      const after = await functions();
      assert.deepEqual(after.map(f => f.metadata), before.map(f => f.metadata), 'Only function bodies may change');
      let changed = 0;
      for (const [i, f] of before.entries()) {
        const expected = f.body.replace(/(errcode\s*=\s*)'40001'/gi, "$1'PT409'")
          .replace(/raise serialization_failure;/gi, "raise exception 'serialization_failure' using errcode='PT409';");
        assert.equal(after[i].body, expected, f.signature);
        if (expected !== f.body) changed++;
      }
      assert.equal(changed, 73, '68 explicit codes plus five media functions using the named condition');
      console.log(`Verified definitions, OIDs, owners, ACLs and configuration across ${changed} changed functions.`);
    } else {
      await db.exec(sql);
    }
  }
  for (const fixture of ['verify-conflict-pt409.sql', 'verify-team-product-quick-presets.sql',
    'verify-media-objects-s3-foundation.sql', 'verify-map-library-decouple.sql']) {
    await db.exec(await readFile(new URL('../database/' + fixture, import.meta.url), 'utf8'));
  }
  console.log('Final catalog and authenticated map-draft conflict verified.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await db.close();
}

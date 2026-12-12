import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
// @ts-expect-error -- existing untyped database fixture
import { loadFieldTestBaseline } from '../scripts/field-test-database.mjs';

const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const target = '20261213020000_v050_nano_sql_perf_and_watermarks.sql';
const verify = new URL('../database/verify-v050-nano-sql-perf-and-watermarks.sql', import.meta.url);
const db = new PGlite({ extensions: { pgcrypto } });
const judge = await readFile(verify);
const [setup, ...sections] = judge.toString('utf8').split(/^-- case: /m);

function checkEncoding(bytes: Buffer, file: string) {
  assert.ok(!bytes.includes(13), file + ' contains CR');
  assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), file + ' contains UTF-8 BOM');
  new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

async function execute(sql: string, label: string) {
  try {
    return await db.exec(sql);
  } catch (cause) {
    const e = cause as Error & { code?: string; detail?: string; where?: string };
    throw new Error([label, e.code, e.message, e.detail, e.where].filter(Boolean).join('\n'));
  }
}

test('nano migration exists, uses LF and has no UTF-8 BOM', async () => {
  checkEncoding(judge, verify.pathname);
  checkEncoding(await readFile(new URL(import.meta.url)), 'domain-v050-nano-sql-perf-db.test.ts');
  assert.ok((await readdir(migrationDir)).includes(target), 'Missing required migration ' + target);
  checkEncoding(await readFile(new URL(target, migrationDir)), target);
});

before(async () => {
  await loadFieldTestBaseline(db);
  for (const file of (await readdir(migrationDir)).filter(f => f.endsWith('.sql')).sort()) {
    if (file === '20261110133632_optional_purchase_prices.sql') continue;
    const sql = await readFile(new URL(file, migrationDir), 'utf8');
    if (file === '20261111022807_stallrun_schedule_field_notifications.sql') {
      // Install the real function and ACL only. Never install pg_cron or execute the bootstrap tick.
      const definition = sql.match(/create or replace function private\.kick_field_push\(\)[\s\S]+?revoke all on function private\.kick_field_push\(\)[^;]+;/i);
      assert.ok(definition, 'Historical scheduler definition missing');
      await execute(definition[0], file);
    } else {
      await execute(sql, file);
    }
  }
  assert.match(setup, /^begin;/);
  assert.match(sections.at(-1) ?? '', /\brollback;\s*$/);
  await db.exec("set nano.local_pglite = 'yes'");
  await execute(setup, 'build 7576-booth fixture');
});

after(async () => {
  try {
    await db.exec('rollback');
  } finally {
    await db.close();
  }
});

// Use the hosted judge verbatim, but recover after each failed section so one red
// gate (especially the absent RPC) cannot hide unrelated regressions.
for (const section of sections) {
  const newline = section.indexOf('\n');
  const title = section.slice(0, newline);
  const sql = section.slice(newline + 1).replace(/\brollback;\s*$/, '');
  test(title, async t => {
    await db.exec('savepoint node_case');
    try {
      const results = await execute(sql, title);
      for (const row of results.flatMap(r => r.rows) as { metric?: string, elapsed_ms?: string }[]) {
        if (row.metric) t.diagnostic(row.metric + ' ' + row.elapsed_ms + ' ms');
      }
    } finally {
      await db.exec('rollback to node_case; release node_case');
    }
  });
}

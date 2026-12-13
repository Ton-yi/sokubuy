import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
// @ts-expect-error -- existing untyped database fixture
import { openFullMigratedDatabase } from '../scripts/pglite-snapshot.mjs';

const migrationDir = new URL('../supabase/migrations/', import.meta.url);
const target = '20261213020000_v050_nano_sql_perf_and_watermarks.sql';
const verify = new URL('../database/verify-v050-nano-sql-perf-and-watermarks.sql', import.meta.url);
let db: PGlite;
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
  db = await openFullMigratedDatabase();
  assert.match(setup, /^begin;/);
  assert.match(sections.at(-1) ?? '', /\brollback;\s*$/);
  await db.exec("set nano.local_pglite = 'yes'");
  await execute(setup, 'build 7576-booth fixture');
});

after(async () => {
  if (!db) return;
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

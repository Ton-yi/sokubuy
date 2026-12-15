import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
// @ts-expect-error -- shared JavaScript PGlite fixture
import { openFullMigratedDatabase } from '../scripts/pglite-snapshot.mjs';

const url = new URL('../database/verify-v060-per-day-halls-and-separator.sql', import.meta.url);
const [setup, ...cases] = (await readFile(url, 'utf8')).split(/^-- case: /m);
assert.ok(cases.length > 0);
assert.match(setup, /^begin;/m);
assert.match(cases.at(-1)!, /\brollback;\s*$/i);
let db: PGlite;
before(async () => {
  db = await openFullMigratedDatabase();
  await db.exec(setup);
});
after(async () => {
  if (db) {
    try { await db.exec('rollback'); } finally { await db.close(); }
  }
});
for (const section of cases) {
  const line = section.indexOf('\n');
  test(section.slice(0, line).trim(), async () => {
    await db.exec('savepoint acceptance_case');
    try {
      await db.exec(section.slice(line + 1).replace(/\brollback;\s*$/i, ''));
    } finally {
      await db.exec('rollback to acceptance_case; release savepoint acceptance_case');
    }
  });
}

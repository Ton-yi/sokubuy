import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
// @ts-expect-error -- untyped shared PGlite fixture
import { openFullMigratedDatabase } from '../scripts/pglite-snapshot.mjs';

const judge = new URL('../database/verify-v060-event-preferences-and-dual-deferrals.sql', import.meta.url);
const [setup, ...cases] = (await readFile(judge, 'utf8')).split(/^-- case: /m);
let db: PGlite;

before(async () => {
  db = await openFullMigratedDatabase();
  await db.exec(setup);
});

after(async () => {
  if (db) {
    await db.exec('rollback');
    await db.close();
  }
});

for (const section of cases) {
  const line = section.indexOf('\n');
  test(section.slice(0, line).trim(), async () => {
    await db.exec('savepoint acceptance_case');
    try {
      await db.exec(section.slice(line + 1).replace(/rollback;\s*$/, ''));
    } finally {
      await db.exec('rollback to acceptance_case');
    }
  });
}

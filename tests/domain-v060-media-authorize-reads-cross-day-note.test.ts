import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, test } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
// @ts-expect-error -- shared JavaScript PGlite fixture
import { openFullMigratedDatabase } from '../scripts/pglite-snapshot.mjs';

const verifyUrl = new URL('../database/verify-v060-media-authorize-reads-cross-day-note.sql', import.meta.url);
const [setup, ...cases] = (await readFile(verifyUrl, 'utf8')).split(/^-- case: /m);
assert.ok(cases.length >= 5);
assert.match(setup, /^begin;/m);
assert.match(cases.at(-1)!, /\brollback;\s*$/i);

describe('media_authorize_reads cross-day staged note alignment', () => {
  let db: PGlite;
  before(async () => {
    db = await openFullMigratedDatabase();
    await db.exec(setup);
  });
  after(async () => {
    if (db) {
      try {
        await db.exec('rollback');
      } finally {
        await db.close();
      }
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
});

test('migration is LF UTF-8 with lock_timeout and PostgREST schema reload', async () => {
  const migration = await readFile(
    new URL('../supabase/migrations/20261218040000_v060_media_authorize_reads_cross_day_note.sql', import.meta.url),
    'utf8',
  );
  assert.match(migration, /^begin;\nset local lock_timeout = '5s';/);
  assert.doesNotMatch(migration, /\r|\uFFFD/);
  assert.match(migration, /notify pgrst, 'reload schema';\ncommit;\s*$/);
});


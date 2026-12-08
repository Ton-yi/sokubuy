/** Disposable PostgreSQL checks with local Supabase Auth and Storage metadata doubles. */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { generateBoothUnits, normalizeBoothPrefix } from '../src/domain/booths.ts';
import { checkMapGroupsUpgrade } from './check-map-groups-upgrade.mjs';
import { loadFieldTestBaseline } from './field-test-database.mjs';

async function checkIncrementParity(splits) {
  const upgraded = new PGlite({ extensions: { pgcrypto } });
  try {
    await loadFieldTestBaseline(upgraded);
    const migrations = new URL('../supabase/migrations/', import.meta.url);
    const stageMigration = '20261208060000_optimize_large_event_booth_reads.sql';
    // Optional prices are in the fresh schema. The push scheduler requires hosted pg_cron and pg_net.
    const skip = new Set(['20261110133632_optional_purchase_prices.sql', '20261111022807_stallrun_schedule_field_notifications.sql']);
    for (const name of (await readdir(migrations)).sort()) {
      if (name <= stageMigration && name.endsWith('.sql') && !skip.has(name)) {
        await upgraded.exec(await readFile(new URL(name, migrations), 'utf8'));
      }
    }
    await upgraded.exec(await readFile(new URL('../database/verify-large-map-booth-reads.sql', import.meta.url), 'utf8'));
    const prefixes = ['Ａ', 'か\u3099', 'ｶﾞ', ...'広廣广沢澤泽竜龍龙芸藝艺邨神神々〆ヶ𠀀',
      '가', '나', 'ㄱ', 'ㅏ', '가', '각', 'ﾡ', '神가Ａｶﾞ', '\uFEFF𠀀　가'];
    for (const format of ['compact', 'hyphenated']) {
      const rules = { format, numberWidth: 2, splitNumbering: 'increment' };
      for (const prefix of prefixes) {
        const cells = splits.map((split, i) => ({
          id: 'cell-' + i, prefix, number: i === 7 ? Number.MAX_SAFE_INTEGER - 1 : i * 2,
          split: 'double', ...split,
          geometry: { x: (i % 4) * 0.25, y: Math.floor(i / 4) * 0.5, width: 0.2, height: 0.3 },
        }));
        const { rows } = await upgraded.query('select private.derive_event_map_units($1,$2) as units',
          [JSON.stringify(cells), JSON.stringify(rules)]);
        assert.deepEqual(rows[0].units, generateBoothUnits(cells, rules), format + ' ' + prefix);
      }
    }
    const largeCells = Array.from({ length: 3000 }, (_, i) => {
      const col = i % 60;
      const row = Math.floor(i / 60);
      return {
        id: 'large-' + i,
        prefix: ['A', 'あ', '東', '가'][row % 4],
        number: (Math.floor(row / 4) * 60 + col) * 2 + 1,
        split: 'double',
        splitDirection: row % 2 === 0 ? 'vertical' : 'horizontal',
        splitReversed: col % 2 === 1,
        geometry: {
          x: Number((col * 0.015 + 0.01).toFixed(6)),
          y: Number((row * 0.018 + 0.01).toFixed(6)),
          width: 0.015,
          height: 0.018,
        },
      };
    });
    const largeRules = { format: 'compact', numberWidth: 2, splitNumbering: 'increment' };
    const largeResult = await upgraded.query('select private.derive_event_map_units($1,$2) as units',
      [JSON.stringify(largeCells), JSON.stringify(largeRules)]);
    assert.deepEqual(largeResult.rows[0].units, generateBoothUnits(largeCells, largeRules), '3,000-cell JS/SQL derivation parity');
    // Exercise every mapped halfwidth jamo and both ends of every supplementary block.
    const samples = [];
    for (const [low, high] of [[0xffa1, 0xffbe], [0xffc2, 0xffc7], [0xffca, 0xffcf], [0xffd2, 0xffd7], [0xffda, 0xffdc]]) {
      for (let code = low; code <= high; code++) samples.push(String.fromCodePoint(code));
    }
    for (const code of [0x20000, 0x2a6df, 0x2a700, 0x2b73f, 0x2b740, 0x2b81f, 0x2b820, 0x2ceaf,
      0x2ceb0, 0x2ebef, 0x2ebf0, 0x2ee5f, 0x2f800, 0x2fa1f, 0x30000, 0x3134f, 0x31350, 0x323af]) {
      samples.push(String.fromCodePoint(code));
    }
    const { rows } = await upgraded.query(`select private.event_map_prefix(s) as normalized,
      private.valid_booth_prefix(private.event_map_prefix(s)) as valid
      from jsonb_array_elements_text($1) with ordinality as chars(s,n) order by n`, [JSON.stringify(samples)]);
    assert.deepEqual(rows, samples.map(s => ({ normalized: normalizeBoothPrefix(s), valid: true })));
    console.log('Increment split units, hit areas and Unicode prefixes match PostgreSQL in both map formats.');
  } finally {
    await upgraded.close();
  }
}

const db = new PGlite();
try {
  await db.exec(String.raw`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as
      $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
    grant usage on schema auth to authenticated,service_role;
    grant execute on function auth.uid(),auth.jwt() to authenticated,service_role;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets,
      name text,owner_id text,metadata jsonb,archived_at timestamptz,is_delete_marker boolean,unique(bucket_id,name));
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;
    grant select,insert,update,delete on storage.objects to authenticated;
  `);
  for (const file of ['schema.sql', 'bootstrap.sql', 'workspace.sql', 'members.sql', 'venues.sql', 'event-maps.sql', 'map-drafts.sql']) {
    await db.exec(await readFile(new URL('../database/' + file, import.meta.url), 'utf8'));
  }
  const groupMigrations = (await readdir(new URL('../supabase/migrations/', import.meta.url))).filter(file => file.endsWith('_map_groups.sql'));
  assert.equal(groupMigrations.length, 1);
  const groupMigration = await readFile(new URL('../supabase/migrations/' + groupMigrations[0], import.meta.url), 'utf8');
  await db.exec(groupMigration);
  const result = await db.exec(await readFile(new URL('../database/verify-event-maps.sql', import.meta.url), 'utf8'));
  console.log(result.at(-1).rows[0].verification);
  const drafts = await db.exec(await readFile(new URL('../database/verify-map-drafts.sql', import.meta.url), 'utf8'));
  console.log(drafts.at(-1).rows[0].verification);
  const groups = await db.exec(await readFile(new URL('../database/verify-map-groups.sql', import.meta.url), 'utf8'));
  console.log(groups.at(-1).rows[0].verification);

  const splits = ['vertical', 'horizontal', 'diagonal', 'anti-diagonal']
    .flatMap(splitDirection => [false, true].map(splitReversed => ({ splitDirection, splitReversed })));
  const cells = splits.map((split, index) => ({
    id: 'cell-' + index,
    prefix: ['Ａ', 'ア', 'ｶﾞ', 'ぁ'][index % 4],
    number: index === 7 ? Number.MAX_SAFE_INTEGER : index,
    split: 'double',
    ...split,
    geometry: { x: index % 4 * 0.25 + 0.02, y: Math.floor(index / 4) * 0.5 + 0.03, width: 0.13, height: 0.21 },
  }));
  const numbering = { format: 'hyphenated', numberWidth: 3 };
  const { rows } = await db.query('select private.derive_event_map_units($1::jsonb,$2::jsonb) as units',
    [JSON.stringify(cells), JSON.stringify(numbering)]);
  assert.deepEqual(rows[0].units, generateBoothUnits(cells, numbering));
  console.log('All eight server split permutations match the editor numbering and hit areas exactly.');
  await checkMapGroupsUpgrade(db, groupMigration);
  await checkIncrementParity(splits);
} catch (error) {
  console.error(error.message, error.code ?? '', error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally {
  await db.close();
}

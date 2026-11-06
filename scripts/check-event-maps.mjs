/** Disposable PostgreSQL checks with local Supabase Auth and Storage metadata doubles. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { generateBoothUnits } from '../src/domain/booths.ts';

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
  const result = await db.exec(await readFile(new URL('../database/verify-event-maps.sql', import.meta.url), 'utf8'));
  console.log(result.at(-1).rows[0].verification);
  const drafts = await db.exec(await readFile(new URL('../database/verify-map-drafts.sql', import.meta.url), 'utf8'));
  console.log(drafts.at(-1).rows[0].verification);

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
} finally {
  await db.close();
}

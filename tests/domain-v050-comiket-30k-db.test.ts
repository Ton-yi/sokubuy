import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
// @ts-expect-error -- shared local database fixture
import { openFullMigratedDatabase } from '../scripts/pglite-snapshot.mjs';

const migration = new URL('../supabase/migrations/20261214040000_v050_comiket_30k_sparse_catalog_and_map_replace.sql', import.meta.url);
const judge = new URL('../database/verify-v050-comiket-30k-scale.sql', import.meta.url);
let db: PGlite;

async function readChecked(url: URL) {
  const bytes = await readFile(url);
  assert.ok(!bytes.includes(13), url.pathname + ' contains CR');
  assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), url.pathname + ' contains BOM');
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

const [setup, ...sections] = (await readChecked(judge)).split(/^-- case: /m);

async function execute(sql: string, label: string) {
  try {
    return await db.exec(sql);
  } catch (cause) {
    const e = cause as Error & { code?: string; detail?: string; where?: string };
    throw new Error([label, e.code, e.message, e.detail, e.where].filter(Boolean).join('\n'));
  }
}

before(async () => {
  assert.match(setup, /^begin;/);
  assert.match(sections.at(-1) ?? '', /\brollback;\s*$/);
  db = await openFullMigratedDatabase();
  await db.exec("set comiket.local_pglite = 'yes'");
  await execute(setup, 'publish 3 x 5 x 2000 and seed 300 active booths');
});

after(async () => {
  if (!db) return;
  try {
    await db.exec('rollback');
  } finally {
    await db.close();
  }
});

test('migration, rollback judge and test are UTF-8, LF and BOM-free', async () => {
  await readChecked(new URL(import.meta.url));
  await readChecked(migration);
});

test('upgrade populated maps using the real migration backfill and restore immutability', async () => {
  const migrationSql = await readChecked(migration);
  const ddl = migrationSql.match(/alter table public\.event_maps add column published_booth_count\b[\s\S]*?alter table public\.event_maps enable trigger event_map_immutable;/i);
  assert.ok(ddl, 'missing count migration and immutability restoration');
  await db.exec('savepoint upgrade');
  try {
    // Replay just the upgrade block against populated maps, with no derived column.
    await execute('set constraints all immediate; alter table public.event_maps drop column published_booth_count;\n' + ddl[0], 'backfill');
    const result = await db.query(`
      select count(*)::int as correct from public.event_maps
      where event_id = (select ev from comiket) and published_booth_count = 2000
    `);
    assert.deepEqual(result.rows, [{ correct: 15 }]);
    await assert.rejects(db.exec('update public.event_maps set published_booth_count=0 where event_id=(select ev from comiket)'), { code: '55000' });
  } finally {
    await db.exec('rollback to upgrade; release upgrade');
  }
});

// Freeze the actual historical implementations in pg_temp. A small independent
// publication exercises legacy full parity without expanding 30k units per request.
test('portal JSON matches the pre-migration implementation including hidden prices', async () => {
  const oldCatalog = await readFile(new URL('20261202020000_tweet_ai_autofill.sql', migration), 'utf8');
  const oldSnapshot = await readFile(new URL('20261207050000_portal_presets_expiry_and_markdown_v050.sql', migration), 'utf8');
  const catalog = oldCatalog.match(/create or replace function private\.customer_portal_catalog_with_prices\([\s\S]*?\$\$;/i);
  const snapshot = oldSnapshot.match(/create or replace function public\.customer_portal_snapshot\([\s\S]*?\$\$;/i);
  assert.ok(catalog && snapshot);
  await db.exec('savepoint historical');
  try {
    await execute(catalog[0].replace('private.customer_portal_catalog_with_prices', 'pg_temp.legacy_catalog')
      + '\n' + snapshot[0].replace('public.customer_portal_snapshot', 'pg_temp.legacy_snapshot')
        .replace('private.customer_portal_catalog_with_prices', 'pg_temp.legacy_catalog'), 'load prior portal');
    await execute(`
      do $$
      declare s comiket; a uuid; b uuid; j uuid:=gen_random_uuid(); req uuid; r jsonb;
        token2 text:=encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'hex');
      begin
        select * into strict s from comiket;
        select id into strict a from public.event_booths where event_map_id=s.sibling_map and normalized_booth_code='AA-01a';
        select id into strict b from public.event_booths where event_map_id=s.sibling_map and normalized_booth_code='AA-01b';
        insert into private.task_joined_booths(team_id,event_id,id,event_map_id,booth_a_id,booth_b_id,note,image_paths,version)
          values(s.team,s.sibling,j,s.sibling_map,a,b,'private','["joined"]',1);
        insert into private.demand_joined_booth_details(team_id,event_id,joined_booth_id,event_booth_id,images,booth_url)
          values(s.team,s.sibling,j,a,'[]','https://example.test/fallback');
        insert into private.booth_task_notes(team_id,event_id,event_booth_id,note,image_paths,version)
          values(s.team,s.sibling,b,'private','["single"]',1);
        insert into private.activity_booth_circles(team_id,event_id,event_booth_id,joined_booth_id,booth_name)
          values(s.team,s.sibling,a,j,'Pair'),(s.team,s.sibling,b,null,'Single');
        insert into public.source_requests(team_id,event_id,event_booth_id,joined_booth_id,requested_booth_code,
          payload_hash,item_name,quantity_requested,unit_label,customer_id,reference_unit_price_minor,source_system,external_request_id)
          values(s.team,s.sibling,a,j,'AA-01ab',repeat('a',64),'Preset',1,'pcs',s.buyer,800,
            'stallrun.field.temporary',gen_random_uuid()::text) returning id into req;
        insert into public.booth_tasks(team_id,event_id,event_booth_id,source_request_id) values(s.team,s.sibling,a,req);
        insert into private.customer_portal_links(team_id,event_id,customer_id,created_by,updated_by,access_mode,token_hash,token_hint)
          values(s.team,s.sibling,s.buyer,s.manager,s.manager,'editable',private.customer_portal_digest(token2),right(token2,4));
        r:=public.customer_portal_snapshot(token2);
        assert (r#>>'{portal,mapBoothHyphenated}')::boolean = false;
        assert jsonb_set(r,'{portal}',(r->'portal')-'mapBoothHyphenated')=pg_temp.legacy_snapshot(token2);
        assert r#>>'{catalog,halls,0,booths,0,joinedBooth,existingProducts,0,referenceUnitPriceMinor}'='800';
        update private.customer_portal_links set field_policy_override=private.customer_portal_default_field_policy()
          ||'{"referenceUnitPriceMinor":"hidden"}' where event_id=s.sibling;
        r:=public.customer_portal_snapshot(token2,'full');
        assert (r#>>'{portal,mapBoothHyphenated}')::boolean = false;
        assert jsonb_set(r,'{portal}',(r->'portal')-'mapBoothHyphenated')=pg_temp.legacy_snapshot(token2);
        assert r#>'{catalog,halls,0,booths,0,joinedBooth,existingProducts,0,referenceUnitPriceMinor}'='null';
        assert public.customer_portal_snapshot(token2,'sparse')#>'{catalog,halls,0,activeBooths,0,joinedBooth,existingProducts,0,referenceUnitPriceMinor}'='null';
      end $$;
    `, 'compare historical JSON');
  } finally {
    await db.exec('rollback to historical; release historical');
  }
});

for (const section of sections) {
  const newline = section.indexOf('\n');
  const label = section.slice(0, newline);
  const sql = section.slice(newline + 1).replace(/\brollback;\s*$/, '');
  test(label, async t => {
    await db.exec('savepoint node_case');
    try {
      const results = await execute(sql, label);
      for (const row of results.flatMap(r => r.rows) as { metric?: string; value?: string }[]) {
        if (row.metric) t.diagnostic(row.metric + ' ' + row.value);
      }
    } finally {
      await db.exec('rollback to node_case; release node_case');
    }
  });
}

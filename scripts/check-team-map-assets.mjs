import { beforeConflictMigration } from './historical-conflict-fixture.mjs';
/** Upgrade old personal drafts in a disposable database, then verify shared team assets. */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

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
  const names = await readdir(new URL('../supabase/migrations/', import.meta.url));
  for (const suffix of ['_map_groups.sql', '_map_draw_presets.sql']) {
    const matches = names.filter(name => name.endsWith(suffix));
    assert.equal(matches.length, 1);
    await db.exec(await readFile(new URL('../supabase/migrations/' + matches[0], import.meta.url), 'utf8'));
  }

  // These are real v0.1.25 saves and a real publication, not inserted replacements
  // for the contracts that the migration is expected to preserve.
  await db.exec(String.raw`
    create temporary table team_map_upgrade_fixture (
      owner_user uuid,admin_user uuid,member_user uuid,viewer_user uuid,outsider_user uuid,
      team_id uuid,other_team_id uuid,event_id uuid,other_event_id uuid,venue_id uuid,hall_id uuid,published_hall_id uuid,
      template_id uuid,activity_id uuid,save_operation uuid,publication_operation uuid,
      image_hash text,template_image_path text,activity_image_path text,
      file_one jsonb,file_two jsonb,location jsonb,first_save jsonb,published jsonb,
      published_snapshot jsonb,published_content_hash text,publication_receipt jsonb
    );
    do $$
    declare
      actor uuid := gen_random_uuid(); admin_actor uuid := gen_random_uuid(); member_actor uuid := gen_random_uuid();
      viewer_actor uuid := gen_random_uuid(); outside_actor uuid := gen_random_uuid();
      team_key uuid := gen_random_uuid(); outside_team uuid := gen_random_uuid();
      event_key uuid := gen_random_uuid(); outside_event uuid := gen_random_uuid();
      venue_key uuid := gen_random_uuid(); hall_key uuid := gen_random_uuid(); published_hall uuid := gen_random_uuid();
      template_key uuid := gen_random_uuid(); activity_key uuid := gen_random_uuid();
      save_key uuid := gen_random_uuid(); publication_key uuid := gen_random_uuid();
      hash text := repeat('a',64); template_path text; activity_path text;
      cells jsonb := '[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
        {"id":"two","prefix":"A","number":2,"split":"single","geometry":{"x":0.3,"y":0.1,"width":0.1,"height":0.1}}]';
      rules jsonb := '{"format":"hyphenated","numberWidth":2}';
      original_file jsonb; changed_file jsonb; draft_location jsonb; saved jsonb; published_map jsonb;
    begin
      insert into auth.users(id) values(actor),(admin_actor),(member_actor),(viewer_actor),(outside_actor);
      insert into public.teams(id,name,created_by) values(team_key,'Team asset migration fixture',actor),(outside_team,'Outside fixture',outside_actor);
      insert into public.team_members(team_id,user_id,role,display_name) values
        (team_key,actor,'owner','Owner'),(team_key,admin_actor,'admin','Admin'),(team_key,member_actor,'member','Member'),
        (team_key,viewer_actor,'member','Viewer'),(outside_team,outside_actor,'owner','Outside');
      insert into public.events(id,team_id,name) values(event_key,team_key,'Asset event'),(outside_event,team_key,'Other event');
      insert into public.event_members(team_id,event_id,user_id,role) values
        (team_key,event_key,member_actor,'lead'),(team_key,event_key,viewer_actor,'viewer');
      insert into public.venues(id,team_id,name) values(venue_key,team_key,'東京ビッグサイト');
      insert into public.halls(id,team_id,venue_id,name) values
        (hall_key,team_key,venue_key,'東１２３'),(published_hall,team_key,venue_key,'東４５６');
      original_file := jsonb_build_object('format','stallrun.map-template.v1','name','Legacy template one','cells',cells,'numbering',rules,
        'background',jsonb_build_object('name','map.png','width',1000,'height',500,'opacity',0.7),
        'groups',jsonb_build_array(jsonb_build_object('id','row','name','旧分组','cellIds',jsonb_build_array('one','two'))));
      changed_file := jsonb_set(original_file,'{name}','"Legacy template two"');
      draft_location := jsonb_build_object('venueId',venue_key,'venueName','東京ビッグサイト','hallId',hall_key,'hallName','東１２３');
      template_path := actor::text||'/'||team_key::text||'/template/'||hash;
      activity_path := actor::text||'/'||team_key::text||'/'||event_key::text||'/'||hash;
      perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
      perform set_config('request.jwt.claim.sub',actor::text,true);
      set local role authenticated;
      insert into storage.objects(bucket_id,name,owner_id,metadata) values
        ('stallrun-map-drafts',template_path,actor::text,'{"size":1234,"mimetype":"image/png"}'),
        ('stallrun-map-drafts',activity_path,actor::text,'{"size":1234,"mimetype":"image/png"}');
      saved := public.save_map_draft(team_key,null,template_key,0,original_file,draft_location,hash,save_key);
      perform public.save_map_draft(team_key,null,template_key,1,changed_file,draft_location,hash,gen_random_uuid());
      perform public.save_map_draft(team_key,event_key,activity_key,0,original_file,draft_location,hash,gen_random_uuid());
      published_map := public.publish_event_map(team_key,event_key,publication_key,venue_key,published_hall,'東４５６',
        'Frozen old publication',cells,rules,'{}',original_file->'groups');
      reset role;
      insert into team_map_upgrade_fixture select actor,admin_actor,member_actor,viewer_actor,outside_actor,
        team_key,outside_team,event_key,outside_event,venue_key,hall_key,published_hall,template_key,activity_key,save_key,publication_key,
        hash,template_path,activity_path,original_file,changed_file,draft_location,saved,published_map,
        m.template_snapshot,m.template_content_hash,to_jsonb(r)
      from public.event_maps m join public.operation_receipts r on r.team_id=m.team_id and r.event_id=m.event_id and r.op_id=publication_key
      where m.id=(published_map->>'id')::uuid;
    end;
    $$;
    alter table team_map_upgrade_fixture add column local_hall_id uuid;
    alter table team_map_upgrade_fixture add column local_template_id uuid;
    alter table team_map_upgrade_fixture add column local_location jsonb;
    alter table team_map_upgrade_fixture add column name_collision_hall_id uuid;
    alter table team_map_upgrade_fixture add column name_collision_template_id uuid;
    alter table team_map_upgrade_fixture add column name_collision_location jsonb;
    alter table team_map_upgrade_fixture add column id_collision_template_id uuid;
    alter table team_map_upgrade_fixture add column id_collision_location jsonb;
    alter table team_map_upgrade_fixture add column legacy_publication_reservation uuid;
    do $$
    declare f team_map_upgrade_fixture%rowtype; local_hall uuid := gen_random_uuid(); local_draft uuid := gen_random_uuid();
      collision_hall uuid := gen_random_uuid(); collision_draft uuid := gen_random_uuid(); id_collision_draft uuid := gen_random_uuid();
      v_local_location jsonb; v_collision_location jsonb; v_id_collision_location jsonb; v_legacy_reservation uuid;
    begin
      select * into strict f from team_map_upgrade_fixture;
      v_local_location := jsonb_set(jsonb_set(f.location,'{hallId}',to_jsonb(local_hall::text)),'{hallName}','"旧本地展厅"');
      v_collision_location := jsonb_set(f.location,'{hallId}',to_jsonb(collision_hall::text));
      v_id_collision_location := jsonb_set(jsonb_set(f.location,'{hallId}',to_jsonb(f.published_hall_id::text)),'{hallName}','"Conflicting local name"');
      perform set_config('request.jwt.claims',jsonb_build_object('sub',f.owner_user,'role','authenticated','is_anonymous',false)::text,true);
      perform set_config('request.jwt.claim.sub',f.owner_user::text,true);
      set local role authenticated;
      perform public.save_map_draft(f.team_id,null,local_draft,0,f.file_one,v_local_location,null,gen_random_uuid());
      perform public.save_map_draft(f.team_id,null,collision_draft,0,f.file_one,v_collision_location,null,gen_random_uuid());
      perform public.save_map_draft(f.team_id,null,id_collision_draft,0,f.file_one,v_id_collision_location,null,gen_random_uuid());
      v_legacy_reservation := public.reserve_map_draft_publication(f.team_id,f.event_id,f.activity_id,1);
      reset role;
      update team_map_upgrade_fixture set local_hall_id=local_hall,local_template_id=local_draft,local_location=v_local_location,
        name_collision_hall_id=collision_hall,name_collision_template_id=collision_draft,name_collision_location=v_collision_location;
      update team_map_upgrade_fixture set id_collision_template_id=id_collision_draft,id_collision_location=v_id_collision_location;
      update team_map_upgrade_fixture set legacy_publication_reservation=v_legacy_reservation;
    end;
    $$;
  `);

  const candidates = names.filter(name => name.endsWith('_team_map_assets.sql'));
  assert.equal(candidates.length, 1, 'Expected exactly one team map asset migration.');
  const migration = await readFile(new URL('../supabase/migrations/' + candidates[0], import.meta.url), 'utf8');
  const indexCandidates = names.filter(name => name.endsWith('_team_map_asset_indexes.sql'));
  assert.equal(indexCandidates.length, 1, 'Expected exactly one team map asset index migration.');
  const indexMigration = await readFile(new URL('../supabase/migrations/' + indexCandidates[0], import.meta.url), 'utf8');
  const indexSource = await readFile(new URL('../database/team-map-assets-indexes.sql', import.meta.url), 'utf8');
  assert.equal(indexMigration, indexSource, 'Reviewed additive indexes and deployable migration differ.');
  const source = await readFile(new URL('../database/team-map-assets.sql', import.meta.url), 'utf8');
  assert.equal(migration + '\n' + indexMigration, source, 'Canonical team asset SQL differs from the two deployable increments.');

  // Personal scopes allowed the same UUID for two creators. Refuse an ambiguous
  // upgrade rather than silently choosing one owner's draft or losing history.
  await db.exec(String.raw`
    begin;
    do $$
    declare f team_map_upgrade_fixture%rowtype;
    begin
      select * into strict f from team_map_upgrade_fixture;
      perform set_config('request.jwt.claims',jsonb_build_object('sub',f.admin_user,'role','authenticated','is_anonymous',false)::text,true);
      perform set_config('request.jwt.claim.sub',f.admin_user::text,true);
      set local role authenticated;
      perform public.save_map_draft(f.team_id,null,f.template_id,0,f.file_one,f.location,null,gen_random_uuid());
      reset role;
    end;
    $$;
  `);
  await assert.rejects(db.exec(migration), 'Ambiguous same-team draft UUIDs must block the migration.');
  await db.exec('rollback;');
  assert.equal((await db.query('select count(*)::int as total from private.map_drafts d join team_map_upgrade_fixture f on d.team_id=f.team_id and d.id=f.template_id')).rows[0].total, 1);
  assert.equal((await db.query("select count(*)::int as total from information_schema.columns where table_schema='private' and table_name='map_draft_versions' and column_name='image_path'")).rows[0].total, 0);

  await db.exec(migration);
  await db.exec(indexMigration);
  const covering = await db.query(`
    select field.attname,exists(select 1 from pg_index i where i.indrelid=field.attrelid and i.indisvalid
      and i.indpred is null and i.indnkeyatts>=2
      and i.indkey[0]=(select attnum from pg_attribute where attrelid=field.attrelid and attname='team_id')
      and i.indkey[1]=field.attnum) as covered
    from pg_attribute field where field.attrelid='private.event_map_halls'::regclass
      and field.attname in ('hall_id','updated_by')`);
  assert.equal(covering.rows.length, 2);
  assert.ok(covering.rows.every(row => row.covered), 'Activity configuration foreign keys need valid covering indexes.');
  const result = await db.exec(beforeConflictMigration(await readFile(new URL('../database/verify-team-map-assets.sql', import.meta.url), 'utf8')));
  console.log(result.at(-1).rows[0].verification);
  assert.equal((await db.query('select count(*)::int as total from team_map_upgrade_fixture')).rows[0].total, 1);
  await db.exec(await readFile(new URL('../database/event-days.sql', import.meta.url), 'utf8'));
  const calendar = await db.exec(beforeConflictMigration(await readFile(new URL('../database/verify-event-days.sql', import.meta.url), 'utf8')));
  console.log(calendar.at(-1).rows[0].verification);
} catch (error) {
  console.error(error.message, error.code ?? '', error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally {
  await db.close();
}

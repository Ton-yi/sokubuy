import { beforeConflictMigration } from './historical-conflict-fixture.mjs';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const db = new PGlite({ extensions: { pgcrypto } });
try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
    grant usage on schema auth to authenticated,service_role;
    grant execute on function auth.uid(),auth.jwt() to authenticated,service_role;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets,
      name text,owner_id text,metadata jsonb,archived_at timestamptz,is_delete_marker boolean,unique(bucket_id,name));
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;
    grant select,insert,update,delete on storage.objects to authenticated;`);
  for (const file of ['schema.sql','bootstrap.sql','workspace.sql','members.sql','venues.sql','event-maps.sql','map-drafts.sql']) {
    await db.exec(await readFile(new URL('../database/'+file,import.meta.url),'utf8'));
  }
  const names = await readdir(new URL('../supabase/migrations/',import.meta.url));
  for (const suffix of ['_map_groups.sql','_map_draw_presets.sql','_team_map_assets.sql','_team_map_asset_indexes.sql']) {
    const matches=names.filter(name=>name.endsWith(suffix)); assert.equal(matches.length,1);
    await db.exec(await readFile(new URL('../supabase/migrations/'+matches[0],import.meta.url),'utf8'));
  }
  const source=await readFile(new URL('../database/access-passphrases.sql',import.meta.url),'utf8');
  const matches=names.filter(name=>name.endsWith('_access_passphrases.sql')); assert.equal(matches.length,1);
  assert.equal(await readFile(new URL('../supabase/migrations/'+matches[0],import.meta.url),'utf8'),source);
  await db.exec(source);
  const result=await db.exec(beforeConflictMigration(await readFile(new URL('../database/verify-access-passphrases.sql',import.meta.url),'utf8')));
  console.log(result.find(row=>row.rows?.[0]?.verification)?.rows[0].verification);
  assert.equal((await db.query('select count(*)::int as count from auth.users')).rows[0].count,0,'Fixtures must all roll back.');
  const byteSource=await readFile(new URL('../database/access-passphrase-six-bytes.sql',import.meta.url),'utf8');
  const byteMatches=names.filter(name=>name.endsWith('_access_passphrase_six_bytes.sql')); assert.equal(byteMatches.length,1);
  assert.equal(await readFile(new URL('../supabase/migrations/'+byteMatches[0],import.meta.url),'utf8'),byteSource);
  // Exercise the exact increment over a pre-existing 12+ character verifier and receipt.
  // The increment contains no transaction terminators, so all upgrade fixtures roll back.
  await db.exec(`begin;
    do $$ declare actor uuid:=gen_random_uuid(); team_key uuid:=gen_random_uuid(); begin
      insert into auth.users(id) values(actor);
      insert into public.teams(id,name,created_by) values(team_key,'Legacy minimum upgrade fixture',actor);
      insert into public.team_members(team_id,user_id,role,display_name) values(team_key,actor,'owner','Owner');
      perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'is_anonymous',false)::text,true);
      perform set_config('request.jwt.claim.sub',actor::text,true);
      set local role authenticated;
      perform public.save_access_settings(team_key,null,0,true,'Legacy-minimum-2026',null,gen_random_uuid());
      reset role;
    end $$;`);
  const before = (await db.query(`select
    (select jsonb_agg(to_jsonb(p) order by scope_kind,scope_id) from private.access_passphrases p) as phrases,
    (select jsonb_agg(to_jsonb(r) order by user_id,operation_id) from private.access_command_receipts r) as receipts`)).rows;
  assert.equal((await db.query("select private.access_phrase_valid('abc123') as valid")).rows[0].valid,false);
  await db.exec(byteSource);
  const after = (await db.query(`select
    (select jsonb_agg(to_jsonb(p) order by scope_kind,scope_id) from private.access_passphrases p) as phrases,
    (select jsonb_agg(to_jsonb(r) order by user_id,operation_id) from private.access_command_receipts r) as receipts`)).rows;
  assert.ok(JSON.stringify(before)===JSON.stringify(after),'Six-byte upgrade must preserve verifier and receipt rows exactly.');
  assert.equal((await db.query("select private.access_phrase_valid('abc123') as valid")).rows[0].valid,true);
  await db.exec('rollback;');
  await db.exec(byteSource);
  const bytesResult=await db.exec(beforeConflictMigration(await readFile(new URL('../database/verify-access-passphrase-six-bytes.sql',import.meta.url),'utf8')));
  console.log(bytesResult.find(row=>row.rows?.[0]?.verification)?.rows[0].verification);
  assert.equal((await db.query('select count(*)::int as count from auth.users')).rows[0].count,0,'Six-byte fixtures must all roll back.');
  for (const file of ['demand-import.sql','field-operations.sql','field-presence.sql','field-deferrals.sql','field-chat.sql','field-notifications.sql','field-deferral-outcomes.sql']) {
    await db.exec(await readFile(new URL('../database/'+file,import.meta.url),'utf8'));
  }
  await db.exec(await readFile(new URL('../database/membership-roles.sql',import.meta.url),'utf8'));
  const roleResult=await db.exec(await readFile(new URL('../database/verify-membership-roles.sql',import.meta.url),'utf8'));
  console.log(roleResult.find(row=>row.rows?.[0]?.verification)?.rows[0].verification);
  assert.equal((await db.query('select count(*)::int as count from auth.users')).rows[0].count,0,'Membership fixtures must all roll back.');
} catch(error) { console.error(error.message,error.code??'',error.detail??'',error.where??''); process.exitCode=1; }
finally { await db.close(); }

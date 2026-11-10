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
  const result=await db.exec(await readFile(new URL('../database/verify-access-passphrases.sql',import.meta.url),'utf8'));
  console.log(result.find(row=>row.rows?.[0]?.verification)?.rows[0].verification);
  assert.equal((await db.query('select count(*)::int as count from auth.users')).rows[0].count,0,'Fixtures must all roll back.');
} catch(error) { console.error(error.message,error.code??'',error.detail??'',error.where??''); process.exitCode=1; }
finally { await db.close(); }

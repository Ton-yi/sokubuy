import { beforeConflictMigration } from './historical-conflict-fixture.mjs';
/** Run the hosted rollback checks against an isolated local PostgreSQL runtime. */
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
try {
  await db.exec(`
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
    create publication supabase_realtime;
  `);
  for (const file of ['schema.sql', 'bootstrap.sql', 'workspace.sql', 'members.sql', 'venues.sql',
    'event-maps.sql', 'demand-import.sql', 'field-operations.sql', 'verify-field-operations.sql',
    'field-handoff-settlement.sql', 'verify-field-handoff-settlement.sql']) {
    const sql = await readFile(new URL('../database/' + file, import.meta.url), 'utf8');
    const results = await db.exec(file.startsWith('verify-') ? beforeConflictMigration(sql) : sql);
    const verification = results.at(-1)?.rows[0]?.verification;
    if (verification) console.log(verification);
  }
} catch (error) {
  console.error([error.message, error.detail, error.where].filter(Boolean).join('\n'));
  process.exitCode = 1;
} finally {
  await db.close();
}

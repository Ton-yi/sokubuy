import { beforeConflictMigration } from './historical-conflict-fixture.mjs';
/** PostgreSQL checks against disposable Supabase Auth and Storage metadata doubles. */
import { readFile } from 'node:fs/promises';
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
  for (const file of ['schema.sql', 'bootstrap.sql', 'workspace.sql', 'members.sql', 'venues.sql', 'event-maps.sql', 'demand-import.sql']) {
    await db.exec(await readFile(new URL('../database/' + file, import.meta.url), 'utf8'));
  }
  const verification = beforeConflictMigration(await readFile(new URL('../database/verify-demand-import.sql', import.meta.url), 'utf8'));
  const result = await db.exec(verification);
  console.log(result.at(-1).rows[0].verification);
  // Inject a failure after request insertion only in the disposable database.
  await db.exec(`
    set stallrun.verify_inject_task_failure='on';
    alter table public.booth_tasks add constraint verify_demand_task_insert_failure
      check (event_id is distinct from nullif(current_setting('stallrun.verify_failed_demand_event',true),'')::uuid);
  `);
  await db.exec(verification);
  console.log('The injected task write failure rolled back the entire import.');
} catch (error) {
  console.error([error.message, error.detail, error.where].filter(Boolean).join('\n'));
  process.exitCode = 1;
} finally {
  await db.close();
}

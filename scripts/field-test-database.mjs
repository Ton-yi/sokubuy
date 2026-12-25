import { readFile } from 'node:fs/promises';

// Local service doubles and the original application schema, before timestamped migrations.
export async function loadFieldTestBaseline(db) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users(
      id uuid primary key,
      is_anonymous boolean not null default false,
      email text,
      raw_user_meta_data jsonb,
      raw_app_meta_data jsonb,
      created_at timestamptz not null default now(),
      last_sign_in_at timestamptz,
      banned_until timestamptz
    );
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as
      $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
    grant usage on schema auth to anon,authenticated,service_role;
    grant execute on function auth.uid(),auth.jwt() to anon,authenticated,service_role;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets(id),
      name text not null,owner_id text,metadata jsonb,archived_at timestamptz,is_delete_marker boolean,unique(bucket_id,name));
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;
    grant select,insert,update,delete on storage.objects to authenticated;
    create publication supabase_realtime;
    create schema vault;
    create table vault.secrets(id uuid default gen_random_uuid(),name text primary key,secret text);
    create view vault.decrypted_secrets as select id,name,secret as decrypted_secret from vault.secrets;
    create function vault.create_secret(p_secret text,p_name text) returns uuid language sql as
      $$insert into vault.secrets(name,secret) values(p_name,p_secret) returning id$$;
  `);
  // The fresh baseline already includes the optional-price schema. The separate
  // upgrade fixture exercises that historical migration against old rows.
  for (const file of ['schema.sql', 'bootstrap.sql', 'workspace.sql', 'members.sql', 'venues.sql',
    'event-maps.sql', 'map-drafts.sql', 'demand-import.sql']) {
    await db.exec(await readFile(new URL('../database/' + file, import.meta.url), 'utf8'));
  }
}

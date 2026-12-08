import { beforeConflictMigration } from './historical-conflict-fixture.mjs';
/** Run the rollback checks against a local PostgreSQL runtime and Auth doubles. */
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
    create publication supabase_realtime;
  `);
  for (const file of ['schema.sql', 'members.sql', 'field-presence.sql', 'field-deferrals.sql', 'field-deferral-outcomes.sql', 'verify-field-deferrals.sql']) {
    const sql = await readFile(new URL('../database/' + file, import.meta.url), 'utf8');
    const result = await db.exec(file.startsWith('verify-') ? beforeConflictMigration(sql) : sql);
    const verification = result.at(-1)?.rows[0]?.verification;
    if (verification) console.log(verification);
  }
} catch (error) {
  console.error([error.message, error.detail, error.where].filter(Boolean).join('\n'));
  process.exitCode = 1;
} finally {
  await db.close();
}

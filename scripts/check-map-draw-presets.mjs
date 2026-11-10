/** Disposable PostgreSQL coverage for personal, cloud-backed drawing presets. */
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
    create schema private;
    grant usage on schema private to authenticated,service_role;
  `);
  const migrations = (await readdir(new URL('../supabase/migrations/', import.meta.url))).filter(file => file.endsWith('_map_draw_presets.sql'));
  assert.equal(migrations.length, 1);
  await db.exec(await readFile(new URL('../supabase/migrations/' + migrations[0], import.meta.url), 'utf8'));
  const result = await db.exec(await readFile(new URL('../database/verify-map-draw-presets.sql', import.meta.url), 'utf8'));
  console.log(result.at(-1).rows[0].verification);
  const rows = await db.query('select count(*)::int as total from public.map_draw_presets');
  assert.equal(rows.rows[0].total, 0);
} catch (error) {
  console.error(error.message, error.code ?? '', error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally {
  await db.close();
}

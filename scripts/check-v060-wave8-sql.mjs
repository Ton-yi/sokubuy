import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openFullMigratedDatabase } from './pglite-snapshot.mjs';

const migrationsDir = new URL('../supabase/migrations/', import.meta.url);
const databaseDir = new URL('../database/', import.meta.url);

const sqlFilesToCheck = [
  {
    label: '20261222010000_v060_d3_day_role_passphrases_and_slugs.sql',
    url: new URL('20261222010000_v060_d3_day_role_passphrases_and_slugs.sql', migrationsDir),
  },
  {
    label: '20261222011000_v060_priority_display_styles.sql',
    url: new URL('20261222011000_v060_priority_display_styles.sql', migrationsDir),
  },
  {
    label: 'verify-d3-passphrases-and-slugs.sql',
    url: new URL('verify-d3-passphrases-and-slugs.sql', databaseDir),
  },
  {
    label: 'verify-priority-display-styles.sql',
    url: new URL('verify-priority-display-styles.sql', databaseDir),
  },
];

let stage = 'encoding check';
let db;

try {
  for (const item of sqlFilesToCheck) {
    stage = `encoding check: ${item.label}`;
    const bytes = await readFile(item.url);
    assert.ok(!bytes.includes(13), `${item.label} requires LF line endings (no CR).`);
    assert.ok(
      !bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])),
      `${item.label} must omit the UTF-8 BOM.`,
    );
  }

  stage = 'open full migrated database';
  db = await openFullMigratedDatabase();

  stage = 'verify-d3-passphrases-and-slugs.sql';
  const d3Sql = await readFile(new URL('verify-d3-passphrases-and-slugs.sql', databaseDir), 'utf8');
  const d3Results = await db.exec(d3Sql);
  assert.ok(
    d3Results.some(({ rows }) => rows.some(row => row.verification === 'v060_d3_passphrases_and_slugs_verified')),
    'Expected v060_d3_passphrases_and_slugs_verified summary row.',
  );

  stage = 'verify-priority-display-styles.sql';
  const styleSql = await readFile(new URL('verify-priority-display-styles.sql', databaseDir), 'utf8');
  const styleResults = await db.exec(styleSql);
  assert.ok(
    styleResults.some(({ rows }) => rows.some(row => row.verification === 'v060_priority_display_styles_verified')),
    'Expected v060_priority_display_styles_verified summary row.',
  );

  // Backward-compatibility regression checks on the full migrated schema
  for (const compatFile of [
    'verify-team-admin-activity-role-sync.sql',
    'verify-v060-team-profiles-and-assets.sql',
    'verify-v060-event-url-and-dual-banner.sql',
    'verify-five-tier-priority-and-portal-controls.sql',
    'verify-portal-presets-expiry-and-markdown-v050.sql',
    'verify-d4-hall-chat-rooms.sql',
  ]) {
    stage = `backward-compat: ${compatFile}`;
    const sql = await readFile(new URL(compatFile, databaseDir), 'utf8');
    await db.exec(sql);
  }

  stage = 'check PT409 conflict invariant';
  const badConflicts = await db.query(`
    select p.oid::regprocedure::text as signature
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prokind = 'f'
      and p.prosrc ~* '(?:\\merrcode\\s*(?::=|=)\\s*''|\\mraise\\s+(?:exception\\s+)?(?:sqlstate\\s+'')?)(?:40001|40P01|serialization_failure|deadlock_detected)\\M'
  `);
  assert.deepEqual(badConflicts.rows, [], 'Found non-PT409 business conflict raise after Wave 8 migrations.');

  stage = 'check Wave 8 RPC execute privilege hygiene';
  const newPublicRpcs = [
    'public.update_team_slug(uuid,text)',
    'public.update_event_slug(uuid,uuid,text)',
    'public.resolve_clean_route_target(text,text,text)',
    'public.list_access_passphrase_slots(uuid,uuid,date)',
    'public.set_access_passphrase_slot(uuid,uuid,date,text,integer,boolean,text,uuid)',
    'public.join_by_scoped_passphrase(text,text,text,uuid,text,text,text)',
    'public.list_team_priority_display_styles(uuid)',
    'public.upsert_team_priority_display_style(uuid,uuid,text,jsonb,integer)',
    'public.delete_team_priority_display_style(uuid,uuid)',
    'public.update_event_priority_display_style(uuid,uuid,text,uuid)',
  ];
  for (const sig of newPublicRpcs) {
    const privs = (await db.query(
      `select
        has_function_privilege('anon', $1, 'execute') as anon_exec,
        has_function_privilege('authenticated', $1, 'execute') as auth_exec,
        has_function_privilege('service_role', $1, 'execute') as service_exec,
        exists (
          select 1 from pg_proc p
          cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          where p.oid = $1::regprocedure and a.grantee = 0 and a.privilege_type = 'EXECUTE'
        ) as public_exec`,
      [sig],
    )).rows[0];
    assert.equal(privs.anon_exec, false, `anon must not execute ${sig}`);
    assert.equal(privs.auth_exec, true, `authenticated must execute ${sig}`);
    assert.equal(privs.service_exec, false, `service_role must not execute ${sig}`);
    assert.equal(privs.public_exec, false, `PUBLIC must not execute ${sig}`);
  }

  stage = 'check join_by_scoped_passphrase has no p_role parameter';
  const joinArgs = (await db.query(
    `select coalesce(p.proargnames, array[]::text[]) as argnames
     from pg_proc p where p.oid = 'public.join_by_scoped_passphrase(text,text,text,uuid,text,text,text)'::regprocedure`,
  )).rows[0];
  assert.ok(!joinArgs.argnames.includes('p_role'), 'join_by_scoped_passphrase must never accept p_role.');

  console.log('v0.6.0 Wave 8 D3 day/role passphrases, clean route slugs & priority display styles SQL migrations, backward compatibility, and security invariants verified.');
} catch (error) {
  console.error(stage, error.code ?? '', error.message, error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally {
  if (db) await db.close();
}

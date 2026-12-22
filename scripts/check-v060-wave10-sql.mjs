import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openFullMigratedDatabase } from './pglite-snapshot.mjs';

const migrationsDir = new URL('../supabase/migrations/', import.meta.url);
const databaseDir = new URL('../database/', import.meta.url);

const sqlFilesToCheck = [
  {
    label: '20261222120000_v060_multi_customer_task_entry.sql',
    url: new URL('20261222120000_v060_multi_customer_task_entry.sql', migrationsDir),
  },
  {
    label: 'verify-v060-multi-customer-task-entry.sql',
    url: new URL('verify-v060-multi-customer-task-entry.sql', databaseDir),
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

  stage = 'verify-v060-multi-customer-task-entry.sql';
  const wave10Sql = await readFile(new URL('verify-v060-multi-customer-task-entry.sql', databaseDir), 'utf8');
  const wave10Results = await db.exec(wave10Sql);
  assert.ok(
    wave10Results.some(({ rows }) => rows.some(row => row.verification === 'v060_multi_customer_task_entry_verified')),
    'Expected v060_multi_customer_task_entry_verified summary row.',
  );

  // Backward-compatibility regression checks on the full migrated schema
  for (const compatFile of [
    'verify-task-entry.sql',
    'verify-task-booth-edit.sql',
    'verify-field-order-note-images.sql',
    'verify-v050-closing-media-and-location-guard.sql',
    'verify-v050-sql-perf-and-transacted-delete.sql',
    'verify-v060-c109-cross-day-booths.sql',
    'verify-v060-media-authorize-reads-cross-day-note.sql',
    'verify-v060-wave2b.sql',
    'verify-wave6-map-lifecycle.sql',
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
  assert.deepEqual(badConflicts.rows, [], 'Found non-PT409 business conflict raise after Wave 10 migration.');

  stage = 'check Wave 10 RPC and private helper execute privilege hygiene';
  const authOnlyFns = [
    'public.task_entry_add(uuid,uuid,uuid,jsonb)',
    'public.media_authorize_reads(text,text[])',
    'private.task_entry_add(uuid,uuid,uuid,jsonb)',
    'private.field_demand_image_allowed(text,boolean)',
  ];
  for (const sig of authOnlyFns) {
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

  const privateNoExecFns = [
    'private.task_entry_images(jsonb,uuid,uuid,uuid,text,uuid)',
    'private.task_entry_batch_images(jsonb,uuid,uuid,uuid,text,uuid,text[])',
    'private.release_unused_task_images()',
  ];
  for (const sig of privateNoExecFns) {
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
    assert.equal(privs.auth_exec, false, `authenticated must not execute ${sig}`);
    assert.equal(privs.service_exec, false, `service_role must not execute ${sig}`);
    assert.equal(privs.public_exec, false, `PUBLIC must not execute ${sig}`);
  }

  console.log('v0.6.0 Wave 10 multi-customer task entry, shared product image reads, ref-counted media cleanup, backward compatibility, and security invariants verified.');
} catch (error) {
  console.error(stage, error.code ?? '', error.message, error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally {
  if (db) await db.close();
}

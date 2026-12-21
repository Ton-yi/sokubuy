import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openFullMigratedDatabase } from './pglite-snapshot.mjs';

const migrationsDir = new URL('../supabase/migrations/', import.meta.url);
const databaseDir = new URL('../database/', import.meta.url);

const sqlFilesToCheck = [
  { label: '20261221220000_v060_d4_hall_and_day_chat_rooms.sql', url: new URL('20261221220000_v060_d4_hall_and_day_chat_rooms.sql', migrationsDir) },
  { label: '20261221221000_v060_d1_plus_multi_folder_tags.sql', url: new URL('20261221221000_v060_d1_plus_multi_folder_tags.sql', migrationsDir) },
  { label: 'verify-d4-hall-chat-rooms.sql', url: new URL('verify-d4-hall-chat-rooms.sql', databaseDir) },
  { label: 'verify-d1-plus-multi-folders.sql', url: new URL('verify-d1-plus-multi-folders.sql', databaseDir) },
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

  stage = 'verify-d4-hall-chat-rooms.sql';
  const d4Sql = await readFile(new URL('verify-d4-hall-chat-rooms.sql', databaseDir), 'utf8');
  const d4Results = await db.exec(d4Sql);
  assert.ok(
    d4Results.some(({ rows }) => rows.some(row => row.verification === 'v060_d4_hall_chat_rooms_verified')),
    'Expected v060_d4_hall_chat_rooms_verified summary row.',
  );

  stage = 'verify-d1-plus-multi-folders.sql';
  const d1Sql = await readFile(new URL('verify-d1-plus-multi-folders.sql', databaseDir), 'utf8');
  const d1Results = await db.exec(d1Sql);
  assert.ok(
    d1Results.some(({ rows }) => rows.some(row => row.verification === 'v060_d1_plus_multi_folders_verified')),
    'Expected v060_d1_plus_multi_folders_verified summary row.',
  );

  // Backward-compatibility regression checks on the full migrated schema
  for (const compatFile of [
    'verify-field-chat-rooms.sql',
    'verify-field-chat-room-settings.sql',
    'verify-field-chat-named-rooms.sql',
    'verify-v060-activity-folders.sql',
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
  assert.deepEqual(badConflicts.rows, [], 'Found non-PT409 business conflict raise after Wave 7 migrations.');

  stage = 'check Wave 7 RPC execute privilege hygiene';
  const newPublicRpcs = [
    'public.list_event_field_chat_rooms(uuid,uuid,boolean)',
    'public.create_field_chat_room(uuid,uuid,text,uuid,date,integer)',
    'public.update_field_chat_room(uuid,uuid,uuid,text,uuid,boolean,date,boolean,integer,boolean,timestamp with time zone)',
    'public.reorder_field_chat_rooms(uuid,uuid,uuid[])',
    'public.assign_team_activity_folder_items(uuid,uuid[],uuid[],text,jsonb)',
    'public.assign_personal_activity_folder_items(uuid[],uuid[],text,jsonb)',
  ];
  for (const sig of newPublicRpcs) {
    const privs = (await db.query(
      `select
        has_function_privilege('anon', $1, 'execute') as anon_exec,
        has_function_privilege('authenticated', $1, 'execute') as auth_exec`,
      [sig],
    )).rows[0];
    assert.equal(privs.anon_exec, false, `anon must not execute ${sig}`);
    assert.equal(privs.auth_exec, true, `authenticated must execute ${sig}`);
  }

  console.log('v0.6.0 Wave 7 D4 hall/day chat rooms & D1-Plus multi-folder tags SQL migrations, backward compatibility, and security invariants verified.');
} catch (error) {
  console.error(stage, error.code ?? '', error.message, error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally {
  if (db) await db.close();
}

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openFullMigratedDatabase } from './pglite-snapshot.mjs';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const migrationFiles = [
  '20261226120000_ai_copilot_cloud_sync.sql',
  '20261226150000_ai_copilot_proposal_claim.sql',
  '20261226162000_copilot_replies.sql',
  '20261226163000_copilot_preview.sql',
  '20261226164000_copilot_commit.sql',
  '20261227040000_copilot_summary_fast.sql',
  '20270101030000_copilot_reply_index.sql',
];
const verifications = [
  ['verify-ai-copilot.sql', 'ai_copilot_cloud_sync_verified'],
  ['verify-copilot-replies.sql', 'copilot_replies_verified'],
  ['verify-copilot-preview.sql', 'copilot_preview_verified'],
  ['verify-copilot-commit.sql', 'ai_copilot_commit_verified'],
  ['verify-copilot-summary-fast.sql', 'copilot_summary_fast_verified'],
];

let stage = 'migration encoding check';
let db;

try {
  for (const migrationFile of migrationFiles) {
    const migrationBytes = await readFile(new URL(migrationFile, migrations));
    assert.ok(!migrationBytes.includes(13), `${migrationFile} requires LF line endings.`);
    assert.ok(!migrationBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), `${migrationFile} must omit the UTF-8 BOM.`);
  }

  stage = 'open migrated database';
  db = await openFullMigratedDatabase();

  for (const [file, marker] of verifications) {
    stage = file;
    const bytes = await readFile(new URL(`../database/${file}`, import.meta.url));
    assert.ok(!bytes.includes(13), `${file} requires LF line endings.`);
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), `${file} must omit the UTF-8 BOM.`);
    const results = await db.exec(bytes.toString('utf8'));
    assert.ok(results.some(({ rows }) => rows.some(row => row.verification === marker)), `Expected ${marker}.`);
  }

  stage = 'check PT409 invariant';
  const badConflicts = await db.query(`
    select p.oid::regprocedure::text as signature
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prokind = 'f'
      and p.prosrc ~* '(?:\\merrcode\\s*(?::=|=)\\s*''|\\mraise\\s+(?:exception\\s+)?(?:sqlstate\\s+'')?)(?:40001|40P01|serialization_failure|deadlock_detected)\\M'
  `);
  assert.deepEqual(badConflicts.rows, [], 'Found non-PT409 business conflict raise after Copilot migration.');

  console.log('Wave G2 ai_copilot_cloud_sync SQL migration and zero-leak isolation verified.');
} catch (error) {
  console.error(stage, error.code ?? '', error.message, error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally {
  if (db) await db.close();
}

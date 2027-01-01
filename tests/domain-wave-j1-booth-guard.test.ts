import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildBoothCode,
  generateBoothUnits,
  matchBoothLabel,
  normalizeBoothCode,
  normalizeTolerantBoothCodeInput,
} from '../src/domain/booths.ts';
import { DomainError } from '../src/domain/common.ts';
import type { EventMapSnapshot, NumberingRule } from '../src/domain/types.ts';
import {
  cleanTaskEntryBoothLookup,
  splitTaskEntryBoothInput,
  taskEntryBoothCandidates,
} from '../src/lib/task-entry-booth.ts';
import type { TaskEntryBooth, TaskEntryCatalog } from '../src/lib/task-entry.ts';
import {
  findCatalogBoothForProposal,
  lookupCopilotBoothRealtime,
} from '../src/lib/ai-copilot-exec.ts';
import {
  COPILOT_IMAGE_HD_MAX_EDGE,
  COPILOT_IMAGE_HD_QUALITY,
  COPILOT_IMAGE_MAX_EDGE,
  uploadCopilotAttachment,
  uploadCopilotImages,
} from '../src/lib/copilot-images.ts';
import { parseChatForward } from '../src/lib/chat-forward-parser.ts';
import {
  extractBoothCodesFromText,
  extractLocalChatBoothProposals,
  isLikelyChatForwardText,
  parseImportedChatContent,
} from '../src/lib/copilot-chat-import.ts';
import {
  AI_BULK_HANDOFF_MAX_IMAGES,
  clearAiBulkHandoff,
  consumeAiBulkHandoff,
  detectBulkHandoffNeed,
  isTabularPasteText,
  peekAiBulkHandoff,
  stageAiBulkHandoff,
} from '../src/lib/ai-bulk-handoff.ts';
import {
  cleanBoothLookupText,
  guardBoothAgainstEventHalls,
  looksLikeBoothCode,
  normalizeTolerantBoothCode,
  sanitizeBoothAndCircleFields,
} from '../supabase/functions/sokubuy-copilot/booth-guard.ts';
import {
  createSokubuyCopilotHandler,
  type CopilotSupabaseLike,
} from '../supabase/functions/sokubuy-copilot/handler.ts';
import { SOKUBUY_KNOWLEDGE_PROMPT } from '../supabase/functions/sokubuy-copilot/knowledge.ts';
import {
  buildTweetAiSystemPrompt,
  normalizeParsedDraft,
  normalizeTweetAiDraft,
  resolveBoothPrefix,
} from '../supabase/functions/tweet-ai-autofill/providers.ts';

async function openMigratedDb(): Promise<PGlite> {
  const mod = await import(new URL('../scripts/pglite-snapshot.mjs', import.meta.url).href) as {
    openFullMigratedDatabase: () => Promise<PGlite>;
  };
  return mod.openFullMigratedDatabase();
}

const ROOT = path.resolve(import.meta.dirname, '..');
const MIGRATION_REL = 'supabase/migrations/20261227190000_booth_match_tolerant_and_circle_lookup.sql';
const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const OUTSIDER_ID = '44444444-4444-4444-8444-444444444444';
const RUNNER_ID = '55555555-5555-4555-8555-555555555555';
const THREAD_ID = '66666666-6666-4666-8666-666666666666';
const RESV_ID = '77777777-7777-4777-8777-777777777777';

const HYPHEN_RULE: NumberingRule = { format: 'hyphenated', numberWidth: 2 };
const GEOM = { x: 0.1, y: 0.1, width: 0.1, height: 0.1 };

function makeJpeg(index: number, bytes = 8): File {
  const raw = new Uint8Array(bytes);
  raw.set([0xff, 0xd8, 0xff, index & 0xff]);
  return new File([raw], `img-${index}.jpg`, { type: 'image/jpeg' });
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

// ============================================================================
// 1. Migration encoding, #field isolation & PGlite SQL verification
// ============================================================================
test('Wave J1.1: SQL migration is LF-only, no BOM, zero #field DDL, and zero template_snapshot in tweet_ai_match_booth', () => {
  const fullPath = path.join(ROOT, MIGRATION_REL);
  assert.equal(fs.existsSync(fullPath), true);
  const bytes = fs.readFileSync(fullPath);
  assert.equal(bytes.includes(13), false, 'Migration must use LF line endings only');
  assert.equal(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), false, 'Migration must not include UTF-8 BOM');

  const sql = bytes.toString('utf8');
  const stripped = stripSqlComments(sql);
  assert.doesNotMatch(sql, /template_snapshot/i, 'Migration must not reference template_snapshot');
  assert.doesNotMatch(stripped, /\b(?:booth_tasks|purchase_records|field_snapshot|get_event_field_map)\b/i);
  assert.doesNotMatch(stripped, /40001|40P01|serialization_failure|deadlock_detected/i);
  assert.match(stripped, /create\s+or\s+replace\s+function\s+public\.tweet_ai_match_booth\b/i);
  assert.match(stripped, /create\s+or\s+replace\s+function\s+public\.ai_copilot_lookup_booth\b/i);
});

test('Wave J1.2: PGlite SQL tolerant suffix, joined formats, hall-strip, homoglyph rescue, circle lookup & RLS isolation', async () => {
  const db = await openMigratedDb();
  try {
    const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) => db.query<T>(sql, params);

    // Pure SQL helpers: demand_booth_code & explicit_joined_parts & clean_booth_lookup_input
    const rules = JSON.stringify({ format: 'hyphenated', numberWidth: 2 });
    const compactRules = JSON.stringify({ format: 'compact', numberWidth: 2 });
    assert.equal((await q('select private.demand_booth_code($1,$2::jsonb) as v', ['A-04A', rules])).rows[0].v, 'A-04a');
    assert.equal((await q('select private.demand_booth_code($1,$2::jsonb) as v', ['a-04B', rules])).rows[0].v, 'a-04b');
    assert.equal((await q('select private.demand_booth_code($1,$2::jsonb) as v', ['ア49A', compactRules])).rows[0].v, 'ア49a');
    assert.equal((await q('select private.demand_booth_code($1,$2::jsonb) as v', ['神-01B', rules])).rows[0].v, '神-01b');

    for (const joined of [
      'ア49ab', 'ア49AB', 'ア49aB', 'ア-49a・b', 'ア-49a·b', 'ア-49a/b', 'ア-49A/B',
      'ア-49a,b', 'ア-49a、b', 'ア-49a+b', 'ア-49a-b', 'ア-49a&b',
      'ア-49a・49b', 'ア-49A/49B', 'ア-49a-49b', 'ア-49A/ア-49B',
    ]) {
      const parts = (await q('select private.explicit_joined_parts($1) as p', [joined])).rows[0].p;
      assert.deepEqual(parts, ['ア', '49'], `explicit_joined_parts(${joined})`);
    }
    assert.deepEqual((await q('select private.explicit_joined_parts($1) as p', ['A-01+02'])).rows[0].p, ['A', '01', '02']);

    const cleanedQuotes = (await q('select private.clean_booth_lookup_input($1) as c', ['東地区“ア”49ab'])).rows[0].c as Record<string, unknown>;
    assert.equal(cleanedQuotes.hallHint, '東');
    assert.equal(cleanedQuotes.strippedCode, 'ア49ab');

    const cleanedDay = (await q('select private.clean_booth_lookup_input($1) as c', ['1日目(土) 東7ホール A-04A'])).rows[0].c as Record<string, unknown>;
    assert.equal(cleanedDay.hallHint, '東7');
    assert.equal(cleanedDay.strippedCode, 'A-04A');

    const cleanedLiteralEast = (await q('select private.clean_booth_lookup_input($1) as c', ['東-01'])).rows[0].c as Record<string, unknown>;
    assert.equal(cleanedLiteralEast.hallHint, null);
    assert.equal(cleanedLiteralEast.strippedCode, null);

    // Seed multi-hall, multi-day event inside rolled-back transaction
    await db.exec('begin');
    const venueId = '10000000-0000-4000-8000-000000000101';
    const hallEast123 = '10000000-0000-4000-8000-000000000201';
    const hallEast7 = '10000000-0000-4000-8000-000000000202';
    const hallWest1 = '10000000-0000-4000-8000-000000000203';
    const hallLiteralEast = '10000000-0000-4000-8000-000000000204';
    const draft1 = '10000000-0000-4000-8000-000000000301';
    const draft2 = '10000000-0000-4000-8000-000000000302';
    const draft3 = '10000000-0000-4000-8000-000000000303';
    const draft4 = '10000000-0000-4000-8000-000000000304';

    await q('insert into auth.users(id, is_anonymous) values ($1, false), ($2, false), ($3, false)', [USER_ID, OUTSIDER_ID, RUNNER_ID]);
    await q('insert into public.teams(id, name, created_by) values ($1, $2, $3)', [TEAM_ID, 'Wave J1 Team', USER_ID]);
    await q(
      "insert into public.team_members(team_id, user_id, role, membership_kind, display_name) values ($1,$2,'owner','member','Owner'), ($1,$3,'member','member','Runner')",
      [TEAM_ID, USER_ID, RUNNER_ID],
    );
    await q("insert into public.events(id, team_id, name, membership_mode) values ($1, $2, $3, 'selected')", [EVENT_ID, TEAM_ID, 'C109 Wave J1']);
    await q("insert into public.event_members(team_id, event_id, user_id, role) values ($1,$2,$3,'lead')", [TEAM_ID, EVENT_ID, USER_ID]);
    await q('insert into public.venues(id, team_id, name) values ($1, $2, $3)', [venueId, TEAM_ID, 'Big Sight']);
    await q(
      'insert into public.halls(id, team_id, venue_id, name) values ($1,$5,$6,$7),($2,$5,$6,$8),($3,$5,$6,$9),($4,$5,$6,$10)',
      [hallEast123, hallEast7, hallWest1, hallLiteralEast, TEAM_ID, venueId, '東123', '東7', '西1', '特別'],
    );

    const makeTemplate = (name: string, cells: Array<{ id: string; prefix: string; number: number; split: 'single' | 'double'; x: number }>) => ({
      format: 'stallrun.map-template.v1',
      name,
      numbering: { format: 'hyphenated', numberWidth: 2 },
      cells: cells.map(c => ({
        id: c.id, prefix: c.prefix, number: c.number, split: c.split,
        ...(c.split === 'double' ? { splitDirection: 'vertical' } : {}),
        geometry: { x: c.x, y: 0.1, width: 0.08, height: 0.1 },
      })),
    });

    await db.exec('set local role authenticated');
    await q("select set_config('request.jwt.claim.sub', $1, true)", [USER_ID]);
    await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: USER_ID, is_anonymous: false })]);
    await q("select public.set_event_days($1, $2, array[date '2099-12-30', date '2099-12-31'], 0)", [TEAM_ID, EVENT_ID]);

    const loc = (hallId: string, hallName: string) => JSON.stringify({ venueId, venueName: 'Big Sight', hallId, hallName });
    await q('select public.save_map_draft($1,null,$2,0,$3::jsonb,$4::jsonb,null,gen_random_uuid())', [
      TEAM_ID, draft1, JSON.stringify(makeTemplate('East123', [
        { id: 'c1', prefix: 'ア', number: 49, split: 'double', x: 0.1 },
        { id: 'c2', prefix: 'ツ', number: 1, split: 'double', x: 0.3 },
      ])), loc(hallEast123, '東123'),
    ]);
    await q('select public.save_map_draft($1,null,$2,0,$3::jsonb,$4::jsonb,null,gen_random_uuid())', [
      TEAM_ID, draft2, JSON.stringify(makeTemplate('East7', [
        { id: 'e1', prefix: 'A', number: 4, split: 'double', x: 0.1 },
        { id: 'e2', prefix: 'a', number: 4, split: 'double', x: 0.3 },
      ])), loc(hallEast7, '東7'),
    ]);
    await q('select public.save_map_draft($1,null,$2,0,$3::jsonb,$4::jsonb,null,gen_random_uuid())', [
      TEAM_ID, draft3, JSON.stringify(makeTemplate('West1', [
        { id: 'w1', prefix: 'め', number: 12, split: 'double', x: 0.1 },
      ])), loc(hallWest1, '西1'),
    ]);
    await q('select public.save_map_draft($1,null,$2,0,$3::jsonb,$4::jsonb,null,gen_random_uuid())', [
      TEAM_ID, draft4, JSON.stringify(makeTemplate('LiteralEast', [
        { id: 'l1', prefix: '東', number: 1, split: 'single', x: 0.1 },
      ])), loc(hallLiteralEast, '特別'),
    ]);

    await q("select public.apply_activity_map_copy_for_day($1,$2,$3,$4,1,0,gen_random_uuid(),'2099-12-30')", [TEAM_ID, EVENT_ID, hallEast123, draft1]);
    await q("select public.apply_activity_map_copy_for_day($1,$2,$3,$4,1,0,gen_random_uuid(),'2099-12-30')", [TEAM_ID, EVENT_ID, hallEast7, draft2]);
    await q("select public.apply_activity_map_copy_for_day($1,$2,$3,$4,1,0,gen_random_uuid(),'2099-12-30')", [TEAM_ID, EVENT_ID, hallWest1, draft3]);
    await q("select public.apply_activity_map_copy_for_day($1,$2,$3,$4,1,0,gen_random_uuid(),'2099-12-31')", [TEAM_ID, EVENT_ID, hallLiteralEast, draft4]);
    await db.exec('reset role');

    // Grant runner access ONLY to day 1 (2099-12-30), NOT day 2 (2099-12-31)
    await q("insert into private.event_day_members(team_id, event_id, user_id, day) values ($1,$2,$3,'2099-12-30')", [TEAM_ID, EVENT_ID, RUNNER_ID]);

    // Attach circle name "70年式悠久機関" to A-04a
    const a04aId = (await q("select id from public.event_booths where event_id=$1 and normalized_booth_code='A-04a'", [EVENT_ID])).rows[0].id as string;
    await q("insert into private.activity_booth_circles(team_id, event_id, event_booth_id, booth_name) values ($1,$2,$3,'70年式悠久機関')", [TEAM_ID, EVENT_ID, a04aId]);

    // ACL checks
    assert.equal((await q("select has_function_privilege('service_role', 'public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid,text,uuid)', 'execute') as ok")).rows[0].ok, true);
    assert.equal((await q("select has_function_privilege('authenticated', 'public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid,text,uuid)', 'execute') as ok")).rows[0].ok, false);
    assert.equal((await q("select has_function_privilege('authenticated', 'public.ai_copilot_lookup_booth(uuid,uuid,date,text,text,text)', 'execute') as ok")).rows[0].ok, true);
    assert.equal((await q("select has_function_privilege('anon', 'public.ai_copilot_lookup_booth(uuid,uuid,date,text,text,text)', 'execute') as ok")).rows[0].ok, false);

    // Service-role tweet_ai_match_booth tests
    await db.exec('set local role service_role');
    const matchRpc = async (code: string | null, circle: string | null = null, day: string | null = '2099-12-30') =>
      (await q('select public.tweet_ai_match_booth($1,$2,null,$3,$4,\'member\',$5,$6) as r', [TEAM_ID, EVENT_ID, day, code, USER_ID, circle])).rows[0].r as Record<string, unknown>;

    for (const joined of ['ア49AB', 'ア-49a・b', 'ア-49a/b', 'ア-49A/49B', '東ア-49ab', '東地区“ア”49ab', '東2 ア-49ab']) {
      const res = await matchRpc(joined);
      assert.equal(res.matched, true, `expected match for ${joined}`);
      assert.equal(res.boothCode, 'ア-49ab', joined);
      assert.equal(res.hallName, '東123', joined);
      assert.ok(res.joinedBoothId, joined);
    }

    // Strict prefix case preservation + uppercase trailing suffix folding
    const upperHit = await matchRpc('A-04A');
    assert.equal(upperHit.matched, true);
    assert.equal(upperHit.boothCode, 'A-04a');
    assert.equal(upperHit.existingBoothName, '70年式悠久機関');

    const lowerHit = await matchRpc('a-04B');
    assert.equal(lowerHit.matched, true);
    assert.equal(lowerHit.boothCode, 'a-04b');

    const hallDayHit = await matchRpc('1日目(土) 東7ホール A-04A');
    assert.equal(hallDayHit.matched, true);
    assert.equal(hallDayHit.boothCode, 'A-04a');
    assert.equal(hallDayHit.hallName, '東7');

    const westHit = await matchRpc('西め-12b');
    assert.equal(westHit.matched, true);
    assert.equal(westHit.boothCode, 'め-12b');
    assert.equal(westHit.hallName, '西1');

    // Literal prefix '東' must NEVER be stripped
    const literalEast = await matchRpc('東-01', null, '2099-12-31');
    assert.equal(literalEast.matched, true);
    assert.equal(literalEast.boothCode, '東-01');
    assert.equal(literalEast.hallName, '特別');

    // Homoglyph rescue: 東人-04a -> matched:false, candidates includes A-04a (homoglyph)
    const homoglyphHit = await matchRpc('東人-04a', '70年式悠久機関');
    assert.equal(homoglyphHit.matched, false);
    const homoglyphCandidates = homoglyphHit.candidates as Array<Record<string, unknown>>;
    assert.ok(homoglyphCandidates.some(c => c.boothCode === 'A-04a' && c.reason === 'homoglyph'));

    // Katakana homoglyph rescue: シ-01a -> ツ-01a
    const kanaHomoglyph = await matchRpc('シ-01a');
    assert.equal(kanaHomoglyph.matched, false);
    assert.ok((kanaHomoglyph.candidates as Array<Record<string, unknown>>).some(c => c.boothCode === 'ツ-01a' && c.reason === 'homoglyph'));

    // Circle reverse lookup with null boothCode
    const circleHit = await matchRpc(null, '70年式悠久機関');
    assert.equal(circleHit.matched, false);
    const circleCandidates = circleHit.candidates as Array<Record<string, unknown>>;
    assert.equal(circleCandidates.length, 1);
    assert.equal(circleCandidates[0].boothCode, 'A-04a');
    assert.equal(circleCandidates[0].reason, 'circle_lookup');
    assert.equal(circleCandidates[0].existingBoothName, '70年式悠久機関');

    // Authenticated member RPC: ai_copilot_lookup_booth + day/outsider isolation
    await db.exec('reset role');
    await db.exec('set local role authenticated');
    await q("select set_config('request.jwt.claim.sub', $1, true)", [RUNNER_ID]);
    await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: RUNNER_ID, is_anonymous: false })]);

    const runnerDay1 = (await q("select public.ai_copilot_lookup_booth($1,$2,'2099-12-30','東7','A-04A',null) as r", [TEAM_ID, EVENT_ID])).rows[0].r as Record<string, unknown>;
    assert.equal(runnerDay1.matched, true);
    assert.equal((runnerDay1.match as Record<string, unknown>).boothCode, 'A-04a');

    // Runner cannot see Day 2 booth 東-01
    const runnerDay2 = (await q("select public.ai_copilot_lookup_booth($1,$2,null,null,'東-01',null) as r", [TEAM_ID, EVENT_ID])).rows[0].r as Record<string, unknown>;
    assert.equal(runnerDay2.matched, false);
    assert.deepEqual(runnerDay2.candidates, []);

    // Outsider rejected with 42501
    await q("select set_config('request.jwt.claim.sub', $1, true)", [OUTSIDER_ID]);
    await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: OUTSIDER_ID, is_anonymous: false })]);
    await assert.rejects(
      q("select public.ai_copilot_lookup_booth($1,$2,'2099-12-30',null,'A-04a',null)", [TEAM_ID, EVENT_ID]),
      (err: unknown) => typeof err === 'object' && err !== null && (err as { code?: string }).code === '42501',
    );

    await db.exec('rollback');
  } finally {
    await db.close();
  }
});

// ============================================================================
// 2. TS booth normalization, task-entry parity, catalog confirm & realtime lookup
// ============================================================================
test('Wave J1.3: TS booths.ts & task-entry-booth.ts preserve strict authoring while handling tolerant suffixes, joins & hall stripping', () => {
  // Authoring normalizeBoothCode remains strict (A-04A must still throw)
  assert.throws(
    () => normalizeBoothCode('A-04A', { prefix: 'A', suffix: 'a', ...HYPHEN_RULE }),
    (err: unknown) => err instanceof DomainError && err.code === 'BOOTH_CODE_MISMATCH',
  );
  assert.equal(buildBoothCode({ prefix: 'a', number: 4, suffix: 'b' }, HYPHEN_RULE), 'a-04b');

  // Tolerant suffix normalizer folds ONLY suffix after digits, never prefix
  assert.equal(normalizeTolerantBoothCodeInput('A-04A'), 'A-04a');
  assert.equal(normalizeTolerantBoothCodeInput('a-04B'), 'a-04b');
  assert.equal(normalizeTolerantBoothCodeInput('ア49AB'), 'ア49ab');
  assert.equal(normalizeTolerantBoothCodeInput('ア-49A/49B'), 'ア-49a/49b');
  assert.equal(normalizeTolerantBoothCodeInput('A-49A/A-49B'), 'A-49a/A-49b');

  const units = generateBoothUnits([
    { id: 'cA', prefix: 'A', number: 4, split: 'double', splitDirection: 'vertical', geometry: GEOM },
    { id: 'ca', prefix: 'a', number: 4, split: 'double', splitDirection: 'vertical', geometry: { ...GEOM, x: 0.3 } },
    { id: 'ck', prefix: 'ア', number: 49, split: 'double', splitDirection: 'vertical', geometry: { ...GEOM, x: 0.5 } },
  ], HYPHEN_RULE);
  const map: EventMapSnapshot = {
    id: 'm1', eventId: 'e1', hallId: 'h1', templateId: 't1', templateVersionId: 'v1',
    name: 'Test', createdAt: '2026-12-27T00:00:00Z', numbering: HYPHEN_RULE, units,
  };
  assert.equal(matchBoothLabel(map, 'A-04A')?.code, 'A-04a');
  assert.equal(matchBoothLabel(map, 'a-04B')?.code, 'a-04b');
  assert.equal(matchBoothLabel(map, 'ア-49A')?.code, 'ア-49a');

  const booths: TaskEntryBooth[] = units.map(u => ({
    id: u.id, code: u.code, prefix: u.prefix, number: u.number, suffix: u.suffix, cellId: u.cellId,
  }));
  assert.equal(taskEntryBoothCandidates(booths, 'A-04A', HYPHEN_RULE).match?.code, 'A-04a');
  assert.equal(taskEntryBoothCandidates(booths, 'a-04B', HYPHEN_RULE).match?.code, 'a-04b');
  for (const joined of [
    'ア49ab', 'ア49AB', 'ア49aB', 'ア-49a・b', 'ア-49a·b', 'ア-49a/b', 'ア-49A/B',
    'ア-49a,b', 'ア-49a、b', 'ア-49a+b', 'ア-49a-b', 'ア-49a&b', 'ア-49a・49b', 'ア-49A/49B', 'ア-49a-49b',
  ]) {
    const res = taskEntryBoothCandidates(booths, joined, HYPHEN_RULE);
    assert.equal(res.joined?.code, 'ア-49ab', `taskEntryBoothCandidates(${joined})`);
  }
  assert.equal(splitTaskEntryBoothInput('ア49A ・ B 星屑工房').boothName, '星屑工房');

  const cleaned = cleanTaskEntryBoothLookup('東地区“ア”49ab');
  assert.equal(cleaned.hallHint, '東');
  assert.equal(cleaned.strippedCode, 'ア49ab');

  // findCatalogBoothForProposal confirms tolerant & hall-stripped inputs cleanly
  const eastUnits = generateBoothUnits([
    { id: 'lit', prefix: '東', number: 1, split: 'single', geometry: GEOM },
  ], HYPHEN_RULE);
  const catalog: TaskEntryCatalog = {
    days: ['2026-12-30'],
    canAdd: true,
    customers: [],
    halls: [
      { id: 'h-e123', name: '東123', venueName: 'Big Sight', day: '2026-12-30', mapId: 'm1', canAdd: true, numbering: HYPHEN_RULE, booths },
      { id: 'h-e7', name: '東7', venueName: 'Big Sight', day: '2026-12-30', mapId: 'm2', canAdd: true, numbering: HYPHEN_RULE, booths: booths.slice(0, 4) },
      { id: 'h-lit', name: '特別', venueName: 'Big Sight', day: '2026-12-30', mapId: 'm3', canAdd: true, numbering: HYPHEN_RULE, booths: eastUnits.map(u => ({ id: u.id, code: u.code, prefix: u.prefix, number: u.number, suffix: u.suffix, cellId: u.cellId })) },
    ],
  };
  for (const [boothCode, expectedCode, expectedHall] of [
    ['ア49AB', 'ア-49ab', '東123'],
    ['ア-49a・b', 'ア-49ab', '東123'],
    ['東ア-49ab', 'ア-49ab', '東123'],
    ['東地区“ア”49ab', 'ア-49ab', '東123'],
    ['東7 A-04A', 'A-04a', '東7'],
    ['東-01', '東-01', '特別'],
  ] as const) {
    const resolved = findCatalogBoothForProposal(catalog, { boothCode, hallName: null, eventDay: '2026-12-30', boothMatch: null });
    assert.ok(resolved, `expected catalog match for ${boothCode}`);
    assert.equal(resolved.resolvedCode, expectedCode, boothCode);
    assert.equal(resolved.hall.name, expectedHall, boothCode);
  }
});

test('Wave J1.4: lookupCopilotBoothRealtime parses matches, caps 3 candidates, falls back on missing RPC, and propagates AbortSignal', async () => {
  const makeClient = (rpcResult: { data: unknown; error: { code?: string; message?: string } | null }) => ({
    auth: { async getSession() { return { data: { session: { user: { id: USER_ID }, access_token: 'tok' } } }; } },
    rpc(fn: string, args: Record<string, unknown>) {
      assert.equal(fn, 'ai_copilot_lookup_booth');
      assert.equal(args.p_team_id, TEAM_ID);
      assert.equal(args.p_event_id, EVENT_ID);
      const builder = {
        setHeader() { return builder; },
        abortSignal: async () => rpcResult,
        then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(rpcResult).then(resolve, reject),
      };
      return builder;
    },
  } as unknown as SupabaseClient);

  const hit = await lookupCopilotBoothRealtime(makeClient({
    data: { matched: true, match: { matched: true, boothId: 'b1', joinedBoothId: null, hallId: 'h7', hallName: '東7', eventDay: '2026-12-30', boothCode: 'A-04a', existingBoothName: '70年式悠久機関' }, candidates: [] },
    error: null,
  }), USER_ID, { teamId: TEAM_ID, eventId: EVENT_ID, boothCode: '東7 A-04A' });
  assert.equal(hit.match?.boothId, 'b1');
  assert.equal(hit.match?.boothCode, 'A-04a');
  assert.deepEqual(hit.candidates, []);

  const rescued = await lookupCopilotBoothRealtime(makeClient({
    data: {
      matched: false,
      match: null,
      candidates: [
        { boothId: 'b1', joinedBoothId: null, hallId: 'h7', hallName: '東7', eventDay: '2026-12-30', boothCode: 'A-04a', existingBoothName: '70年式悠久機関', reason: 'homoglyph' },
        { boothId: 'b1', joinedBoothId: null, hallId: 'h7', hallName: '東7', eventDay: '2026-12-30', boothCode: 'A-04a', existingBoothName: '70年式悠久機関', reason: 'circle_lookup' },
        { boothId: 'b2', joinedBoothId: null, hallId: 'h7', hallName: '東7', eventDay: '2026-12-30', boothCode: 'A-04b', existingBoothName: null, reason: 'nearby' },
        { boothId: 'b3', joinedBoothId: null, hallId: 'h7', hallName: '東7', eventDay: '2026-12-30', boothCode: 'A-05a', existingBoothName: null, reason: 'nearby' },
        { boothId: 'b4', joinedBoothId: null, hallId: 'h7', hallName: '東7', eventDay: '2026-12-30', boothCode: 'A-06a', existingBoothName: null, reason: 'nearby' },
      ],
    },
    error: null,
  }), USER_ID, { teamId: TEAM_ID, eventId: EVENT_ID, boothCode: '東人-04a', boothName: '70年式悠久機関' });
  assert.equal(rescued.match, null);
  assert.equal(rescued.candidates.length, 3);
  assert.equal(rescued.candidates[0].reason, 'homoglyph');

  // Legacy environment missing RPC -> graceful unavailable result (never falsely claims miss)
  const legacy = await lookupCopilotBoothRealtime(makeClient({
    data: null,
    error: { code: 'PGRST202', message: 'Could not find the function public.ai_copilot_lookup_booth' },
  }), USER_ID, { teamId: TEAM_ID, eventId: EVENT_ID, boothCode: 'A-04a' });
  assert.deepEqual(legacy, { match: null, candidates: [], unavailable: true });

  // Clean abort propagation
  const ac = new AbortController();
  ac.abort(new DOMException('aborted', 'AbortError'));
  await assert.rejects(
    lookupCopilotBoothRealtime(makeClient({ data: null, error: null }), USER_ID, { teamId: TEAM_ID, eventId: EVENT_ID, boothCode: 'A-04a' }, ac.signal),
    { name: 'AbortError' },
  );
});

// ============================================================================
// 3. Anti-swap, anti-mix, hall-strip & homoglyph guard (Copilot + Tweet AI)
// ============================================================================
test('Wave J1.5: anti-swap, anti-mix, hall stripping, homoglyph guard, and prompt rules in Copilot & Tweet AI', async () => {
  // Prompts warn against fusing hall + letter and swapping fields
  assert.match(SOKUBUY_KNOWLEDGE_PROMPT, /circleName/);
  assert.match(SOKUBUY_KNOWLEDGE_PROMPT, /東人/);
  assert.match(SOKUBUY_KNOWLEDGE_PROMPT, /halls\[\]\.prefixes/);
  const tweetPrompt = buildTweetAiSystemPrompt();
  assert.match(tweetPrompt, /東人/);
  assert.match(tweetPrompt, /halls\[\]\.prefixes/);

  // looksLikeBoothCode distinguishes booth codes from digit-bearing circle names
  assert.equal(looksLikeBoothCode('東人-04a'), true);
  assert.equal(looksLikeBoothCode('東7 A-04a'), true);
  assert.equal(looksLikeBoothCode('ア-49ab'), true);
  assert.equal(looksLikeBoothCode('東地区“ア”49ab'), true);
  assert.equal(looksLikeBoothCode('70年式悠久機関'), false);
  assert.equal(looksLikeBoothCode('星屑工坊'), false);
  assert.equal(normalizeTolerantBoothCode('ア49A/49B'), 'ア49ab');
  assert.equal(cleanBoothLookupText('東地区“ア”49ab').strippedCode, 'ア49ab');

  // Online regression: swapped boothCode="70年式悠久機関", circleName="東人-04a"
  const swapped = sanitizeBoothAndCircleFields({ boothCode: '70年式悠久機関', circleName: '東人-04a', hallName: null });
  assert.equal(swapped.swapped, true);
  assert.equal(swapped.boothCode, '東人-04a');
  assert.equal(swapped.circleName, '70年式悠久機関');
  assert.equal(swapped.hallName, '東');

  // Mixed circleName patterns
  for (const [rawCircle, expectedCode, expectedCircle] of [
    ['東7 A-04a 70年式悠久機関', 'A-04a', '70年式悠久機関'],
    ['70年式悠久機関 (A-04a)', 'A-04a', '70年式悠久機関'],
    ['【ア-49ab】星屑工坊', 'ア-49ab', '星屑工坊'],
    ['星屑工坊 / A-04a', 'A-04a', '星屑工坊'],
  ] as const) {
    const cleaned = sanitizeBoothAndCircleFields({ boothCode: null, circleName: rawCircle, hallName: null });
    assert.equal(cleaned.boothCode, expectedCode, rawCircle);
    assert.equal(cleaned.circleName, expectedCircle, rawCircle);
  }
  // Event alias inside circleName must not be falsely extracted as a boothCode
  const keepEventCircle = sanitizeBoothAndCircleFields({ boothCode: null, circleName: 'C109 合同誌', hallName: null });
  assert.equal(keepEventCircle.boothCode, null);
  assert.equal(keepEventCircle.circleName, 'C109 合同誌');

  // Tweet AI normalizeParsedDraft / normalizeTweetAiDraft anti-swap + hall-strip
  assert.equal(normalizeTweetAiDraft, normalizeParsedDraft);
  const halls = [
    { id: 'h-e7', name: '東7', day: '2026-12-30', prefixes: ['A', 'B', 'C'] },
    { id: 'h-e1', name: '東123', day: '2026-12-30', prefixes: ['ア', 'ツ', 'ン'] },
    { id: 'h-w1', name: '西1', day: '2026-12-30', prefixes: ['め', 'ね'] },
  ];
  const fixedDraft = normalizeParsedDraft({
    eventDay: '2026-12-30',
    hallId: null,
    hallName: null,
    boothCode: '70年式悠久機関',
    circleName: '東7 A-04A',
    products: [{ name: '新刊', referenceUnitPriceMinor: 1000, quantity: 1 }],
  }, { imageCount: 0, hasUserPurchaseNote: false, validDays: ['2026-12-30'], halls });
  assert.equal(fixedDraft.boothCode, 'A-04a');
  assert.equal(fixedDraft.circleName, '70年式悠久機関');
  assert.equal(fixedDraft.hallName, '東7');
  assert.equal(fixedDraft.hallId, 'h-e7');

  // Guard homoglyph probes against closed hall prefixes (East 7 A-W, Katakana, Hiragana)
  const east7Guard = guardBoothAgainstEventHalls({ boothCode: '東人-04a', hallName: '東', eventDay: '2026-12-30' }, halls);
  assert.equal(east7Guard.hallStripped, false);
  assert.equal(east7Guard.homoglyphProbes[0]?.boothCode, 'A-04a');
  assert.equal(east7Guard.homoglyphProbes[0]?.hallName, '東7');

  const kanaGuard = guardBoothAgainstEventHalls({ boothCode: 'シ-01a', hallName: '東123', eventDay: '2026-12-30' }, halls);
  assert.equal(kanaGuard.homoglyphProbes[0]?.boothCode, 'ツ-01a');

  const hiraGuard = guardBoothAgainstEventHalls({ boothCode: 'ぬ-12b', hallName: '西1', eventDay: '2026-12-30' }, halls);
  assert.equal(hiraGuard.homoglyphProbes[0]?.boothCode, 'め-12b');

  // Full Copilot handler integration: swapped boothCode="70年式悠久機関" / circleName="東人-04a" -> candidate chip, NOT blind mutation
  const matchCalls: Array<Record<string, unknown>> = [];
  const handler = createSokubuyCopilotHandler({
    service: {
      async rpc(fn, params = {}) {
        if (fn === 'tweet_ai_get_platform_settings') return { data: { enabledModels: ['gemini'], defaultChannelOrder: ['direct'] }, error: null };
        if (fn === 'tweet_ai_resolve_context') return { data: { canUseAi: true, allowVision: true, allowedModels: ['gemini'] }, error: null };
        if (fn === 'tweet_ai_reserve_quota') return { data: { reservationId: RESV_ID }, error: null };
        if (fn === 'tweet_ai_finalize_quota') return { data: { reservationId: RESV_ID, status: 'committed' }, error: null };
        if (fn === 'tweet_ai_match_booth') {
          matchCalls.push(params);
          if (params.p_booth_code === 'A-04a') {
            return {
              data: { matched: true, boothId: 'booth-a04a', joinedBoothId: null, hallId: 'h-e7', hallName: '東7', eventDay: '2026-12-30', boothCode: 'A-04a', existingBoothName: '70年式悠久機関', candidates: [] },
              error: null,
            };
          }
          return { data: { matched: false, candidates: [] }, error: null };
        }
        return { data: null, error: { code: '42883' } };
      },
    },
    caller: (): CopilotSupabaseLike => ({
      auth: { async getUser() { return { data: { user: { id: USER_ID, is_anonymous: false } }, error: null }; } },
      async rpc() {
        return {
          data: {
            teams: [{ id: TEAM_ID, name: 'Team' }],
            events: [{ id: EVENT_ID, teamId: TEAM_ID, name: 'C109', status: 'active', canManage: true, days: ['2026-12-30'] }],
            activeEvent: { teamId: TEAM_ID, eventId: EVENT_ID, name: 'C109', canManage: true, halls },
          },
          error: null,
        };
      },
    }),
    env: { get: key => key === 'GEMINI_API_KEY' ? 'fixture' : undefined },
    fetchImpl: async () => Response.json({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              reply: '已生成草稿，请核对摊位号。',
              proposals: [{
                kind: 'task_batch_proposal',
                teamId: TEAM_ID,
                eventId: EVENT_ID,
                eventDay: '2026-12-30',
                boothCode: '70年式悠久機関',
                circleName: '東人-04a',
                customerName: 'Alice',
                items: [{ itemName: '新刊', quantity: 1, unitPriceMinor: 1000 }],
              }],
            }),
          }],
        },
      }],
    }),
  });

  const res = await handler(new Request('https://example.test/copilot', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer tok' },
    body: JSON.stringify({ message: '帮 Alice 记一下東人-04a 70年式悠久機関 新刊 1000円', activeTeamId: TEAM_ID, activeEventId: EVENT_ID }),
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.proposal.boothName, '70年式悠久機関');
  assert.equal(body.proposal.circleName, '70年式悠久機関');
  assert.equal(body.proposal.boothCode, '東人-04a');
  assert.equal(body.proposal.boothMatch, undefined);
  assert.equal(body.proposal.boothCandidates?.length, 1);
  assert.equal(body.proposal.boothCandidates[0].boothCode, 'A-04a');
  assert.equal(body.proposal.boothCandidates[0].reason, 'homoglyph');
  assert.equal(matchCalls[0]?.p_circle_name, '70年式悠久機関');
});

// ============================================================================
// 4. Image resolution policy (1-2 HD 2048/0.86 vs 3+ 1536)
// ============================================================================
test('Wave J1.6: uploadCopilotImages uses 2048/0.86 for 1-2 images and 1536 for 3+ images while keeping default 1536', async () => {
  assert.equal(COPILOT_IMAGE_MAX_EDGE, 1536);
  assert.equal(COPILOT_IMAGE_HD_MAX_EDGE, 2048);
  assert.equal(COPILOT_IMAGE_HD_QUALITY, 0.86);

  const originalImage = globalThis.Image;
  const originalDocument = globalThis.document;
  const recorded: Array<{ width: number; quality: number | undefined }> = [];
  const client = {
    auth: { async getSession() { return { data: { session: { user: { id: USER_ID }, access_token: 'tok' } } }; } },
    storage: {
      from: () => ({
        setHeader() { return this; },
        async upload() { return { error: null }; },
      }),
    },
  } as unknown as SupabaseClient;

  try {
    globalThis.Image = class {
      naturalWidth = 4096;
      naturalHeight = 2048;
      async decode() {}
    } as unknown as typeof Image;
    globalThis.document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage() {}, fillRect() {} }),
        toBlob(cb: (blob: Blob | null) => void, type: string, quality?: number) {
          recorded.push({ width: this.width, quality });
          cb(type === 'image/webp' ? new Blob(['RIFF0000WEBP'], { type }) : makeJpeg(1, 32));
        },
      }),
    } as unknown as Document;

    // 1 image -> HD 2048 @ 0.86
    await uploadCopilotImages(client, USER_ID, THREAD_ID, [makeJpeg(1)]);
    assert.deepEqual(recorded.at(-1), { width: 2048, quality: 0.86 });

    // 2 images -> HD 2048 @ 0.86
    recorded.length = 0;
    await uploadCopilotImages(client, USER_ID, THREAD_ID, [makeJpeg(1), makeJpeg(2)]);
    assert.deepEqual(recorded, [
      { width: 2048, quality: 0.86 },
      { width: 2048, quality: 0.86 },
    ]);

    // 3 images -> standard 1536 @ default 0.88
    recorded.length = 0;
    await uploadCopilotImages(client, USER_ID, THREAD_ID, [makeJpeg(1), makeJpeg(2), makeJpeg(3)]);
    assert.deepEqual(recorded, [
      { width: 1536, quality: 0.88 },
      { width: 1536, quality: 0.88 },
      { width: 1536, quality: 0.88 },
    ]);

    // Direct uploadCopilotAttachment default stays 1536
    recorded.length = 0;
    await uploadCopilotAttachment(client, USER_ID, THREAD_ID, makeJpeg(4));
    assert.deepEqual(recorded, [{ width: 1536, quality: 0.88 }]);
  } finally {
    globalThis.Image = originalImage;
    globalThis.document = originalDocument;
  }
});

// ============================================================================
// 5. Chat forward parser (QQ / WeChat / LINE / Discord + overrideCustomerName)
// ============================================================================
test('Wave J1.7: chat-forward-parser & copilot-chat-import auto-detect LINE and Discord and support overrideCustomerName', () => {
  const lineTab = [
    '2026/12/27(日)',
    '14:32\tAlice\t東7 A-04a 新刊 ×2 ¥1500',
    '14:33\t接单小助手\t好的！',
    '14:35\tBob\tア49AB 色纸 ×1',
  ].join('\n');

  const lineForward = parseChatForward(lineTab);
  assert.equal(lineForward.recognized, true);
  assert.deepEqual(lineForward.messages.map(m => m.sender), ['Alice', '接单小助手', 'Bob']);

  const lineUnified = parseChatForward(lineTab, { overrideCustomerName: '小红' });
  assert.equal(lineUnified.recognized, true);
  assert.equal(lineUnified.overrideCustomerName, '小红');
  assert.deepEqual(lineUnified.messages, [
    { sender: '小红', text: '東7 A-04a 新刊 ×2 ¥1500' },
    { sender: '小红', text: 'ア49AB 色纸 ×1' },
  ]);

  const lineSpace = [
    '2026/12/27(日)',
    '14:32 Alice',
    '東7 A-04a 新刊 ×2',
    '14:34 Runner',
    '收到',
  ].join('\n');
  assert.equal(parseChatForward(lineSpace).recognized, true);
  assert.equal(isLikelyChatForwardText(lineSpace), true);
  const importedLine = parseImportedChatContent(lineSpace, { overrideCustomerName: '小红', locale: 'zh-CN' });
  assert.equal(importedLine.sourceKind, 'line');
  assert.deepEqual(importedLine.senders, ['小红']);
  assert.equal(importedLine.messageCount, 1);
  assert.equal(importedLine.overrideCustomerName, '小红');
  assert.match(importedLine.promptText, /小红/);
  assert.match(importedLine.promptText, /好的|收到|了解/);

  const discordPaste = [
    'Alice — Today at 14:32',
    '東7 A-04a 新刊 ×2 ¥1500',
    'Helper [APP] — Yesterday at 9:15',
    'OK',
    'Bob — 12/27/2026 2:30 PM',
    'ア-49a・b 画集 ×1',
    'Carol — 2026/12/27 14:30',
    '西め-12b 挂画',
  ].join('\n');

  const discordForward = parseChatForward(discordPaste);
  assert.equal(discordForward.recognized, true);
  assert.deepEqual(discordForward.messages.map(m => m.sender), ['Alice', 'Helper', 'Bob', 'Carol']);
  assert.equal(isLikelyChatForwardText(discordPaste), true);

  const importedDiscord = parseImportedChatContent(discordPaste, { locale: 'en', overrideCustomerName: 'Mina' });
  assert.equal(importedDiscord.sourceKind, 'discord');
  assert.equal(importedDiscord.messageCount, 3);
  assert.deepEqual(importedDiscord.senders, ['Mina']);
  assert.match(importedDiscord.promptText, /Mina/);
  assert.match(importedDiscord.promptText, /ignore/i);

  const localProposals = extractLocalChatBoothProposals(discordPaste, { overrideCustomerName: 'Mina' });
  assert.equal(localProposals.length, 3);
  assert.ok(localProposals.every(p => p.customerName === 'Mina'));
});

// ============================================================================
// 6. Bulk handoff contract (src/lib/ai-bulk-handoff.ts)
// ============================================================================
test('Wave J1.8: ai-bulk-handoff thresholds, tabular detection, and stage/peek/consume/clear lifecycle', () => {
  clearAiBulkHandoff();
  assert.equal(peekAiBulkHandoff(), null);

  assert.deepEqual(detectBulkHandoffNeed({ text: 'A-04a 新刊', imageCount: 3, detectedBoothCount: 1 }), {
    shouldSuggestHandoff: false, mustHandoff: false, reason: null, imageCount: 3, detectedBoothCount: 1, isTabular: false,
  });
  assert.deepEqual(detectBulkHandoffNeed({ text: '4张品书', imageCount: 4 }), {
    shouldSuggestHandoff: true, mustHandoff: false, reason: 'multi_image', imageCount: 4, detectedBoothCount: 0, isTabular: false,
  });
  assert.deepEqual(detectBulkHandoffNeed({ text: '9张品书', imageCount: 9 }), {
    shouldSuggestHandoff: true, mustHandoff: true, reason: 'multi_image', imageCount: 9, detectedBoothCount: 0, isTabular: false,
  });

  const tsv = 'A-01a\t新刊\t1000\nB-02b\t既刊\t800\nC-03a\t立牌\t1200';
  assert.equal(isTabularPasteText(tsv), true);
  assert.equal(detectBulkHandoffNeed({ text: tsv, imageCount: 0 }).reason, 'tabular_paste');
  assert.equal(detectBulkHandoffNeed({ text: '短文', imageCount: 0, detectedBoothCount: 4 }).reason, 'many_booths');
  assert.equal(detectBulkHandoffNeed({ text: 'a'.repeat(800), imageCount: 0 }).reason, 'long_text');

  const files = Array.from({ length: 25 }, (_, i) => makeJpeg(i));
  const staged = stageAiBulkHandoff({
    source: 'copilot_drawer',
    reason: 'multi_image',
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    text: '批量清单',
    files,
    importedChat: null,
    overrideCustomerName: '  小红  ',
  });
  assert.equal(staged.files.length, AI_BULK_HANDOFF_MAX_IMAGES);
  assert.equal(staged.overrideCustomerName, '小红');
  assert.equal(peekAiBulkHandoff()?.id, staged.id);
  assert.equal(consumeAiBulkHandoff('wrong-id'), null);
  assert.equal(peekAiBulkHandoff()?.id, staged.id);
  assert.equal(consumeAiBulkHandoff(staged.id)?.id, staged.id);
  assert.equal(peekAiBulkHandoff(), null);

  stageAiBulkHandoff({
    source: 'copilot_drawer', reason: 'manual', teamId: null, eventId: null,
    text: '', files: [], importedChat: null, overrideCustomerName: '   ',
  });
  assert.equal(peekAiBulkHandoff()?.overrideCustomerName, null);
  clearAiBulkHandoff();
  assert.equal(peekAiBulkHandoff(), null);
});

// ============================================================================
// 9. Heterogeneous Review Regressions (Anti-truncation, Hall/Day Guard, Chat Keys)
// ============================================================================
test('Wave J1.9: review regressions — preserve numbered circle names, literal prefixes, day/hall boundaries, and case-distinct chat booths', () => {
  // Valid boothCode must NEVER strip unrelated numbered words from circleName
  for (const [boothCode, circleName] of [
    ['A-04a', 'AK47 工房'],
    ['A-04a', 'Project D51'],
    ['A-04a', '桜2026'],
    ['A-04a', '零式3'],
    ['ABCD-123', 'M2'],
  ] as const) {
    const cleaned = sanitizeBoothAndCircleFields({ boothCode, circleName, hallName: null });
    assert.equal(cleaned.swapped, false, `${boothCode} / ${circleName} must not swap`);
    assert.equal(cleaned.boothCode, boothCode);
    assert.equal(cleaned.circleName, circleName, `${circleName} must not be truncated`);
  }

  // Literal prefix "東A" in 特別館 beats stripping to "A" in 東7
  const literalResolved = resolveBoothPrefix(
    { boothCode: '東A-04a', hallName: null, eventDay: '2026-12-30' },
    [
      { id: 'h-sp', name: '特別館', day: '2026-12-30', prefixes: ['東A'] },
      { id: 'h-e7', name: '東7', day: '2026-12-30', prefixes: ['A'] },
    ],
  );
  assert.equal(literalResolved.hallStripped, false);
  assert.equal(literalResolved.normalizedBoothCode, '東A-04a');
  assert.equal(literalResolved.resolvedHallName, '特別館');

  // Explicit day ordinal constrains lookup and contradictory hall refuses silent cross-hall match
  const catalog: TaskEntryCatalog = {
    days: ['2026-12-30', '2026-12-31'],
    canAdd: true,
    customers: [],
    halls: [
      {
        id: 'h-w1-d2',
        mapId: 'm-w1-d2',
        name: '西1',
        venueName: '東京ビッグサイト',
        day: '2026-12-31',
        numbering: { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' },
        booths: [
          { id: 'b-w1', cellId: 'c1', code: 'A-04a', prefix: 'A', number: 4, suffix: 'a', boothName: null, catalogImages: [] },
        ],
        boothsLoaded: true,
        canAdd: true,
      },
      {
        id: 'h-e7-d1',
        mapId: 'm-e7-d1',
        name: '東7',
        venueName: '東京ビッグサイト',
        day: '2026-12-30',
        numbering: { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' },
        booths: [
          { id: 'b-e7', cellId: 'c2', code: 'B-09a', prefix: 'B', number: 9, suffix: 'a', boothName: null, catalogImages: [] },
        ],
        boothsLoaded: true,
        canAdd: true,
      },
    ],
  };
  assert.equal(
    findCatalogBoothForProposal(catalog, { boothCode: '東7 A-04a', hallName: null, eventDay: '2026-12-31', boothMatch: null }),
    null,
    '東7 A-04a must not silently match 西1 A-04a',
  );
  assert.equal(
    findCatalogBoothForProposal(catalog, { boothCode: 'Day1 A-04a', hallName: null, eventDay: null, boothMatch: null }),
    null,
    'Day1 A-04a must not silently cross-match Day 2',
  );
  assert.equal(
    findCatalogBoothForProposal(catalog, { boothCode: 'Day2 A-04a', hallName: null, eventDay: null, boothMatch: null })?.booth.id,
    'b-w1',
  );

  // Chat booth extraction preserves A/B after 東 and keeps A-04a distinct from a-04a
  const extracted = extractBoothCodesFromText('東A-04a 新刊、東B-04a 既刊、a-04a 套装、A-04A 重复');
  assert.deepEqual(extracted, ['A-04a', 'B-04a', 'a-04a']);

  // Sanitization preserves explicit dayOrdinal ("2日目 東7 A-04a") so Day 1 is never mis-matched
  const day2Sanitized = sanitizeBoothAndCircleFields({ boothCode: '2日目 東7 A-04a', circleName: '星屑', hallName: null });
  assert.equal(day2Sanitized.dayOrdinal, 2);
  const day2Draft = normalizeParsedDraft(
    { boothCode: '2日目 東7 A-04a', circleName: '星屑', products: [{ name: '新刊', quantity: 1 }] },
    {
      imageCount: 0,
      hasUserPurchaseNote: false,
      validDays: ['2026-12-30', '2026-12-31'],
      halls: [
        { id: 'h-d1', name: '東7', day: '2026-12-30', prefixes: ['A'] },
        { id: 'h-d2', name: '東7', day: '2026-12-31', prefixes: ['B'] },
      ],
    },
  );
  assert.equal(day2Draft.eventDay, '2026-12-31');
  assert.notEqual(day2Draft.hallId, 'h-d1');
});

test('numbered circle names alone are not evidence of a booth or an OCR swap', () => {
  for (const circleName of ['A-1', 'Ａ－１', 'C2機関', '5pb.', 'AK47 工房', 'Project D51']) {
    for (const boothCode of [null, 'B-23b']) {
      const clean = sanitizeBoothAndCircleFields({ boothCode, circleName, hallName: null });
      assert.equal(clean.circleName, circleName);
      assert.equal(clean.boothCode, boothCode);
      assert.equal(clean.swapped, false);
    }
  }
  const mixed = sanitizeBoothAndCircleFields({ boothCode: null, circleName: 'A-1 (B-23b)', hallName: null });
  assert.equal(mixed.circleName, 'A-1');
  assert.equal(mixed.boothCode, 'B-23b');
});

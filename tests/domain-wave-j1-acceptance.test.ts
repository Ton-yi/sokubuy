import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';
// @ts-expect-error -- shared JavaScript PGlite fixture
import { openFullMigratedDatabase } from '../scripts/pglite-snapshot.mjs';
import { generateBoothUnits, matchBoothLabel } from '../src/domain/booths.ts';
import type { EventMapSnapshot, NumberingRule } from '../src/domain/types.ts';
import { taskEntryBoothCandidates } from '../src/lib/task-entry-booth.ts';
import type { TaskEntryBooth, TaskEntryCatalog, TaskEntryHall } from '../src/lib/task-entry.ts';
import {
  findCatalogBoothForProposal,
  lookupCopilotBoothRealtime,
} from '../src/lib/ai-copilot-exec.ts';
import {
  COPILOT_IMAGE_MAX_EDGE,
  uploadCopilotImages,
} from '../src/lib/copilot-images.ts';
import {
  parseChatForward,
  type ChatForward,
} from '../src/lib/chat-forward-parser.ts';
import {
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
import type { CopilotProposal } from '../src/lib/ai-copilot.ts';
import {
  createSokubuyCopilotHandler,
  type CopilotSupabaseLike,
} from '../supabase/functions/sokubuy-copilot/handler.ts';
import { SOKUBUY_KNOWLEDGE_PROMPT } from '../supabase/functions/sokubuy-copilot/knowledge.ts';
import {
  buildTweetAiSystemPrompt,
  normalizeParsedDraft,
} from '../supabase/functions/tweet-ai-autofill/providers.ts';
import { workspaceCopilotZh } from '../src/i18n/workspace-copilot-zh.ts';
import { workspaceCopilotJa } from '../src/i18n/workspace-copilot-ja.ts';
import { workspaceCopilotEn } from '../src/i18n/workspace-copilot-en.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const readText = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const THREAD_ID = '44444444-4444-4444-8444-444444444444';
const RESV_ID = '55555555-5555-4555-8555-555555555555';

const HALL_E123 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa123';
const HALL_E7 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa007';
const HALL_W12 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa012';
const HALL_SP = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa999';

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, ' ');
}

function extractPlaceholders(value: string): string[] {
  return [...value.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(match => match[1]!).sort();
}

function makeJpegFile(index: number, bytes = 64): File {
  const raw = new Uint8Array(bytes);
  raw.set([0xff, 0xd8, 0xff, index & 0xff]);
  return new File([raw], `catalog-${index}.jpg`, { type: 'image/jpeg' });
}

function buildMapAndBooths(
  hallId: string,
  hallName: string,
  cells: Array<{ id: string; prefix: string; number: number; split: 'single' | 'double' }>,
  numbering: NumberingRule = { format: 'hyphenated', numberWidth: 2 },
): { map: EventMapSnapshot; hall: TaskEntryHall } {
  const units = generateBoothUnits(
    cells.map((cell, idx) => ({
      id: cell.id,
      prefix: cell.prefix,
      number: cell.number,
      split: cell.split,
      ...(cell.split === 'double' ? { splitDirection: 'vertical' as const } : {}),
      geometry: { x: 0.05 + idx * 0.12, y: 0.1, width: 0.1, height: 0.1 },
    })),
    numbering,
  );
  const map: EventMapSnapshot = {
    id: `map-${hallId}`,
    eventId: EVENT_ID,
    hallId,
    templateId: `tpl-${hallId}`,
    templateVersionId: `tv-${hallId}`,
    name: hallName,
    createdAt: '2026-12-27T00:00:00.000Z',
    numbering,
    units,
  };
  const booths: TaskEntryBooth[] = units.map(unit => ({
    id: `${hallId}:${unit.code}`,
    code: unit.code,
    prefix: unit.prefix,
    number: unit.number,
    suffix: unit.suffix,
    cellId: unit.cellId,
    boothName: unit.code === 'A-04a' ? '70年式悠久機関' : null,
    catalogImages: [],
    existingProducts: [],
  }));
  const hall: TaskEntryHall = {
    id: hallId,
    day: '2026-12-30',
    name: hallName,
    venueName: '東京ビッグサイト',
    mapId: map.id,
    boothCount: booths.length,
    numbering,
    canAdd: true,
    boothsLoaded: true,
    booths,
  };
  return { map, hall };
}

function buildFixtureCatalog() {
  const e123 = buildMapAndBooths(HALL_E123, '東123', [
    { id: 'c-a49', prefix: 'ア', number: 49, split: 'double' },
    { id: 'c-si12', prefix: 'シ', number: 12, split: 'double' },
  ]);
  const e7 = buildMapAndBooths(HALL_E7, '東7', [
    { id: 'c-A04', prefix: 'A', number: 4, split: 'double' },
    { id: 'c-B01', prefix: 'B', number: 1, split: 'double' },
  ]);
  const w12 = buildMapAndBooths(HALL_W12, '西12', [
    { id: 'c-me12', prefix: 'め', number: 12, split: 'double' },
    { id: 'c-lower-a04', prefix: 'a', number: 4, split: 'double' },
  ]);
  const sp = buildMapAndBooths(HALL_SP, '特別館', [
    { id: 'c-east01', prefix: '東', number: 1, split: 'single' },
  ]);
  const catalog: TaskEntryCatalog = {
    days: ['2026-12-30'],
    halls: [e123.hall, e7.hall, w12.hall, sp.hall],
    customers: ['小明', '小红'],
    canAdd: true,
  };
  return { e123, e7, w12, sp, catalog };
}

function makeProposal(overrides: Partial<CopilotProposal> = {}): CopilotProposal {
  return {
    kind: 'task_batch_proposal',
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    eventName: 'C109',
    eventDay: '2026-12-30',
    hallName: '東123',
    boothCode: 'ア-49ab',
    boothName: '星屑工坊',
    boothInfoUrl: null,
    customerName: '小明',
    priority: 'normal',
    orderNote: null,
    items: [{ itemName: '新刊套装', quantity: 1, unitPriceMinor: 1500 }],
    ...overrides,
  };
}

// ============================================================================
// 1. Freeze & Hot-Table Red-Lines
// ============================================================================
test('Wave J1.1: package.json version stays frozen at 0.7.0 and Wave J1 SQL migrations never alter #field hot tables/RPCs', () => {
  const pkg = JSON.parse(readText('package.json')) as { version?: string };
  assert.equal(pkg.version, '0.7.0', 'package.json version MUST stay frozen at 0.7.0');

  const migrationsDir = path.join(ROOT, 'supabase/migrations');
  const waveJ1Migrations = fs.readdirSync(migrationsDir)
    .filter(name => name.endsWith('.sql') && /booth_match_tolerant/i.test(name))
    .sort();
  assert.ok(
    waveJ1Migrations.length >= 1,
    'Wave J1 tolerant booth matching migration (*booth_match_tolerant*.sql) must exist under supabase/migrations/',
  );

  const forbiddenHotTablePatterns = [
    /\balter\s+table\s+(?:if\s+exists\s+)?(?:public\.|private\.)?(?:booth_tasks|purchase_records)\b/i,
    /\bdrop\s+(?:table|trigger|index|function|policy)\s+(?:if\s+exists\s+)?(?:public\.|private\.)?(?:booth_tasks|purchase_records|field_snapshot|get_event_field_map)\b/i,
    /\bcreate\s+(?:unique\s+)?index\b[\s\S]{0,140}\bon\s+(?:public\.|private\.)?(?:booth_tasks|purchase_records)\b/i,
    /\bcreate\s+(?:or\s+replace\s+)?trigger\b[\s\S]{0,140}\bon\s+(?:public\.|private\.)?(?:booth_tasks|purchase_records)\b/i,
    /\bcreate\s+(?:or\s+replace\s+)?function\s+(?:public\.|private\.)?(?:field_snapshot|get_event_field_map)\b/i,
    /\b(?:insert\s+into|update|delete\s+from|truncate)\s+(?:only\s+)?(?:public\.|private\.)?(?:booth_tasks|purchase_records)\b/i,
    /\b(?:booth_tasks|purchase_records|field_snapshot|get_event_field_map)\b/i,
  ];

  for (const file of waveJ1Migrations) {
    const bytes = fs.readFileSync(path.join(migrationsDir, file));
    assert.equal(bytes.includes(13), false, `${file} must use LF line endings only`);
    assert.equal(
      bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])),
      false,
      `${file} must NOT have a UTF-8 BOM`,
    );
    const stripped = stripSqlComments(bytes.toString('utf8'));
    for (const pattern of forbiddenHotTablePatterns) {
      assert.doesNotMatch(stripped, pattern, `${file} must NEVER touch #field hot tables or RPCs`);
    }
  }

  const verifySqlPath = path.join(ROOT, 'database/verify-wave-j1-booth-match.sql');
  assert.equal(fs.existsSync(verifySqlPath), true, 'database/verify-wave-j1-booth-match.sql must exist');
  const verifyBytes = fs.readFileSync(verifySqlPath);
  assert.equal(verifyBytes.includes(13), false, 'database/verify-wave-j1-booth-match.sql must use LF only');
  assert.equal(verifyBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), false, 'verify SQL must omit BOM');
  const verifyStripped = stripSqlComments(verifyBytes.toString('utf8'));
  assert.match(verifyStripped, /\bbegin\s*;/i);
  assert.match(verifyStripped, /\brollback\s*;/i);
});

// ============================================================================
// 2. Tolerant Booth Matching & Strict Prefix Case Preservation (TS + PGlite SQL)
// ============================================================================
test('Wave J1.2a: TS booth matching folds trailing suffix case ONLY, preserves prefix case strictly, and parses all joined & hall-sticky formats', () => {
  const { e123, e7, w12, catalog } = buildFixtureCatalog();

  // Trailing suffix case folding ONLY; strict prefix case preservation
  assert.equal(matchBoothLabel(e7.map, 'A-04A')?.code, 'A-04a', 'matchBoothLabel must fold trailing A -> a');
  assert.equal(matchBoothLabel(w12.map, 'a-04B')?.code, 'a-04b', 'matchBoothLabel must preserve lowercase prefix a while folding trailing B -> b');
  assert.equal(matchBoothLabel(e7.map, 'a-04a'), undefined, 'lowercase prefix a-04a MUST NOT match uppercase A-04a');
  assert.equal(matchBoothLabel(w12.map, 'A-04a'), undefined, 'uppercase prefix A-04a MUST NOT match lowercase a-04a');

  assert.equal(taskEntryBoothCandidates(e7.hall.booths, 'A-04A', e7.hall.numbering).match?.code, 'A-04a');
  assert.equal(taskEntryBoothCandidates(w12.hall.booths, 'a-04B', w12.hall.numbering).match?.code, 'a-04b');
  assert.equal(taskEntryBoothCandidates(e7.hall.booths, 'a-04a', e7.hall.numbering).match, undefined);
  assert.equal(taskEntryBoothCandidates(w12.hall.booths, 'A-04a', w12.hall.numbering).match, undefined);

  const upperProposalHit = findCatalogBoothForProposal(catalog, {
    boothCode: 'A-04A', hallName: null, eventDay: '2026-12-30', boothMatch: null,
  });
  assert.equal(upperProposalHit?.booth.code, 'A-04a');
  assert.equal(upperProposalHit?.hall.id, HALL_E7);

  const lowerProposalHit = findCatalogBoothForProposal(catalog, {
    boothCode: 'a-04B', hallName: null, eventDay: '2026-12-30', boothMatch: null,
  });
  assert.equal(lowerProposalHit?.booth.code, 'a-04b');
  assert.equal(lowerProposalHit?.hall.id, HALL_W12);

  // Joined booth formats across taskEntryBoothCandidates and findCatalogBoothForProposal
  const joinedVariants = [
    'ア49AB',
    'ア-49a・b',
    'ア49a/b',
    'ア49A/B',
    'ア-49a,b',
    'ア-49a+b',
    'ア-49a-b',
    'ア-49a・49b',
  ];
  for (const variant of joinedVariants) {
    const candidate = taskEntryBoothCandidates(e123.hall.booths, variant, e123.hall.numbering);
    assert.equal(candidate.joined?.left.code, 'ア-49a', `taskEntryBoothCandidates(${variant}) left`);
    assert.equal(candidate.joined?.right.code, 'ア-49b', `taskEntryBoothCandidates(${variant}) right`);
    assert.equal(candidate.joined?.code, 'ア-49ab', `taskEntryBoothCandidates(${variant}) code`);

    const resolved = findCatalogBoothForProposal(catalog, {
      boothCode: variant, hallName: null, eventDay: '2026-12-30', boothMatch: null,
    });
    assert.equal(resolved?.booth.code, 'ア-49a', `findCatalogBoothForProposal(${variant}) left`);
    assert.equal(resolved?.joinedPartner?.code, 'ア-49b', `findCatalogBoothForProposal(${variant}) right`);
    assert.equal(resolved?.resolvedCode, 'ア-49ab', `findCatalogBoothForProposal(${variant}) resolvedCode`);
  }

  // Hall-sticky & quote-stripped formats in catalog confirmation resolution
  for (const [rawCode, expectedHallId, expectedLeft, expectedPartner] of [
    ['東ア-49ab', HALL_E123, 'ア-49a', 'ア-49b'],
    ['東地区“ア”49ab', HALL_E123, 'ア-49a', 'ア-49b'],
    ['東7 A-04a', HALL_E7, 'A-04a', undefined],
    ['西め-12b', HALL_W12, 'め-12b', undefined],
    ['東-01', HALL_SP, '東-01', undefined],
  ] as const) {
    const resolved = findCatalogBoothForProposal(catalog, {
      boothCode: rawCode, hallName: null, eventDay: '2026-12-30', boothMatch: null,
    });
    assert.equal(resolved?.hall.id, expectedHallId, `findCatalogBoothForProposal(${rawCode}) hall`);
    assert.equal(resolved?.booth.code, expectedLeft, `findCatalogBoothForProposal(${rawCode}) booth`);
    assert.equal(resolved?.joinedPartner?.code, expectedPartner, `findCatalogBoothForProposal(${rawCode}) partner`);
  }
});

test('Wave J1.2b: lookupCopilotBoothRealtime calls ai_copilot_lookup_booth RPC and degrades gracefully if missing', async () => {
  const rpcCalls: Array<{ fn: string; params: Record<string, unknown> }> = [];
  const makeClient = (outcome: { data: unknown; error: { code?: string; message?: string } | null }) => ({
    auth: {
      async getSession() {
        return { data: { session: { user: { id: USER_ID }, access_token: 'tok-lookup' } }, error: null };
      },
    },
    rpc(fn: string, params: Record<string, unknown> = {}) {
      rpcCalls.push({ fn, params });
      const exec = async () => outcome;
      const req = {
        setHeader() { return req; },
        abortSignal() { return exec(); },
        then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return exec().then(res, rej); },
      };
      return req;
    },
  }) as unknown as SupabaseClient;

  const hitResult = await lookupCopilotBoothRealtime(
    makeClient({
      data: {
        matched: false,
        match: null,
        candidates: [{
          boothId: 'b-e7-a04a',
          joinedBoothId: null,
          hallId: HALL_E7,
          hallName: '東7',
          eventDay: '2026-12-30',
          boothCode: 'A-04a',
          existingBoothName: '70年式悠久機関',
          reason: 'homoglyph',
        }],
      },
      error: null,
    }),
    USER_ID,
    {
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      eventDay: '2026-12-30',
      hallName: '東7',
      boothCode: '東人-04a',
      boothName: '70年式悠久機関',
    },
  );
  assert.equal(rpcCalls.length, 1, 'lookupCopilotBoothRealtime must call ai_copilot_lookup_booth RPC');
  assert.equal(rpcCalls[0]?.fn, 'ai_copilot_lookup_booth');
  assert.equal(rpcCalls[0]?.params.p_booth_code, '東人-04a');
  assert.equal(rpcCalls[0]?.params.p_circle_name, '70年式悠久機関');
  assert.equal(hitResult.match, null);
  assert.equal(hitResult.candidates.length, 1);
  assert.equal(hitResult.candidates[0]?.boothCode, 'A-04a');

  const legacyFallback = await lookupCopilotBoothRealtime(
    makeClient({ data: null, error: { code: 'PGRST202', message: 'function not found' } }),
    USER_ID,
    { teamId: TEAM_ID, eventId: EVENT_ID, boothCode: 'A-04a' },
  );
  assert.deepEqual(legacyFallback, { match: null, candidates: [], unavailable: true });
});

test('Wave J1.2c: PGlite executes database/verify-wave-j1-booth-match.sql end-to-end inside rollback', async () => {
  const db: PGlite = await openFullMigratedDatabase();
  try {
    const sql = readText('database/verify-wave-j1-booth-match.sql');
    const results = await db.exec(sql);
    const verified = results.some(({ rows }) =>
      rows.some(row => (row as { verification?: string }).verification === 'wave_j1_booth_match_verified'),
    );
    assert.equal(verified, true, 'verify-wave-j1-booth-match.sql must reach wave_j1_booth_match_verified');
  } finally {
    await db.close();
  }
});

// ============================================================================
// 3. Hall Prefix Stripping, Anti-Swap & Homoglyph Candidate Rescue (Edge Functions)
// ============================================================================
test('Wave J1.3: anti-swap, hall-sticky stripping, katakana/Latin homoglyph rescue, and mixed circleName cleaning', async () => {
  // Prompt guardrails forbid fusing hall names into boothCode prefix
  assert.match(SOKUBUY_KNOWLEDGE_PROMPT, /circleName/, 'knowledge.ts prompt must explicitly document circleName');
  assert.match(SOKUBUY_KNOWLEDGE_PROMPT, /prefixes|東|西|南/, 'knowledge.ts prompt must warn against hall-name prefix fusion');
  assert.match(buildTweetAiSystemPrompt(), /東|西|南|hall/i, 'tweet-ai-autofill prompt must warn against hall-name prefix fusion');

  // Direct tweet-ai-autofill normalizeParsedDraft checks (online regression + mixed circleName)
  const swappedTweetDraft = normalizeParsedDraft(
    {
      eventDay: '2026-12-30',
      hallId: HALL_E7,
      hallName: '東7',
      boothCode: '70年式悠久機関',
      circleName: '東人-04a',
      products: [{ name: '新刊', referenceUnitPriceMinor: 1000, quantity: 1 }],
    },
    { imageCount: 1, hasUserPurchaseNote: false },
  );
  assert.equal(swappedTweetDraft.circleName, '70年式悠久機関', 'normalizeParsedDraft must swap circleName out of boothCode');
  assert.notEqual(swappedTweetDraft.boothCode, '70年式悠久機関');
  assert.match(swappedTweetDraft.boothCode ?? '', /04a/i);

  const mixedBracketDraft = normalizeParsedDraft(
    {
      boothCode: null,
      circleName: '【ア-49ab】星屑工坊',
      products: [{ name: '新刊', referenceUnitPriceMinor: 1000, quantity: 1 }],
    },
    { imageCount: 0, hasUserPurchaseNote: false },
  );
  assert.equal(mixedBracketDraft.circleName, '星屑工坊');
  assert.match(mixedBracketDraft.boothCode ?? '', /ア-?49ab/i);

  const mixedHallDraft = normalizeParsedDraft(
    {
      boothCode: null,
      circleName: '東7 A-04a 70年式悠久機関',
      products: [{ name: '新刊', referenceUnitPriceMinor: 1000, quantity: 1 }],
    },
    { imageCount: 0, hasUserPurchaseNote: false },
  );
  assert.equal(mixedHallDraft.circleName, '70年式悠久機関');
  assert.match(mixedHallDraft.boothCode ?? '', /A-?04a/i);

  // Copilot Edge Function handler checks with realistic in-memory booth catalog + mock SQL RPC
  type MockBooth = {
    boothId: string;
    joinedBoothId: string | null;
    hallId: string;
    hallName: string;
    eventDay: string;
    boothCode: string;
    existingBoothName: string | null;
  };
  const mockBooths: MockBooth[] = [
    { boothId: 'b-a49', joinedBoothId: 'b-a49b', hallId: HALL_E123, hallName: '東123', eventDay: '2026-12-30', boothCode: 'ア-49ab', existingBoothName: '星屑工坊' },
    { boothId: 'b-A04a', joinedBoothId: null, hallId: HALL_E7, hallName: '東7', eventDay: '2026-12-30', boothCode: 'A-04a', existingBoothName: '70年式悠久機関' },
    { boothId: 'b-me12b', joinedBoothId: null, hallId: HALL_W12, hallName: '西12', eventDay: '2026-12-30', boothCode: 'め-12b', existingBoothName: '月光社' },
    { boothId: 'b-east01', joinedBoothId: null, hallId: HALL_SP, hallName: '特別館', eventDay: '2026-12-30', boothCode: '東-01', existingBoothName: '東屋' },
    { boothId: 'b-si12a', joinedBoothId: null, hallId: HALL_E123, hallName: '東123', eventDay: '2026-12-30', boothCode: 'シ-12a', existingBoothName: 'シのサークル' },
    { boothId: 'b-so05a', joinedBoothId: null, hallId: HALL_E123, hallName: '東123', eventDay: '2026-12-30', boothCode: 'ソ-05a', existingBoothName: 'ソのサークル' },
    { boothId: 'b-ka03a', joinedBoothId: null, hallId: HALL_E123, hallName: '東123', eventDay: '2026-12-30', boothCode: 'カ-03a', existingBoothName: 'カのサークル' },
    { boothId: 'b-e02a', joinedBoothId: null, hallId: HALL_E123, hallName: '東123', eventDay: '2026-12-30', boothCode: 'エ-02a', existingBoothName: 'エのサークル' },
    { boothId: 'b-ta07a', joinedBoothId: null, hallId: HALL_E123, hallName: '東123', eventDay: '2026-12-30', boothCode: 'タ-07a', existingBoothName: 'タのサークル' },
    { boothId: 'b-ha08a', joinedBoothId: null, hallId: HALL_E123, hallName: '東123', eventDay: '2026-12-30', boothCode: 'ハ-08a', existingBoothName: 'ハのサークル' },
  ];

  async function invokeCopilotWithLlmProposals(rawProposals: Array<Record<string, unknown>>) {
    const matchCalls: Array<Record<string, unknown>> = [];
    const service = {
      async rpc(fn: string, params: Record<string, unknown> = {}) {
        if (fn === 'tweet_ai_get_platform_settings') {
          return { data: { enabledModels: ['gemini'], defaultChannelOrder: ['direct'] }, error: null };
        }
        if (fn === 'tweet_ai_resolve_context') {
          return { data: { canUseAi: true, allowVision: true, allowedModels: ['gemini'] }, error: null };
        }
        if (fn === 'tweet_ai_reserve_quota') {
          return { data: { reservationId: RESV_ID, remainingCalls: 50 }, error: null };
        }
        if (fn === 'tweet_ai_finalize_quota') {
          return { data: { reservationId: RESV_ID, status: 'committed' }, error: null };
        }
        if (fn === 'tweet_ai_refund_quota') {
          return { data: { reservationId: RESV_ID, status: 'refunded' }, error: null };
        }
        if (fn === 'tweet_ai_match_booth') {
          matchCalls.push(params);
          const code = String(params.p_booth_code ?? '').trim();
          const circle = String(params.p_circle_name ?? '').trim();
          const norm = code.replace(/\s+/g, '').replace(/[－—–]/g, '-');
          const exact = mockBooths.find(b =>
            b.boothCode === norm || b.boothCode.replace('-', '') === norm.replace('-', ''),
          );
          if (exact) {
            return { data: { matched: true, ...exact, candidates: [] }, error: null };
          }
          const circleHit = circle ? mockBooths.find(b => b.existingBoothName === circle) : undefined;
          return {
            data: {
              matched: false,
              boothId: null,
              joinedBoothId: null,
              hallId: null,
              hallName: null,
              eventDay: null,
              boothCode: null,
              existingBoothName: null,
              candidates: circleHit ? [{ ...circleHit, reason: 'circle_lookup' }] : [],
            },
            error: null,
          };
        }
        return { data: null, error: { code: '42883', message: `Unexpected ${fn}` } };
      },
    };
    const caller = (): CopilotSupabaseLike => ({
      auth: {
        async getUser() {
          return { data: { user: { id: USER_ID, is_anonymous: false } }, error: null };
        },
      },
      async rpc(fn: string) {
        if (fn === 'ai_copilot_read_workspace_summary') {
          return {
            data: {
              teams: [{ id: TEAM_ID, name: 'Alpha' }],
              events: [{
                id: EVENT_ID,
                teamId: TEAM_ID,
                name: 'C109',
                status: 'active',
                canManage: true,
                days: ['2026-12-30'],
              }],
              previewEvents: [],
              activeEvent: {
                teamId: TEAM_ID,
                eventId: EVENT_ID,
                name: 'C109',
                canManage: true,
                halls: [
                  { id: HALL_E7, name: '東7', day: '2026-12-30', prefixes: 'ABCDEFGHIJKLMNOPQRSTUVW'.split('') },
                  { id: HALL_E123, name: '東123', day: '2026-12-30', prefixes: ['ア', 'シ', 'ソ', 'カ', 'エ', 'タ', 'ハ'] },
                  { id: HALL_W12, name: '西12', day: '2026-12-30', prefixes: ['め', 'a', 'b'] },
                  { id: HALL_SP, name: '特別館', day: '2026-12-30', prefixes: ['東'] },
                ],
              },
            },
            error: null,
          };
        }
        return { data: null, error: { code: '42883', message: `Unexpected ${fn}` } };
      },
    });
    const handler = createSokubuyCopilotHandler({
      service,
      caller,
      env: { get: key => (key === 'GEMINI_API_KEY' ? 'fixture-key' : undefined) },
      fetchImpl: async () => Response.json({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                reply: '已生成草稿。',
                navActions: [],
                proposals: rawProposals,
              }),
            }],
          },
        }],
      }),
    });
    const res = await handler(new Request('https://example.test/copilot', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer jwt-token' },
      body: JSON.stringify({
        message: '帮小明记一下品书',
        activeTeamId: TEAM_ID,
        activeEventId: EVENT_ID,
        locale: 'zh-CN',
      }),
    }));
    assert.equal(res.status, 200);
    const body = await res.json() as { proposals: CopilotProposal[] };
    return { proposals: body.proposals, matchCalls };
  }

  // Online regression: swapped boothCode="70年式悠久機関" + boothName="東人-04a" AND circleName="東人-04a"
  const { proposals: swappedProposals, matchCalls: swappedCalls } = await invokeCopilotWithLlmProposals([
    {
      kind: 'task_batch_proposal',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      eventDay: '2026-12-30',
      boothCode: '70年式悠久機関',
      boothName: '東人-04a',
      customerName: '小明',
      priority: 'normal',
      items: [{ itemName: '新刊', quantity: 1, unitPriceMinor: 1000 }],
    },
    {
      kind: 'task_batch_proposal',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      eventDay: '2026-12-30',
      boothCode: '70年式悠久機関',
      circleName: '東人-04a',
      customerName: '小红',
      priority: 'normal',
      items: [{ itemName: '既刊', quantity: 1, unitPriceMinor: 800 }],
    },
  ]);
  assert.equal(swappedProposals.length, 2);
  for (const prop of swappedProposals) {
    assert.equal(prop.boothName, '70年式悠久機関', 'anti-swap must restore circle name into boothName');
    assert.notEqual(prop.boothCode, '70年式悠久機関', 'boothCode must no longer hold the circle name');
    assert.ok(
      prop.boothCandidates?.some(c => c.boothCode === 'A-04a' && c.hallName === '東7'),
      `expected A-04a (東7) in boothCandidates for 東人-04a, got ${JSON.stringify(prop.boothCandidates)}`,
    );
  }
  assert.ok(
    swappedCalls.some(call => call.p_circle_name === '70年式悠久機関'),
    'alignBooth must forward p_circle_name to tweet_ai_match_booth',
  );

  // Hall-sticky formats + legitimate direction-kanji prefix + mixed circleName
  const { proposals: hallProposals } = await invokeCopilotWithLlmProposals([
    {
      kind: 'task_batch_proposal',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      eventDay: '2026-12-30',
      boothCode: '東ア-49ab',
      boothName: '【ア-49ab】星屑工坊',
      customerName: '小明',
      priority: 'normal',
      items: [{ itemName: '新刊', quantity: 1, unitPriceMinor: 1000 }],
    },
    {
      kind: 'task_batch_proposal',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      eventDay: '2026-12-30',
      boothCode: '東7 A-04a',
      circleName: '東7 A-04a 70年式悠久機関',
      customerName: '小明',
      priority: 'normal',
      items: [{ itemName: '画集', quantity: 1, unitPriceMinor: 1500 }],
    },
    {
      kind: 'task_batch_proposal',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      eventDay: '2026-12-30',
      boothCode: '西め-12b',
      boothName: '月光社',
      customerName: '小明',
      priority: 'normal',
      items: [{ itemName: '立牌', quantity: 1, unitPriceMinor: 1200 }],
    },
    {
      kind: 'task_batch_proposal',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      eventDay: '2026-12-30',
      boothCode: '東地区“ア”49ab',
      boothName: '星屑工坊',
      customerName: '小明',
      priority: 'normal',
      items: [{ itemName: '挂画', quantity: 1, unitPriceMinor: 2500 }],
    },
    {
      kind: 'task_batch_proposal',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      eventDay: '2026-12-30',
      boothCode: '東-01',
      boothName: '東屋',
      customerName: '小明',
      priority: 'normal',
      items: [{ itemName: '扇子', quantity: 1, unitPriceMinor: 500 }],
    },
  ]);
  assert.equal(hallProposals[0]?.boothMatch?.matched, true);
  assert.equal(hallProposals[0]?.boothCode, 'ア-49ab');
  assert.equal(hallProposals[0]?.boothName, '星屑工坊');
  assert.equal(hallProposals[1]?.boothMatch?.matched, true);
  assert.equal(hallProposals[1]?.boothCode, 'A-04a');
  assert.equal(hallProposals[1]?.hallName, '東7');
  assert.equal(hallProposals[1]?.boothName, '70年式悠久機関');
  assert.equal(hallProposals[2]?.boothMatch?.matched, true);
  assert.equal(hallProposals[2]?.boothCode, 'め-12b');
  assert.equal(hallProposals[2]?.hallName, '西12');
  assert.equal(hallProposals[3]?.boothMatch?.matched, true);
  assert.equal(hallProposals[3]?.boothCode, 'ア-49ab');
  assert.equal(hallProposals[4]?.boothMatch?.matched, true);
  assert.equal(hallProposals[4]?.boothCode, '東-01', 'legitimate prefix 東 must not be stripped');
  assert.equal(hallProposals[4]?.hallName, '特別館');

  // Katakana homoglyph rescue (シ<->ツ, ソ<->ン, カ<->力, エ<->工, タ<->夕, ハ<->八) without circle name
  const katakanaPairs = [
    ['ツ-12a', 'シ-12a'],
    ['ン-05a', 'ソ-05a'],
    ['力-03a', 'カ-03a'],
    ['工-02a', 'エ-02a'],
    ['夕-07a', 'タ-07a'],
    ['八-08a', 'ハ-08a'],
  ] as const;
  const { proposals: kataProposals } = await invokeCopilotWithLlmProposals(
    katakanaPairs.map(([typo], idx) => ({
      kind: 'task_batch_proposal',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      eventDay: '2026-12-30',
      boothCode: typo,
      boothName: `未知社团${idx}`,
      customerName: '小明',
      priority: 'normal',
      items: [{ itemName: '新刊', quantity: 1, unitPriceMinor: 1000 }],
    })),
  );
  katakanaPairs.forEach(([typo, expected], idx) => {
    const prop = kataProposals[idx];
    assert.ok(
      prop?.boothCandidates?.some(c => c.boothCode === expected),
      `katakana homoglyph ${typo} must derive candidate ${expected}, got ${JSON.stringify(prop?.boothCandidates)}`,
    );
  });
});

// ============================================================================
// 4. Image Resolution Policy (src/lib/copilot-images.ts)
// ============================================================================
test('Wave J1.4: uploadCopilotImages uses maxEdge=2048 & quality=0.86 for 1-2 images and maxEdge=1536 for 3+ images', async () => {
  assert.equal(COPILOT_IMAGE_MAX_EDGE, 1536, 'default COPILOT_IMAGE_MAX_EDGE stays 1536');

  const originalImage = globalThis.Image;
  const originalDocument = globalThis.document;
  const encodes: Array<{ width: number; height: number; type: string; quality: number | undefined }> = [];

  const mockStorageClient = {
    auth: {
      async getSession() {
        return { data: { session: { user: { id: USER_ID }, access_token: 'tok-img' } } };
      },
    },
    storage: {
      from() {
        return {
          setHeader() { return this; },
          async upload() { return { error: null }; },
        };
      },
    },
  } as unknown as SupabaseClient;

  const webpStub = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2, 3, 4]);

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
        toBlob(callback: (blob: Blob | null) => void, type: string, quality?: number) {
          encodes.push({ width: this.width, height: this.height, type, quality });
          callback(new Blob([webpStub], { type: 'image/webp' }));
        },
      }),
    } as unknown as Document;

    // 1 image -> HD 2048 @ quality 0.86
    encodes.length = 0;
    await uploadCopilotImages(mockStorageClient, USER_ID, THREAD_ID, [makeJpegFile(0, 600_000)]);
    assert.equal(encodes.length, 1);
    assert.equal(encodes[0]?.width, 2048, '1 image must encode at maxEdge 2048');
    assert.equal(encodes[0]?.quality, 0.86, '1 image must encode at quality 0.86');

    // 2 images -> HD 2048 @ quality 0.86
    encodes.length = 0;
    await uploadCopilotImages(mockStorageClient, USER_ID, THREAD_ID, [makeJpegFile(0, 600_000), makeJpegFile(1, 600_000)]);
    assert.equal(encodes.length, 2);
    assert.deepEqual(encodes.map(e => e.width), [2048, 2048], '2 images must encode at maxEdge 2048');
    assert.deepEqual(encodes.map(e => e.quality), [0.86, 0.86], '2 images must encode at quality 0.86');

    // 3 images -> standard 1536
    encodes.length = 0;
    await uploadCopilotImages(mockStorageClient, USER_ID, THREAD_ID, [
      makeJpegFile(0, 600_000),
      makeJpegFile(1, 600_000),
      makeJpegFile(2, 600_000),
    ]);
    assert.equal(encodes.length, 3);
    assert.deepEqual(encodes.map(e => e.width), [1536, 1536, 1536], '3+ images must stay at maxEdge 1536');
  } finally {
    globalThis.Image = originalImage;
    globalThis.document = originalDocument;
  }
});

// ============================================================================
// 5. Chat Forward Auto-Detection & Unified Customer Override
// ============================================================================
test('Wave J1.5: QQ/WeChat/LINE/Discord pasted headers auto-detect and overrideCustomerName unifies orders while ignoring taker chatter', () => {
  const qqText = [
    '2026-12-27 14:20:01 小明(10086)',
    '東1 ア-49ab 新刊 ×1 ¥1500',
    '2026-12-27 14:21:00 代购A(20001)',
    '好的收到',
    '2026-12-27 14:22:15 小明(10086)',
    '東7 A-04a 套装 ×2 ¥3000',
  ].join('\n');

  const wechatText = [
    '小明 和 代购A 的聊天记录',
    '小明 14:20',
    '東1 ア-49ab 新刊 ×1',
    '代购A 14:21',
    'OK 没问题',
  ].join('\n');

  const lineText = [
    '2026/12/27(日)',
    '14:20\t小明\t東1 ア-49ab 新刊 ×1 ¥1500',
    '14:21\t代购A\t了解',
    '14:22\t小红\t東7 A-04a 套装 ×2 ¥3000',
  ].join('\n');

  const discordText = [
    'Mika — Today at 14:32',
    '東7 A-04a 新刊 ×1 ¥1000',
    'Taker — Today at 14:33',
    'OK',
    'Sora — 12/27/2026 2:35 PM',
    '西12 め-12b 立牌 ×2 ¥1200',
  ].join('\n');

  // Auto-detection across all 4 platforms in both copilot-chat-import.ts and chat-forward-parser.ts
  for (const [label, sample, expectedKind] of [
    ['QQ', qqText, 'qq'],
    ['WeChat', wechatText, 'wechat'],
    ['LINE', lineText, 'line'],
    ['Discord', discordText, 'discord'],
  ] as const) {
    assert.equal(isLikelyChatForwardText(sample), true, `isLikelyChatForwardText must recognize ${label}`);
    const imported = parseImportedChatContent(sample, { locale: 'zh-CN' });
    assert.equal(imported.sourceKind, expectedKind, `parseImportedChatContent sourceKind for ${label}`);
    assert.ok(imported.messageCount >= 2, `parseImportedChatContent should extract >=2 messages for ${label}`);

    const forwarded = parseChatForward(sample);
    assert.equal(forwarded.recognized, true, `parseChatForward must recognize ${label}`);
    assert.ok(forwarded.messages.length >= 2, `parseChatForward must extract >=2 messages for ${label}`);
  }

  // Without overrideCustomerName -> splits by speaker
  const splitImported = parseImportedChatContent(lineText, { locale: 'zh-CN' });
  assert.equal(splitImported.overrideCustomerName ?? null, null);
  assert.ok(splitImported.senders.includes('小明') && splitImported.senders.includes('小红'));

  // With overrideCustomerName: "小红" -> unified under "小红" & ignores taker chatter
  const unifiedImported = parseImportedChatContent(qqText, { locale: 'zh-CN', overrideCustomerName: '小红' });
  assert.equal(unifiedImported.overrideCustomerName, '小红');
  assert.match(unifiedImported.promptText, /小红/, 'unified promptText must instruct attributing orders to 小红');
  const chatterFilteredOrInstructed =
    !unifiedImported.cleanedText.includes('好的收到')
    || /忽略|确认|回复|无关|口头|ignore|chatter|confirm|確認|返信/iu.test(unifiedImported.promptText);
  assert.equal(
    chatterFilteredOrInstructed,
    true,
    'unified customer import must strip or explicitly instruct ignoring order-taker confirmation chatter',
  );

  // parseChatForward optional options arg (accept either 2nd-arg options or 3rd-arg options convention)
  const parseForwardFlex = parseChatForward as unknown as (
    input: string,
    arg2?: unknown,
    arg3?: unknown,
  ) => ChatForward & { overrideCustomerName?: string | null };
  const candidate2 = parseForwardFlex(qqText, { overrideCustomerName: '小红' });
  const candidate3 = parseForwardFlex(qqText, undefined, { overrideCustomerName: '小红' });
  const unifiedWorks = [candidate2, candidate3].some(res => {
    if (!res.recognized || res.messages.length === 0) return false;
    const allUnified = res.messages.every(m => m.sender === '小红') || res.overrideCustomerName === '小红';
    const droppedChatter = !res.messages.some(m => /^好的收到$/u.test(m.text.trim()));
    return allUnified && droppedChatter;
  });
  assert.equal(
    unifiedWorks,
    true,
    'parseChatForward with overrideCustomerName="小红" must unify sender under 小红 and drop taker confirmation chatter',
  );
});

// ============================================================================
// 6. Bulk Handoff Contract (src/lib/ai-bulk-handoff.ts)
// ============================================================================
test('Wave J1.6: ai-bulk-handoff thresholds and stage/peek/consume/clear lifecycle', () => {
  assert.equal(AI_BULK_HANDOFF_MAX_IMAGES, 20);

  // 1-3 images: no suggestion
  for (const count of [0, 1, 2, 3]) {
    const need = detectBulkHandoffNeed({ text: 'A-04a 新刊', imageCount: count, detectedBoothCount: 1 });
    assert.equal(need.shouldSuggestHandoff, false, `${count} images should not suggest handoff`);
    assert.equal(need.mustHandoff, false, `${count} images should not force handoff`);
  }

  // 4-8 images: suggest only (mustHandoff: false)
  for (const count of [4, 6, 8]) {
    const need = detectBulkHandoffNeed({ text: '', imageCount: count });
    assert.equal(need.shouldSuggestHandoff, true, `${count} images must suggest handoff`);
    assert.equal(need.mustHandoff, false, `${count} images must keep mustHandoff=false`);
    assert.equal(need.reason, 'multi_image');
  }

  // 9-20 images: mustHandoff: true
  for (const count of [9, 15, 20]) {
    const need = detectBulkHandoffNeed({ text: '', imageCount: count });
    assert.equal(need.shouldSuggestHandoff, true, `${count} images must suggest handoff`);
    assert.equal(need.mustHandoff, true, `${count} images must require handoff`);
    assert.equal(need.reason, 'multi_image');
  }

  // Tabular paste, >=4 booths, >=800 chars
  const tsv = '摊位\t商品\t数量\nA-04a\t新刊\t1\nア-49ab\t套装\t2';
  assert.equal(isTabularPasteText(tsv), true);
  assert.equal(detectBulkHandoffNeed({ text: tsv, imageCount: 0 }).reason, 'tabular_paste');
  assert.equal(detectBulkHandoffNeed({ text: 'A-01 B-02 C-03 D-04', imageCount: 0, detectedBoothCount: 4 }).reason, 'many_booths');
  assert.equal(detectBulkHandoffNeed({ text: 'あ'.repeat(800), imageCount: 0, detectedBoothCount: 1 }).reason, 'long_text');

  // Lifecycle: stage -> peek -> mismatched consume -> matching consume -> clear
  clearAiBulkHandoff();
  assert.equal(peekAiBulkHandoff(), null);

  const manyFiles = Array.from({ length: 24 }, (_, idx) => makeJpegFile(idx));
  const staged = stageAiBulkHandoff({
    source: 'copilot_drawer',
    reason: 'multi_image',
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    text: '批量代购',
    files: manyFiles,
    importedChat: null,
    overrideCustomerName: '小红',
  });
  assert.equal(staged.files.length, 20, 'stageAiBulkHandoff must cap files at AI_BULK_HANDOFF_MAX_IMAGES (20)');
  assert.equal(peekAiBulkHandoff()?.id, staged.id);
  assert.equal(consumeAiBulkHandoff('wrong-id'), null);
  assert.equal(peekAiBulkHandoff()?.id, staged.id, 'mismatched consume must not clear staged payload');
  const consumed = consumeAiBulkHandoff(staged.id);
  assert.equal(consumed?.id, staged.id);
  assert.equal(consumed?.overrideCustomerName, '小红');
  assert.equal(peekAiBulkHandoff(), null, 'matching consume must clear staged payload');

  stageAiBulkHandoff({
    source: 'copilot_drawer',
    reason: 'manual',
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    text: 'clear me',
    files: [],
    importedChat: null,
    overrideCustomerName: null,
  });
  clearAiBulkHandoff();
  assert.equal(peekAiBulkHandoff(), null);
});

// ============================================================================
// 7. Copilot UX, Low-Key Chat Import Control, OKLCH CSS & i18n Guardrails
// ============================================================================
test('Wave J1.7: single-button chat paste control, reusable paste component, proposal collapse/verified/candidate chips, OKLCH CSS, and i18n parity', async () => {
  // 7a. OKLCH / token CSS discipline across all three target sheets
  for (const rel of [
    'src/components/copilot/copilot-enhancements.css',
    'src/components/copilot/copilot-drawer.css',
    'src/components/reconciliation/reconciliation-v2.css',
  ]) {
    const css = stripCssComments(readText(rel));
    assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, `${rel} must not contain raw hex colors`);
    assert.doesNotMatch(css, /\b(?:rgba?|hsla?)\s*\(/i, `${rel} must not contain rgb/hsl colors`);
    assert.doesNotMatch(css, /var\(--ui-border\)/, `${rel} must not reference non-existent var(--ui-border)`);
    assert.doesNotMatch(css, /!important/, `${rel} must not use !important`);
  }

  // 7b. Exact i18n key parity, placeholder parity & terminology
  const zhKeys = Object.keys(workspaceCopilotZh).sort();
  assert.deepEqual(Object.keys(workspaceCopilotJa).sort(), zhKeys, 'ja keys must exactly match zh keys');
  assert.deepEqual(Object.keys(workspaceCopilotEn).sort(), zhKeys, 'en keys must exactly match zh keys');
  for (const key of zhKeys) {
    const k = key as keyof typeof workspaceCopilotZh;
    assert.deepEqual(extractPlaceholders(workspaceCopilotJa[k]), extractPlaceholders(workspaceCopilotZh[k]), `ja placeholders for ${key}`);
    assert.deepEqual(extractPlaceholders(workspaceCopilotEn[k]), extractPlaceholders(workspaceCopilotZh[k]), `en placeholders for ${key}`);
    assert.equal(/口令|合言葉/.test(workspaceCopilotZh[k]), false, `forbidden zh-CN term in ${key}`);
    assert.equal(/ブース/.test(workspaceCopilotJa[k]), false, `forbidden ja term ブース in ${key}`);
  }
  assert.ok(Object.values(workspaceCopilotZh).some(v => v.includes('暗号')), 'zh-CN catalog must use 暗号');
  assert.ok(Object.values(workspaceCopilotJa).some(v => v.includes('スペース')), 'ja catalog must use スペース');

  // 7c. Source check: multi-layer menu and chat file upload input removed from CopilotChatImportControl
  const importCtrlSrc = readText('src/components/copilot/CopilotChatImportControl.tsx');
  assert.doesNotMatch(importCtrlSrc, /role=["']menu["']/, 'CopilotChatImportControl must remove role="menu"');
  assert.doesNotMatch(importCtrlSrc, /copilot-import-menu/, 'CopilotChatImportControl must remove copilot-import-menu');
  assert.doesNotMatch(importCtrlSrc, /COPILOT_CHAT_IMPORT_ACCEPT|\.txt,\.html|\.html,\.htm|parseImportedChatFile/, 'CopilotChatImportControl must remove chat file upload (.txt/.json/.html)');
  assert.doesNotMatch(importCtrlSrc, /type=["']file["']/, 'CopilotChatImportControl must not render file upload <input>');

  // 7d. Reusable Chat Paste component exported cleanly under src/components/copilot/ for Wave J2
  const copilotDir = path.join(ROOT, 'src/components/copilot');
  const pasteModuleFiles = fs.readdirSync(copilotDir)
    .filter(name => /\.tsx$/i.test(name) && /paste/i.test(name) && name !== 'CopilotChatImportControl.tsx');
  assert.ok(
    pasteModuleFiles.length >= 1,
    'A dedicated reusable Chat Paste component (e.g. CopilotChatPastePanel.tsx / ChatPasteSheet.tsx) must be exported under src/components/copilot/',
  );
  const pasteModuleRel = `src/components/copilot/${pasteModuleFiles[0]!}`;
  const pasteModuleSrc = readText(pasteModuleRel);
  assert.match(pasteModuleSrc, /export\s+(?:default\s+)?function\s+\w+|export\s+const\s+\w+/);
  assert.match(pasteModuleSrc, /overrideCustomerName/, `${pasteModuleRel} must support unified overrideCustomerName`);

  // 7e. SSR checks across zh-CN / ja / en for CopilotChatImportControl + CopilotProposalCard
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const [i18nMod, importMod, proposalMod, pasteMod] = await Promise.all([
      server.ssrLoadModule('/src/i18n/index.ts') as Promise<typeof import('../src/i18n/index.ts')>,
      server.ssrLoadModule('/src/components/copilot/CopilotChatImportControl.tsx') as Promise<typeof import('../src/components/copilot/CopilotChatImportControl.tsx')>,
      server.ssrLoadModule('/src/components/copilot/CopilotProposalCard.tsx') as Promise<typeof import('../src/components/copilot/CopilotProposalCard.tsx')>,
      server.ssrLoadModule(`/${pasteModuleRel}`) as Promise<Record<string, unknown>>,
    ]);

    const exportedPasteComponent = Object.values(pasteMod).find(v => typeof v === 'function');
    assert.equal(typeof exportedPasteComponent, 'function', `${pasteModuleRel} must export a callable React component`);

    const noop = () => {};
    const noopAsync = async () => {};

    try {
      for (const [locale, expectedLabel] of [
        ['zh-CN', '导入聊天'],
        ['ja', 'チャット貼付'],
        ['en', 'Paste chat'],
      ] as const) {
        i18nMod.setLocale(locale);
        const html = renderToStaticMarkup(createElement(importMod.CopilotChatImportControl as ComponentType<Record<string, unknown>>, {
          text: '',
          imageCount: 0,
          importedChat: null,
          onApplyImportedChat: noop,
          onClearImportedChat: noop,
          onError: noop,
        }));
        assert.match(html, /copilot-import-trigger/, `trigger button required in ${locale}`);
        assert.ok(html.includes(expectedLabel), `CopilotChatImportControl must render "${expectedLabel}" in ${locale}, got: ${html}`);
        assert.doesNotMatch(html, /role="menu"|aria-haspopup="menu"|copilot-import-menu/, `no dropdown menu in ${locale}`);
        assert.doesNotMatch(html, /<input[^>]*type="file"/i, `no file upload input in ${locale}`);
      }

      // Proposal card SSR in zh-CN: collapse/expand toggle, green verified badge (✓ + hall + code), and clickable boothCandidates chips
      i18nMod.setLocale('zh-CN');
      const matchedHtml = renderToStaticMarkup(createElement(proposalMod.CopilotProposalCard, {
        proposal: makeProposal({
          boothCode: 'ア-49ab',
          hallName: '東123',
          boothMatch: {
            matched: true,
            boothId: 'b-a49a',
            joinedBoothId: 'b-a49b',
            hallId: HALL_E123,
            hallName: '東123',
            eventDay: '2026-12-30',
            boothCode: 'ア-49ab',
            existingBoothName: '星屑工坊',
          },
        }),
        status: 'pending',
        executedResult: null,
        events: [{ id: EVENT_ID, teamId: TEAM_ID, name: 'C109', canManage: true, joined: true }],
        hasSourceImages: false,
        onConfirm: noopAsync,
        onDismiss: noopAsync,
      }));
      assert.match(matchedHtml, /<button[^>]*aria-expanded="(?:true|false)"/, 'CopilotProposalCard must render collapse/expand toggle button with aria-expanded');
      assert.ok(
        matchedHtml.includes('東123') && matchedHtml.includes('ア-49ab'),
        'CopilotProposalCard verified badge must display hall and booth code',
      );
      assert.match(
        matchedHtml,
        /✓|已匹配|一致|Matched/,
        'CopilotProposalCard must display green verified badge cue (✓ / 已匹配)',
      );

      const candidatesHtml = renderToStaticMarkup(createElement(proposalMod.CopilotProposalCard, {
        proposal: makeProposal({
          boothCode: '東人-04a',
          boothName: '70年式悠久機関',
          hallName: null,
          boothMatch: null,
          boothCandidates: [
            {
              boothId: 'b-A04a',
              joinedBoothId: null,
              hallId: HALL_E7,
              hallName: '東7',
              eventDay: '2026-12-30',
              boothCode: 'A-04a',
              existingBoothName: '70年式悠久機関',
              reason: 'homoglyph',
            },
          ],
        }),
        status: 'pending',
        executedResult: null,
        events: [{ id: EVENT_ID, teamId: TEAM_ID, name: 'C109', canManage: true, joined: true }],
        hasSourceImages: false,
        onConfirm: noopAsync,
        onDismiss: noopAsync,
      }));
      assert.match(
        candidatesHtml,
        /<button\b[^>]*>[\s\S]*?(?:東7[\s\S]*?A-04a|A-04a[\s\S]*?東7)[\s\S]*?<\/button>/,
        'CopilotProposalCard must render clickable boothCandidates chip buttons showing hall + code',
      );
    } finally {
      i18nMod.setLocale('zh-CN');
    }
  } finally {
    await server.close();
  }
});

// ============================================================================
// 8. KPI Long-Press Drag Anti-Text-Selection (Preserving Mobile Scroll)
// ============================================================================
test('Wave J1.8: KPI strip blocks text selection/drag unconditionally and during hold/drag without breaking pre-hold mobile scrolling', () => {
  const kpiCss = stripCssComments(readText('src/components/reconciliation/reconciliation-v2.css'));
  const baseStripBlocks = [...kpiCss.matchAll(/(?:^|[}\r\n])\s*\.rv2-kpi-strip\s*\{([^}]*)\}/g)];
  assert.ok(baseStripBlocks.length >= 1, 'unconditional .rv2-kpi-strip rule block must exist in reconciliation-v2.css');
  const combinedBaseStrip = baseStripBlocks.map(m => m[1]!).join('\n');

  assert.match(combinedBaseStrip, /\buser-select\s*:\s*none\b/i, '.rv2-kpi-strip must set user-select: none unconditionally');
  assert.match(combinedBaseStrip, /-webkit-user-select\s*:\s*none\b/i, '.rv2-kpi-strip must set -webkit-user-select: none unconditionally');
  assert.match(combinedBaseStrip, /-webkit-touch-callout\s*:\s*none\b/i, '.rv2-kpi-strip must set -webkit-touch-callout: none unconditionally');

  const hookSrc = readText('src/components/reconciliation/useKpiCardReorder.ts');
  const stripSrc = readText('src/components/reconciliation/ReconciliationKpiStrip.tsx');
  const combinedTs = `${hookSrc}\n${stripSrc}`;

  // Intercepts selectstart and dragstart across the full armed-hold + active-drag lifecycle
  assert.match(combinedTs, /selectstart/, 'KPI reorder must intercept selectstart events');
  assert.match(combinedTs, /dragstart|onDragStart/, 'KPI reorder must intercept dragstart events');
  assert.match(hookSrc, /getSelection\s*\(\s*\)\s*\?\.\s*removeAllRanges\s*\(\s*\)/, 'KPI reorder must clear accidental selection ranges');

  // Mobile vertical scrolling preserved: NEVER call preventDefault() on initial pointerdown, and touchmove stays gated behind rectsRef.current
  const beginHoldMatch = hookSrc.match(/const\s+beginHold\s*=\s*\([^)]*\)\s*=>\s*\{([\s\S]*?)setHoldingIndex\s*\(\s*from\s*\)/);
  assert.ok(beginHoldMatch, 'beginHold function must exist in useKpiCardReorder.ts');
  const syncHoldAttach = /addEventListener\s*\(\s*['"]selectstart['"]/.test(beginHoldMatch[1]!)
    && /addEventListener\s*\(\s*['"]dragstart['"]/.test(beginHoldMatch[1]!)
    && /removeEventListener\s*\(\s*['"]selectstart['"]/.test(hookSrc)
    && /removeEventListener\s*\(\s*['"]dragstart['"]/.test(hookSrc);
  const effectHoldAttach = /(?:holdingIndex\s*!==\s*null|holdingIndex\s*!=\s*null|holdingIndex\s*\|\||\barmed\b)[\s\S]{0,400}selectstart|selectstart[\s\S]{0,400}(?:holdingIndex|drag\s*!==\s*null)/.test(hookSrc);
  assert.equal(
    syncHoldAttach || effectHoldAttach,
    true,
    'selectstart/dragstart listeners must be armed during hold (either synchronously in beginHold and cleaned up on end, or via holdingIndex/drag effect)',
  );
  assert.doesNotMatch(
    beginHoldMatch[1]!,
    /\bevent\.preventDefault\s*\(/,
    'beginHold MUST NOT call event.preventDefault() on initial pointerdown (breaks mobile scrolling)',
  );
  assert.match(
    hookSrc,
    /touchmove[\s\S]{0,200}rectsRef\.current|rectsRef\.current[\s\S]{0,200}preventDefault[\s\S]{0,200}touchmove/,
    'touchmove preventDefault MUST remain gated behind rectsRef.current so pre-hold vertical scroll stays native',
  );
});

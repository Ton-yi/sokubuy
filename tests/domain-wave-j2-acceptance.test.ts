import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { generateBoothUnits } from '../src/domain/booths.ts';
import type { EventMapSnapshot, NumberingRule } from '../src/domain/types.ts';
import type { SupportedLocale } from '../src/i18n/index.ts';
import {
  clearAiBulkHandoff,
  consumeAiBulkHandoff,
  matchesBulkHandoffScope,
  peekAiBulkHandoff,
  stageAiBulkHandoff,
  subscribeAiBulkHandoff,
  subscribeAiBulkHandoffConsumed,
  type AiBulkHandoffPayload,
} from '../src/lib/ai-bulk-handoff.ts';
import type { CopilotInvokeResult, CopilotProposal } from '../src/lib/ai-copilot.ts';
import type { TaskEntryBooth, TaskEntryCatalog, TaskEntryHall } from '../src/lib/task-entry.ts';
import type { ManagedTask } from '../src/lib/task-management.ts';
import {
  TASK_BULK_AI_BATCH_SIZE,
  TASK_BULK_AI_MAX_IMAGES,
  chunkLongChatForBulkAi,
  commitTaskBulkAiDraft,
  commitTaskBulkAiDrafts,
  createTaskBulkAiDraft,
  findExistingTaskDuplicates,
  parseTabularBulkOrders,
  runTaskBulkAiParse,
  sliceBulkAiImages,
  type RunTaskBulkAiParseOptions,
  type TaskBulkAiCommitOutcome,
  type TaskBulkAiDraft,
  type TaskBulkAiDraftStatus,
  type TaskBulkAiParseResult,
  type TaskBulkAiRunProgress,
} from '../src/lib/task-ai-bulk.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const readText = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel: string) => fs.existsSync(path.join(ROOT, rel));

const RELEASE_LOG_BASELINE_SHA256 = 'b665ad67c21d0475f52231a349ca593df6b781ba55637cfcbbc0595733e1c1e5';
const LATEST_WAVE_J1_MIGRATION = '20261227190000_booth_match_tolerant_and_circle_lookup.sql';

const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_TEAM_ID = '11111111-1111-4111-8111-111111111199';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_EVENT_ID = '22222222-2222-4222-8222-222222222299';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const EVENT_DAY = '2026-12-30';

const HALL_E123 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa123';
const HALL_E7 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa007';
const HALL_W12 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa012';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type BulkAiParseTestOptions = RunTaskBulkAiParseOptions & {
  invokeBatch?: (input: {
    batchIndex: number;
    totalBatches: number;
    imageOffset: number;
    message: string;
    images: ReadonlyArray<{ mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; dataBase64: string }>;
    activeTeamId: string;
    activeEventId: string;
    locale: SupportedLocale;
    skipHallPrefixes: boolean;
    signal: AbortSignal;
  }) => Promise<CopilotInvokeResult>;
  encodeFile?: (
    file: File,
    options: { maxEdge: number; quality?: number; preferWebp: boolean; targetBytes: number },
    signal: AbortSignal,
  ) => Promise<{ mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; dataBase64: string }>;
};

const runBulkParseWithHooks = runTaskBulkAiParse as (options: BulkAiParseTestOptions) => Promise<TaskBulkAiParseResult>;

function lineCount(src: string): number {
  return src.trimEnd().split(/\r?\n/).length;
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, ' ');
}

function extractPlaceholders(value: string): string[] {
  return [...value.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(match => match[1]!).sort();
}

function extractFunctionBody(src: string, signaturePattern: RegExp): string | null {
  const match = signaturePattern.exec(src);
  if (!match) return null;
  const openBrace = src.indexOf('{', match.index + match[0].length - 1);
  if (openBrace < 0) return null;
  let depth = 0;
  for (let i = openBrace; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(openBrace + 1, i);
    }
  }
  return null;
}

function makePngFile(index: number): File {
  // Append distinct trailing padding bytes so each file produces a unique upload fingerprint.
  const bytes = Buffer.concat([ONE_PIXEL_PNG, Buffer.alloc(index + 1, index & 0xff)]);
  return new File([bytes], `catalog-${index}.png`, { type: 'image/png' });
}

function makeProposal(overrides: Partial<CopilotProposal> = {}): CopilotProposal {
  return {
    kind: 'task_batch_proposal',
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    eventName: 'C109',
    eventDay: EVENT_DAY,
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

function makeManagedTask(overrides: {
  taskId: string;
  boothCode: string;
  customerName: string;
  itemName: string;
  quantityRequested?: number;
  hallName?: string;
  eventDay?: string | null;
  resultStatus?: ManagedTask['row']['resultStatus'];
}): ManagedTask {
  const resultStatus = overrides.resultStatus ?? 'not_recorded';
  const executionStatus = resultStatus === 'not_recorded' ? 'assigned' : 'done';
  return {
    row: {
      taskId: overrides.taskId,
      taskVersion: '1',
      requestId: `req-${overrides.taskId}`,
      eventMapId: 'map-e123',
      eventBoothId: `booth-${overrides.taskId}`,
      eventDay: overrides.eventDay ?? EVENT_DAY,
      venueName: '東京ビッグサイト',
      hallName: overrides.hallName ?? '東123',
      boothCode: overrides.boothCode,
      customerRef: `cust-${overrides.customerName}`,
      customerName: overrides.customerName,
      itemName: overrides.itemName,
      quantityRequested: overrides.quantityRequested ?? 1,
      unitLabel: '件',
      maxUnitPriceMinor: null,
      referenceUnitPriceMinor: 1500,
      priority: 'normal',
      note: null,
      boothCustomerNote: null,
      boothURL: null,
      executionStatus,
      resultStatus,
    },
    state: {
      taskId: overrides.taskId,
      version: '1',
      executionStatus,
      resultStatus,
      provisional: null,
      purchase: null,
    },
  };
}

function buildHallFixture(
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
    boothName: null,
    catalogImages: [],
    existingProducts: [],
  }));
  const hall: TaskEntryHall = {
    id: hallId,
    day: EVENT_DAY,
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

function buildFixtureCatalog(canAdd = true): TaskEntryCatalog {
  const e123 = buildHallFixture(HALL_E123, '東123', [
    { id: 'c-a49', prefix: 'ア', number: 49, split: 'double' },
  ]);
  const e7 = buildHallFixture(HALL_E7, '東7', [
    { id: 'c-A04', prefix: 'A', number: 4, split: 'double' },
    { id: 'c-B01', prefix: 'B', number: 1, split: 'double' },
  ]);
  const w12 = buildHallFixture(HALL_W12, '西12', [
    { id: 'c-lower-a04', prefix: 'a', number: 4, split: 'double' },
  ]);
  return {
    days: [EVENT_DAY],
    halls: [e123.hall, e7.hall, w12.hall],
    customers: ['小明', '小红', '小刚'],
    canAdd,
  };
}

type SubmittedTaskEntryAdd = {
  teamId: string;
  eventId: string;
  operationId: string;
  command: {
    boothId: string;
    joinedBoothId?: string;
    boothName?: string;
    customerName: string;
    priority: string;
    boothNote?: { text: string; version: string | null; images: string[] };
    items: Array<{ taskId: string; name: string; quantity: number; images: string[] }>;
  };
};

function createCommitMockClient(options: {
  catalog?: TaskEntryCatalog;
  failTaskEntryAddAttempts?: number;
} = {}) {
  const catalog = options.catalog ?? buildFixtureCatalog(true);
  const rpcCalls: string[] = [];
  const submitted: SubmittedTaskEntryAdd[] = [];
  const uploadedPaths: string[] = [];
  let catalogLoads = 0;
  let taskEntryAddAttempts = 0;

  const client = {
    supabaseUrl: 'https://fixture.invalid',
    auth: {
      async getSession() {
        return { data: { session: { user: { id: USER_ID }, access_token: 'tok-wave-j2' } }, error: null };
      },
    },
    functions: {
      async invoke(_name: string, { body }: { body: { action: string; items?: Array<{ path: string; byteSize: number }> } }) {
        if (body.action === 'prepare_upload_batch') {
          const items = body.items ?? [];
          for (const item of items) uploadedPaths.push(item.path);
          return { data: { items: items.map(() => ({ mode: 'already_exists' })) }, error: null };
        }
        return { data: null, error: { message: `Unexpected functions action ${body.action}` } };
      },
    },
    rpc(fn: string, params: Record<string, unknown> = {}) {
      const execute = async () => {
        rpcCalls.push(fn);
        if (fn === 'task_entry_catalog_sparse') {
          return { data: null, error: { code: 'PGRST202', message: 'function not found' }, status: 404 };
        }
        if (fn === 'task_entry_catalog') {
          catalogLoads += 1;
          return { data: catalog, error: null, status: 200 };
        }
        if (fn === 'task_entry_add') {
          taskEntryAddAttempts += 1;
          const entry: SubmittedTaskEntryAdd = {
            teamId: String(params.p_team_id),
            eventId: String(params.p_event_id),
            operationId: String(params.p_operation_id),
            command: params.p_command as SubmittedTaskEntryAdd['command'],
          };
          submitted.push(entry);
          if (taskEntryAddAttempts <= (options.failTaskEntryAddAttempts ?? 0)) {
            return { data: null, error: { code: '57P01', message: 'transient backend failure' }, status: 503 };
          }
          const taskIds = entry.command.items.map(item => item.taskId);
          return { data: { taskIds }, error: null, status: 200 };
        }
        return { data: null, error: { code: '42883', message: `Unexpected RPC ${fn}` }, status: 400 };
      };
      const req = {
        setHeader() { return req; },
        abortSignal(signal: AbortSignal) {
          if (signal.aborted) return Promise.reject(signal.reason ?? new Error('Aborted'));
          return execute();
        },
        then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
          return execute().then(resolve, reject);
        },
      };
      return req;
    },
  } as unknown as SupabaseClient;

  return {
    client,
    rpcCalls,
    submitted,
    uploadedPaths,
    getCatalogLoads: () => catalogLoads,
  };
}

// ============================================================================
// 1. Freeze, Hot-Table & Lazy-Split Red-Lines (Wave J2.1)
// ============================================================================
test('Wave J2.1: version/release-log stay frozen, #field hot tables stay untouched, and TaskBulkAiModal stays React.lazy-split', () => {
  const pkg = JSON.parse(readText('package.json')) as { version?: string };
  assert.equal(pkg.version, '0.8.0', 'package.json version MUST stay frozen at 0.8.0');
  const lock = JSON.parse(readText('package-lock.json')) as { version?: string; packages?: Record<string, { version?: string }> };
  assert.equal(lock.version, '0.8.0', 'package-lock.json version MUST stay frozen at 0.8.0');
  assert.equal(lock.packages?.['']?.version, '0.8.0', 'package-lock.json root package version MUST stay frozen at 0.8.0');

  const releaseLogNormalized = readText('docs/release-log.md').replace(/\r\n/g, '\n');
  const releaseLogSha = crypto.createHash('sha256').update(releaseLogNormalized, 'utf8').digest('hex');
  assert.equal(
    releaseLogSha,
    RELEASE_LOG_BASELINE_SHA256,
    'docs/release-log.md MUST remain untouched vs v0.8.0 freeze baseline',
  );
  const firstReleaseRow = releaseLogNormalized
    .split('\n')
    .find(line => /^\| v\d+\.\d+\.\d+ \|/.test(line));
  assert.match(firstReleaseRow ?? '', /^\| v0\.8\.0 \|/, 'docs/release-log.md top release entry MUST remain v0.8.0');

  // Guard: no Wave J2 / bulk AI SQL migration may alter #field hot tables or RPCs
  const migrationsDir = path.join(ROOT, 'supabase/migrations');
  const waveJ2Migrations = fs.readdirSync(migrationsDir)
    .filter(name => name.endsWith('.sql') && /(?:wave[_-]?j2|bulk[_-]?ai)/i.test(name))
    .sort();
  assert.equal(waveJ2Migrations.length, 0, 'Wave J2 requires zero new SQL migrations');
  const forbiddenHotTablePattern = /\b(?:booth_tasks|purchase_records|field_snapshot|get_event_field_map)\b/i;
  for (const file of waveJ2Migrations) {
    const stripped = stripSqlComments(fs.readFileSync(path.join(migrationsDir, file), 'utf8'));
    assert.doesNotMatch(stripped, forbiddenHotTablePattern, `${file} MUST NOT touch #field hot tables/RPCs`);
  }

  // Lazy-split host contract
  const hostRel = 'src/components/task-management/useTaskBulkAiHost.tsx';
  assert.equal(exists(hostRel), true, `${hostRel} must exist`);
  const hostSrc = readText(hostRel);
  assert.ok(lineCount(hostSrc) <= 160, `${hostRel} must stay <= 160 lines (got ${lineCount(hostSrc)})`);
  assert.match(
    hostSrc,
    /(?:React\.)?lazy\(\(\)\s*=>\s*import\(['"]\.\/TaskBulkAiModal(?:\.tsx)?['"]\)\)/,
    'useTaskBulkAiHost.tsx MUST load TaskBulkAiModal via React.lazy(() => import(\'./TaskBulkAiModal.tsx\'))',
  );
  assert.match(hostSrc, /RouteErrorBoundary/, 'useTaskBulkAiHost.tsx must wrap lazy modal in RouteErrorBoundary');
  assert.match(hostSrc, /Suspense/, 'useTaskBulkAiHost.tsx must wrap lazy modal in Suspense');
  assert.match(hostSrc, /subscribeAiBulkHandoff/, 'useTaskBulkAiHost.tsx must subscribe to live handoffs');
  assert.match(hostSrc, /peekAiBulkHandoff/, 'useTaskBulkAiHost.tsx must inspect staged handoff on readiness');
  assert.match(hostSrc, /matchesBulkHandoffScope/, 'useTaskBulkAiHost.tsx must validate handoff (teamId, eventId) scope');
  assert.match(hostSrc, /consumeAiBulkHandoff/, 'useTaskBulkAiHost.tsx must consume matched handoff payload');

  // TaskManagementPage & EnvironmentPage must NOT statically import TaskBulkAiModal
  const taskPageSrc = readText('src/components/TaskManagementPage.tsx');
  assert.doesNotMatch(
    taskPageSrc,
    /import\s+(?!type\b)[^;\n]*TaskBulkAiModal/,
    'TaskManagementPage.tsx MUST NOT statically import TaskBulkAiModal',
  );
  assert.match(
    taskPageSrc,
    /useTaskBulkAiHost/,
    'TaskManagementPage.tsx must integrate useTaskBulkAiHost',
  );

  const envPageSrc = readText('src/components/EnvironmentPage.tsx');
  assert.doesNotMatch(
    envPageSrc,
    /import\s+(?!type\b)[^;\n]*TaskBulkAiModal/,
    'EnvironmentPage.tsx MUST NOT statically import TaskBulkAiModal',
  );
});

// ============================================================================
// 2. Bulk Handoff Pub/Sub & Non-Destructive Copilot Consumption (Wave J2.2)
// ============================================================================
test('Wave J2.2: bulk handoff pub/sub wakes live Tasks host, isolates scope, and CopilotDrawer clears draft ONLY after consumption', () => {
  clearAiBulkHandoff();
  try {
    // 2a. subscribeAiBulkHandoff notifies immediately (and isolates listener exceptions)
    const stagedEvents: AiBulkHandoffPayload[] = [];
    const unsubThrowing = subscribeAiBulkHandoff(() => {
      throw new Error('simulated listener fault');
    });
    const unsubStaged = subscribeAiBulkHandoff(payload => {
      stagedEvents.push(payload);
    });

    const staged = stageAiBulkHandoff({
      source: 'copilot_drawer',
      reason: 'multi_image',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      text: '帮我识别品书',
      files: [makePngFile(0), makePngFile(1)],
      importedChat: null,
      overrideCustomerName: '小红',
    });
    assert.equal(stagedEvents.length, 1, 'subscribeAiBulkHandoff must notify immediately on stageAiBulkHandoff');
    assert.equal(stagedEvents[0]?.id, staged.id);
    assert.equal(stagedEvents[0]?.files.length, 2);
    assert.equal(stagedEvents[0]?.overrideCustomerName, '小红');

    unsubThrowing();
    unsubStaged();
    stageAiBulkHandoff({
      source: 'copilot_drawer',
      reason: 'manual',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      text: 'second',
      files: [],
      importedChat: null,
      overrideCustomerName: null,
    });
    assert.equal(stagedEvents.length, 1, 'unsubscribed listener must no longer receive stage events');

    // 2b. matchesBulkHandoffScope exact + wildcard nulls + cross-team/event rejection
    assert.equal(matchesBulkHandoffScope({ teamId: TEAM_ID, eventId: EVENT_ID }, { teamId: TEAM_ID, eventId: EVENT_ID }), true);
    assert.equal(matchesBulkHandoffScope({ teamId: null, eventId: null }, { teamId: TEAM_ID, eventId: EVENT_ID }), true);
    assert.equal(matchesBulkHandoffScope({ teamId: TEAM_ID, eventId: null }, { teamId: TEAM_ID, eventId: EVENT_ID }), true);
    assert.equal(matchesBulkHandoffScope({ teamId: null, eventId: EVENT_ID }, { teamId: TEAM_ID, eventId: EVENT_ID }), true);
    assert.equal(matchesBulkHandoffScope({ teamId: OTHER_TEAM_ID, eventId: EVENT_ID }, { teamId: TEAM_ID, eventId: EVENT_ID }), false);
    assert.equal(matchesBulkHandoffScope({ teamId: TEAM_ID, eventId: OTHER_EVENT_ID }, { teamId: TEAM_ID, eventId: EVENT_ID }), false);
    assert.equal(matchesBulkHandoffScope({ teamId: OTHER_TEAM_ID, eventId: null }, { teamId: TEAM_ID, eventId: EVENT_ID }), false);
    assert.equal(matchesBulkHandoffScope({ teamId: null, eventId: OTHER_EVENT_ID }, { teamId: TEAM_ID, eventId: EVENT_ID }), false);

    // 2c. subscribeAiBulkHandoffConsumed fires ONLY upon matching consumeAiBulkHandoff
    clearAiBulkHandoff();
    const consumedEvents: AiBulkHandoffPayload[] = [];
    const unsubConsumed = subscribeAiBulkHandoffConsumed(payload => {
      consumedEvents.push(payload);
    });

    const p1 = stageAiBulkHandoff({
      source: 'copilot_drawer',
      reason: 'tabular_paste',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      text: 'A-04a\t新刊\t1',
      files: [],
      importedChat: null,
      overrideCustomerName: null,
    });
    assert.equal(consumedEvents.length, 0, 'stageAiBulkHandoff must NOT fire consumed listeners');
    assert.equal(peekAiBulkHandoff()?.id, p1.id);
    assert.equal(consumedEvents.length, 0, 'peekAiBulkHandoff must NOT fire consumed listeners');
    assert.equal(consumeAiBulkHandoff('wrong-id'), null);
    assert.equal(consumedEvents.length, 0, 'mismatched consumeAiBulkHandoff must NOT fire consumed listeners');
    clearAiBulkHandoff();
    assert.equal(consumedEvents.length, 0, 'clearAiBulkHandoff without consume must NOT fire consumed listeners');

    const p2 = stageAiBulkHandoff({
      source: 'copilot_drawer',
      reason: 'many_booths',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      text: 'multi booth',
      files: [makePngFile(2)],
      importedChat: null,
      overrideCustomerName: '小明',
    });
    const taken = consumeAiBulkHandoff(p2.id);
    assert.equal(taken?.id, p2.id);
    assert.equal(consumedEvents.length, 1, 'matching consumeAiBulkHandoff must fire consumed listener once');
    assert.equal(consumedEvents[0]?.id, p2.id);
    assert.equal(consumeAiBulkHandoff(p2.id), null);
    assert.equal(consumedEvents.length, 1, 'second consumeAiBulkHandoff must not re-fire consumed listener');

    // Synchronous already-open consumption cycle (Tasks page already mounted when user clicks handoff)
    const unsubLiveHost = subscribeAiBulkHandoff(incoming => {
      if (matchesBulkHandoffScope(incoming, { teamId: TEAM_ID, eventId: EVENT_ID })) {
        consumeAiBulkHandoff(incoming.id);
      }
    });
    const p3 = stageAiBulkHandoff({
      source: 'copilot_drawer',
      reason: 'multi_image',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      text: 'live tasks host',
      files: [makePngFile(3)],
      importedChat: null,
      overrideCustomerName: null,
    });
    assert.equal(peekAiBulkHandoff(), null, 'already-open live host must synchronously consume staged payload');
    assert.equal(consumedEvents.length, 2, 'synchronous consumption must still notify consumed listeners');
    assert.equal(consumedEvents[1]?.id, p3.id);
    unsubLiveHost();
    unsubConsumed();

    // 2d. CopilotDrawer.tsx clears composer draft ONLY after handoff consumption is confirmed
    const drawerSrc = readText('src/components/copilot/CopilotDrawer.tsx');
    assert.ok(lineCount(drawerSrc) <= 400, `CopilotDrawer.tsx must stay <= 400 lines (got ${lineCount(drawerSrc)})`);
    assert.match(
      drawerSrc,
      /\bsubscribeAiBulkHandoffConsumed\s*\(/,
      'CopilotDrawer.tsx MUST subscribe to subscribeAiBulkHandoffConsumed to clear draft only after consumption',
    );
    const handoffBody = extractFunctionBody(drawerSrc, /function\s+handleBulkHandoff\s*\([^)]*\)/);
    assert.ok(handoffBody, 'handleBulkHandoff function must exist in CopilotDrawer.tsx');
    assert.match(
      handoffBody,
      /=\s*stageAiBulkHandoff\s*\(/,
      'handleBulkHandoff must capture the staged handoff payload/ID to match consumption confirmation',
    );
    // Any draft clearing in handleBulkHandoff must be gated on confirmed synchronous consumption (never blind)
    const clearsDirectlyInHandoff = /\bsetText\s*\(\s*['"]{2}\s*\)|\bsetImages\s*\(\s*\[\s*\]\s*\)|\bsetImportedChat\s*\(\s*null\s*\)/.test(handoffBody);
    if (clearsDirectlyInHandoff) {
      assert.match(
        handoffBody,
        /peekAiBulkHandoff\s*\(\s*\)|consumed/i,
        'handleBulkHandoff must NEVER clear composer draft blindly before consumption is confirmed',
      );
    }
  } finally {
    clearAiBulkHandoff();
  }
});

// ============================================================================
// 3. Zero-Quota Deterministic Tabular Parser (Wave J2.3)
// ============================================================================
test('Wave J2.3: parseTabularBulkOrders handles TSV/Markdown/CSV (zh/ja/en), preserves prefix case, groups booths, and honors overrideCustomerName', () => {
  const defaults = {
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    eventName: 'C109',
    defaultDay: EVENT_DAY,
  };

  // 3a. Excel TSV with Chinese headers + tolerant trailing suffix folding + strict prefix case preservation + same booth+customer grouping
  const zhTsv = [
    '摊位号\t社团\t客户\t商品\t数量\t单价\t展厅\t日期\t备注',
    'ア49AB\t星屑工坊\t小明\t新刊套装\t×2\t¥1,500\t東123\t2026-12-30\t先买限定',
    'ア-49ab\t星屑工坊\t小明\t亚克力立牌\t1\t1200円\t東123\t2026-12-30\t',
    'A-04A\t70年式悠久機関\t小红\t画集\t1\t無料\t東7\t2026-12-30\t',
    'a-04B\t小写的社团\t小红\t既刊\t3本\t800\t西12\t2026-12-30\t',
  ].join('\n');

  const tsvRes = parseTabularBulkOrders(zhTsv, defaults);
  assert.equal(tsvRes.recognized, true, 'Chinese-header Excel TSV must be recognized');
  assert.equal(tsvRes.proposals.length, 3, 'Same booth+customer (ア49AB & ア-49ab for 小明) must group into 1 proposal; A-04a & a-04b stay distinct');

  const grouped = tsvRes.proposals.find(p => p.boothCode === 'ア-49ab');
  assert.ok(grouped, 'ア49AB must normalize trailing suffix to ア-49ab');
  assert.equal(grouped.teamId, TEAM_ID);
  assert.equal(grouped.eventId, EVENT_ID);
  assert.equal(grouped.boothName, '星屑工坊');
  assert.equal(grouped.customerName, '小明');
  assert.equal(grouped.hallName, '東123');
  assert.equal(grouped.eventDay, EVENT_DAY);
  assert.match(grouped.orderNote ?? '', /先买限定/);
  assert.equal(grouped.items.length, 2, 'Grouped proposal must contain both items');
  assert.equal(grouped.items[0]?.itemName, '新刊套装');
  assert.equal(grouped.items[0]?.quantity, 2);
  assert.equal(grouped.items[0]?.unitPriceMinor, 1500);
  assert.equal(grouped.items[1]?.itemName, '亚克力立牌');
  assert.equal(grouped.items[1]?.quantity, 1);
  assert.equal(grouped.items[1]?.unitPriceMinor, 1200);

  const upperA = tsvRes.proposals.find(p => p.boothCode === 'A-04a');
  const lowerA = tsvRes.proposals.find(p => p.boothCode === 'a-04b');
  assert.ok(upperA, 'A-04A must fold trailing suffix to A-04a while preserving uppercase prefix A');
  assert.ok(lowerA, 'a-04B must fold trailing suffix to a-04b while preserving lowercase prefix a');
  assert.equal(upperA.items[0]?.unitPriceMinor, 0, '無料 must parse to 0');
  assert.equal(lowerA.items[0]?.quantity, 3, '3本 must parse to quantity 3');
  assert.equal(lowerA.items[0]?.unitPriceMinor, 800);

  // 3b. Markdown pipe table with Japanese headers: A-04a vs a-04a for the SAME customer MUST NOT merge
  const jaPipe = [
    '| スペース | サークル | 依頼者 | 頒布物 | 数量 | 単価 | ホール | 開催日 | メモ |',
    '| --- | --- | --- | --- | ---: | ---: | --- | --- | --- |',
    '| A-04A | 70年式悠久機関 | 太郎 | 新刊セット | 1 | 1500円 | 東7 | 2026-12-30 | 優先 |',
    '| a-04A | 小文字サークル | 太郎 | 既刊 | 2 | 500円 | 西12 | 2026-12-30 |  |',
  ].join('\n');

  const pipeRes = parseTabularBulkOrders(jaPipe, defaults);
  assert.equal(pipeRes.recognized, true, 'Japanese-header Markdown pipe table must be recognized');
  assert.equal(pipeRes.proposals.length, 2, 'A-04a and a-04a MUST remain separate proposals even for the same customer');
  assert.deepEqual(
    pipeRes.proposals.map(p => p.boothCode),
    ['A-04a', 'a-04a'],
    'Prefix case MUST be preserved while trailing suffix folds to lowercase',
  );
  assert.equal(pipeRes.proposals[0]?.customerName, '太郎');
  assert.equal(pipeRes.proposals[0]?.items[0]?.unitPriceMinor, 1500);
  assert.equal(pipeRes.proposals[1]?.items[0]?.quantity, 2);

  // 3c. CSV with English headers (including quoted comma-price and blank price)
  const enCsv = [
    'Booth,Circle,Customer,Item,Qty,Price,Hall,Date,Note',
    'A-04A,70s Lab,Alice,Art Book,2,"1,500",East 7,2026-12-30,Early',
    'B-01a,Star Club,Bob,Poster,1,,East 7,2026-12-30,',
  ].join('\n');

  const csvRes = parseTabularBulkOrders(enCsv, defaults);
  assert.equal(csvRes.recognized, true, 'English-header CSV must be recognized');
  assert.equal(csvRes.proposals.length, 2);
  assert.equal(csvRes.proposals[0]?.boothCode, 'A-04a');
  assert.equal(csvRes.proposals[0]?.customerName, 'Alice');
  assert.equal(csvRes.proposals[0]?.items[0]?.itemName, 'Art Book');
  assert.equal(csvRes.proposals[0]?.items[0]?.quantity, 2);
  assert.equal(csvRes.proposals[0]?.items[0]?.unitPriceMinor, 1500);
  assert.equal(csvRes.proposals[1]?.boothCode, 'B-01a');
  assert.equal(csvRes.proposals[1]?.items[0]?.unitPriceMinor, null);

  // 3d. overrideCustomerName overrides customer column & merges same-booth rows under the overridden customer
  const overrideTsv = [
    '摊位号\t社团\t客户\t商品\t数量\t单价',
    'ア49AB\t星屑工坊\t小明\t新刊\t1\t1000',
    'ア-49ab\t星屑工坊\t小红\t立牌\t2\t1200',
    'A-04A\t70年式悠久機関\t小刚\t画集\t1\t2000',
  ].join('\n');
  const overrideRes = parseTabularBulkOrders(overrideTsv, {
    ...defaults,
    overrideCustomerName: '统一客户',
  });
  assert.equal(overrideRes.recognized, true);
  assert.equal(overrideRes.proposals.length, 2, 'Same-booth rows must merge once overrideCustomerName unifies customer');
  assert.equal(overrideRes.proposals.every(p => p.customerName === '统一客户'), true);
  const mergedBooth = overrideRes.proposals.find(p => p.boothCode === 'ア-49ab');
  assert.equal(mergedBooth?.items.length, 2);

  // 3e. Non-tabular plain sentence is cleanly ignored
  const plainRes = parseTabularBulkOrders('明天记得去东7 A-04a帮我买新刊一本和立牌一个', defaults);
  assert.equal(plainRes.recognized, false);
  assert.equal(plainRes.proposals.length, 0);
});

// ============================================================================
// 4. Long Chat Chunking & 1–20 Image Progressive Batch Engine (Wave J2.4)
// ============================================================================
test('Wave J2.4: chunkLongChatForBulkAi, sliceBulkAiImages (1..20 + 21 throw), and runTaskBulkAiParse HD policy, progress, remapping, partial failure & abort', async () => {
  assert.equal(TASK_BULK_AI_MAX_IMAGES, 20);
  assert.equal(TASK_BULK_AI_BATCH_SIZE, 3);

  // 4a. chunkLongChatForBulkAi splits a 15,000+ char multi-booth chat along line boundaries without dropping trailing booths
  const chatLines = Array.from({ length: 230 }, (_, idx) => {
    const num = String(idx + 1).padStart(3, '0');
    return `2026-12-27 14:${String(idx % 60).padStart(2, '0')} 客户${idx % 5}: 東7 A-${num}a 社团编号${num} 新刊套装与限定特典周边一式 ×1 ¥1500 备注务必尽早去排`;
  });
  const trailingBoothLine = '2026-12-27 18:59 尾单客户: 西12 Z-99b 最终尾摊限定全套 ×2 ¥9800';
  chatLines.push(trailingBoothLine);
  const longChat = chatLines.join('\n');
  assert.ok(longChat.length > 15_000, `fixture chat must exceed 15,000 chars (got ${longChat.length})`);

  const chunks = chunkLongChatForBulkAi(longChat, 6400);
  assert.ok(chunks.length >= 3, `15,000+ char chat must split into >= 3 chunks (got ${chunks.length})`);
  for (const chunk of chunks) {
    assert.ok(chunk.length > 0 && chunk.length <= 6400, `each chunk must fit within 6400 chars (got ${chunk.length})`);
  }
  const reassembledLines = chunks.flatMap(chunk => chunk.split('\n').filter(Boolean));
  assert.equal(reassembledLines.length, chatLines.length, 'chunkLongChatForBulkAi must never break lines mid-sentence or drop lines');
  assert.equal(reassembledLines[0], chatLines[0]);
  assert.equal(reassembledLines.at(-1), trailingBoothLine, 'trailing booth line must never be dropped');
  assert.ok(chunks.at(-1)?.includes(trailingBoothLine), 'final chunk must contain the trailing booth');

  // 4b. sliceBulkAiImages distributes 1..20 cleanly (<= 3 per batch) and throws RangeError for 21
  for (let count = 1; count <= 20; count++) {
    const files = Array.from({ length: count }, (_, idx) => makePngFile(idx));
    const slices = sliceBulkAiImages(files);
    assert.equal(slices.length, Math.ceil(count / 3), `count=${count} batch count`);
    let expectedOffset = 0;
    for (let i = 0; i < slices.length; i++) {
      const slice = slices[i]!;
      assert.equal(slice.batchIndex, i);
      assert.equal(slice.totalBatches, slices.length);
      assert.equal(slice.imageOffset, expectedOffset);
      assert.ok(slice.files.length >= 1 && slice.files.length <= 3, `count=${count} batch ${i} size <= 3`);
      expectedOffset += slice.files.length;
    }
    assert.equal(expectedOffset, count, `count=${count} total files preserved`);
    if (count >= 4) {
      assert.ok(slices.at(-1)!.files.length >= 2, `count=${count} must avoid a lone final image`);
    }
  }
  assert.deepEqual(sliceBulkAiImages(Array.from({ length: 4 }, (_, i) => makePngFile(i))).map(s => s.files.length), [2, 2]);
  assert.deepEqual(sliceBulkAiImages(Array.from({ length: 7 }, (_, i) => makePngFile(i))).map(s => s.files.length), [3, 2, 2]);
  assert.throws(
    () => sliceBulkAiImages(Array.from({ length: 21 }, (_, i) => makePngFile(i))),
    RangeError,
    'sliceBulkAiImages MUST throw RangeError when given 21 images',
  );

  // Stub client (never called when invokeBatch + encodeFile hooks are injected)
  const stubClient = {} as SupabaseClient;
  const dummyInline = { mimeType: 'image/webp' as const, dataBase64: ONE_PIXEL_PNG.toString('base64') };

  // 4c. Image resolution policy: 1–2 images -> maxEdge=2048 & quality=0.86; 3+ images -> maxEdge=1536
  for (const [count, expectedEdge, expectedQuality] of [
    [1, 2048, 0.86],
    [2, 2048, 0.86],
    [3, 1536, undefined],
  ] as const) {
    const encodedCalls: Array<{ maxEdge: number; quality?: number }> = [];
    const controller = new AbortController();
    const res = await runBulkParseWithHooks({
      client: stubClient,
      userId: USER_ID,
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      locale: 'zh-CN',
      text: '',
      files: Array.from({ length: count }, (_, idx) => makePngFile(idx)),
      signal: controller.signal,
      encodeFile: async (_file, opts) => {
        encodedCalls.push({ maxEdge: opts.maxEdge, quality: opts.quality });
        return dummyInline;
      },
      invokeBatch: async () => ({ reply: 'ok', navActions: [], proposal: null, proposals: [] }),
    });
    assert.equal(res.aborted, false);
    assert.equal(encodedCalls.length, count, `count=${count} must encode every image`);
    for (const call of encodedCalls) {
      assert.equal(call.maxEdge, expectedEdge, `count=${count} maxEdge must be ${expectedEdge}`);
      if (expectedQuality !== undefined) {
        assert.equal(call.quality, expectedQuality, `count=${count} quality must be ${expectedQuality}`);
      }
    }
  }

  // 4d. 7 images -> 3 batches with monotonic progress, progressive onBatchDrafts, accurate imageIndices & item.imageIndex/cropBox offset remapping
  const sevenFiles = Array.from({ length: 7 }, (_, idx) => makePngFile(idx));
  const progressEvents: TaskBulkAiRunProgress[] = [];
  const progressiveBatches: TaskBulkAiDraft[][] = [];
  const invokeInputs: Array<{ batchIndex: number; totalBatches: number; imageOffset: number; imageCount: number }> = [];

  const sevenResult = await runBulkParseWithHooks({
    client: stubClient,
    userId: USER_ID,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    eventName: 'C109',
    defaultDay: EVENT_DAY,
    locale: 'zh-CN',
    text: '品书批量识图测试',
    files: sevenFiles,
    signal: new AbortController().signal,
    onProgress: event => progressEvents.push({ ...event }),
    onBatchDrafts: drafts => progressiveBatches.push(drafts),
    encodeFile: async () => dummyInline,
    invokeBatch: async input => {
      invokeInputs.push({
        batchIndex: input.batchIndex,
        totalBatches: input.totalBatches,
        imageOffset: input.imageOffset,
        imageCount: input.images.length,
      });
      const specs = [
        {
          boothCode: 'A-01a',
          imageIndices: [0, 2],
          itemImageIndex: 2,
          cropBox: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 },
        },
        {
          boothCode: 'B-02a',
          imageIndices: [1],
          itemImageIndex: 1,
          cropBox: { x: 0.2, y: 0.2, width: 0.4, height: 0.4 },
        },
        {
          boothCode: 'C-03a',
          imageIndices: [0, 1],
          itemImageIndex: 1,
          cropBox: { x: 0.5, y: 0.1, width: 0.2, height: 0.3 },
        },
      ] as const;
      const spec = specs[input.batchIndex]!;
      const proposal = makeProposal({
        boothCode: spec.boothCode,
        imageIndices: [...spec.imageIndices],
        items: [{
          itemName: `商品-${spec.boothCode}`,
          quantity: 1,
          unitPriceMinor: 1000,
          imageIndex: spec.itemImageIndex,
          cropBox: spec.cropBox,
        }],
      });
      return { reply: 'ok', navActions: [], proposal, proposals: [proposal] };
    },
  });

  assert.deepEqual(invokeInputs, [
    { batchIndex: 0, totalBatches: 3, imageOffset: 0, imageCount: 3 },
    { batchIndex: 1, totalBatches: 3, imageOffset: 3, imageCount: 2 },
    { batchIndex: 2, totalBatches: 3, imageOffset: 5, imageCount: 2 },
  ]);
  assert.equal(sevenResult.totalBatches, 3);
  assert.equal(sevenResult.completedBatches, 3);
  assert.equal(sevenResult.aborted, false);
  assert.equal(sevenResult.failedBatches.length, 0);
  assert.equal(sevenResult.drafts.length, 3);
  assert.equal(progressiveBatches.length, 3, 'onBatchDrafts must fire progressively per completed batch');

  // Monotonic progress checks
  assert.ok(progressEvents.length >= 3, 'onProgress must emit multi-stage progress events');
  for (let i = 1; i < progressEvents.length; i++) {
    assert.ok(
      progressEvents[i]!.percent >= progressEvents[i - 1]!.percent,
      `progress percent must be monotonic (${progressEvents[i - 1]!.percent} -> ${progressEvents[i]!.percent})`,
    );
  }
  assert.equal(progressEvents.at(-1)?.stage, 'done');
  assert.equal(progressEvents.at(-1)?.percent, 100);

  // Offset remapping checks (offsets 0, 3, 5)
  assert.deepEqual(sevenResult.drafts[0]?.proposal.imageIndices, [0, 2]);
  assert.equal(sevenResult.drafts[0]?.proposal.items[0]?.imageIndex, 2);
  assert.deepEqual(sevenResult.drafts[0]?.proposal.items[0]?.cropBox, { x: 0.1, y: 0.2, width: 0.3, height: 0.4 });

  assert.deepEqual(sevenResult.drafts[1]?.proposal.imageIndices, [4], 'batch 1 local index 1 + offset 3 must remap to 4');
  assert.equal(sevenResult.drafts[1]?.proposal.items[0]?.imageIndex, 4, 'batch 1 crop item imageIndex must remap to 4');
  assert.deepEqual(sevenResult.drafts[1]?.proposal.items[0]?.cropBox, { x: 0.2, y: 0.2, width: 0.4, height: 0.4 });

  assert.deepEqual(sevenResult.drafts[2]?.proposal.imageIndices, [5, 6], 'batch 2 local indices [0,1] + offset 5 must remap to [5,6]');
  assert.equal(sevenResult.drafts[2]?.proposal.items[0]?.imageIndex, 6, 'batch 2 crop item imageIndex must remap to 6');
  assert.deepEqual(sevenResult.drafts[2]?.proposal.items[0]?.cropBox, { x: 0.5, y: 0.1, width: 0.2, height: 0.3 });

  // 4e. Partial-batch failure preservation
  const partialResult = await runBulkParseWithHooks({
    client: stubClient,
    userId: USER_ID,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    locale: 'zh-CN',
    text: '',
    files: sevenFiles,
    signal: new AbortController().signal,
    encodeFile: async () => dummyInline,
    invokeBatch: async input => {
      if (input.batchIndex === 1) throw new Error('RATE_LIMITED');
      const proposal = makeProposal({ boothCode: input.batchIndex === 0 ? 'A-01a' : 'C-03a' });
      return { reply: 'ok', navActions: [], proposal, proposals: [proposal] };
    },
  });
  assert.equal(partialResult.aborted, false);
  assert.equal(partialResult.totalBatches, 3);
  assert.equal(partialResult.completedBatches, 2);
  assert.equal(partialResult.failedBatches.length, 1);
  assert.equal(partialResult.failedBatches[0]?.batchIndex, 1);
  assert.ok(partialResult.failedBatches[0]?.error.length, 'failedBatches must record error message');
  assert.deepEqual(
    partialResult.drafts.map(d => d.proposal.boothCode),
    ['A-01a', 'C-03a'],
    'earlier and later successful batches must be preserved when a middle batch fails',
  );

  // 4f. Clean AbortSignal cancellation
  const abortController = new AbortController();
  const invokedBeforeAbort: number[] = [];
  const abortResult = await runBulkParseWithHooks({
    client: stubClient,
    userId: USER_ID,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    locale: 'zh-CN',
    text: '',
    files: sevenFiles,
    signal: abortController.signal,
    encodeFile: async () => dummyInline,
    invokeBatch: async input => {
      invokedBeforeAbort.push(input.batchIndex);
      if (input.batchIndex === 0) {
        const proposal = makeProposal({ boothCode: 'A-01a' });
        abortController.abort();
        return { reply: 'ok', navActions: [], proposal, proposals: [proposal] };
      }
      throw new Error('batch after abort should never succeed');
    },
  });
  assert.equal(abortResult.aborted, true, 'AbortSignal cancellation must report aborted=true');
  assert.equal(abortResult.completedBatches, 1);
  assert.deepEqual(invokedBeforeAbort, [0], 'subsequent batches must not run after AbortSignal aborts');
  assert.equal(abortResult.drafts.length, 1, 'drafts completed prior to abort must be preserved');
});

// ============================================================================
// 5. Duplicate Detection & Idempotent Direct task_entry_add Commit (Wave J2.5)
// ============================================================================
test('Wave J2.5: findExistingTaskDuplicates respects tolerant suffix & prefix case, and direct task_entry_add commit preserves operationId & deduplicates booth catalog images', async () => {
  // 5a. Duplicate detection
  const existingTasks: ManagedTask[] = [
    makeManagedTask({ taskId: 't-kata', boothCode: 'ア-49ab', customerName: '小明', itemName: '新刊套装', quantityRequested: 1 }),
    makeManagedTask({ taskId: 't-upper', boothCode: 'A-04a', customerName: '小红', itemName: '画集', quantityRequested: 2, hallName: '東7' }),
    makeManagedTask({ taskId: 't-lower', boothCode: 'a-04a', customerName: '小红', itemName: '画集', quantityRequested: 1, hallName: '西12' }),
    makeManagedTask({ taskId: 't-cancelled', boothCode: 'B-01a', customerName: '小明', itemName: '已取消商品', resultStatus: 'cancelled' }),
  ];

  const kataHits = findExistingTaskDuplicates(
    makeProposal({ boothCode: 'ア49AB', customerName: ' 小明 ', items: [{ itemName: '新刊套装', quantity: 1, unitPriceMinor: 1500 }] }),
    existingTasks,
  );
  assert.equal(kataHits.length, 1, 'tolerant booth ア49AB must match existing ア-49ab');
  assert.equal(kataHits[0]?.taskId, 't-kata');

  const upperHits = findExistingTaskDuplicates(
    makeProposal({ boothCode: 'A-04A', hallName: '東7', customerName: '小红', items: [{ itemName: '画集', quantity: 1, unitPriceMinor: 1000 }] }),
    existingTasks,
  );
  assert.deepEqual(upperHits.map(h => h.taskId), ['t-upper'], 'A-04A must match ONLY uppercase A-04a, NEVER lowercase a-04a');

  const lowerHits = findExistingTaskDuplicates(
    makeProposal({ boothCode: 'a-04A', hallName: '西12', customerName: '小红', items: [{ itemName: '画集', quantity: 1, unitPriceMinor: 1000 }] }),
    existingTasks,
  );
  assert.deepEqual(lowerHits.map(h => h.taskId), ['t-lower'], 'a-04A must match ONLY lowercase a-04a, NEVER uppercase A-04a');

  const differentCustomerHits = findExistingTaskDuplicates(
    makeProposal({ boothCode: 'A-04a', customerName: '小刚', items: [{ itemName: '画集', quantity: 1, unitPriceMinor: 1000 }] }),
    existingTasks,
  );
  assert.equal(differentCustomerHits.length, 0, 'different customer must not flag duplicate');

  const cancelledHits = findExistingTaskDuplicates(
    makeProposal({ boothCode: 'B-01a', customerName: '小明', items: [{ itemName: '已取消商品', quantity: 1, unitPriceMinor: 500 }] }),
    existingTasks,
  );
  assert.equal(cancelledHits.length, 0, 'cancelled tasks must not flag duplicate');

  // 5b. createTaskBulkAiDraft assigns stable UUID operationId & computes duplicates
  const draftJoined = createTaskBulkAiDraft(
    makeProposal({ boothCode: 'ア49AB', customerName: '小明', items: [{ itemName: '新刊套装', quantity: 1, unitPriceMinor: 1500 }] }),
    { sourceKind: 'tabular', existingTasks, hasSourceImages: false },
  );
  assert.match(draftJoined.operationId, UUID_RE, 'draft.operationId must be a valid UUID');
  assert.equal(draftJoined.status, 'pending');
  assert.equal(draftJoined.duplicates.length, 1);

  // 5c. commitTaskBulkAiDraft resolves tolerant booth, uses direct task_entry_add, and reuses exact operationId on retry
  const retryMock = createCommitMockClient({ failTaskEntryAddAttempts: 1 });
  const sharedCatalogs = new Map<string, TaskEntryCatalog>();
  await assert.rejects(
    commitTaskBulkAiDraft({
      client: retryMock.client,
      userId: USER_ID,
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      draft: draftJoined,
      catalogs: sharedCatalogs,
    }),
  );
  const receipt = await commitTaskBulkAiDraft({
    client: retryMock.client,
    userId: USER_ID,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    draft: draftJoined,
    catalogs: sharedCatalogs,
  });
  assert.equal(receipt.boothCode, 'ア-49ab', 'tolerant ア49AB must resolve to joined booth ア-49ab');
  assert.equal(receipt.customerName, '小明');
  assert.equal(receipt.itemCount, 1);
  assert.equal(receipt.taskIds.length, 1);
  assert.equal(retryMock.submitted.length, 2, 'attempt 1 + retry attempt 2 must both reach task_entry_add');
  assert.equal(retryMock.submitted[0]?.operationId, draftJoined.operationId);
  assert.equal(retryMock.submitted[1]?.operationId, draftJoined.operationId, 'retrying a failed draft MUST reuse the exact same operationId');
  assert.deepEqual(
    retryMock.submitted[1]?.command.items.map(i => i.taskId),
    retryMock.submitted[0]?.command.items.map(i => i.taskId),
    'retrying with the same operationId must produce deterministic taskIds',
  );
  assert.equal(retryMock.rpcCalls.includes('ai_copilot_claim_proposal_execution'), false, 'bulk commit must write task_entry_add directly without Copilot claim lease');
  assert.equal(retryMock.rpcCalls.includes('ai_copilot_commit_batch'), false, 'bulk commit must use task_entry_add directly');

  // Read-only catalog rejection
  const readonlyMock = createCommitMockClient({ catalog: buildFixtureCatalog(false) });
  await assert.rejects(
    commitTaskBulkAiDraft({
      client: readonlyMock.client,
      userId: USER_ID,
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      draft: draftJoined,
    }),
    /NO_PERMISSION/,
    'read-only catalog must reject with NO_PERMISSION',
  );
  assert.equal(readonlyMock.submitted.length, 0);

  // 5d. commitTaskBulkAiDrafts: shared catalog cache, per-draft failure isolation, and same-booth catalog image dedup
  const batchMock = createCommitMockClient();
  const sourceFiles = [makePngFile(0)];
  const draftA = createTaskBulkAiDraft(
    makeProposal({
      hallName: '東7',
      boothCode: 'A-04a',
      boothName: '70年式悠久機関',
      customerName: '小明',
      imageIndices: [0],
      items: [{ itemName: '新刊', quantity: 1, unitPriceMinor: 1000 }],
    }),
    { sourceKind: 'ai_batch', hasSourceImages: true },
  );
  const draftBad = createTaskBulkAiDraft(
    makeProposal({
      hallName: '東7',
      boothCode: 'Z-99z',
      boothName: '不存在摊位',
      customerName: '小红',
      items: [{ itemName: '既刊', quantity: 1, unitPriceMinor: 800 }],
    }),
    { sourceKind: 'ai_batch', hasSourceImages: false },
  );
  const draftASibling = createTaskBulkAiDraft(
    makeProposal({
      hallName: '東7',
      boothCode: 'A-04a',
      boothName: '70年式悠久機関',
      customerName: '小刚',
      imageIndices: [0],
      items: [{ itemName: '挂画', quantity: 2, unitPriceMinor: 2500 }],
    }),
    { sourceKind: 'ai_batch', hasSourceImages: true },
  );
  draftA.attachCatalogImages = true;
  draftASibling.attachCatalogImages = true;

  const statusLog: Array<{ draftId: string; status: TaskBulkAiDraftStatus }> = [];
  const outcomes: TaskBulkAiCommitOutcome[] = await commitTaskBulkAiDrafts({
    client: batchMock.client,
    userId: USER_ID,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    drafts: [draftA, draftBad, draftASibling],
    sourceFiles,
    onDraftStatus: (draftId, status) => statusLog.push({ draftId, status }),
  });

  assert.equal(batchMock.getCatalogLoads(), 1, 'commitTaskBulkAiDrafts must cache catalog across the entire batch');
  assert.equal(outcomes.length, 3);
  assert.equal(outcomes[0]?.status, 'saved');
  assert.equal(outcomes[1]?.status, 'error', 'invalid booth draft must fail cleanly without aborting valid siblings');
  if (outcomes[1]?.status === 'error') {
    assert.match(outcomes[1].error, /BOOTH_NOT_FOUND/);
  }
  assert.equal(outcomes[2]?.status, 'saved', 'valid sibling draft after a failed draft MUST still commit');
  assert.ok(statusLog.some(e => e.draftId === draftA.id && e.status === 'saved'));
  assert.ok(statusLog.some(e => e.draftId === draftBad.id && e.status === 'error'));
  assert.ok(statusLog.some(e => e.draftId === draftASibling.id && e.status === 'saved'));

  assert.equal(batchMock.submitted.length, 2, 'only the 2 valid drafts should submit task_entry_add');
  assert.equal(batchMock.submitted[0]?.operationId, draftA.operationId);
  assert.equal(batchMock.submitted[1]?.operationId, draftASibling.operationId);
  assert.equal(
    batchMock.submitted[0]?.command.boothNote?.images?.length,
    1,
    'first draft targeting A-04a must attach its catalog image',
  );
  assert.equal(
    batchMock.submitted[1]?.command.boothNote?.images?.length ?? 0,
    0,
    'second draft targeting the SAME booth A-04a must deduplicate catalog image uploads',
  );
  assert.equal(batchMock.uploadedPaths.length, 1, 'catalog image for A-04a must be uploaded only ONCE across both drafts');
});

// ============================================================================
// 6. UI Reuse, Embedded Image Input, OKLCH CSS & i18n Parity (Wave J2.6)
// ============================================================================
test('Wave J2.6: TaskBulkAiModal/DraftCard reuse J1 components, embed image upload without dropzone, enforce OKLCH CSS & trilingual i18n parity', async () => {
  // 6a. Source checks on TaskBulkAiModal.tsx
  const modalRel = 'src/components/task-management/TaskBulkAiModal.tsx';
  assert.equal(exists(modalRel), true, `${modalRel} must exist`);
  const modalSrc = readText(modalRel);
  assert.ok(lineCount(modalSrc) <= 380, `${modalRel} must stay <= 380 lines (got ${lineCount(modalSrc)})`);
  assert.match(
    modalSrc,
    /import\s+[^;]*\bCopilotChatPastePanel\b[^;]*from\s+['"]\.\.\/copilot\/CopilotChatPastePanel(?:\.tsx)?['"]/,
    'TaskBulkAiModal.tsx must directly import Wave J1 CopilotChatPastePanel',
  );
  assert.match(modalSrc, /<CopilotChatPastePanel\b/, 'TaskBulkAiModal.tsx must mount <CopilotChatPastePanel />');
  assert.doesNotMatch(
    modalSrc,
    /\bdropzone\b|upload-box|file-drop-zone/i,
    'TaskBulkAiModal.tsx must NOT use a standalone dropzone box (must embed image upload inside intake box)',
  );
  assert.match(modalSrc, /ImagePlus|ImageIcon/, 'TaskBulkAiModal.tsx must embed the ImagePlus upload icon button inside the intake box');
  assert.match(modalSrc, /type=["']file["']/, 'TaskBulkAiModal.tsx must pair the embedded upload button with a hidden file input');
  assert.match(modalSrc, /onDrop\s*=/, 'TaskBulkAiModal.tsx intake box must handle drag-and-drop');
  assert.match(modalSrc, /onDragOver\s*=/, 'TaskBulkAiModal.tsx intake box must handle dragover');
  assert.match(modalSrc, /onPaste\s*=/, 'TaskBulkAiModal.tsx intake box must handle clipboard image paste');
  assert.match(modalSrc, /TASK_BULK_AI_MAX_IMAGES/, 'TaskBulkAiModal.tsx must enforce TASK_BULK_AI_MAX_IMAGES (20)');

  // 6b. Source checks on TaskBulkAiDraftCard.tsx
  const cardRel = 'src/components/task-management/TaskBulkAiDraftCard.tsx';
  assert.equal(exists(cardRel), true, `${cardRel} must exist`);
  const cardSrc = readText(cardRel);
  assert.ok(lineCount(cardSrc) <= 350, `${cardRel} must stay <= 350 lines (got ${lineCount(cardSrc)})`);
  assert.match(
    cardSrc,
    /import\s+[^;]*\bCopilotBoothVerifyBar\b[^;]*from\s+['"]\.\.\/copilot\/CopilotBoothVerifyBar(?:\.tsx)?['"]/,
    'TaskBulkAiDraftCard.tsx must directly import Wave J1 CopilotBoothVerifyBar',
  );
  assert.match(cardSrc, /\bCopilotBoothCode\b/, 'TaskBulkAiDraftCard.tsx must import & mount Wave J1 CopilotBoothCode');
  assert.match(cardSrc, /<CopilotBoothVerifyBar\b/, 'TaskBulkAiDraftCard.tsx must mount <CopilotBoothVerifyBar />');
  assert.match(cardSrc, /<CopilotBoothCode\b/, 'TaskBulkAiDraftCard.tsx must mount <CopilotBoothCode />');

  // 6c. Source check on TaskToolbarMoreMenu.tsx Bulk AI entry
  const menuRel = 'src/components/task-management/TaskToolbarMoreMenu.tsx';
  const menuSrc = readText(menuRel);
  assert.match(
    menuSrc,
    /bulk[-_]?ai|onOpenBulkAi|onOpenTaskBulkAi/i,
    'TaskToolbarMoreMenu.tsx must expose the Bulk AI workbench menu item',
  );

  // 6d. Strict OKLCH / token CSS discipline on task-bulk-ai.css
  const cssRel = 'src/components/task-management/task-bulk-ai.css';
  assert.equal(exists(cssRel), true, `${cssRel} must exist`);
  const css = stripCssComments(readText(cssRel));
  assert.ok(css.trim().length > 0, `${cssRel} must not be empty`);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, `${cssRel} must not contain raw hex colors`);
  assert.doesNotMatch(css, /\b(?:rgba?|hsla?)\s*\(/i, `${cssRel} must not contain rgb/rgba/hsl/hsla colors`);
  assert.doesNotMatch(css, /!important/, `${cssRel} must not use !important`);
  assert.doesNotMatch(css, /var\(--ui-border\)/, `${cssRel} must not reference non-existent var(--ui-border)`);

  // 6e. Trilingual i18n parity + forbidden term checks + registration in src/i18n/tasks.ts
  const i18nFiles = [
    ['zh', 'src/i18n/tasks-bulk-ai-zh.ts'],
    ['ja', 'src/i18n/tasks-bulk-ai-ja.ts'],
    ['en', 'src/i18n/tasks-bulk-ai-en.ts'],
  ] as const;
  for (const [, rel] of i18nFiles) {
    assert.equal(exists(rel), true, `${rel} must exist`);
  }
  const loadDict = async (rel: string): Promise<Record<string, string>> => {
    const mod = await import(pathToFileURL(path.join(ROOT, rel)).href) as Record<string, unknown>;
    const dict = Object.values(mod).find(v => v && typeof v === 'object' && !Array.isArray(v));
    assert.ok(dict, `${rel} must export an i18n message dictionary object`);
    return dict as Record<string, string>;
  };
  const [zhDict, jaDict, enDict] = await Promise.all([
    loadDict(i18nFiles[0][1]),
    loadDict(i18nFiles[1][1]),
    loadDict(i18nFiles[2][1]),
  ]);

  const zhKeys = Object.keys(zhDict).sort();
  assert.ok(zhKeys.length > 0, 'tasks-bulk-ai-zh.ts must define non-empty message keys');
  assert.deepEqual(Object.keys(jaDict).sort(), zhKeys, 'tasks-bulk-ai-ja.ts keys must exactly match zh');
  assert.deepEqual(Object.keys(enDict).sort(), zhKeys, 'tasks-bulk-ai-en.ts keys must exactly match zh');

  for (const key of zhKeys) {
    assert.ok(zhDict[key]!.trim().length > 0, `empty zh value for ${key}`);
    assert.ok(jaDict[key]!.trim().length > 0, `empty ja value for ${key}`);
    assert.ok(enDict[key]!.trim().length > 0, `empty en value for ${key}`);
    assert.deepEqual(extractPlaceholders(jaDict[key]!), extractPlaceholders(zhDict[key]!), `ja placeholders mismatch for ${key}`);
    assert.deepEqual(extractPlaceholders(enDict[key]!), extractPlaceholders(zhDict[key]!), `en placeholders mismatch for ${key}`);
    assert.equal(/口令|合言葉/.test(zhDict[key]!), false, `forbidden zh-CN term (口令/合言葉) in ${key}`);
    assert.equal(/ブース/.test(jaDict[key]!), false, `forbidden ja term (ブース) in ${key}`);
  }

  // Verify every bulk-ai key is registered in src/i18n/tasks.ts
  const tasksI18nSrc = readText('src/i18n/tasks.ts');
  assert.match(tasksI18nSrc, /tasks-bulk-ai-zh\.ts/, 'src/i18n/tasks.ts must import tasks-bulk-ai-zh.ts');
  assert.match(tasksI18nSrc, /tasks-bulk-ai-ja\.ts/, 'src/i18n/tasks.ts must import tasks-bulk-ai-ja.ts');
  assert.match(tasksI18nSrc, /tasks-bulk-ai-en\.ts/, 'src/i18n/tasks.ts must import tasks-bulk-ai-en.ts');
  const tasksI18nMod = await import(pathToFileURL(path.join(ROOT, 'src/i18n/tasks.ts')).href) as {
    tasksZh: Record<string, string>;
    tasksJa: Record<string, string>;
    tasksEn: Record<string, string>;
  };
  for (const key of zhKeys) {
    assert.equal(tasksI18nMod.tasksZh[key], zhDict[key], `tasksZh missing/mismatched key ${key}`);
    assert.equal(tasksI18nMod.tasksJa[key], jaDict[key], `tasksJa missing/mismatched key ${key}`);
    assert.equal(tasksI18nMod.tasksEn[key], enDict[key], `tasksEn missing/mismatched key ${key}`);
  }

  // 6f. Vite SSR checks on TaskBulkAiDraftCard & TaskToolbarMoreMenu
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const [i18nMod, cardMod, menuMod] = await Promise.all([
      server.ssrLoadModule('/src/i18n/index.ts') as Promise<typeof import('../src/i18n/index.ts')>,
      server.ssrLoadModule('/src/components/task-management/TaskBulkAiDraftCard.tsx') as Promise<Record<string, unknown>>,
      server.ssrLoadModule('/src/components/task-management/TaskToolbarMoreMenu.tsx') as Promise<Record<string, unknown>>,
    ]);

    const DraftCard = (cardMod.TaskBulkAiDraftCard ?? cardMod.default) as ComponentType<Record<string, unknown>> | undefined;
    assert.equal(typeof DraftCard, 'function', 'TaskBulkAiDraftCard.tsx must export a callable React component');

    const MoreMenuComp = (menuMod.default ?? menuMod.TaskToolbarMoreMenu) as ComponentType<Record<string, unknown>> | undefined;
    assert.equal(typeof MoreMenuComp, 'function', 'TaskToolbarMoreMenu.tsx must export a callable React component');

    const noop = () => {};
    const noopAsync = async () => {};

    try {
      i18nMod.setLocale('zh-CN');

      // Smoke render TaskToolbarMoreMenu
      const menuHtml = renderToStaticMarkup(createElement(MoreMenuComp!, {
        scene: 'crisp',
        isMobile: false,
        writable: true,
        hasCatalog: true,
        onExportExcel: noop,
        onImportExcel: noop,
        onOpenBulkAi: noop,
        onOpenTaskBulkAi: noop,
      }));
      assert.match(menuHtml, /task-management-more-btn/, 'TaskToolbarMoreMenu must render trigger cleanly in SSR');

      // Render DraftCard with green matched booth + duplicate warning
      const matchedDraft: TaskBulkAiDraft = {
        id: 'draft-matched-1',
        operationId: '66666666-6666-4666-8666-666666666666',
        status: 'pending',
        attachCatalogImages: false,
        sourceKind: 'tabular',
        duplicates: [{
          taskId: 't-dup-1',
          boothCode: 'ア-49ab',
          customerName: '小明',
          itemName: '新刊套装',
          quantityRequested: 1,
        }],
        proposal: makeProposal({
          boothCode: 'ア-49ab',
          hallName: '東123',
          boothMatch: {
            matched: true,
            boothId: 'b-a49a',
            joinedBoothId: 'b-a49b',
            hallId: HALL_E123,
            hallName: '東123',
            eventDay: EVENT_DAY,
            boothCode: 'ア-49ab',
            existingBoothName: '星屑工坊',
          },
        }),
      };

      const sharedCardProps = {
        index: 0,
        indexLabel: '#1',
        days: [EVENT_DAY],
        eventDays: [EVENT_DAY],
        priorityMode: 'three_tier',
        scene: 'crisp',
        hasSourceImages: false,
        defaultExpanded: true,
        expanded: true,
        busy: false,
        disabled: false,
        onChange: noop,
        onUpdate: noop,
        onProposalChange: noop,
        onToggleCatalogImages: noop,
        onToggleExpand: noop,
        onCommit: noopAsync,
        onConfirm: noopAsync,
        onSave: noopAsync,
        onDismiss: noop,
        onRemove: noop,
      };

      const matchedHtml = renderToStaticMarkup(createElement(DraftCard!, {
        ...sharedCardProps,
        draft: matchedDraft,
      }));
      assert.match(
        matchedHtml,
        /<button[^>]*aria-expanded="(?:true|false)"/,
        'TaskBulkAiDraftCard must render collapse/expand toggle button with aria-expanded',
      );
      assert.ok(
        matchedHtml.includes('東123') && matchedHtml.includes('ア-49ab'),
        'TaskBulkAiDraftCard matched badge must display hall and booth code',
      );
      assert.match(
        matchedHtml,
        /copilot-verify__badge|✓|已匹配|一致|Matched/,
        'TaskBulkAiDraftCard must render green matched badge via CopilotBoothVerifyBar',
      );
      assert.match(
        matchedHtml,
        /已有|重复|同类|duplicate|重複/i,
        'TaskBulkAiDraftCard must render duplicate warning badge when draft.duplicates is non-empty',
      );

      // Render DraftCard with clickable booth candidate chips
      const candidateDraft: TaskBulkAiDraft = {
        id: 'draft-cand-1',
        operationId: '77777777-7777-4777-8777-777777777777',
        status: 'pending',
        attachCatalogImages: false,
        sourceKind: 'ai_batch',
        duplicates: [],
        proposal: makeProposal({
          boothCode: '東人-04a',
          boothName: '70年式悠久機関',
          hallName: null,
          boothMatch: null,
          boothCandidates: [{
            boothId: 'b-A04a',
            joinedBoothId: null,
            hallId: HALL_E7,
            hallName: '東7',
            eventDay: EVENT_DAY,
            boothCode: 'A-04a',
            existingBoothName: '70年式悠久機関',
            reason: 'homoglyph',
          }],
        }),
      };

      const candidateHtml = renderToStaticMarkup(createElement(DraftCard!, {
        ...sharedCardProps,
        draft: candidateDraft,
      }));
      assert.match(
        candidateHtml,
        /<button\b[^>]*>[\s\S]*?(?:東7[\s\S]*?A-04a|A-04a[\s\S]*?東7)[\s\S]*?<\/button>/,
        'TaskBulkAiDraftCard must render clickable booth candidate chip buttons showing hall + code',
      );
    } finally {
      i18nMod.setLocale('zh-CN');
    }
  } finally {
    await server.close();
  }
});

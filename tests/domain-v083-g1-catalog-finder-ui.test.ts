import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { workspaceV083G1Zh } from '../src/i18n/workspace-v083-g1-zh.ts';
import { workspaceV083G1Ja } from '../src/i18n/workspace-v083-g1-ja.ts';
import { workspaceV083G1En } from '../src/i18n/workspace-v083-g1-en.ts';
import { tasksCatalogFinderZh } from '../src/i18n/tasks-catalog-finder-zh.ts';
import { tasksCatalogFinderJa } from '../src/i18n/tasks-catalog-finder-ja.ts';
import { tasksCatalogFinderEn } from '../src/i18n/tasks-catalog-finder-en.ts';
import {
  buildCatalogFinderDraft,
  collectMissingCatalogBooths,
  runConcurrentCatalogQueue,
  sortBatchCatalogJobsForReview,
  type BatchCatalogJob,
  type CatalogFinderResult,
} from '../src/lib/booth-catalog-finder.ts';
import { isValidEventSearchKeywordsInput, normalizeEventSearchKeywords } from '../src/lib/event-search-keywords.ts';
import type { ManagedTask } from '../src/lib/task-management.ts';

function extractPlaceholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{(\w+)\}/g)].map(m => m[1]!))].sort();
}

function makeTask(overrides: Partial<ManagedTask['row']>): ManagedTask {
  return {
    row: {
      taskId: 't-1',
      eventDay: '2026-12-30',
      eventBoothId: 'b-1',
      eventMapId: 'm-1',
      boothIsMapped: true,
      venueName: 'Tokyo Big Sight',
      hallName: 'East 1',
      boothCode: 'A-01a',
      boothName: 'Star Circle',
      boothInfoUrl: null,
      customerName: 'Alice',
      itemName: 'New Artbook',
      quantityRequested: 1,
      referenceUnitPriceMinor: 1000,
      maxUnitPriceMinor: null,
      priority: 'normal',
      note: null,
      executionStatus: 'pending',
      resultStatus: 'not_recorded',
      ...overrides,
    } as ManagedTask['row'],
    state: {
      taskId: overrides.taskId ?? 't-1',
      version: '1',
      executionStatus: 'pending',
      resultStatus: 'not_recorded',
      provisional: null,
      purchase: null,
    } as unknown as ManagedTask['state'],
  };
}

test('Wave G1 trilingual i18n parity, placeholders, and zh-CN copy discipline', () => {
  for (const [zh, ja, en] of [
    [workspaceV083G1Zh, workspaceV083G1Ja, workspaceV083G1En],
    [tasksCatalogFinderZh, tasksCatalogFinderJa, tasksCatalogFinderEn],
  ] as const) {
    const keys = Object.keys(zh).sort();
    assert.deepEqual(Object.keys(ja).sort(), keys);
    assert.deepEqual(Object.keys(en).sort(), keys);
    for (const k of keys) {
      const z = (zh as Record<string, string>)[k]!;
      const j = (ja as Record<string, string>)[k]!;
      const e = (en as Record<string, string>)[k]!;
      assert.doesNotMatch(z, /口令|合言葉/);
      assert.deepEqual(extractPlaceholders(j), extractPlaceholders(z));
      assert.deepEqual(extractPlaceholders(e), extractPlaceholders(z));
    }
  }
});

test('Wave G1 CSS tokens-only, line limits, and lazy code-splitting guards', () => {
  const modalSrc = readFileSync('src/components/task-management/BatchCatalogFinderModal.tsx', 'utf8');
  const kwSrc = readFileSync('src/components/activity-studio/ActivitySearchKeywordsField.tsx', 'utf8');
  const hostSrc = readFileSync('src/components/task-management/useTaskCatalogFinderHost.tsx', 'utf8');
  const pageSrc = readFileSync('src/components/TaskManagementPage.tsx', 'utf8');

  assert.ok(modalSrc.split(/\r?\n/).length <= 400, 'BatchCatalogFinderModal must stay <= 400 lines');
  assert.ok(kwSrc.split(/\r?\n/).length <= 150, 'ActivitySearchKeywordsField must stay <= 150 lines');
  assert.ok(pageSrc.split(/\r?\n/).length < 1200, 'TaskManagementPage must stay < 1200 lines');
  assert.match(hostSrc, /lazy\(\(\) => import\(['"]\.\/BatchCatalogFinderModal\.tsx['"]\)\)/);

  for (const cssPath of [
    'src/components/task-management/batch-catalog-finder.css',
    'src/components/activity-studio/event-studio-upgrade.css',
  ]) {
    const stripped = readFileSync(cssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(stripped, /#[0-9a-fA-F]{3,8}\b/, `${cssPath} must not use hex colors`);
    assert.doesNotMatch(stripped, /\brgba?\s*\(/i, `${cssPath} must not use rgb()`);
    assert.doesNotMatch(stripped, /\bhsla?\s*\(/i, `${cssPath} must not use hsl()`);
  }
});

test('Event search keywords normalization enforces <= 300 chars and strips blanks', () => {
  assert.equal(normalizeEventSearchKeywords('  C109 コミケ109  '), 'C109 コミケ109');
  assert.equal(normalizeEventSearchKeywords('   '), null);
  assert.equal(normalizeEventSearchKeywords('a'.repeat(300)), 'a'.repeat(300));
  assert.equal(normalizeEventSearchKeywords('a'.repeat(301)), null);
  assert.equal(isValidEventSearchKeywordsInput('a'.repeat(301)), false);
  assert.equal(isValidEventSearchKeywordsInput('C109\nbad'), false);
});

test('collectMissingCatalogBooths skips unmapped and imaged booths, resolves joined physicalBoothId, and preserves items in draft', () => {
  const tMissing = makeTask({ taskId: 't1', eventBoothId: 'b1', boothCode: 'A-01a' });
  const tJoined = makeTask({
    taskId: 't2',
    eventBoothId: 'b-joined-group',
    joinedBoothIds: ['b-phys-1', 'b-phys-2'],
    boothCode: 'A-02ab',
  });
  const tUnmapped = makeTask({ taskId: 't3', eventBoothId: 'b-unmapped', boothIsMapped: false, boothCode: 'X-99' });
  const tHasImg = makeTask({
    taskId: 't4',
    eventBoothId: 'b-has',
    boothCode: 'B-01a',
    boothTaskNote: { text: '', version: '1', images: [{ path: 'team/ev/b-has/note/pic.webp', url: '', alt: '' }] },
  });

  const tFrozenDay = makeTask({ taskId: 't5', eventBoothId: 'b-frozen-day', eventDay: '2026-12-31', boothCode: 'C-01a' });
  const tFrozenTask = makeTask({ taskId: 't6', eventBoothId: 'b-frozen-task', boothCode: 'C-02a' });
  tFrozenTask.state.settlementFrozen = true;

  const missing = collectMissingCatalogBooths([tMissing, tJoined, tUnmapped, tHasImg, tFrozenDay, tFrozenTask], {
    lockedDays: ['2026-12-31'],
  });
  assert.equal(missing.length, 2);
  assert.equal(missing[0]!.boothId, 'b1');
  assert.equal(missing[1]!.physicalBoothId, 'b-phys-1');

  const fakeResult: CatalogFinderResult = {
    confidence: 'high',
    reason: 'Match',
    sourceUrl: 'https://x.com/circle/status/12345',
    sourceTier: 'x_search',
    detectedEventLabel: 'C109',
    editionMismatch: false,
    searchedTiers: ['x_search'],
    images: [{
      index: 0,
      sourceUrl: 'https://pbs.twimg.com/media/a.png',
      mimeType: 'image/png',
      byteSize: 16,
      dataBase64: 'iVBORw0KGgo=',
    }],
  };

  // Blank boothInfoUrl + applySourceUrl=true fills URL and leaves items undefined
  const draft1 = buildCatalogFinderDraft({
    booth: missing[0]!,
    result: fakeResult,
    expectedEventRevision: '42',
    applySourceUrl: true,
  });
  assert.equal(draft1.items, undefined);
  assert.equal(draft1.boothInfoUrl, 'https://x.com/circle/status/12345');
  assert.equal(draft1.catalogImages?.length, 1);

  // Existing boothInfoUrl is NEVER overwritten
  const draft2 = buildCatalogFinderDraft({
    booth: { ...missing[0]!, boothInfoUrl: 'https://existing.example.com' },
    result: fakeResult,
    expectedEventRevision: '42',
    applySourceUrl: true,
  });
  assert.equal(draft2.boothInfoUrl, undefined);

  // Opt-out applySourceUrl=false skips filling URL
  const draft3 = buildCatalogFinderDraft({
    booth: missing[0]!,
    result: fakeResult,
    expectedEventRevision: '42',
    applySourceUrl: false,
  });
  assert.equal(draft3.boothInfoUrl, undefined);
});

test('sortBatchCatalogJobsForReview pins medium above high and runConcurrentCatalogQueue enforces max concurrency=3', async () => {
  const booth = {
    boothId: 'b1', physicalBoothId: 'b1', boothCode: 'A-01a', boothName: null,
    hallName: 'East 1', venueName: 'Big Sight', eventDay: '2026-12-30',
    boothInfoUrl: null, existingItems: [], tasks: [],
  };
  const makeJob = (id: string, confidence: 'high' | 'medium' | 'none'): BatchCatalogJob => ({
    booth: { ...booth, boothId: id },
    status: 'done',
    selected: confidence === 'high',
    applySourceUrl: true,
    result: {
      confidence, reason: '', sourceUrl: null, sourceTier: 'none',
      detectedEventLabel: null, editionMismatch: false, images: [], searchedTiers: [],
    },
  });
  const sorted = sortBatchCatalogJobsForReview([makeJob('h', 'high'), makeJob('n', 'none'), makeJob('m', 'medium')]);
  assert.deepEqual(sorted.map(j => j.booth.boothId), ['m', 'h', 'n']);

  let active = 0;
  let peak = 0;
  const done: number[] = [];
  await runConcurrentCatalogQueue([0, 1, 2, 3, 4, 5, 6], async (item) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise(r => setTimeout(r, 15));
    done.push(item);
    active -= 1;
  }, { concurrency: 3 });
  assert.equal(done.length, 7);
  assert.ok(peak <= 3 && peak >= 2, `Expected peak concurrency 2..3, got ${peak}`);
});

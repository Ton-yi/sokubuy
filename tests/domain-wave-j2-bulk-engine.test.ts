import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  clearAiBulkHandoff, consumeAiBulkHandoff, isTabularPasteText, matchesBulkHandoffScope,
  peekAiBulkHandoff, stageAiBulkHandoff, subscribeAiBulkHandoff, subscribeAiBulkHandoffConsumed,
} from '../src/lib/ai-bulk-handoff.ts';
import type { CopilotInvokeResult, CopilotProposal } from '../src/lib/ai-copilot.ts';
import { lookupCopilotBoothRealtime } from '../src/lib/copilot-booth-lookup.ts';
import { formatFullImportedChatText, parseImportedChatContent } from '../src/lib/copilot-chat-import.ts';
import {
  TASK_BULK_AI_MAX_IMAGES, boothComparisonKey, canonicalizeBulkBoothCode, chunkLongChatForBulkAi,
  commitTaskBulkAiDraft, commitTaskBulkAiDrafts, createTaskBulkAiDraft, findExistingTaskDuplicates,
  parseTabularBulkOrders, runTaskBulkAiParse, sliceBulkAiImages,
  type RunTaskBulkAiParseOptions, type TaskBulkAiDraft, type TaskBulkAiEncodeOptions,
  type TaskBulkAiInvokeBatchInput, type TaskBulkAiRunProgress,
} from '../src/lib/task-ai-bulk.ts';
import type { ManagedTask } from '../src/lib/task-management.ts';

const context = { teamId: 'team', eventId: 'event', eventName: 'Winter', defaultDay: '2026-12-30' };
const userId = '11111111-2222-4333-8444-555555555555';
const lineLog = '14:32\tAlice\tA-01a, Book, 1\n午前 10:15\tBob\tB02 | New | 2\n19:42\tCC\tC03 book\n08:05\tDave\tD04';
const files = (count: number) => Array.from({ length: count }, (_, index) =>
  new File([new Uint8Array([255, 216, 255, index])], `${index}.jpg`, { type: 'image/jpeg' }));
const cropBox = { x: 0.25, y: 0.1, width: 0.5, height: 0.4 };

function proposal(changes: Partial<CopilotProposal> = {}): CopilotProposal {
  return {
    kind: 'task_batch_proposal', teamId: null, eventId: null, eventName: null, eventDay: null,
    boothCode: 'A-01a', boothName: 'Circle', boothInfoUrl: 'https://example.com/store', hallName: null,
    customerName: ' Alice ', orderNote: 'Signed', priority: 'must',
    items: [{ itemName: 'Book', quantity: 2, unitPriceMinor: 1200 }], ...changes,
  };
}

test('staging notifies synchronously, only the matching consume notifies once, and listeners detach', t => {
  clearAiBulkHandoff();
  const input = { ...context, source: 'copilot_drawer', reason: 'manual', text: 'orders',
    files: files(1), importedChat: null, overrideCustomerName: null } as const;
  const events: string[] = [];
  const stop = subscribeAiBulkHandoff(p => events.push('staged ' + p.id));
  const off = subscribeAiBulkHandoffConsumed(p => events.push('consumed ' + p.id));
  t.after(() => { stop(); off(); clearAiBulkHandoff(); });
  const first = stageAiBulkHandoff(input);
  assert.deepEqual(events, ['staged ' + first.id]);
  for (const id of ['wrong', '']) assert.equal(consumeAiBulkHandoff(id), null);
  assert.equal(peekAiBulkHandoff(), first);
  clearAiBulkHandoff();
  assert.deepEqual(events, ['staged ' + first.id]);
  const second = stageAiBulkHandoff(input);
  assert.equal(consumeAiBulkHandoff(first.id), null);
  assert.equal(consumeAiBulkHandoff(second.id), second);
  assert.equal(consumeAiBulkHandoff(second.id), null);
  assert.deepEqual(events.slice(1), ['staged ' + second.id, 'consumed ' + second.id]);
  stop();
  const consumeNow = subscribeAiBulkHandoff(p => consumeAiBulkHandoff(p.id));
  t.after(consumeNow);
  const third = stageAiBulkHandoff(input);
  assert.equal(peekAiBulkHandoff(), null);
  assert.equal(events.at(-1), 'consumed ' + third.id);
  off();
  stageAiBulkHandoff(input);
  assert.equal(events.length, 4);
});

test('scope requires both target IDs, matches each non-wildcard payload ID, and isolates accounts by userId', () => {
  const wildcard = { teamId: null, eventId: null };
  for (const payload of [context, wildcard, { ...context, teamId: null }, { ...context, eventId: null }]) {
    assert.ok(matchesBulkHandoffScope(payload, context));
    assert.ok(!matchesBulkHandoffScope(payload, { ...context, teamId: '' }));
    assert.ok(!matchesBulkHandoffScope(payload, { ...context, eventId: '' }));
  }
  assert.ok(!matchesBulkHandoffScope(context, { ...context, teamId: 'other' }));
  assert.ok(!matchesBulkHandoffScope(context, { ...context, eventId: 'other' }));
  assert.ok(matchesBulkHandoffScope({ ...context, userId: 'user-a' }, { ...context, userId: 'user-a' }));
  assert.ok(!matchesBulkHandoffScope({ ...context, userId: 'user-a' }, { ...context, userId: 'user-b' }));
  assert.ok(!matchesBulkHandoffScope({ ...context, userId: 'user-a' }, context));
});

test('handoff thresholds distinguish tabular data from chat and prose', () => {
  for (const text of [
    'A-01a\t新刊\t1000\nB-02b\t既刊\t800\nC-03a\t立牌\t1200',
    '攤位\t商品\nA01\tBook', 'スペース\t数量\nA01\t2',
    '| booth | item |\n|---|---|\n|A01|Book|', 'booth | item\n---|---\nA01|Book',
    'A01|Book|2\nB02|Pen|1\nC03|Bag|3', '"Booth Code","item_name"\n"A01","Book, signed"',
    'A01,Book,2\nB02,Pen,1\nア49AB,Bag,3',
  ]) assert.equal(isTabularPasteText(text), true, text);
  for (const text of [
    'A-04a 新刊', '文'.repeat(800), 'I want, a book, please\nYes, a pen, too\nNo, thanks, though', lineLog,
    'A01\tBook\t1\nB02\tPen\t2', 'foo\tbar\nA01\tBook', 'A01,Book,1\nB02,Pen,2',
  ]) assert.equal(isTabularPasteText(text), false, text);
  for (const text of [lineLog, 'Plain prose.\nAnother sentence.', 'A01,Book', 'Hello, I see\nYes, you do']) {
    assert.deepEqual(parseTabularBulkOrders(text, context), { recognized: false, proposals: [], skippedRows: 0 });
  }
});

test('booth normalization keeps prefix case and literal 東 while folding joined suffixes and numeric padding', () => {
  for (const raw of ['ア49AB', 'ア-49ab', 'ア-49a・b', 'ア-49A/49B', '東123 ア-49ab', 'ア - ４９ ＡＢ']) {
    assert.equal(canonicalizeBulkBoothCode(raw).boothCode, 'ア-49ab');
    assert.equal(boothComparisonKey(raw), 'ア:49:ab');
  }
  assert.deepEqual(canonicalizeBulkBoothCode('2日目 東7 A-04A'), { boothCode: 'A-04a', hallHint: '東7', dayOrdinal: 2 });
  assert.deepEqual(canonicalizeBulkBoothCode('東-01'), { boothCode: '東-01', hallHint: null, dayOrdinal: null });
  assert.equal(canonicalizeBulkBoothCode('a04B').boothCode, 'a-04b');
  assert.equal(canonicalizeBulkBoothCode('A09/A10').boothCode, 'A-09·10');
  assert.equal(boothComparisonKey('A09/A10'), boothComparisonKey('A-9·10'));
  assert.equal(boothComparisonKey('A-04A'), 'A:4:a');
  assert.equal(boothComparisonKey('a-04a'), 'a:4:a');
});

test('Excel TSV groups by normalized booth, customer, day and hall, resolves day ordinals, and supports exported headers', () => {
  const raw = [
    '**攤位編號：**\tサークル名\t商品\t數量\t单价\t依頼者\t活动日\tHall Name\t備註\t链接',
    'A-04A\t星\t新刊\t×2\t¥1,500\tＡlice\t2026/12/30\tHall A\t签名\thttps://example.com',
    'A4a\t星\t既刊\t2本\t1500円\t alice \t1日目\thall a\t蓝色\t',
    'A4a\t星\t卡\t0\t無料\tBob\tDay 1\tHall A\t\tjavascript:alert(1)',
    'A4a\t星\t包\t1234\t0円\tBob\t2日目\tHall A\t\t',
    'A4a\t星\t纸\tbad\t\tBob\t\tHall B\t\t',
    '\t星\t挂画\t1\t免费', 'B-02\t星\t\t1\t免費',
  ].join('\r\n');
  const eventDays = ['2026-12-30', '2026-12-31'];
  const { proposals, recognized, skippedRows } = parseTabularBulkOrders(raw, { ...context, eventDays });
  assert.ok(recognized);
  assert.equal(skippedRows, 2);
  assert.equal(proposals.length, 4);
  assert.deepEqual(proposals[0], proposal({
    teamId: context.teamId, eventId: context.eventId, eventName: context.eventName,
    eventDay: '2026-12-30', hallName: 'Hall A', boothCode: 'A-04a', circleName: '星', boothName: '星',
    boothInfoUrl: 'https://example.com/', customerName: 'Ａlice', orderNote: '签名\n蓝色', priority: 'normal',
    items: [{ itemName: '新刊', quantity: 2, unitPriceMinor: 1500 }, { itemName: '既刊', quantity: 2, unitPriceMinor: 1500 }],
  }));
  assert.equal(proposals[1].eventDay, '2026-12-30');
  assert.equal(proposals[1].boothInfoUrl, null);
  assert.equal(proposals[2].eventDay, '2026-12-31');
  assert.deepEqual(proposals.slice(1).map(p => [p.items[0].quantity, p.items[0].unitPriceMinor]), [[1, 0], [999, 0], [1, null]]);
  const override = parseTabularBulkOrders(raw, { ...context, eventDays, overrideCustomerName: '  Chris ' });
  assert.deepEqual(override.proposals.map(p => [p.customerName, p.items.length]), [['Chris', 3], ['Chris', 1], ['Chris', 1]]);

  // Unresolved day ordinals never silently collapse onto defaultDay or merge with each other.
  const multiOrd = parseTabularBulkOrders('摊位号\t商品\t客户\t举办日\nA-04a\t新刊1\t小明\t1日目\nA-04a\t新刊2\t小明\t2日目\nA-04a\t新刊3\t小明\t3日目', {
    ...context, eventDays,
  });
  assert.deepEqual(multiOrd.proposals.map(p => [p.eventDay, p.orderNote, p.items[0].itemName]), [
    ['2026-12-30', null, '新刊1'], ['2026-12-31', null, '新刊2'], [null, '3日目', '新刊3'],
  ]);
  const noEventDays = parseTabularBulkOrders('摊位号\t商品\t客户\t举办日\nA-04a\t新刊1\t小明\t1日目\nA-04a\t新刊2\t小明\t2日目', context);
  assert.equal(noEventDays.proposals.length, 2);
  assert.deepEqual(noEventDays.proposals.map(p => [p.eventDay, p.orderNote]), [[null, '1日目'], [null, '2日目']]);

  // App's own exported zh-CN and ja Excel headers + Japanese/Chinese quantity units + NaN-safe column inference.
  const exportedZh = [
    '客户名 *\t举办日 *\t展厅 *\t摊位号 *\t社团名\t摊位链接（X/品书网址）\t商品名 *\t参考单价(日元)\t需求数量 *\t订单备注（同摊共享）',
    '小明\t2日目\t東7\tA-04A\t星屑\thttps://example.com/x\t新刊\t1500\t2冊\t先买',
  ].join('\n');
  const expZhRes = parseTabularBulkOrders(exportedZh, { ...context, eventDays });
  assert.equal(expZhRes.recognized, true);
  assert.equal(expZhRes.proposals[0].customerName, '小明');
  assert.equal(expZhRes.proposals[0].eventDay, '2026-12-31');
  assert.equal(expZhRes.proposals[0].boothInfoUrl, 'https://example.com/x');
  assert.deepEqual(expZhRes.proposals[0].items, [{ itemName: '新刊', quantity: 2, unitPriceMinor: 1500 }]);

  const exportedJa = [
    '顧客名 *\t開催日 *\tホール *\tスペースNo. *\tサークル名\tお品書きURL\t頒布物名 *\t参考価格(円)\t希望数 *\t注文備考（スペース共通）',
    '太郎\t1日目\t東123\tア49AB\t星屑\thttps://example.com/j\t新刊セット\t2000\t3セット\t優先',
  ].join('\n');
  const expJaRes = parseTabularBulkOrders(exportedJa, { ...context, eventDays });
  assert.equal(expJaRes.recognized, true);
  assert.equal(expJaRes.proposals[0].boothCode, 'ア-49ab');
  assert.equal(expJaRes.proposals[0].customerName, '太郎');
  assert.deepEqual(expJaRes.proposals[0].items, [{ itemName: '新刊セット', quantity: 3, unitPriceMinor: 2000 }]);

  const nanPriceTable = 'A01\tBook\t-\t2冊\nB02\tPen\t1500\t1セット';
  const nanRes = parseTabularBulkOrders(nanPriceTable, context);
  assert.deepEqual(nanRes.proposals.map(p => p.items[0]), [
    { itemName: 'Book', quantity: 2, unitPriceMinor: null },
    { itemName: 'Pen', quantity: 1, unitPriceMinor: 1500 },
  ]);
});

test('Markdown skips separators, accepts reordered headers and a single data row', () => {
  const result = parseTabularBulkOrders('| 品名 | 配置番号 | 顧客 | 単価 | 点数 | 開催日 |\n|:--|--:|---|---|---|---|\n|ポスター|ア49AB|美咲|1,500JPY|x2|2026/8/5|', context);
  assert.ok(result.recognized);
  assert.equal(result.skippedRows, 0);
  assert.equal(result.proposals[0].boothCode, 'ア-49ab');
  assert.equal(result.proposals[0].customerName, '美咲');
  assert.equal(result.proposals[0].eventDay, '2026-08-05');
  assert.deepEqual(result.proposals[0].items, [{ itemName: 'ポスター', quantity: 2, unitPriceMinor: 1500 }]);
});

test('CSV parses escaped quotes, commas, embedded CRLF and empty cells using English headers', () => {
  const raw = '\uFEFFBooth_Code,Item Name,Unit_Price,Customer_Name,qty,notes,Circle_Name\r\n'
    + 'A01,"Book, ""Blue""","¥1,500","Doe, Pat",2套,"line1\r\nline2",ABC\r\nA1,Bag,free,"Doe, Pat",2份,,';
  const result = parseTabularBulkOrders(raw, context);
  assert.equal(result.skippedRows, 0);
  assert.equal(result.proposals.length, 1);
  const [p] = result.proposals;
  assert.equal(p.customerName, 'Doe, Pat');
  assert.equal(p.circleName, 'ABC');
  assert.equal(p.orderNote, 'line1\r\nline2');
  assert.deepEqual(p.items, [{ itemName: 'Book, "Blue"', quantity: 2, unitPriceMinor: 1500 }, { itemName: 'Bag', quantity: 2, unitPriceMinor: 0 }]);
});

test('headerless tables infer columns across rows, preserve hall hints and distinguish prefix case', () => {
  for (const delimiter of ['\t', '|', ',']) {
    const raw = [
      ['ア49AB', 'Book', '2', '1200', 'Pat', 'https://example.com/1'],
      ['東7 A-04A', 'Pen', '×3', '無料', 'Pat', ''],
      ['東7 a04a', 'Bag', '1', '500', 'Pat', ''],
    ].map(row => row.join(delimiter)).join('\n');
    const { proposals } = parseTabularBulkOrders(raw, context);
    assert.deepEqual(proposals.map(p => [p.boothCode, p.hallName, p.customerName, p.items[0].quantity, p.items[0].unitPriceMinor]), [
      ['ア-49ab', null, 'Pat', 2, 1200], ['A-04a', '東7', 'Pat', 3, 0], ['a-04a', '東7', 'Pat', 1, 500],
    ]);
    assert.equal(proposals[0].boothInfoUrl, 'https://example.com/1');
    const two = parseTabularBulkOrders(['A01', 'Book', '1500'].join(delimiter) + '\n' + ['B02', 'Pen', '800'].join(delimiter), context);
    assert.deepEqual(two.proposals.map(p => p.items[0].unitPriceMinor), [1500, 800]);
  }
});

test('overflow cards retain all items and price variants without coercing invalid prices to free', () => {
  const prices = ['免費', '免费', 'FREE', '0', 'bad', '', '1500', '￥1,500'];
  const rows = Array.from({ length: 61 }, (_, i) => `A01\tItem ${i}\t${prices[i % prices.length]}`);
  const { proposals } = parseTabularBulkOrders(['摊位号\t颁布物\t价格', ...rows].join('\n'), context);
  assert.deepEqual(proposals.map(p => p.items.length), [30, 30, 1]);
  const all = proposals.flatMap(p => p.items);
  assert.deepEqual(all.map(i => i.itemName), rows.map((_, i) => 'Item ' + i));
  assert.deepEqual(all.slice(0, 8).map(i => i.unitPriceMinor), [0, 0, 0, 0, null, null, 1500, 1500]);
});

const longChat = 'A01a Book\n' + 'Alice wants a pen.\n'.repeat(800) + 'Z-99b Last poster';

test('chat chunks preserve physical lines, hard splits, whitespace, and the trailing booth', () => {
  assert.deepEqual(chunkLongChatForBulkAi(' \t\n'), []);
  assert.ok(longChat.length > 15_000);
  const chunks = chunkLongChatForBulkAi(longChat);
  assert.ok(chunks.length >= 3);
  assert.ok(chunks.every(chunk => chunk.length <= 6400));
  assert.ok(chunks.slice(0, -1).every(chunk => chunk.endsWith('\n')));
  assert.ok(chunks.at(-1)?.includes('Z-99b'));
  assert.equal(chunks.join(''), longChat);
  const line = 'First. Next! ' + '🍜'.repeat(50) + '末尾';
  const small = chunkLongChatForBulkAi(line, 9);
  assert.equal(small[0], 'First. ');
  assert.ok(small.every(chunk => chunk.length <= 9 && !/[\uD800-\uDFFF]/u.test(chunk)));
  assert.equal(small.join(''), line);
});

test('image slices preserve file identities and distribute the remainder to the earliest batches', () => {
  assert.equal(TASK_BULK_AI_MAX_IMAGES, 20);
  for (const [count, sizes] of [[0, []], [1, [1]], [4, [2, 2]], [7, [3, 2, 2]], [20, [3, 3, 3, 3, 3, 3, 2]]] as const) {
    const input = files(count);
    const slices = sliceBulkAiImages(input);
    assert.deepEqual(slices.map(s => s.files.length), sizes);
    let offset = 0;
    for (const [i, batch] of slices.entries()) {
      assert.deepEqual([batch.batchIndex, batch.totalBatches, batch.imageOffset], [i, sizes.length, offset]);
      for (const file of batch.files) assert.equal(file, input[offset++]);
    }
    assert.equal(offset, count);
  }
  assert.throws(() => sliceBulkAiImages(files(21)), { name: 'RangeError', message: 'TOO_MANY_IMAGES' });
});

function task(id: string, changes: Record<string, unknown> = {}): ManagedTask {
  return {
    row: { taskId: id, boothCode: 'A-04A', itemName: ' ＢＯＯＫ   Vol 1 ', quantityRequested: 3,
      customerName: ' ALICE', resultStatus: 'not_recorded', eventDay: context.defaultDay, ...changes },
    state: {},
  } as ManagedTask;
}

test('duplicates honor case-sensitive booth prefixes, customer boundaries, state and date, with one hit per task', () => {
  const existing = [
    task('a'), task('a'), task('b', { boothCode: 'a-04a' }), task('c', { customerName: 'Alice2' }),
    task('d', { resultStatus: 'cancelled' }), task('e', { archived: true }), task('f', { archivedAt: '2026-01-01' }),
    task('g', { eventDay: '2026-12-31' }), task('h', { itemName: 'B' }), task('i', { boothCode: 'ア49AB' }),
    task('j', { eventDay: null, itemName: 'Book' }), task('k', { customerName: '' }),
  ];
  const p = proposal({ boothCode: 'A-04a', eventDay: context.defaultDay });
  const matches = (changes: Partial<CopilotProposal>) => findExistingTaskDuplicates({ ...p, ...changes }, existing).map(h => h.taskId);
  assert.deepEqual(matches({}), ['a', 'j']);
  assert.deepEqual(matches({ boothCode: 'ア-49ab' }), ['i']);
  assert.deepEqual(matches({ boothCode: 'a-04a' }), ['b']);
  assert.deepEqual(matches({ customerName: '' }), []);
  assert.deepEqual(matches({ eventDay: null }), ['a', 'g', 'j']);
  const draft = createTaskBulkAiDraft(p, { sourceKind: 'ai_batch', existingTasks: existing, hasSourceImages: true });
  assert.deepEqual(draft.duplicates, findExistingTaskDuplicates(p, existing));
  assert.equal(draft.duplicates[0].quantityRequested, 3);
  assert.deepEqual([draft.status, draft.error, draft.sourceKind, draft.attachCatalogImages], ['pending', null, 'ai_batch', true]);
  assert.match(draft.id, /^draft-/);
  assert.match(draft.operationId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  const retry = { ...draft, status: 'error', proposal: { ...p, customerName: 'Bob' } };
  assert.equal(retry.operationId, draft.operationId);
  assert.notEqual(createTaskBulkAiDraft(p, { sourceKind: 'chat' }).operationId, draft.operationId);
});

function answer(p: CopilotProposal): CopilotInvokeResult {
  return { proposals: [p], proposal: p, navActions: [], reply: '' };
}

function harness(count: number, changes: Partial<RunTaskBulkAiParseOptions> = {}) {
  const encodes: TaskBulkAiEncodeOptions[] = [], calls: TaskBulkAiInvokeBatchInput[] = [];
  const progress: TaskBulkAiRunProgress[] = [], batches: TaskBulkAiDraft[][] = [];
  const options: RunTaskBulkAiParseOptions = {
    ...context, userId, client: {} as SupabaseClient, priorityMode: 'three_tier', locale: 'ja',
    files: files(count), signal: new AbortController().signal, text: '', overrideCustomerName: '  Pat  ',
    onProgress: event => progress.push(event), onBatchDrafts: drafts => batches.push(drafts),
    async encodeFile(file, config) {
      encodes.push(config);
      return { mimeType: 'image/jpeg', dataBase64: file.name };
    },
    async invokeBatch(input) {
      calls.push(input);
      const index = input.images.length - 1;
      return answer(proposal({ imageIndices: [0, index, 99], items: [
        { itemName: 'Book', quantity: 1, unitPriceMinor: null, imageIndex: index, cropBox },
      ] }));
    },
    ...changes,
  };
  return { options, encodes, calls, progress, batches };
}

function checkProgress(events: TaskBulkAiRunProgress[], images: boolean) {
  const stages = [...new Set(events.map(event => event.stage))];
  assert.deepEqual(stages, [...(images ? ['encoding'] : []), 'analyzing', 'verifying', 'done']);
  let previous = 0, stage = 0;
  for (const event of events) {
    assert.ok(event.percent >= previous && event.percent <= 100);
    assert.ok(stages.indexOf(event.stage) >= stage);
    stage = stages.indexOf(event.stage);
    previous = event.percent;
  }
  assert.equal(previous, 100);
}

test('image-only prompts and HD policy use the entire run size, with a four-file concurrency ceiling', async () => {
  for (const count of [1, 2, 3, 7]) {
    const { options, encodes, calls } = harness(count);
    const encode = options.encodeFile!;
    let active = 0, peak = 0;
    options.encodeFile = async (...args) => {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setImmediate(resolve));
      active--;
      return encode(...args);
    };
    const parsed = await runTaskBulkAiParse(options);
    assert.deepEqual(parsed.failedBatches, []);
    assert.equal(peak, Math.min(4, count));
    assert.equal(encodes.length, count);
    for (const config of encodes) {
      assert.deepEqual(config, { preferWebp: true, targetBytes: 450 * 1024,
        ...(count <= 2 ? { maxEdge: 2048, quality: 0.86 } : { maxEdge: 1536 }) });
    }
    assert.match(calls[0].message, /images/i);
  }
  await assert.rejects(runTaskBulkAiParse(harness(21).options), { name: 'RangeError', message: 'TOO_MANY_IMAGES' });
});

test('mixed input streams each batch before the next call and remaps crops through source index 19', async () => {
  for (const count of [7, 20]) {
    const { options, calls, progress, batches } = harness(count, { text: 'Only first batch sees this link https://x.com/abc' });
    const invoke = options.invokeBatch!;
    const streamed: number[] = [];
    options.invokeBatch = async input => { streamed.push(batches.length); return invoke(input); };
    const parsed = await runTaskBulkAiParse(options);
    const sizes = count === 7 ? [3, 2, 2] : [3, 3, 3, 3, 3, 3, 2];
    assert.deepEqual(calls.map(c => c.images.length), sizes);
    assert.deepEqual(calls.flatMap(c => c.images.map(i => i.dataBase64)), options.files.map(f => f.name));
    assert.deepEqual(streamed, sizes.map((_, i) => i));
    assert.deepEqual(parsed.drafts, batches.flat());
    assert.deepEqual([parsed.completedBatches, parsed.totalBatches, parsed.aborted], [sizes.length, sizes.length, false]);
    checkProgress(progress, true);
    let offset = 0;
    for (const [i, input] of calls.entries()) {
      const last = offset + sizes[i] - 1;
      assert.deepEqual([input.batchIndex, input.totalBatches, input.imageOffset], [i, sizes.length, offset]);
      assert.deepEqual([input.activeTeamId, input.activeEventId, input.locale, input.skipHallPrefixes], ['team', 'event', 'ja', false]);
      assert.equal(input.signal, options.signal);
      assert.equal(input.message.includes(options.text), i === 0);
      assert.ok(input.message.includes('Pat'));
      if (i) assert.match(input.message, /continuation/i);
      const { proposal: p, sourceKind, attachCatalogImages } = parsed.drafts[i];
      assert.deepEqual([p.teamId, p.eventId, p.eventDay, p.eventName, p.priorityMode, p.customerName],
        ['team', 'event', context.defaultDay, 'Winter', 'three_tier', 'Pat']);
      assert.equal(sourceKind, 'ai_batch');
      assert.ok(attachCatalogImages);
      assert.deepEqual(p.imageIndices, [offset, last]);
      assert.equal(p.items[0].imageIndex, last);
      assert.deepEqual(p.items[0].cropBox, cropBox);
      offset += sizes[i];
    }
    assert.equal(parsed.drafts.at(-1)?.proposal.items[0].imageIndex, count - 1);
  }
});

test('per-batch inference and encoding failures preserve both neighboring drafts and original offsets', async () => {
  for (const phase of ['encode', 'invoke']) {
    const { options, batches } = harness(7);
    const invoke = options.invokeBatch!, encode = options.encodeFile!;
    options.invokeBatch = async input => {
      if (phase === 'invoke' && input.batchIndex === 1) throw new Error('FAILED');
      return invoke(input);
    };
    options.encodeFile = async (file, config, signal) => {
      if (phase === 'encode' && file.name === '3.jpg') throw new Error('FAILED');
      return encode(file, config, signal);
    };
    const parsed = await runTaskBulkAiParse(options);
    assert.deepEqual(parsed.failedBatches, [{ batchIndex: 1, error: 'FAILED' }]);
    assert.equal(parsed.completedBatches, 2);
    assert.deepEqual(parsed.drafts, batches.flat());
    assert.deepEqual(parsed.drafts.map(d => d.proposal.items[0].imageIndex), [2, 6]);
  }
});

test('aborts before or during encoding and during inference return just the completed batches', async () => {
  for (const phase of ['before', 'encode', 'invoke_reject', 'invoke_resolved', 'between']) {
    const controller = new AbortController();
    const { options, batches, calls, progress } = harness(7, { signal: controller.signal });
    const invoke = options.invokeBatch!, encode = options.encodeFile!, emit = options.onBatchDrafts!;
    if (phase === 'before') controller.abort();
    if (phase === 'encode') options.encodeFile = async (...args) => { controller.abort(); return encode(...args); };
    if (phase === 'invoke_reject') options.invokeBatch = async input => {
      const res = await invoke(input);
      if (input.batchIndex === 1) { controller.abort(); input.signal.throwIfAborted(); }
      return res;
    };
    if (phase === 'invoke_resolved') options.invokeBatch = async input => {
      const res = await invoke(input);
      if (input.batchIndex === 0) controller.abort();
      return res;
    };
    if (phase === 'between') options.onBatchDrafts = drafts => { emit(drafts); controller.abort(); };
    const parsed = await runTaskBulkAiParse(options);
    const count = ['invoke_reject', 'invoke_resolved', 'between'].includes(phase) ? 1 : 0;
    assert.deepEqual(parsed, { drafts: batches.flat(), aborted: true, totalBatches: 3, completedBatches: count, failedBatches: [] });
    assert.equal(parsed.drafts.length, count);
    assert.equal(calls.length, phase === 'invoke_reject' ? 2 : count);
    assert.ok(!progress.some(e => e.stage === 'done'));
  }
});

test('chat sends every chunk with the override, keeping prior chunks through errors and cancellation', async () => {
  for (const mode of ['all', 'failure', 'abort']) {
    const controller = new AbortController();
    const { options, calls, batches, progress } = harness(0, { text: longChat, signal: controller.signal });
    const invoke = options.invokeBatch!;
    options.invokeBatch = async input => {
      const response = await invoke(input);
      if (input.batchIndex === 1 && mode === 'failure') throw new Error('RATE_LIMITED');
      if (input.batchIndex === 1 && mode === 'abort') { controller.abort(); input.signal.throwIfAborted(); }
      return response;
    };
    const parsed = await runTaskBulkAiParse(options);
    assert.ok(calls.every(c => !c.images.length && c.message.includes('Pat')));
    assert.deepEqual(parsed.drafts, batches.flat());
    assert.ok(parsed.drafts.every(d => d.sourceKind === 'chat' && !d.attachCatalogImages && d.proposal.customerName === 'Pat'));
    assert.equal(parsed.aborted, mode === 'abort');
    assert.deepEqual(parsed.failedBatches, mode === 'failure' ? [{ batchIndex: 1, error: 'RATE_LIMITED' }] : []);
    assert.equal(parsed.drafts.length, mode === 'abort' ? 1 : mode === 'failure' ? 2 : 3);
    if (mode !== 'abort') {
      checkProgress(progress, false);
      assert.ok(calls.at(-1)?.message.includes('Z-99b Last poster'));
      assert.ok(chunkLongChatForBulkAi(longChat).every((part, index) => calls[index].message.startsWith(part)));
    }
  }
});

test('cancelling pending work returns even when the provider does not settle its promise', { timeout: 2000 }, async () => {
  for (const phase of ['encode', 'invoke']) {
    const controller = new AbortController();
    const { options } = harness(1, { signal: controller.signal });
    const pending = () => new Promise<never>(() => setImmediate(() => controller.abort()));
    if (phase === 'encode') options.encodeFile = pending;
    else options.invokeBatch = pending;
    assert.deepEqual(await runTaskBulkAiParse(options), {
      totalBatches: 1, completedBatches: 0, aborted: true, drafts: [], failedBatches: [],
    });
  }
});

type Write = {
  p_operation_id: string; p_team_id: string; p_event_id: string;
  p_command: {
    boothId: string; boothName?: string; boothInfoUrl?: string; customerName: string; priority: string;
    boothNote?: { text: string; version: string; images: string[] };
    items: Array<{ name: string; taskId: string; images: string[]; quantity: number; orderNote?: { text: string } }>;
  };
};

function writer(setup: {
  canAdd?: boolean; hallCanAdd?: boolean; metadata?: Record<string, unknown>;
  failFirst?: boolean; loseResponse?: boolean; receipt?: unknown;
} = {}) {
  const rpcs: string[] = [], writes: Write[] = [], uploads: Array<{ path: string; file: File }> = [];
  const mapId = crypto.randomUUID(), templateVersionId = 'version';
  const booths = Array.from({ length: 15 }, (_, i) =>
    ['booth-' + i, 'A-' + String(i + 1).padStart(2, '0') + 'a', 'A', i + 1, 'a', 'cell-' + i]);
  const catalog = {
    days: [context.defaultDay], customers: ['Alice'], canAdd: setup.canAdd ?? true,
    halls: [{
      id: 'east', name: '東7', venueName: 'Venue', canAdd: setup.hallCanAdd ?? true, day: context.defaultDay,
      mapId, templateVersionId, boothCount: booths.length, activeBooths: [{ id: 'booth-0', ...setup.metadata }],
    }],
  };
  const client = {
    auth: { async getSession() { return { data: { session: { user: { id: userId }, access_token: 'mock' } } }; } },
    storage: { from: () => ({
      setHeader() { return this; },
      async upload(path: string, file: File) { uploads.push({ path, file }); return { error: null }; },
    }) },
    rpc(name: string, args: Write) {
      rpcs.push(name);
      return {
        setHeader() { return this; },
        async abortSignal(signal: AbortSignal) {
          signal.throwIfAborted();
          if (name === 'task_entry_catalog_sparse') return { data: catalog };
          if (name === 'get_event_map_booth_dictionary') return { data: [{ mapId, templateVersionId, booths }] };
          if (name !== 'task_entry_add') throw new Error('Unexpected RPC ' + name);
          writes.push(args);
          if (setup.loseResponse && writes.length === 1) throw new Error('response lost');
          if (setup.failFirst && writes.length === 1) return { error: { code: 'PT409' }, status: 409 };
          return { data: { taskIds: setup.receipt ?? args.p_command.items.map(item => item.taskId) } };
        },
      };
    },
  } as unknown as SupabaseClient;
  return { scope: { ...context, client, userId }, rpcs, writes, uploads };
}

function card(boothCode = 'A-01a', changes: Partial<CopilotProposal> = {}, hasSourceImages = false) {
  return createTaskBulkAiDraft(proposal({ boothCode, eventDay: context.defaultDay, ...changes }), { sourceKind: 'tabular', hasSourceImages });
}

test('default encoder and invocation use inline images without Copilot thread, message or storage writes', async () => {
  const { scope, rpcs, uploads } = writer();
  const calls: string[] = [];
  const client = {
    ...scope.client,
    functions: {
      async invoke(name: string, { body }: { body: TaskBulkAiInvokeBatchInput }) {
        calls.push(name);
        assert.equal(body.images[0].mimeType, 'image/jpeg');
        assert.ok(body.images[0].dataBase64);
        assert.equal(body.skipHallPrefixes, false);
        assert.equal(body.activeEventId, context.eventId);
        return { data: answer(proposal()) };
      },
    },
  } as unknown as SupabaseClient;
  const parsed = await runTaskBulkAiParse({
    ...scope, client, files: files(1), locale: 'en', text: '', signal: new AbortController().signal,
  });
  assert.deepEqual(parsed.failedBatches, []);
  assert.equal(parsed.drafts.length, 1);
  assert.deepEqual(calls, ['sokubuy-copilot']);
  assert.deepEqual([rpcs, uploads], [[], []]);
});

test('15 booths share one catalog and use direct task_entry_add with each draft operation ID and no claim lease', async () => {
  const { scope, writes, rpcs } = writer();
  const drafts = Array.from({ length: 15 }, (_, i) => card('A' + (i + 1) + 'A'));
  const outcomes = await commitTaskBulkAiDrafts({ ...scope, drafts, priorityMode: 'three_tier' });
  assert.deepEqual(outcomes.map(o => o.status), Array(15).fill('saved'));
  assert.deepEqual(rpcs, ['task_entry_catalog_sparse', 'get_event_map_booth_dictionary', ...Array(15).fill('task_entry_add')]);
  assert.deepEqual(writes.map(w => w.p_operation_id), drafts.map(d => d.operationId));
  for (const [i, { p_command: command, p_team_id, p_event_id }] of writes.entries()) {
    assert.deepEqual([p_team_id, p_event_id, command.boothId, command.priority], ['team', 'event', 'booth-' + i, 'high']);
    assert.ok(!('copilot' in command));
    assert.equal(command.items[0].orderNote?.text, 'Signed');
    assert.equal(command.customerName, 'Alice');
    assert.deepEqual(outcomes[i], {
      draftId: drafts[i].id, status: 'saved', receipt: {
        taskIds: [command.items[0].taskId], boothCode: 'A-' + String(i + 1).padStart(2, '0') + 'a', itemCount: 1, customerName: 'Alice',
      },
    });
  }
});

test('a missing booth produces exact per-card transitions, skipping saved and dismissed drafts', async () => {
  const { scope, writes } = writer();
  const [first, missing, last] = [card(), card('Z99'), card('A03a')];
  const events: unknown[][] = [];
  const results = await commitTaskBulkAiDrafts({
    ...scope, drafts: [first, { ...card(), status: 'saved' }, missing, { ...card(), status: 'dismissed' }, last],
    onDraftStatus: (...args) => events.push(args),
  });
  assert.equal(writes.length, 2);
  assert.deepEqual(results.map(r => r.status), ['saved', 'error', 'saved']);
  assert.deepEqual(results[1], { draftId: missing.id, status: 'error', error: 'BOOTH_NOT_FOUND' });
  assert.ok(results[0].status === 'saved' && results[2].status === 'saved');
  assert.deepEqual(events, [
    [first.id, 'saving'], [first.id, 'saved', { receipt: results[0].receipt }],
    [missing.id, 'saving'], [missing.id, 'error', { error: 'BOOTH_NOT_FOUND' }],
    [last.id, 'saving'], [last.id, 'saved', { receipt: results[2].receipt }],
  ]);
});

test('failed writes retry with the same operation and deterministic task IDs', async () => {
  const { scope, writes } = writer({ failFirst: true });
  const draft = card();
  const [failed] = await commitTaskBulkAiDrafts({ ...scope, drafts: [draft] });
  assert.deepEqual(failed, { draftId: draft.id, status: 'error', error: 'PROPOSAL_CONFLICT' });
  const [saved] = await commitTaskBulkAiDrafts({ ...scope, drafts: [{ ...draft, status: 'error' }] });
  assert.equal(saved.status, 'saved');
  assert.deepEqual(writes.map(w => w.p_operation_id), [draft.operationId, draft.operationId]);
  assert.deepEqual(writes[0].p_command, writes[1].p_command);
});

test('lost image-write acknowledgment replays the exact command across cloned proposals and different touched maps', async () => {
  const { scope, writes, uploads } = writer({ loseResponse: true });
  const draft = card('A01a', { imageIndices: [0] }, true);
  const sourceFiles = files(1);
  await assert.rejects(commitTaskBulkAiDraft({ ...scope, draft, sourceFiles }), /response lost/);
  // Simulate TaskBulkAiModal.prepare() creating a fresh cloned proposal object on retry.
  const clonedRetry: TaskBulkAiDraft = {
    ...draft, status: 'error',
    proposal: { ...draft.proposal, items: draft.proposal.items.map(item => ({ ...item })) },
  };
  const touched = new Map([[JSON.stringify([scope.teamId, scope.eventId, 'booth-0', undefined]), { wroteNote: true }]]);
  const receipt = await commitTaskBulkAiDraft({ ...scope, draft: clonedRetry, sourceFiles: [...sourceFiles], touched });
  assert.equal(uploads.length, 1);
  assert.deepEqual(writes[0], writes[1]);
  assert.deepEqual(receipt.taskIds, writes[0].p_command.items.map(item => item.taskId));
});

test('cross-event boothMatch stripping, mixed long-text+image overflow, batch warnings, cleared circleName, full chat rebuild, and realtime lookup dedup', async () => {
  // 1. Cross-event boothMatch/hall bleed is stripped when Copilot responds with another event's proposal.
  const foreignHarness = harness(1, {
    invokeBatch: async () => answer(proposal({
      teamId: 'other-team', eventId: 'other-event', eventDay: '2027-01-01', hallName: '西1',
      boothMatch: { matched: true, boothId: 'foreign-booth', joinedBoothId: null, hallId: 'h', hallName: '西1', eventDay: '2027-01-01', boothCode: 'A-01a', existingBoothName: 'Wrong' },
      boothCandidates: [{ boothId: 'foreign-booth', joinedBoothId: null, hallId: 'h', hallName: '西1', eventDay: '2027-01-01', boothCode: 'A-01a', existingBoothName: 'Wrong' }],
    })),
  });
  const foreignRes = await runTaskBulkAiParse(foreignHarness.options);
  assert.equal(foreignRes.drafts[0].proposal.teamId, context.teamId);
  assert.equal(foreignRes.drafts[0].proposal.eventId, context.eventId);
  assert.equal(foreignRes.drafts[0].proposal.boothMatch, null);
  assert.deepEqual(foreignRes.drafts[0].proposal.boothCandidates, []);
  assert.equal(foreignRes.drafts[0].proposal.hallName, null);
  assert.equal(foreignRes.drafts[0].proposal.eventDay, context.defaultDay);

  // 2. Mixed short instructions + tweet URL preserve non-URL instructions on continuation batches; long text + images adds text chunks; 8-proposal warning surfaces.
  const mixedInst = harness(4, { text: '只买新刊 https://x.com/example/status/1' });
  await runTaskBulkAiParse(mixedInst.options);
  assert.ok(mixedInst.calls[0].message.includes('https://x.com/example/status/1'));
  assert.ok(mixedInst.calls[1].message.includes('只买新刊') && !mixedInst.calls[1].message.includes('x.com'));

  const mixedLong = harness(2, { text: longChat });
  const mixedLongRes = await runTaskBulkAiParse(mixedLong.options);
  assert.ok(mixedLong.calls.length >= 3);
  assert.equal(mixedLong.calls[0].images.length, 2);
  assert.equal(mixedLong.calls.at(-1)?.images.length, 0);
  assert.ok(mixedLong.calls.at(-1)?.message.includes('Z-99b Last poster'));
  assert.equal(mixedLongRes.drafts.at(-1)?.sourceKind, 'chat');

  const warnHarness = harness(1, {
    invokeBatch: async () => ({
      reply: '已达单批 8 摊上限，请拆分剩余内容。', navActions: [],
      proposal: proposal(), proposals: Array.from({ length: 8 }, (_, i) => proposal({ boothCode: `A-0${i + 1}a` })),
    }),
  });
  const warnRes = await runTaskBulkAiParse(warnHarness.options);
  assert.deepEqual(warnRes.warnings, ['已达单批 8 摊上限，请拆分剩余内容。']);

  // 3. Cleared boothName ('') is never resurrected from stale circleName.
  const cleared = writer();
  await commitTaskBulkAiDraft({ ...cleared.scope, draft: card('A01a', { boothName: '', circleName: 'StaleCircle' }) });
  assert.equal('boothName' in cleared.writes[0].p_command, false);

  // 4. Truncated ParsedChatImport reconstructs full untruncated entries for bulk chunking.
  const bigChat = parseImportedChatContent(longChat);
  assert.equal(bigChat.truncated, true);
  assert.ok(formatFullImportedChatText(bigChat).includes('Z-99b Last poster'));

  // 5. Concurrent identical lookupCopilotBoothRealtime calls share one RPC, isolate caller aborts, and do not cache unavailable errors.
  let rpcCount = 0;
  let releaseRpc!: (v: unknown) => void;
  const sharedClient = {
    auth: { async getSession() { return { data: { session: { user: { id: userId }, access_token: 'tok' } } }; } },
    rpc() {
      rpcCount += 1;
      return {
        setHeader() { return this; },
        then(resolve: (v: unknown) => unknown) {
          return new Promise(r => { releaseRpc = r; }).then(resolve);
        },
      };
    },
  } as unknown as SupabaseClient;
  const acA = new AbortController();
  const pA = lookupCopilotBoothRealtime(sharedClient, userId, { teamId: 't', eventId: 'e', boothCode: 'A-01a' }, acA.signal);
  const pB = lookupCopilotBoothRealtime(sharedClient, userId, { teamId: 't', eventId: 'e', boothCode: 'A-01a' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(rpcCount, 1);
  acA.abort(new DOMException('aborted', 'AbortError'));
  await assert.rejects(pA, { name: 'AbortError' });
  releaseRpc({
    data: { matched: true, match: { matched: true, boothId: 'b1', joinedBoothId: null, hallId: 'h1', hallName: '東7', eventDay: '2026-12-30', boothCode: 'A-01a', existingBoothName: null }, candidates: [] },
    error: null,
  });
  const resB = await pB;
  assert.equal(resB.match?.boothId, 'b1');

  // Unavailable errors are never cached so a subsequent retry hits the RPC again.
  let errAttempts = 0;
  const flakyClient = {
    auth: { async getSession() { return { data: { session: { user: { id: userId }, access_token: 'tok' } } }; } },
    rpc() {
      errAttempts += 1;
      const out = errAttempts === 1
        ? { data: null, error: { code: '57P01', message: 'down' } }
        : { data: { matched: true, match: { matched: true, boothId: 'b2', joinedBoothId: null, hallId: 'h1', hallName: '東7', eventDay: '2026-12-30', boothCode: 'A-02a', existingBoothName: null }, candidates: [] }, error: null };
      return { setHeader() { return this; }, then(resolve: (v: unknown) => unknown) { return Promise.resolve(out).then(resolve); } };
    },
  } as unknown as SupabaseClient;
  assert.equal((await lookupCopilotBoothRealtime(flakyClient, userId, { teamId: 't', eventId: 'e', boothCode: 'A-02a' })).unavailable, true);
  assert.equal((await lookupCopilotBoothRealtime(flakyClient, userId, { teamId: 't', eventId: 'e', boothCode: 'A-02a' })).match?.boothId, 'b2');
  assert.equal(errAttempts, 2);
});

test('write metadata once per booth, preserving existing notes, and retry metadata on the next card after failure', async () => {
  const sourceFiles = files(20);
  for (const failFirst of [true, false]) {
    const { scope, writes, uploads } = writer({ failFirst, metadata: { note: { text: 'Keep me', version: 'v1' } } });
    const drafts = [card('A01a', { imageIndices: [19, 19] }, true), card('A-01A', {
      imageIndices: [], items: [0, 1].map(i => ({ itemName: 'Book ' + i, quantity: 1, unitPriceMinor: null, imageIndex: 19 })),
    }, true)];
    const results = await commitTaskBulkAiDrafts({ ...scope, drafts, sourceFiles });
    assert.deepEqual(results.map(r => r.status), [failFirst ? 'error' : 'saved', 'saved']);
    assert.equal(uploads.length, failFirst ? 2 : 1);
    assert.ok(uploads.every(u => u.file === sourceFiles[19]));
    for (const [i, { p_command: command }] of writes.entries()) {
      if (i === 0 || failFirst) {
        assert.equal(command.boothName, 'Circle');
        assert.equal(command.boothInfoUrl, 'https://example.com/store');
        assert.deepEqual(command.boothNote, { text: 'Keep me', version: 'v1', images: [uploads[i].path] });
      } else {
        assert.ok(!('boothName' in command || 'boothInfoUrl' in command || 'boothNote' in command));
      }
    }
  }
});

test('existing booth metadata is never overwritten even when the card suggests different values', async () => {
  const { scope, writes, uploads } = writer({ metadata: {
    boothName: 'Existing', boothURL: 'https://example.org', catalogImages: [{ path: 'original.jpg' }],
  } });
  await commitTaskBulkAiDraft({ ...scope, draft: card('A01a', { imageIndices: [0] }, true), sourceFiles: files(1) });
  const { p_command: command } = writes[0];
  assert.ok(!('boothName' in command || 'boothInfoUrl' in command || 'boothNote' in command));
  assert.equal(uploads.length, 0);

  // Two drafts for the same booth with omitted imageIndices still attach once on card 1 and dedup on card 2
  const fresh = writer();
  const oneFile = files(1);
  const pairDrafts = [card('A01a', {}, true), card('A-01A', { customerName: 'Bob' }, true)];
  const pairOut = await commitTaskBulkAiDrafts({ ...fresh.scope, drafts: pairDrafts, sourceFiles: oneFile });
  assert.deepEqual(pairOut.map(o => o.status), ['saved', 'saved']);
  assert.equal(fresh.uploads.length, 1);
  assert.equal(fresh.writes[0].p_command.boothNote?.images.length, 1);
  assert.equal(fresh.writes[1].p_command.boothNote, undefined);
});

test('the twentieth image supports a crop and catalog attachment, with out-of-range indices rejected before upload', async t => {
  const { scope, uploads, writes } = writer();
  const sourceFiles = files(21);
  const originalImage = globalThis.Image, originalDocument = globalThis.document;
  t.after(() => { globalThis.Image = originalImage; globalThis.document = originalDocument; });
  const draws: number[][] = [];
  globalThis.Image = class { naturalWidth = 100; naturalHeight = 100; async decode() {} } as unknown as typeof Image;
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({ drawImage(_image: unknown, ...coords: number[]) { draws.push(coords); } }),
      toBlob(cb: (blob: Blob) => void, type: string) { cb(new Blob(['RIFF0000WEBP'], { type })); },
    }),
  } as unknown as Document;
  const draft = (index: number) => card('A01a', { imageIndices: [index], items: [
    { itemName: 'Crop', imageIndex: index, cropBox, quantity: 1, unitPriceMinor: 0 },
  ] }, true);
  for (const index of [-1, 20, 1.5]) {
    await assert.rejects(commitTaskBulkAiDraft({ ...scope, draft: draft(index), sourceFiles }), /IMAGE_UNAVAILABLE/);
  }
  assert.equal(uploads.length, 0);
  await commitTaskBulkAiDraft({ ...scope, draft: draft(19), sourceFiles });
  assert.equal(draws.length, 1);
  assert.ok(draws[0][2] < 100 && draws[0][3] < 100);
  const command = writes[0].p_command;
  assert.equal(uploads.find(u => u.path === command.boothNote?.images[0])?.file, sourceFiles[19]);
  assert.equal(uploads.find(u => u.path === command.items[0].images[0])?.file.name, 'Crop.webp');
});

test('reject invalid proposals, read-only catalogs or halls, and malformed task receipts', async () => {
  for (const setup of [{ canAdd: false }, { hallCanAdd: false }]) {
    const { scope, writes } = writer(setup);
    await assert.rejects(commitTaskBulkAiDraft({ ...scope, draft: card() }), /NO_PERMISSION/);
    assert.equal(writes.length, 0);
  }
  const { scope, rpcs } = writer();
  await assert.rejects(commitTaskBulkAiDraft({ ...scope, draft: card('A01a', { customerName: ' ' }) }), /MISSING_CUSTOMER/);
  assert.deepEqual(rpcs, []);
  for (const receipt of [[], [1], ['one', 'two'], 'wrong']) {
    await assert.rejects(commitTaskBulkAiDraft({ ...writer({ receipt }).scope, draft: card() }), /COPILOT_COMMIT_FAILED/);
  }
});

test('batch writer stops on abort without starting a subsequent card', async () => {
  const { scope, writes } = writer();
  const controller = new AbortController();
  const outcomes = await commitTaskBulkAiDrafts({
    ...scope, drafts: [card(), card('A02a')], signal: controller.signal,
    onDraftStatus: (_, status) => { if (status === 'saved') controller.abort(); },
  });
  assert.equal(writes.length, 1);
  assert.deepEqual(outcomes.map(o => o.status), ['saved']);
});

test('drawer cleanup and compact close are gated by synchronous or asynchronous consumption with snapshot guard', () => {
  const source = (path: string) => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
  const drawer = source('components/copilot/CopilotDrawer.tsx');
  assert.ok(drawer.split('\n').length <= 400);
  for (const path of ['lib/task-ai-bulk-parse.ts', 'lib/task-ai-bulk.ts']) assert.ok(source(path).split('\n').length <= 350);
  const handler = drawer.slice(drawer.indexOf('function handleBulkHandoff()'), drawer.indexOf('function submitComposer()'));
  const asyncBlock = drawer.slice(drawer.indexOf('useEffect(() => subscribeAiBulkHandoffConsumed'), drawer.indexOf('function handleBulkHandoff()'));
  assert.match(asyncBlock, /lastConsumedHandoffIdRef\.current = consumed\.id/);
  assert.match(asyncBlock, /if \(pending\?\.id !== consumed\.id\) return;/);
  assert.match(asyncBlock, /if \(textRef\.current !== pending\.text \|\| !sameUrls\) return;/);
  const sync = /if \(lastConsumedHandoffIdRef\.current === staged\.id\) \{([\s\S]*?)\} else \{/.exec(handler);
  assert.ok(sync);
  assert.ok(handler.indexOf('const staged = stageAiBulkHandoff(') >= 0 && handler.indexOf('stageAiBulkHandoff(') < sync.index);
  assert.match(handler, /userId,/);
  assert.match(handler, /pendingHandoffRef\.current = \{ id: staged\.id, text, urls \};[\s\S]*onNavigate\?\.\(/);
  assert.doesNotMatch(handler.replace(sync[0], ''), /setText|setImages|setImportedChat|releaseUrl|onClose|closeRef/);
  for (const body of [sync[1], asyncBlock]) {
    assert.match(body, /pendingHandoffRef\.current = null/);
    assert.match(body, /urls\.forEach\(releaseUrl\)/);
    assert.match(body, /setText\(''\); setImages\(\[\]\); setImportedChat\(null\)/);
    assert.match(body, /if \(isCompactViewport\(\)\) closeRef\.current\(\)/);
  }
  assert.match(drawer, /dropPendingHandoff\(\)/);
});

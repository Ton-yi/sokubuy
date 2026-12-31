import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_COPILOT_GEMINI_MODEL, DEFAULT_COPILOT_TOKENROUTER_GEMINI_MODEL, buildGeminiThinkingConfig,
  resolvePlatformFeatureConfig, normalizePlatformAiSettings, probeTweetAiChannelStatus,
} from '../supabase/functions/tweet-ai-autofill/providers.ts';
import { isLightweightCopilotQuery } from '../supabase/functions/sokubuy-copilot/handler.ts';
import {
  computeCopilotProgressPercent, estimateCopilotWorkload, isOptimisticCopilotMessage, remapProposalImageIndices,
  runCopilotBatchedInference, sliceCopilotImageBatches, type CopilotBatchChunkEvent, type RunCopilotBatchedInferenceOptions,
} from '../src/lib/copilot-batch-runner.ts';
import {
  appendCopilotReplyBatch, invokeSokubuyCopilot, type CopilotProposal, type CopilotInvokeResult, type CopilotMessage,
} from '../src/lib/ai-copilot.ts';
import { confirmCopilotProposalAtomically, resolveProposalCatalogBooth } from '../src/lib/ai-copilot-exec.ts';
import { confirmCopilotProposalBatch } from '../src/lib/ai-copilot-batch.ts';

test('Copilot Gemini routing and readiness share defaults, independent channel overrides and sanitized environment names', () => {
  assert.equal(DEFAULT_COPILOT_GEMINI_MODEL, 'gemini-2.5-flash');
  assert.equal(DEFAULT_COPILOT_TOKENROUTER_GEMINI_MODEL, 'google/gemini-2.5-flash');
  const vars: Record<string, string> = {
    GEMINI_API_KEY: 'fixture', TOKENROUTER_API_KEY: 'fixture', GEMINI_MODEL: 'generic',
    GEMINI_COPILOT_MODEL: 'bad name', TOKENROUTER_GEMINI_COPILOT_MODEL: '../bad',
  };
  const env = { get: (key: string) => vars[key] };
  function check(override: object, direct: string, router: string) {
    const settings = normalizePlatformAiSettings({
      version: 3, enabledModels: ['gemini'], defaultChannelOrder: ['tokenrouter', 'direct'],
      modelOverrides: { gemini: { directModel: 'slot', tokenRouterModel: 'google/slot' } },
      featureOverrides: { copilot: { channelOrder: ['direct', 'tokenrouter'], ...override } },
    });
    const routes = resolvePlatformFeatureConfig('copilot', env, settings).routes;
    assert.deepEqual(routes.map(r => r.model), [direct, router]);
    const status = probeTweetAiChannelStatus(env, settings).features.find(f => f.id === 'copilot');
    assert.deepEqual([status?.effectiveDirectModel, status?.effectiveTokenRouterModel], [direct, router]);
    assert.equal(status?.activeChannel, 'direct');
  }
  check({}, 'gemini-2.5-flash', 'google/gemini-2.5-flash');
  vars.GEMINI_COPILOT_MODEL = ' gemini-2.5-pro ';
  vars.TOKENROUTER_GEMINI_COPILOT_MODEL = 'google/gemini-2.5-pro';
  check({}, 'gemini-2.5-pro', 'google/gemini-2.5-pro');
  check({ directModel: 'gemini-3-flash' }, 'gemini-3-flash', 'google/gemini-2.5-pro');
  check({ tokenRouterModel: 'google/gemini-3-flash' }, 'gemini-2.5-pro', 'google/gemini-3-flash');
});

test('Gemini thinking budgets retain non-Copilot defaults and allow minimal reasoning', () => {
  for (const n of [0, 512, 512.8]) {
    assert.deepEqual(buildGeminiThinkingConfig('google/gemini-2.5-flash', { thinkingBudget: n }), { thinkingBudget: Math.floor(n) });
  }
  for (const n of [undefined, NaN, Infinity, -1]) {
    assert.deepEqual(buildGeminiThinkingConfig('gemini-2.5-pro', { thinkingBudget: n }), { thinkingBudget: 1024 });
  }
  assert.deepEqual(buildGeminiThinkingConfig('gemini-2.5-flash'), { thinkingBudget: 1024 });
  assert.deepEqual(buildGeminiThinkingConfig('gemini-2.5-pro', { thinkingBudget: 0 }), { thinkingBudget: 128 });
  assert.deepEqual(buildGeminiThinkingConfig('google/gemini-2.5-pro-preview', { thinkingBudget: 127.9 }), { thinkingBudget: 128 });
  assert.deepEqual(buildGeminiThinkingConfig('gemini-2.5-pro', { thinkingBudget: 512 }), { thinkingBudget: 512 });
  assert.deepEqual(buildGeminiThinkingConfig('gemini-3.5-pro', { thinkingBudget: 0 }), { thinkingLevel: 'LOW' });
  assert.deepEqual(buildGeminiThinkingConfig('pro/gemini-2.5-flash', { thinkingBudget: 0 }), { thinkingBudget: 0 });
  assert.deepEqual(buildGeminiThinkingConfig('gemini-3.5-flash', { thinkingBudget: 0 }), { thinkingLevel: 'MINIMAL' });
  assert.deepEqual(buildGeminiThinkingConfig('google/gemini-3-flash', { thinkingBudget: 512 }), { thinkingLevel: 'LOW' });
  assert.equal(buildGeminiThinkingConfig('gemini-2.0-flash'), null);
});

test('client and Edge distinguish short questions from booth, order, price, image and forwarded chat inputs', () => {
  const yes = ['你好', 'C109 进度怎么样？', 'C108\n还有多少任务？', 'gpt-5 怎么配置', 'gemini-2.5', 'a'.repeat(220)];
  const no = ['', '  ', 'a'.repeat(221), 'a\nb\nc', 'https://example.test', 'https://x.com/name/status/111',
    'A12', 'B05', 'A12 小明 两本', 'Ａ１２', 'B05b',
    'https://twitter.com/name/status/123', 'A-01a', 'B-41', 'A12a', 'シ01ab', 'め-04b', '东1 A12',
    '¥1500', '￥ 800', '1000 円', '500 JPY', '单价', '价格上限', '帮小明记新刊', '帮我记录', '新增任务',
    '要 2', 'x3', '2 本', '登録', 'タスク作成', 'Add a task', 'import orders', 'draft a proposal'];
  for (const text of [...yes, ...no]) {
    assert.equal(isLightweightCopilotQuery(text, 0), yes.includes(text), text);
    assert.equal(estimateCopilotWorkload({ text, imageCount: 0 }).isLightweight, yes.includes(text), text);
  }
  assert.equal(isLightweightCopilotQuery('你好', 1), false);
  assert.equal(estimateCopilotWorkload({ text: 'C109 A12 B05 gpt-5 gemini-2.5', imageCount: 0 }).detectedBoothCount, 2);
});

const images = Array.from({ length: 8 }, (_, i) => ({ mimeType: 'image/jpeg' as const, dataBase64: String(i) }));
const userId = crypto.randomUUID(), teamId = crypto.randomUUID(), eventId = crypto.randomUUID();
const proposal: CopilotProposal = {
  kind: 'task_batch_proposal', teamId, eventId, eventDay: null, eventName: 'C109', hallName: 'east', boothCode: 'B-02a',
  boothName: null, boothInfoUrl: null, customerName: 'Alice', priority: 'normal', orderNote: null, imageIndices: [0],
  items: [{ itemName: 'Book', quantity: 1, unitPriceMinor: null, imageIndex: 0 }],
};
const answer: CopilotInvokeResult = {
  reply: 'Ready', navActions: [{ route: 'directory', label: 'Home' }], proposal, proposals: [proposal, proposal],
};

test('balanced slices preserve image order and estimate workload at each threshold', () => {
  const expected = [[0], [1], [2], [3], [2,2], [3,2], [3,3], [3,2,2], [3,3,2]];
  for (const [imageCount, lengths] of expected.entries()) {
    const input = images.slice(0, imageCount);
    const batches = sliceCopilotImageBatches(input);
    assert.deepEqual(batches.map(b => b.images.length), lengths);
    assert.deepEqual(batches.flatMap(b => b.images), input);
    const estimate = estimateCopilotWorkload({ text: ' hello ', imageCount });
    assert.equal(estimate.batchCount, batches.length);
    assert.equal(estimate.charCount, 5);
    assert.equal(estimate.heavy, imageCount >= 4);
    assert.equal(estimate.reason, imageCount >= 4 ? 'multi_image' : null);
  }
  assert.equal(estimateCopilotWorkload({ text: 'a'.repeat(800), imageCount: 0, detectedBoothCount: 4 }).reason, 'long_chat');
  assert.equal(estimateCopilotWorkload({ text: 'A-01a B-03 シ01ab め-04b', imageCount: 0 }).reason, 'many_booths');
  assert.equal(estimateCopilotWorkload({ text: 'ok', imageCount: 0, detectedBoothCount: 4 }).reason, 'many_booths');
  assert.equal(estimateCopilotWorkload({ text: 'https://x.com/abc/status/123', imageCount: 0 }).hasTweetUrl, true);
});

test('index remapping drops invalid references and their crops without mutating the source', () => {
  const item = proposal.items[0];
  const cropBox = { x: 0, y: 0, width: 1, height: 1 };
  const original = { ...proposal, imageIndices: [1,1,-1,0,2,0.5],
    items: [item, { ...item, imageIndex: 2, cropBox }, { ...item, imageIndex: null, cropBox }] };
  const [mapped] = remapProposalImageIndices([original], 3, 2);
  assert.deepEqual(mapped.imageIndices, [4,3]);
  assert.equal(mapped.items[0].imageIndex, 3);
  assert.equal(mapped.items[1].imageIndex, undefined);
  assert.equal(mapped.items[1].cropBox, undefined);
  assert.equal(mapped.items[2].imageIndex, null);
  assert.equal(mapped.items[2].cropBox, undefined);
  assert.equal(item.imageIndex, 0);
});

test('progress stages respect upload, analysis and rendering boundaries', () => {
  const state = { totalImages: 8, uploadedCount: 0, completedImages: 0, completedBatches: 0, totalBatches: 3 };
  const pct = computeCopilotProgressPercent;
  assert.equal(pct({ ...state, stage: 'uploading' }), 0);
  assert.equal(pct({ ...state, stage: 'uploading', uploadedCount: 8 }), 25);
  assert.equal(pct({ ...state, stage: 'preparing' }), 30);
  assert.equal(pct({ ...state, stage: 'analyzing' }), 35);
  assert.equal(pct({ ...state, stage: 'analyzing', completedImages: 8 }), 88);
  assert.equal(pct({ ...state, stage: 'rendering' }), 94);
  assert.equal(pct({ ...state, stage: 'rendering', completedBatches: 3 }), 100);
});

function turn(overrides: Partial<RunCopilotBatchedInferenceOptions>): RunCopilotBatchedInferenceOptions {
  return {
    threadId: 'thread', sourceMessageId: 'question', message: 'draft', images,
    sourceAttachments: [{ path: 'sample.jpg', mimeType: 'image/jpeg' }],
    signal: new AbortController().signal, invokeBatch: async () => answer,
    persistBatch: async () => [], onBatchChunk: () => {}, ...overrides,
  };
}

test('later batches remove tweet links, preserve unrelated text, and limit drafting to their own image range', async () => {
  const x = 'https://x.com/artist/status/123?s=20';
  const twitter = 'https://mobile.twitter.com/artist/status/456';
  const instruction = 'Draft ONLY booths/items visible in these attached images; do not repeat earlier batches or pasted links.]';
  for (const [message, prefix] of [
    ['  Alice  ' + x + '  第二天\r\n\r\n' + twitter + '\n   https://example.com/catalog  ',
      'Alice 第二天\nhttps://example.com/catalog\n\n'],
    [x + '\n' + twitter, ''],
    ['draft', 'draft\n\n'],
  ]) {
    const sent: string[] = [];
    await runCopilotBatchedInference(turn({
      message, invokeBatch: async ctx => { sent.push(ctx.message); return answer; },
    }));
    assert.deepEqual(sent, [
      message,
      prefix + '[Batch 2/3: images 4-6 of 8. ' + instruction,
      prefix + '[Batch 3/3: images 7-8 of 8. ' + instruction,
    ]);
  }
});

test('inference displays every chunk before slow saves, remaps indices, and returns persisted rows in batch order', async () => {
  const chunks: CopilotBatchChunkEvent[] = [];
  const progress: number[] = [];
  const releases: Array<() => void> = [];
  const result = await runCopilotBatchedInference(turn({
    invokeBatch: async ctx => {
      assert.equal(chunks.length, ctx.batchIndex);
      assert.equal(ctx.images[0].dataBase64, String(ctx.imageOffset));
      return answer;
    },
    persistBatch: (index, remapped, count) => {
      assert.equal(count, 3);
      assert.equal(remapped.proposal?.items[0].imageIndex, index * 3);
      return new Promise(resolve => { releases[index] = () => resolve([{ id: String(index) } as CopilotMessage]); });
    },
    onProgress: e => {
      assert.ok(e.percent > (progress.at(-1) ?? 0));
      progress.push(e.percent);
      if (progress.length === 1) assert.deepEqual([e.stage, e.currentBatch], ['preparing', 1]);
    },
    onBatchChunk: chunk => {
      chunks.push(chunk);
      const [first, second] = chunk.optimisticMessages;
      assert.equal(first.id, 'optimistic:question:b' + chunk.batchIndex + ':p0');
      assert.ok(isOptimisticCopilotMessage(second));
      assert.deepEqual([first.content, second.content], ['Ready', '']);
      assert.deepEqual([first.navActions, second.navActions], [answer.navActions, []]);
      assert.equal(first.sourceAttachments?.[0].path, 'sample.jpg');
      if (chunks.length === 3) for (const release of releases.reverse()) release();
    },
  }));
  assert.deepEqual(chunks.map(c => c.completedImages), [3,6,8]);
  assert.equal(progress.at(-1), 100);
  assert.deepEqual(result.persistedMessages.map(m => m.id), ['0','1','2']);
  assert.equal(result.remainingImageStartIndex, 8);
  assert.equal(result.aborted, false);
});

test('failed save resolves safely and exposes a retry without repeating inference', async () => {
  let attempts = 0;
  let retrySave!: () => Promise<CopilotMessage[]>;
  let chunk!: CopilotBatchChunkEvent;
  const result = await runCopilotBatchedInference(turn({
    images: [], invokeBatch: async () => ({ ...answer, proposal: null, proposals: [] }),
    persistBatch: async () => {
      if (++attempts === 1) throw new Error('offline');
      return [{ id: 'real' } as CopilotMessage];
    },
    onBatchChunk: event => { chunk = event; },
    onPersistError: (error, index, retry) => {
      assert.equal(index, 0);
      assert.match(String(error), /offline/);
      retrySave = retry;
    },
  }));
  assert.equal(chunk.optimisticMessages.length, 1);
  assert.equal(chunk.optimisticMessages[0].proposalStatus, null);
  assert.deepEqual(await chunk.persistedPromise, []);
  assert.deepEqual(result.persistedMessages, []);
  assert.equal((await retrySave())[0].id, 'real');
  assert.equal(attempts, 2);
});

test('abort between or inside slices returns the exact unsent offset without waiting for pending saves', async () => {
  for (const inside of [false, true]) {
    const controller = new AbortController();
    const result = await runCopilotBatchedInference(turn({
      signal: controller.signal, images: images.slice(0, 4),
      invokeBatch: async ({ batchIndex }) => {
        if (batchIndex === 1) { controller.abort(); throw new Error('cancelled'); }
        return answer;
      },
      persistBatch: () => new Promise(() => {}),
      onBatchChunk: () => { if (!inside) controller.abort(); },
    }));
    assert.deepEqual(result, { aborted: true, completedBatches: 1, totalBatches: 2, remainingImageStartIndex: 2, persistedMessages: [] });
  }
  await assert.rejects(runCopilotBatchedInference(turn({
    invokeBatch: async ({ batchIndex }) => { if (batchIndex) throw new Error('offline'); return answer; },
  })), { message: 'offline', completedBatches: 1, remainingImageStartIndex: 3 });
});

const auth = { getSession: async () => ({ data: { session: { user: { id: userId }, access_token: 'fixture' } } }) };

test('client forwards explicit summary preferences and validates batch reply identity', async () => {
  let wrongThread = false;
  const bodies: Record<string, unknown>[] = [];
  const client = {
    auth,
    functions: { invoke: async (_: string, options: { body: Record<string, unknown> }) => {
      bodies.push(options.body);
      return { data: answer, error: null };
    } },
    rpc(name: string, args: Record<string, unknown>) {
      assert.equal(name, 'ai_copilot_append_reply_batch');
      assert.deepEqual(args, {
        p_thread_id: 'thread', p_source_message_id: 'question', p_batch_index: 1, p_content: answer.reply,
        p_nav_actions: answer.navActions, p_proposals: answer.proposals,
      });
      const row = { role: 'assistant', threadId: wrongThread ? 'other' : 'thread', sourceMessageId: 'question' };
      return { setHeader: () => ({ data: { messages: [{ ...row, id: 'a' }, { ...row, id: 'b' }] }, error: null }) };
    },
  } as unknown as SupabaseClient;
  for (const skipHallPrefixes of [true, false, undefined]) {
    await invokeSokubuyCopilot(client, userId, { message: 'Q', skipHallPrefixes });
  }
  assert.deepEqual(bodies, [{ message: 'Q', skipHallPrefixes: true }, { message: 'Q', skipHallPrefixes: false }, { message: 'Q' }]);
  const save = () => appendCopilotReplyBatch(client, userId, 'thread', 'question', 1, answer);
  assert.deepEqual((await save()).map(m => m.id), ['a','b']);
  wrongThread = true;
  await assert.rejects(save(), /COPILOT_APPEND_FAILED/);
});

function catalogFixture() {
  const days = ['2026-12-28', '2026-12-29', '2026-12-30'];
  const mapIds = days.map(() => crypto.randomUUID());
  const ids = days.map(() => crypto.randomUUID());
  const calls: string[] = [];
  const loaded: number[][] = [];
  // Day 3 precedes Day 2 in the sparse response. Only Day 2 matches the hall hint.
  const halls = [0, 2, 1].map(i => ({
    id: 'h' + i, venueName: 'Venue', name: ['North', 'East 1', 'West'][i], day: days[i],
    mapId: mapIds[i], templateVersionId: 'v' + i, boothCount: 1, canAdd: true, activeBooths: [],
  }));
  const client = {
    auth,
    rpc(fn: string, args: Record<string, unknown>) {
      calls.push(fn);
      function data() {
        if (fn === 'task_entry_booth_meta') {
          assert.equal(args.p_booth_id, ids[1]);
          return { revision: '1', booth: { id: ids[1] }, mapId: mapIds[1], day: days[1] };
        }
        if (fn === 'task_entry_catalog_sparse') return { days, halls, customers: [], canAdd: true };
        if (fn === 'get_event_map_booth_dictionary') {
          const indices = (args.p_map_ids as string[]).map(id => mapIds.findIndex(m => m === id));
          loaded.push(indices.map(i => i + 1));
          return indices.map(i => ({
            mapId: mapIds[i], templateVersionId: 'v' + i,
            booths: [[ids[i], ['A-01a','B-02a','C-03a'][i], 'ABC'[i], i + 1, 'a', 'cell']],
          }));
        }
        if (fn === 'ai_copilot_claim_proposal_execution') {
          return { claimed: true, claimToken: args.p_claim_token, operationId: args.p_message_id };
        }
        if (fn === 'ai_copilot_release_proposal_claim') return { released: true };
        if (fn === 'task_entry_add') {
          const cmd = args.p_command as { boothId: string; items: { taskId: string }[] };
          assert.equal(cmd.boothId, ids[1]);
          return { taskIds: cmd.items.map(item => item.taskId) };
        }
        throw new Error('Unexpected RPC: ' + fn);
      }
      const execute = async () => ({ data: data(), error: null });
      return { setHeader() { return this; }, abortSignal: execute, then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) => execute().then(resolve, reject) };
    },
  } as unknown as SupabaseClient;
  const matched: CopilotProposal = { ...proposal, boothMatch: {
    matched: true, boothId: ids[1], joinedBoothId: null, eventDay: null, hallId: null,
    hallName: null, boothCode: 'B-02a', existingBoothName: null,
  } };
  return { scope: { client, teamId, eventId, userId }, days, loaded, calls, matched };
}

test('both atomic and packed execution use one map by ID or stop after the first matching deferred day', async () => {
  for (const legacy of [true, false]) {
    for (const byId of [true, false]) {
      const { scope, loaded, calls, matched } = catalogFixture();
      const input = { client: scope.client, userId, messageId: crypto.randomUUID() };
      const entry = { proposal: byId ? matched : proposal, attachCatalogImages: false };
      if (legacy) {
        const outcome = await confirmCopilotProposalBatch({
          ...input, entries: [{ ...entry, index: 1 }], totalProposalCount: 2, remainingPendingAfter: 1,
        });
        if (outcome.outcomes[0]?.status === 'error') throw outcome.outcomes[0].error;
        assert.equal(outcome.outcomes[0]?.status, 'executed');
      } else {
        const outcome = await confirmCopilotProposalAtomically({ ...input, ...entry });
        assert.equal(outcome.status, 'executed');
      }
      assert.equal(calls.includes('task_entry_booth_meta'), byId);
      assert.ok(!calls.includes('task_entry_catalog'));
      assert.deepEqual(loaded, byId ? [[2]] : [[1],[2]]);
    }
  }
});

test('explicit and matched days stay scoped and reuse cached catalogs', async () => {
  const { scope, days, calls, loaded, matched } = catalogFixture();
  const signal = new AbortController().signal;
  const catalogs = new Map();
  const dayOnly = { ...matched, boothMatch: { ...matched.boothMatch!, eventDay: days[1] } };
  const missing = await resolveProposalCatalogBooth(scope, { ...dayOnly, eventDay: days[0] }, signal, catalogs);
  assert.equal(missing.resolved, null);
  assert.deepEqual(loaded, [[1]]);
  for (let i = 0; i < 2; i++) {
    const found = await resolveProposalCatalogBooth(scope, dayOnly, signal, catalogs);
    assert.equal(found.resolved?.hall.day, days[1]);
  }
  assert.deepEqual(loaded, [[1],[2]]);
  assert.equal(calls.filter(fn => fn === 'task_entry_catalog_sparse').length, 2);
  assert.ok(!calls.includes('task_entry_booth_meta'));
});

test('deferred preferred hall beats a Day 1 fallback collision and detects multi-day ambiguity', async () => {
  const days = ['2026-12-28', '2026-12-29', '2026-12-30'];
  const makeCase = (boothsByDay: [readonly [string, string, number], readonly [string, string, number], readonly [string, string, number]]) => {
    const mapIds = days.map(() => crypto.randomUUID());
    const ids = days.map(() => crypto.randomUUID());
    const halls = [
      { id: 'h0', venueName: 'Venue', name: 'North', day: days[0], mapId: mapIds[0], templateVersionId: 'v0', boothCount: 1, canAdd: true, activeBooths: [] },
      { id: 'h1', venueName: 'Venue', name: 'East 1', day: days[1], mapId: mapIds[1], templateVersionId: 'v1', boothCount: 1, canAdd: true, activeBooths: [] },
      { id: 'h2', venueName: 'Venue', name: 'East 1', day: days[2], mapId: mapIds[2], templateVersionId: 'v2', boothCount: 1, canAdd: true, activeBooths: [] },
    ];
    const client = {
      auth,
      rpc(fn: string, args: Record<string, unknown>) {
        const execute = async () => {
          if (fn === 'task_entry_catalog_sparse') return { data: { days, halls, customers: [], canAdd: true }, error: null };
          if (fn === 'get_event_map_booth_dictionary') {
            const indices = (args.p_map_ids as string[]).map(id => mapIds.findIndex(m => m === id));
            return { data: indices.map(i => {
              const [code, prefix, num] = boothsByDay[i]!;
              return { mapId: mapIds[i], templateVersionId: 'v' + i, booths: [[ids[i], code, prefix, num, 'a', 'cell']] };
            }), error: null };
          }
          throw new Error('Unexpected RPC: ' + fn);
        };
        return { setHeader() { return this; }, abortSignal: execute, then: (r: (v: unknown) => void, e: (x: unknown) => void) => execute().then(r, e) };
      },
    } as unknown as SupabaseClient;
    return { client, ids };
  };

  // Day 1 (North) AND Day 2 (East 1) both contain A-01a, while proposal hints hallName='East 1' -> Day 2 wins over Day 1 fallback
  const case1 = makeCase([['A-01a', 'A', 1], ['A-01a', 'A', 1], ['Z-99a', 'Z', 99]]);
  const res1 = await resolveProposalCatalogBooth(
    { client: case1.client, teamId, eventId, userId },
    { ...proposal, eventDay: null, hallName: 'East 1', boothCode: 'A-01a', boothMatch: null },
    new AbortController().signal,
  );
  assert.equal(res1.resolved?.hall.day, days[1]);
  assert.equal(res1.resolved?.booth.id, case1.ids[1]);

  // Day 2 (East 1) AND Day 3 (East 1) both contain A-01a with eventDay: null -> ambiguity rejected (null) instead of committing to wrong day
  const case2 = makeCase([['X-01a', 'X', 1], ['A-01a', 'A', 1], ['A-01a', 'A', 1]]);
  const res2 = await resolveProposalCatalogBooth(
    { client: case2.client, teamId, eventId, userId },
    { ...proposal, eventDay: null, hallName: 'East 1', boothCode: 'A-01a', boothMatch: null },
    new AbortController().signal,
  );
  assert.equal(res2.resolved, null);
});

test('continuation batch strips processed tweet URLs and adds slice-only guard even on batch 0', async () => {
  const seenMessages: string[] = [];
  await runCopilotBatchedInference({
    threadId: 't1', sourceMessageId: 'm1', sourceAttachments: [],
    message: 'https://x.com/circle/status/999 帮小明整理余下品书',
    images: [{ mimeType: 'image/webp', dataBase64: 'AA==' }],
    continuation: true,
    signal: new AbortController().signal,
    invokeBatch: async ctx => { seenMessages.push(ctx.message); return answer; },
    persistBatch: async () => [],
    onBatchChunk: () => {},
  });
  assert.equal(seenMessages.length, 1);
  assert.doesNotMatch(seenMessages[0]!, /x\.com/);
  assert.match(seenMessages[0]!, /Continuation batch.*Draft ONLY booths\/items visible/i);
});

test('a failed linked reply save must not append an orphan draft if an error mentions the RPC', async () => {
  const { appendCopilotReplyBatchCompat } = await import('../src/components/copilot/copilot-drawer-helpers.ts');
  for (const code of ['42501', '57014', 'RPC_ERROR']) {
    const calls: string[] = [];
    const client = {
      auth,
      rpc(name: string) {
        calls.push(name);
        return { setHeader: () => name === 'ai_copilot_append_message' ? { data: { id: 'orphan' }, error: null }
          : { data: null, error: { code, message: 'request to ai_copilot_append_reply_batch failed' } } };
      },
    } as unknown as SupabaseClient;
    await assert.rejects(appendCopilotReplyBatchCompat(client, userId, 'thread', 'question', 1, 2, answer), /COPILOT_APPEND_FAILED/);
    assert.deepEqual(calls, ['ai_copilot_append_reply_batch']);
  }
});

test('sync keeps retries for an identical proposal in another batch and recognizes the saved slot after edits', async () => {
  const { matchPersistedRows, mergeSyncedRows } = await import('../src/components/copilot/copilot-drawer-helpers.ts');
  const { listCopilotMessages } = await import('../src/lib/ai-copilot.ts');
  const chunks: CopilotBatchChunkEvent[] = [];
  await runCopilotBatchedInference(turn({ onBatchChunk: chunk => { chunks.push(chunk); } }));
  const first = chunks[0].optimisticMessages[0], second = chunks[1].optimisticMessages[0];
  const messages = [{ ...second, id: 'saved', replyIndex: 8 }];
  const client = { auth, rpc: () => ({ setHeader: () => ({ data: { messages }, error: null }) }) } as unknown as SupabaseClient;
  const synced = await listCopilotMessages(client, userId, first.threadId);
  assert.deepEqual([...matchPersistedRows([first, second], synced, new Set())], [second.id]);
  assert.deepEqual(mergeSyncedRows(synced, [first, second], first.threadId, false, new Set([first.id]))
    .map(row => row.id), ['saved', first.id]);
  assert.deepEqual(mergeSyncedRows(synced, [first, second], first.threadId, false, new Set())
    .map(row => row.id), ['saved', first.id]);
  synced[0].proposal = { ...proposal, boothCode: 'C-52' };
  assert.deepEqual([...matchPersistedRows([first, second], synced, new Set())], [second.id]);
});

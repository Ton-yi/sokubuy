import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildGeminiThinkingConfig,
  DEFAULT_PLATFORM_AI_SETTINGS,
  normalizePlatformAiSettings,
  probeTweetAiChannelStatus,
  resolvePlatformFeatureConfig,
  type TweetAiProviderEnv,
} from '../supabase/functions/tweet-ai-autofill/providers.ts';
import {
  createSokubuyCopilotHandler,
  type CopilotSupabaseLike,
} from '../supabase/functions/sokubuy-copilot/handler.ts';
import {
  uploadCopilotImages,
} from '../src/lib/copilot-images.ts';
import type {
  CopilotAttachment,
  CopilotInvokeResult,
  CopilotMessage,
  CopilotProposal,
} from '../src/lib/ai-copilot.ts';
import { confirmCopilotProposalAtomically } from '../src/lib/ai-copilot-exec.ts';
import { resetBoothDictionaryCache } from '../src/lib/map-booth-dictionary-cache.ts';
import { workspaceCopilotZh } from '../src/i18n/workspace-copilot-zh.ts';
import { workspaceCopilotJa } from '../src/i18n/workspace-copilot-ja.ts';
import { workspaceCopilotEn } from '../src/i18n/workspace-copilot-en.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const THREAD_ID = '44444444-4444-4444-8444-444444444444';
const RESV_ID = '55555555-5555-4555-8555-555555555555';

const makeEnv = (values: Record<string, string | undefined>): TweetAiProviderEnv => ({
  get: name => values[name],
});

function makePngBase64(): string {
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return Buffer.from(bytes).toString('base64');
}

function makeJpegFile(index: number, bytes = 8): File {
  const raw = new Uint8Array(bytes);
  raw.set([0xff, 0xd8, 0xff, index & 0xff]);
  return new File([raw], `page-${index}.jpg`, { type: 'image/jpeg' });
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ');
}

function extractPlaceholders(value: string): string[] {
  return [...value.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]!).sort();
}

function makeSampleProposal(overrides: Partial<CopilotProposal> = {}): CopilotProposal {
  return {
    kind: 'task_batch_proposal',
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    eventName: 'C109',
    eventDay: '2026-12-30',
    hallName: '东1',
    boothCode: 'A-01a',
    boothName: '星屑工坊',
    boothInfoUrl: null,
    customerName: 'Alice',
    priority: 'normal',
    orderNote: null,
    imageIndices: [0],
    items: [{ itemName: '新刊套装', quantity: 1, unitPriceMinor: 1500, imageIndex: 0 }],
    ...overrides,
  };
}

// ============================================================================
// 1. Routing, Thinking Budgets, Parallel RPCs & Fast Failover
// ============================================================================
test('Wave I.1a: copilot defaults to gemini-2.5-flash (direct & tokenrouter) while honoring Super Admin featureOverrides', () => {
  const env = makeEnv({
    GEMINI_API_KEY: 'gem-key',
    OPENAI_API_KEY: 'oai-key',
    TOKENROUTER_API_KEY: 'tr-key',
  });

  const resolvedDefault = resolvePlatformFeatureConfig('copilot', env, DEFAULT_PLATFORM_AI_SETTINGS);
  assert.equal(resolvedDefault.modelId, 'gemini');
  assert.equal(resolvedDefault.enabled, true);
  assert.deepEqual(
    resolvedDefault.routes.map(r => [r.channel, r.model]),
    [
      ['direct', 'gemini-2.5-flash'],
      ['tokenrouter', 'google/gemini-2.5-flash'],
    ],
    'default copilot routing must use gemini-2.5-flash on direct and google/gemini-2.5-flash on tokenrouter',
  );

  const probe = probeTweetAiChannelStatus(env, DEFAULT_PLATFORM_AI_SETTINGS);
  const copilotReadiness = probe.features.find(f => f.id === 'copilot');
  assert.equal(copilotReadiness?.effectiveDirectModel, 'gemini-2.5-flash');
  assert.equal(copilotReadiness?.effectiveTokenRouterModel, 'google/gemini-2.5-flash');

  // Explicit Super Admin override on Gemini models must be honored 100%
  const customGeminiSettings = normalizePlatformAiSettings({
    version: 4,
    enabledModels: ['gemini', 'openai'],
    defaultChannelOrder: ['direct', 'tokenrouter'],
    featureOverrides: {
      copilot: {
        directModel: 'gemini-3.5-flash',
        tokenRouterModel: 'google/gemini-3.5-flash',
      },
    },
  });
  const resolvedCustomGemini = resolvePlatformFeatureConfig('copilot', env, customGeminiSettings);
  assert.deepEqual(
    resolvedCustomGemini.routes.map(r => [r.channel, r.model]),
    [
      ['direct', 'gemini-3.5-flash'],
      ['tokenrouter', 'google/gemini-3.5-flash'],
    ],
    'explicit Super Admin featureOverrides.copilot directModel/tokenRouterModel must override default',
  );

  // Explicit Super Admin override to OpenAI must also be honored
  const customOpenAiSettings = normalizePlatformAiSettings({
    version: 5,
    enabledModels: ['gemini', 'openai'],
    defaultChannelOrder: ['direct', 'tokenrouter'],
    featureOverrides: {
      copilot: {
        modelId: 'openai',
        channelOrder: ['tokenrouter', 'direct'],
        directModel: 'gpt-4.1-mini',
        tokenRouterModel: 'openai/gpt-5.4-mini',
      },
    },
  });
  const resolvedOpenAi = resolvePlatformFeatureConfig('copilot', env, customOpenAiSettings);
  assert.equal(resolvedOpenAi.modelId, 'openai');
  assert.deepEqual(
    resolvedOpenAi.routes.map(r => [r.channel, r.model]),
    [
      ['tokenrouter', 'openai/gpt-5.4-mini'],
      ['direct', 'gpt-4.1-mini'],
    ],
  );

  // buildGeminiThinkingConfig must accept explicit thinkingBudget (0 and 512) while keeping 1024 default
  const buildThinking = buildGeminiThinkingConfig as (
    model: string,
    options?: { thinkingBudget?: number },
  ) => Record<string, unknown> | null;
  assert.deepEqual(buildThinking('gemini-2.5-flash', { thinkingBudget: 0 }), { thinkingBudget: 0 });
  assert.deepEqual(buildThinking('gemini-2.5-flash', { thinkingBudget: 512 }), { thinkingBudget: 512 });
  assert.deepEqual(buildThinking('gemini-2.5-flash'), { thinkingBudget: 1024 });
  assert.deepEqual(buildThinking('gemini-3.5-flash', { thinkingBudget: 0 }), { thinkingLevel: 'MINIMAL' });
});

test('Wave I.1b: lightweight Q&A vs vision profiles, parallel initial RPCs, and fast failover on stall/error', async () => {
  const summaryCalls: Array<Record<string, unknown> | undefined> = [];
  let inFlightInitRpcs = 0;
  let maxConcurrentInitRpcs = 0;
  let resolveContextCalls = 0;
  const seenFetchRequests: Array<{ url: string; body: Record<string, unknown> }> = [];

  async function trackParallelInit<T>(work: () => T): Promise<T> {
    inFlightInitRpcs += 1;
    maxConcurrentInitRpcs = Math.max(maxConcurrentInitRpcs, inFlightInitRpcs);
    await new Promise(resolve => setTimeout(resolve, 25));
    try {
      return work();
    } finally {
      inFlightInitRpcs -= 1;
    }
  }

  function buildHandler(fetchImpl: typeof fetch) {
    const service = {
      async rpc(fn: string) {
        if (fn === 'tweet_ai_get_platform_settings') {
          return trackParallelInit(() => ({
            data: { version: 2, enabledModels: ['gemini'], defaultChannelOrder: ['direct', 'tokenrouter'] },
            error: null,
          }));
        }
        if (fn === 'tweet_ai_resolve_context') {
          resolveContextCalls += 1;
          return trackParallelInit(() => ({
            data: { canUseAi: true, allowVision: true, allowedModels: ['gemini'] },
            error: null,
          }));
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
        return { data: {}, error: null };
      },
    };
    const caller = (): CopilotSupabaseLike => ({
      auth: {
        async getUser() {
          return { data: { user: { id: USER_ID, is_anonymous: false } }, error: null };
        },
      },
      async rpc(fn: string, params?: Record<string, unknown>) {
        if (fn === 'ai_copilot_read_workspace_summary') {
          summaryCalls.push(params);
          return trackParallelInit(() => ({
            data: {
              teams: [{ id: TEAM_ID, name: 'Alpha' }],
              events: [{ id: EVENT_ID, teamId: TEAM_ID, name: 'C109', status: 'active', canManage: true, days: ['2026-12-30'] }],
              previewEvents: [],
              activeEvent: { teamId: TEAM_ID, eventId: EVENT_ID, name: 'C109', canManage: true, halls: [] },
            },
            error: null,
          }));
        }
        return { data: null, error: { code: '42883', message: `Unexpected ${fn}` } };
      },
    });
    return createSokubuyCopilotHandler({
      service,
      caller,
      env: makeEnv({ GEMINI_API_KEY: 'gem-key', TOKENROUTER_API_KEY: 'tr-key' }),
      fetchImpl,
    });
  }

  // Case 1: Lightweight Q&A -> parallel 3-RPC launch, p_skip_hall_prefixes: true, thinkingBudget: 0, maxOutputTokens: 2048, fast error failover
  const qaHandler = buildHandler(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const parsedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    seenFetchRequests.push({ url, body: parsedBody });
    if (url.includes('generativelanguage.googleapis.com')) {
      return new Response('overloaded', { status: 503 });
    }
    return Response.json({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ reply: '可在成员管理中开启暗号加入。', navActions: [] }) }] } }],
    });
  });

  const qaRes = await qaHandler(new Request('https://example.test/copilot', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer jwt-token' },
    body: JSON.stringify({
      message: '怎么给活动开启暗号加入？',
      activeTeamId: TEAM_ID,
      activeEventId: EVENT_ID,
      locale: 'zh-CN',
    }),
  }));
  assert.equal(qaRes.status, 200);
  assert.equal(maxConcurrentInitRpcs, 3, 'summary, platform_settings, and speculative resolve_context must execute concurrently');
  assert.equal(resolveContextCalls, 1, 'speculative tweet_ai_resolve_context must be reused without a duplicate call');
  assert.equal(summaryCalls.at(-1)?.p_skip_hall_prefixes, true, 'lightweight text Q&A must pass p_skip_hall_prefixes: true');
  assert.equal(seenFetchRequests.length, 2, 'must fail over from direct 503 to tokenrouter');
  assert.ok(seenFetchRequests[0]!.url.includes('/models/gemini-2.5-flash:generateContent'));
  assert.ok(seenFetchRequests[1]!.url.includes('/models/google/gemini-2.5-flash:generateContent'));
  const qaGenCfg = seenFetchRequests[0]!.body.generationConfig as Record<string, unknown>;
  assert.deepEqual(qaGenCfg.thinkingConfig, { thinkingBudget: 0 }, 'lightweight Q&A must set thinkingBudget: 0');
  assert.equal(qaGenCfg.maxOutputTokens, 2048, 'lightweight Q&A must cap maxOutputTokens to 2048');

  // Case 2: Lightweight Q&A stall fast-failover timeout budget (<= 12_000 ms, not legacy 26_000 ms)
  const requestedTimeouts: number[] = [];
  const origAbortTimeout = AbortSignal.timeout;
  try {
    AbortSignal.timeout = ((ms: number) => {
      requestedTimeouts.push(ms);
      // Scale long route timeouts for fast deterministic stall simulation
      const scaled = ms >= 5_000 ? Math.max(25, Math.round(ms / 150)) : ms;
      return origAbortTimeout.call(AbortSignal, scaled);
    }) as typeof AbortSignal.timeout;

    let stallAttempts = 0;
    const stallHandler = buildHandler(async (input, init) => {
      stallAttempts += 1;
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('generativelanguage.googleapis.com')) {
        // Stall until attemptSignal aborts
        return await new Promise<Response>((_, reject) => {
          const sig = init?.signal;
          if (!sig) {
            reject(new Error('missing abort signal'));
            return;
          }
          if (sig.aborted) {
            reject(sig.reason);
            return;
          }
          sig.addEventListener('abort', () => reject(sig.reason), { once: true });
        });
      }
      return Response.json({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ reply: '备用通道已响应。', navActions: [] }) }] } }],
      });
    });

    const stallRes = await stallHandler(new Request('https://example.test/copilot', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer jwt-token' },
      body: JSON.stringify({
        message: '如何查看待办统计？',
        activeTeamId: TEAM_ID,
        activeEventId: EVENT_ID,
      }),
    }));
    assert.equal(stallRes.status, 200);
    assert.equal(stallAttempts, 2, 'stalled primary must fail over to backup channel');
    const routeTimeouts = requestedTimeouts.filter(ms => ms < 40_000);
    assert.ok(
      routeTimeouts.length >= 1 && routeTimeouts[0]! <= 12_000,
      `lightweight primary timeout must fail over quickly (<= 12000ms), got ${JSON.stringify(routeTimeouts)}`,
    );
  } finally {
    AbortSignal.timeout = origAbortTimeout;
  }

  // Case 3: Vision / drafting request -> thinkingBudget: 512, skipHallPrefixes false/omitted, maxOutputTokens >= 4096
  summaryCalls.length = 0;
  let visionBody: Record<string, unknown> | null = null;
  const visionHandler = buildHandler(async (_input, init) => {
    visionBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    return Response.json({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ reply: '已识别品书图。', navActions: [] }) }] } }],
    });
  });

  const visionRes = await visionHandler(new Request('https://example.test/copilot', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer jwt-token' },
    body: JSON.stringify({
      message: '帮 Alice 记一下这张品书图',
      images: [{ mimeType: 'image/png', dataBase64: makePngBase64() }],
      activeTeamId: TEAM_ID,
      activeEventId: EVENT_ID,
      locale: 'zh-CN',
    }),
  }));
  assert.equal(visionRes.status, 200);
  assert.notEqual(summaryCalls.at(-1)?.p_skip_hall_prefixes, true, 'vision drafting must NOT skip hall prefixes');
  const visionGenCfg = (visionBody as Record<string, unknown> | null)?.generationConfig as Record<string, unknown>;
  assert.deepEqual(visionGenCfg?.thinkingConfig, { thinkingBudget: 512 }, 'vision drafting must set thinkingBudget: 512');
  assert.ok(Number(visionGenCfg?.maxOutputTokens) >= 4096, 'vision drafting must allow >= 4096 output tokens');
});

// ============================================================================
// 2. SQL Prefix Consistency, Zero TOAST Scan & #field Isolation
// ============================================================================
test('Wave I.2: SQL migration is LF-only without BOM, removes template_snapshot->units TOAST scan, and never alters #field hot tables/RPCs', () => {
  const migrationRel = 'supabase/migrations/20261227040000_copilot_summary_fast.sql';
  const migrationPath = path.join(ROOT, migrationRel);
  assert.equal(fs.existsSync(migrationPath), true, `${migrationRel} must exist`);

  const bytes = fs.readFileSync(migrationPath);
  assert.equal(bytes.includes(13), false, `${migrationRel} must use LF line endings only (no CR)`);
  assert.equal(
    bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])),
    false,
    `${migrationRel} must NOT contain a UTF-8 BOM`,
  );

  const sql = bytes.toString('utf8');
  const stripped = stripSqlComments(sql);

  assert.match(stripped, /create\s+(?:or\s+replace\s+)?function\s+public\.ai_copilot_read_workspace_summary\b/i);
  assert.match(stripped, /\bp_skip_hall_prefixes\s+boolean\b/i, 'ai_copilot_read_workspace_summary must accept p_skip_hall_prefixes boolean');
  assert.match(stripped, /\bevent_booths\b/i, 'prefix extraction must read from public.event_booths index');
  assert.doesNotMatch(
    stripped,
    /template_snapshot\s*->>?\s*'units'/i,
    'ai_copilot_read_workspace_summary must NOT expand template_snapshot->\'units\' (zero TOAST scan)',
  );

  // Progressive multi-batch reply support
  assert.match(stripped, /create\s+(?:or\s+replace\s+)?function\s+public\.ai_copilot_append_reply_batch\b/i);

  // Must NEVER alter #field hot tables or hot RPCs
  const forbiddenFieldDdl = [
    /\balter\s+table\s+(?:if\s+exists\s+)?(?:public\.|private\.)?(?:booth_tasks|purchase_records)\b/i,
    /\bdrop\s+(?:table|trigger|index|function)\s+(?:if\s+exists\s+)?(?:public\.|private\.)?(?:booth_tasks|purchase_records|field_snapshot|get_event_field_map)\b/i,
    /\bcreate\s+(?:unique\s+)?index\b[\s\S]{0,120}\bon\s+(?:public\.|private\.)?(?:booth_tasks|purchase_records)\b/i,
    /\bcreate\s+(?:or\s+replace\s+)?trigger\b[\s\S]{0,120}\bon\s+(?:public\.|private\.)?(?:booth_tasks|purchase_records)\b/i,
    /\bcreate\s+(?:or\s+replace\s+)?function\s+(?:public\.|private\.)?(?:field_snapshot|get_event_field_map)\b/i,
  ];
  for (const pattern of forbiddenFieldDdl) {
    assert.doesNotMatch(stripped, pattern, `${migrationRel} must NEVER alter #field hot tables or RPCs`);
  }

  // Verify rollback-wrapped SQL test exists and follows LF / no-BOM discipline
  const verifyRel = 'database/verify-copilot-summary-fast.sql';
  const verifyPath = path.join(ROOT, verifyRel);
  assert.equal(fs.existsSync(verifyPath), true, `${verifyRel} must exist`);
  const verifyBytes = fs.readFileSync(verifyPath);
  assert.equal(verifyBytes.includes(13), false, `${verifyRel} must use LF line endings only`);
  assert.equal(verifyBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), false, `${verifyRel} must omit UTF-8 BOM`);
  const verifySql = stripSqlComments(verifyBytes.toString('utf8'));
  assert.match(verifySql, /\bbegin\s*;/i);
  assert.match(verifySql, /\brollback\s*;/i);
});

// ============================================================================
// 3. Image Upload Optimization (Single Auth, Concurrency 4, Progress, Abort)
// ============================================================================
test('Wave I.3: uploadCopilotImages fetches auth once for 6 images, runs concurrency 4, emits monotonic progress, and aborts cleanly', async () => {
  type UploadCopilotImagesOptionsFn = (
    client: SupabaseClient,
    userId: string,
    threadId: string,
    files: readonly File[],
    signalOrOptions?: AbortSignal | { signal?: AbortSignal; onProgress?: (completed: number, total: number) => void },
  ) => Promise<Array<{ attachment: CopilotAttachment; inlineImage: { mimeType: CopilotAttachment['mimeType']; dataBase64: string } }>>;

  const uploadBatch = uploadCopilotImages as unknown as UploadCopilotImagesOptionsFn;

  let getSessionCalls = 0;
  let inFlight = 0;
  let peakConcurrency = 0;
  const files = Array.from({ length: 6 }, (_, i) => makeJpegFile(i));
  const client = {
    auth: {
      async getSession() {
        getSessionCalls += 1;
        return { data: { session: { user: { id: USER_ID, is_anonymous: false }, access_token: 'tok-batch' } }, error: null };
      },
    },
    storage: {
      from(bucket: string) {
        assert.equal(bucket, 'stallrun-copilot-images');
        return {
          setHeader() { return this; },
          async upload() {
            inFlight += 1;
            peakConcurrency = Math.max(peakConcurrency, inFlight);
            await new Promise(resolve => setTimeout(resolve, 30));
            inFlight -= 1;
            return { error: null };
          },
        };
      },
    },
  } as unknown as SupabaseClient;

  const progressEvents: Array<[number, number]> = [];
  const saved = await uploadBatch(client, USER_ID, THREAD_ID, files, {
    onProgress: (completed, total) => progressEvents.push([completed, total]),
  });

  assert.equal(saved.length, 6);
  assert.equal(getSessionCalls, 1, 'getSession/mapRequestBearer must be called ONCE for the entire 6-image batch');
  assert.equal(peakConcurrency, 4, `expected concurrency 4 for 6-image batch, observed peak=${peakConcurrency}`);
  assert.deepEqual(
    progressEvents,
    [[1, 6], [2, 6], [3, 6], [4, 6], [5, 6], [6, 6]],
    'onProgress(completed, total) must fire monotonically from 1..6',
  );

  // AbortSignal cancellation must stop remaining queued uploads cleanly
  const controller = new AbortController();
  let startedUploads = 0;
  const abortClient = {
    auth: {
      async getSession() {
        return { data: { session: { user: { id: USER_ID, is_anonymous: false }, access_token: 'tok-abort' } }, error: null };
      },
    },
    storage: {
      from() {
        return {
          setHeader() { return this; },
          async upload() {
            startedUploads += 1;
            controller.abort(new DOMException('Cancelled by user', 'AbortError'));
            await new Promise(resolve => setTimeout(resolve, 15));
            return { error: null };
          },
        };
      },
    },
  } as unknown as SupabaseClient;

  await assert.rejects(
    uploadBatch(abortClient, USER_ID, THREAD_ID, files, { signal: controller.signal }),
    (err: unknown) => err instanceof Error && err.name === 'AbortError',
  );
  assert.ok(startedUploads < 6, `expected AbortSignal to prevent remaining queued uploads, started=${startedUploads}`);
});

// ============================================================================
// 4. Batch Progress State Machine, Remapping, Optimistic Streaming & Cancel
// ============================================================================
test('Wave I.4: copilot-batch-runner slicing, index remapping, workload heuristic, non-blocking chunks, and lossless cancel restore', async () => {
  type ProgressStage = 'uploading' | 'preparing' | 'analyzing' | 'rendering';
  type BatchSlice = { batchIndex: number; imageOffset: number; images: Array<{ mimeType: string; dataBase64: string }> };
  type WorkloadEstimate = {
    heavy: boolean;
    reason: 'multi_image' | 'long_chat' | 'many_booths' | null;
    batchCount: number;
  };
  type BatchProgressEvent = {
    stage: ProgressStage;
    percent: number;
    uploadedCount: number;
    totalImages: number;
    currentBatch: number;
    totalBatches: number;
    completedImages: number;
    hasTweetUrl: boolean;
  };
  type BatchChunkEvent = {
    batchIndex: number;
    totalBatches: number;
    imageOffset: number;
    imageCount: number;
    completedImages: number;
    totalImages: number;
    answer: CopilotInvokeResult;
    optimisticMessages: CopilotMessage[];
    persistedPromise: Promise<CopilotMessage[]>;
  };
  type BatchRunResult = {
    completedBatches: number;
    totalBatches: number;
    aborted: boolean;
    remainingImageStartIndex: number;
    persistedMessages: CopilotMessage[];
  };
  type BatchRunnerModule = {
    isOptimisticCopilotMessage: (msg: Pick<CopilotMessage, 'id'>) => boolean;
    estimateCopilotWorkload: (input: { text: string; imageCount: number; detectedBoothCount?: number }) => WorkloadEstimate;
    sliceCopilotImageBatches: (images: ReadonlyArray<{ mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; dataBase64: string }>) => BatchSlice[];
    remapProposalImageIndices: (proposals: readonly CopilotProposal[], imageOffset: number, sliceLength: number) => CopilotProposal[];
    computeCopilotProgressPercent: (state: {
      stage: ProgressStage;
      uploadedCount: number;
      totalImages: number;
      completedImages: number;
      completedBatches: number;
      totalBatches: number;
    }) => number;
    runCopilotBatchedInference: (options: {
      threadId: string;
      sourceMessageId: string;
      sourceAttachments: readonly CopilotAttachment[];
      message: string;
      images: ReadonlyArray<{ mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; dataBase64: string }>;
      hasTweetUrl?: boolean;
      signal: AbortSignal;
      invokeBatch: (ctx: {
        batchIndex: number;
        totalBatches: number;
        imageOffset: number;
        images: Array<{ mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; dataBase64: string }>;
        message: string;
        signal: AbortSignal;
      }) => Promise<CopilotInvokeResult>;
      persistBatch: (batchIndex: number, answer: CopilotInvokeResult, totalBatches: number) => Promise<CopilotMessage[]>;
      onProgress?: (event: BatchProgressEvent) => void;
      onBatchChunk: (event: BatchChunkEvent) => void;
      onPersistError?: (error: unknown, batchIndex: number, retry: () => Promise<CopilotMessage[]>) => void;
    }) => Promise<BatchRunResult>;
  };

  const runnerFile = path.join(ROOT, 'src/lib/copilot-batch-runner.ts');
  assert.equal(fs.existsSync(runnerFile), true, 'src/lib/copilot-batch-runner.ts must exist');
  const runner = await import(new URL('../src/lib/copilot-batch-runner.ts', import.meta.url).href) as BatchRunnerModule;

  // 4a. Exact batch slicing rules for 0..8 images
  const mkImages = (n: number) => Array.from({ length: n }, () => ({ mimeType: 'image/png' as const, dataBase64: makePngBase64() }));
  assert.deepEqual(runner.sliceCopilotImageBatches(mkImages(0)).map(s => s.images.length), [0]);
  assert.deepEqual(runner.sliceCopilotImageBatches(mkImages(1)).map(s => s.images.length), [1]);
  assert.deepEqual(runner.sliceCopilotImageBatches(mkImages(2)).map(s => s.images.length), [2]);
  assert.deepEqual(runner.sliceCopilotImageBatches(mkImages(3)).map(s => s.images.length), [3]);
  assert.deepEqual(runner.sliceCopilotImageBatches(mkImages(4)).map(s => s.images.length), [2, 2]);
  assert.deepEqual(runner.sliceCopilotImageBatches(mkImages(5)).map(s => s.images.length), [3, 2]);
  assert.deepEqual(runner.sliceCopilotImageBatches(mkImages(6)).map(s => s.images.length), [3, 3]);
  assert.deepEqual(runner.sliceCopilotImageBatches(mkImages(7)).map(s => s.images.length), [3, 2, 2]);
  assert.deepEqual(runner.sliceCopilotImageBatches(mkImages(8)).map(s => s.images.length), [3, 3, 2]);
  assert.deepEqual(runner.sliceCopilotImageBatches(mkImages(7)).map(s => s.imageOffset), [0, 3, 5]);
  assert.deepEqual(runner.sliceCopilotImageBatches(mkImages(8)).map(s => s.imageOffset), [0, 3, 6]);

  // 4b. Proposal image index remapping for batch 1+
  const originalProposal = makeSampleProposal({
    imageIndices: [0, 2],
    items: [
      { itemName: '新刊', quantity: 1, unitPriceMinor: 1000, imageIndex: 0 },
      { itemName: '色纸', quantity: 2, unitPriceMinor: 800, imageIndex: 2 },
      { itemName: '无图小册', quantity: 1, unitPriceMinor: 500, imageIndex: null },
    ],
  });
  const remapped = runner.remapProposalImageIndices([originalProposal], 3, 3);
  assert.deepEqual(remapped[0]?.imageIndices, [3, 5]);
  assert.deepEqual(remapped[0]?.items.map(i => i.imageIndex), [3, 5, null]);
  // Immutability check
  assert.deepEqual(originalProposal.imageIndices, [0, 2]);

  // 4c. Workload heuristic thresholds (>= 4 images, >= 800 chars, >= 4 booths)
  assert.equal(runner.estimateCopilotWorkload({ text: '看下这三张图', imageCount: 3, detectedBoothCount: 1 }).heavy, false);
  const heavyImgs = runner.estimateCopilotWorkload({ text: '四张品书', imageCount: 4 });
  assert.equal(heavyImgs.heavy, true);
  assert.equal(heavyImgs.batchCount, 2);
  const heavyText = runner.estimateCopilotWorkload({ text: 'a'.repeat(800), imageCount: 0 });
  assert.equal(heavyText.heavy, true);
  const heavyBooths = runner.estimateCopilotWorkload({ text: '短消息', imageCount: 0, detectedBoothCount: 4 });
  assert.equal(heavyBooths.heavy, true);

  // 4d. Non-blocking optimistic chunk emission BEFORE persistBatch resolves + monotonic percent
  const sixImages = mkImages(6);
  const sixAttachments: CopilotAttachment[] = sixImages.map((_, i) => ({
    bucket: 'stallrun-copilot-images',
    path: `${USER_ID}/${THREAD_ID}/img-${i}.png`,
    mimeType: 'image/png',
  }));
  const persistResolvers: Array<(msgs: CopilotMessage[]) => void> = [];
  const persistSettled = [false, false];
  const chunkObservedBeforePersist: boolean[] = [];
  const chunks: BatchChunkEvent[] = [];
  const progressLog: BatchProgressEvent[] = [];

  const runPromise = runner.runCopilotBatchedInference({
    threadId: THREAD_ID,
    sourceMessageId: 'src-msg-1',
    sourceAttachments: sixAttachments,
    message: '解析这6张品书图',
    images: sixImages,
    signal: new AbortController().signal,
    invokeBatch: async ctx => ({
      reply: `批次 ${ctx.batchIndex + 1} 完成`,
      navActions: [],
      proposal: makeSampleProposal({
        boothCode: ctx.batchIndex === 0 ? 'A-01a' : 'B-02b',
        imageIndices: [0, 1],
        items: [{ itemName: `商品-${ctx.batchIndex}`, quantity: 1, unitPriceMinor: 1000, imageIndex: 1 }],
      }),
      proposals: [makeSampleProposal({
        boothCode: ctx.batchIndex === 0 ? 'A-01a' : 'B-02b',
        imageIndices: [0, 1],
        items: [{ itemName: `商品-${ctx.batchIndex}`, quantity: 1, unitPriceMinor: 1000, imageIndex: 1 }],
      })],
    }),
    persistBatch: (batchIndex, answer, _totalBatches) => new Promise<CopilotMessage[]>(resolve => {
      persistResolvers[batchIndex] = msgs => {
        persistSettled[batchIndex] = true;
        resolve(msgs);
      };
      // Keep reference to answer for final resolution below
      void answer;
    }),
    onProgress: evt => progressLog.push(evt),
    onBatchChunk: evt => {
      chunks.push(evt);
      chunkObservedBeforePersist.push(persistSettled[evt.batchIndex] === false);
      assert.ok(evt.optimisticMessages.length >= 1, 'each batch chunk must include optimistic message(s)');
      for (const msg of evt.optimisticMessages) {
        assert.equal(runner.isOptimisticCopilotMessage(msg), true, `expected optimistic ID prefix, got ${msg.id}`);
      }
      if (evt.batchIndex === 1) {
        assert.deepEqual(evt.answer.proposals[0]?.imageIndices, [3, 4], 'batch 1 imageIndices must be shifted by +3');
        assert.equal(evt.answer.proposals[0]?.items[0]?.imageIndex, 4, 'batch 1 item.imageIndex must be shifted by +3');
      }
    },
  });

  // Wait a microtask/tick for both batches to finish inference while persistBatch is STILL pending
  for (let i = 0; i < 20 && chunks.length < 2; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(chunks.length, 2, 'both batches must emit optimistic chunks without blocking on persistBatch');
  assert.deepEqual(chunkObservedBeforePersist, [true, true], 'onBatchChunk MUST fire BEFORE persistBatch resolves');

  // Now resolve background persistence for both batches
  for (let b = 0; b < 2; b += 1) {
    persistResolvers[b]!([{
      id: `persisted-uuid-${b}`,
      threadId: THREAD_ID,
      role: 'assistant',
      content: `批次 ${b + 1} 完成`,
      attachments: [],
      sourceMessageId: 'src-msg-1',
      navActions: [],
      proposal: chunks[b]!.answer.proposals[0]!,
      proposalStatus: 'pending',
      executedResult: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }]);
  }
  const runResult = await runPromise;
  assert.equal(runResult.aborted, false);
  assert.equal(runResult.completedBatches, 2);
  assert.equal(runResult.totalBatches, 2);
  assert.ok(progressLog.length >= 3, 'expected progress events across preparing/analyzing/rendering');
  for (let i = 1; i < progressLog.length; i += 1) {
    assert.ok(
      progressLog[i]!.percent >= progressLog[i - 1]!.percent,
      `progress percent must be monotonic: ${progressLog[i - 1]!.percent} -> ${progressLog[i]!.percent}`,
    );
  }

  // 4e. Mid-run AbortController.abort() stops remaining batches and reports exact remainingImageStartIndex
  const cancelController = new AbortController();
  let invokedBatches = 0;
  const cancelResult = await runner.runCopilotBatchedInference({
    threadId: THREAD_ID,
    sourceMessageId: 'src-msg-cancel',
    sourceAttachments: sixAttachments,
    message: '中途取消测试',
    images: sixImages,
    signal: cancelController.signal,
    invokeBatch: async ctx => {
      ctx.signal.throwIfAborted();
      invokedBatches += 1;
      return {
        reply: `批 ${ctx.batchIndex + 1}`,
        navActions: [],
        proposal: makeSampleProposal(),
        proposals: [makeSampleProposal()],
      };
    },
    persistBatch: async () => [],
    onBatchChunk: evt => {
      if (evt.batchIndex === 0) cancelController.abort(new DOMException('User cancelled', 'AbortError'));
    },
  });
  assert.equal(cancelResult.aborted, true);
  assert.equal(cancelResult.completedBatches, 1);
  assert.equal(invokedBatches, 1, 'remaining batches must NOT execute after mid-run cancel');
  assert.equal(cancelResult.remainingImageStartIndex, 3, 'remainingImageStartIndex must point exactly to batch 1 start (index 3)');
});

// ============================================================================
// 5. No `loadAllDays: true` Blind Pull in `ai-copilot-exec.ts`
// ============================================================================
test('Wave I.5: confirming proposal with eventDay: null avoids loadAllDays: true blind pull (both with and without boothMatch)', async () => {
  const execSrc = fs.readFileSync(path.join(ROOT, 'src/lib/ai-copilot-exec.ts'), 'utf8');
  assert.doesNotMatch(execSrc, /loadAllDays\s*:\s*!activeDay/, 'ai-copilot-exec.ts must not eagerly pass loadAllDays: !activeDay');
  assert.doesNotMatch(execSrc, /loadAllDays\s*:\s*true/, 'ai-copilot-exec.ts must not eagerly pass loadAllDays: true');

  const d1 = '2026-12-29';
  const d2 = '2026-12-30';
  const d3 = '2026-12-31';

  function makeMultiDayClient(tag: string, targetBoothId: string) {
    const map1 = `${tag}-map-d1`;
    const map2 = `${tag}-map-d2`;
    const map3 = `${tag}-map-d3`;
    const dictCalls: string[][] = [];
    const metaCalls: string[] = [];

    const client = {
      auth: {
        async getSession() {
          return { data: { session: { user: { id: USER_ID, is_anonymous: false }, access_token: 'tok-exec' } }, error: null };
        },
      },
      rpc(fn: string, params: Record<string, unknown> = {}) {
        const execute = async () => {
          if (fn === 'ai_copilot_claim_proposal_execution') {
            return { data: { claimed: true, claimToken: params.p_claim_token, operationId: params.p_message_id }, error: null };
          }
          if (fn === 'ai_copilot_release_proposal_claim') {
            return { data: { released: true }, error: null };
          }
          if (fn === 'task_entry_booth_meta') {
            metaCalls.push(String(params.p_booth_id));
            return {
              data: {
                revision: '1',
                mapId: map2,
                day: d2,
                booth: { id: targetBoothId, code: 'B-05a', prefix: 'B', number: 5, suffix: 'a' },
              },
              error: null,
            };
          }
          if (fn === 'task_entry_catalog_sparse') {
            return {
              data: {
                days: [d1, d2, d3],
                customers: ['Alice'],
                canAdd: true,
                halls: [
                  { id: `${tag}-h1`, day: d1, name: '东1', venueName: 'BigSight', venueId: 'v1', mapId: map1, templateVersionId: 'tv1', boothCount: 1, numbering: null, canAdd: true, activeBooths: [] },
                  { id: `${tag}-h2`, day: d2, name: '东2', venueName: 'BigSight', venueId: 'v1', mapId: map2, templateVersionId: 'tv2', boothCount: 1, numbering: null, canAdd: true, activeBooths: [] },
                  { id: `${tag}-h3`, day: d3, name: '东3', venueName: 'BigSight', venueId: 'v1', mapId: map3, templateVersionId: 'tv3', boothCount: 1, numbering: null, canAdd: true, activeBooths: [] },
                ],
              },
              error: null,
            };
          }
          if (fn === 'get_event_map_booth_dictionary') {
            const ids = (params.p_map_ids as string[]) ?? [];
            dictCalls.push([...ids]);
            const byId: Record<string, { mapId: string; templateVersionId: string; booths: [string, string, string, number, string, string][] }> = {
              [map1]: { mapId: map1, templateVersionId: 'tv1', booths: [[`${tag}-b1`, 'A-01a', 'A', 1, 'a', 'c1']] },
              [map2]: { mapId: map2, templateVersionId: 'tv2', booths: [[targetBoothId, 'B-05a', 'B', 5, 'a', 'c2']] },
              [map3]: { mapId: map3, templateVersionId: 'tv3', booths: [[`${tag}-b3`, 'C-09a', 'C', 9, 'a', 'c3']] },
            };
            return { data: ids.map(id => byId[id]).filter(Boolean), error: null };
          }
          if (fn === 'task_entry_add') {
            const cmd = params.p_command as { items: Array<{ taskId: string }>; copilot: { boothCode: string } };
            return {
              data: {
                executedResult: {
                  taskIds: cmd.items.map(i => i.taskId),
                  eventId: EVENT_ID,
                  boothCode: cmd.copilot.boothCode,
                  customerName: 'Alice',
                  itemCount: cmd.items.length,
                  executedAt: '2026-12-27T00:00:00.000Z',
                },
              },
              error: null,
            };
          }
          return { data: null, error: { code: '42883', message: `Unexpected RPC ${fn}` } };
        };
        const req = {
          setHeader() { return req; },
          abortSignal() { return execute(); },
          then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return execute().then(res, rej); },
        };
        return req;
      },
    } as unknown as SupabaseClient;

    return { client, dictCalls, metaCalls, map1, map2, map3 };
  }

  // Case A: eventDay: null WITH boothMatch.boothId -> targeted single-map load only (never all 3 maps)
  await resetBoothDictionaryCache();
  const boothIdA = '66666666-6666-4666-8666-666666666601';
  const caseA = makeMultiDayClient('caseA', boothIdA);
  const outcomeA = await confirmCopilotProposalAtomically({
    client: caseA.client,
    userId: USER_ID,
    messageId: '77777777-7777-4777-8777-777777777701',
    attachCatalogImages: false,
    proposal: makeSampleProposal({
      eventDay: null,
      hallName: '东2',
      boothCode: 'B-05a',
      boothMatch: {
        matched: true,
        boothId: boothIdA,
        joinedBoothId: null,
        hallId: 'caseA-h2',
        hallName: '东2',
        eventDay: null,
        boothCode: 'B-05a',
        existingBoothName: null,
      },
    }),
  });
  assert.equal(outcomeA.status, 'executed');
  assert.equal(caseA.metaCalls.length, 1, 'boothMatch.boothId without eventDay must resolve map via loadTaskEntryBoothMeta');
  assert.deepEqual(caseA.dictCalls, [[caseA.map2]], 'must ONLY load the single matched map, NEVER pull all 3 days');

  // Case B: eventDay: null WITHOUT boothMatch -> Day 1 first, then hydrate matching day (Day 2), NEVER Day 3
  await resetBoothDictionaryCache();
  const boothIdB = '66666666-6666-4666-8666-666666666602';
  const caseB = makeMultiDayClient('caseB', boothIdB);
  const outcomeB = await confirmCopilotProposalAtomically({
    client: caseB.client,
    userId: USER_ID,
    messageId: '77777777-7777-4777-8777-777777777702',
    attachCatalogImages: false,
    proposal: makeSampleProposal({
      eventDay: null,
      hallName: '东2',
      boothCode: 'B-05a',
      boothMatch: null,
    }),
  });
  assert.equal(outcomeB.status, 'executed');
  assert.equal(caseB.dictCalls[0]?.length, 1, `initial load must NOT pull all days at once, got ${JSON.stringify(caseB.dictCalls)}`);
  assert.ok(!caseB.dictCalls.flat().includes(caseB.map3), 'must stop on first matching day without ever pulling Day 3');
});

// ============================================================================
// 6. UX: Progress Card SSR, Docking Jank Fix, CSS & i18n Guardrails
// ============================================================================
test('Wave I.6: docking jank fix, OKLCH-only CSS, line caps, i18n parity, and CopilotProgressCard 4-stage SSR', async () => {
  // 6a. workspace-shell.css removes padding-inline-end transition on .ws-shell while preserving dock width tokens
  const shellCss = fs.readFileSync(path.join(ROOT, 'src/components/workspace-shell.css'), 'utf8');
  const wsShellBlocks = [...shellCss.matchAll(/(?:^|[\r\n])\s*\.ws-shell\s*\{([^}]*)\}/g)];
  assert.ok(wsShellBlocks.length >= 1, 'top-level .ws-shell rule block must exist in workspace-shell.css');
  for (const match of wsShellBlocks) {
    assert.doesNotMatch(
      match[1]!,
      /transition\s*:[^;]*padding-inline-end/i,
      '.ws-shell must NOT transition padding-inline-end (causes desktop docking layout jank)',
    );
  }
  assert.match(shellCss, /--ws-copilot-dock-width/);
  assert.match(shellCss, /data-copilot-open='true'/);
  assert.match(shellCss, /360px/);
  assert.match(shellCss, /380px/);
  assert.match(shellCss, /420px/);

  // 6b. Line caps and OKLCH-only CSS guardrails
  const drawerTsx = fs.readFileSync(path.join(ROOT, 'src/components/copilot/CopilotDrawer.tsx'), 'utf8');
  const drawerCss = fs.readFileSync(path.join(ROOT, 'src/components/copilot/copilot-drawer.css'), 'utf8');
  const enhanceCss = fs.readFileSync(path.join(ROOT, 'src/components/copilot/copilot-enhancements.css'), 'utf8');
  const entryCss = fs.readFileSync(path.join(ROOT, 'src/components/copilot/copilot-entry.css'), 'utf8');

  assert.ok(drawerTsx.split('\n').length <= 400, `CopilotDrawer.tsx exceeded 400-line cap (${drawerTsx.split('\n').length})`);
  assert.ok(drawerCss.split('\n').length <= 350, `copilot-drawer.css exceeded 350-line cap (${drawerCss.split('\n').length})`);
  assert.match(drawerCss, /\.copilot-panel[\s\S]*?translate3d\(/, 'copilot-panel must keep GPU translate3d slide animation');

  for (const [name, css, forbidImportant] of [
    ['copilot-drawer.css', drawerCss, true],
    ['copilot-enhancements.css', enhanceCss, true],
    ['copilot-entry.css', entryCss, false],
  ] as const) {
    assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, `${name} must not contain raw hex colors`);
    assert.doesNotMatch(css, /\b(?:rgba?|hsla?)\s*\(/i, `${name} must not contain rgb/hsl colors`);
    assert.doesNotMatch(css, /var\(--ui-border\)/, `${name} must not use undefined --ui-border`);
    if (forbidImportant) {
      assert.doesNotMatch(css, /!important/, `${name} must not contain !important`);
    }
  }

  // 6c. i18n parity & terminology guardrails across zh/ja/en
  const zhKeys = Object.keys(workspaceCopilotZh).sort();
  assert.deepEqual(Object.keys(workspaceCopilotJa).sort(), zhKeys, 'ja keys must match zh keys');
  assert.deepEqual(Object.keys(workspaceCopilotEn).sort(), zhKeys, 'en keys must match zh keys');
  for (const key of zhKeys) {
    const k = key as keyof typeof workspaceCopilotZh;
    assert.deepEqual(extractPlaceholders(workspaceCopilotJa[k]), extractPlaceholders(workspaceCopilotZh[k]), `ja placeholders for ${key}`);
    assert.deepEqual(extractPlaceholders(workspaceCopilotEn[k]), extractPlaceholders(workspaceCopilotZh[k]), `en placeholders for ${key}`);
    assert.equal(/口令|合言葉/.test(workspaceCopilotZh[k]), false, `forbidden zh term in ${key}`);
    assert.equal(/ブース/.test(workspaceCopilotJa[k]), false, `forbidden ja term ブース in ${key}`);
  }

  // 6d. SSR-render CopilotProgressCard across all 4 stages + >10s slow/fallback hint + Cancel button
  const cardPath = path.join(ROOT, 'src/components/copilot/CopilotProgressCard.tsx');
  assert.equal(fs.existsSync(cardPath), true, 'src/components/copilot/CopilotProgressCard.tsx must exist');

  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const mod = await server.ssrLoadModule('/src/components/copilot/CopilotProgressCard.tsx') as Record<string, unknown>;
    const rawProgressCard = mod.CopilotProgressCard ?? mod.default;
    if (typeof rawProgressCard !== 'function') {
      assert.fail('CopilotProgressCard must export a React component');
    }
    const ProgressCard = rawProgressCard as ComponentType<Record<string, unknown>>;

    const renderStage = (
      progress: {
        stage: 'uploading' | 'preparing' | 'analyzing' | 'rendering';
        percent: number;
        uploadedCount: number;
        totalImages: number;
        currentBatch: number;
        totalBatches: number;
        completedImages: number;
        hasTweetUrl: boolean;
      },
      elapsedSeconds: number,
    ) => renderToStaticMarkup(createElement(ProgressCard, {
      progress,
      elapsedSeconds,
      onCancel: () => {},
    }));

    const htmlUploading = renderStage({
      stage: 'uploading', percent: 18, uploadedCount: 2, totalImages: 6,
      currentBatch: 0, totalBatches: 2, completedImages: 0, hasTweetUrl: false,
    }, 2);
    const htmlPreparing = renderStage({
      stage: 'preparing', percent: 30, uploadedCount: 6, totalImages: 6,
      currentBatch: 0, totalBatches: 2, completedImages: 0, hasTweetUrl: true,
    }, 4);
    const htmlAnalyzing = renderStage({
      stage: 'analyzing', percent: 62, uploadedCount: 6, totalImages: 6,
      currentBatch: 2, totalBatches: 3, completedImages: 3, hasTweetUrl: false,
    }, 6);
    const htmlAnalyzingSlow = renderStage({
      stage: 'analyzing', percent: 62, uploadedCount: 6, totalImages: 6,
      currentBatch: 2, totalBatches: 3, completedImages: 3, hasTweetUrl: false,
    }, 12);
    const htmlRendering = renderStage({
      stage: 'rendering', percent: 94, uploadedCount: 6, totalImages: 6,
      currentBatch: 3, totalBatches: 3, completedImages: 6, hasTweetUrl: false,
    }, 8);

    for (const [label, html] of [
      ['uploading', htmlUploading],
      ['preparing', htmlPreparing],
      ['analyzing', htmlAnalyzing],
      ['rendering', htmlRendering],
    ] as const) {
      assert.ok(html.length > 0, `CopilotProgressCard rendered empty HTML for ${label}`);
      assert.match(html, /<button\b/i, `CopilotProgressCard must render a Cancel button in ${label} stage`);
      assert.match(html, /role="progressbar"|aria-valuenow|%/i, `CopilotProgressCard must render deterministic progress in ${label} stage`);
    }

    assert.match(htmlUploading, /2\/6/, 'uploading stage must show uploaded/total count (2/6)');
    assert.match(htmlAnalyzing, /2\/3/, 'multi-batch analyzing stage must show currentBatch/totalBatches (2/3)');
    assert.match(htmlAnalyzing, /3\/6/, 'multi-batch analyzing stage must show completedImages/totalImages (3/6)');
    assert.notEqual(htmlUploading, htmlPreparing, 'uploading and preparing stages must render distinct UI');
    assert.notEqual(htmlPreparing, htmlAnalyzing, 'preparing and analyzing stages must render distinct UI');
    assert.notEqual(htmlAnalyzing, htmlRendering, 'analyzing and rendering stages must render distinct UI');
    assert.notEqual(
      htmlAnalyzingSlow,
      htmlAnalyzing,
      'elapsed > 10s must render the slow/fallback notice in CopilotProgressCard',
    );
  } finally {
    await server.close();
  }
});

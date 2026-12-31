import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createServer, type ViteDevServer } from 'vite';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  createCustomerPortalDemandImageDraft,
  type CustomerPortalCatalog,
} from '../src/lib/customer-portal.ts';
import { portalCatalogIndex } from '../src/lib/customer-portal/portal-booth-dictionary-cache.ts';
import type { EventMapRow } from '../src/lib/event-maps.ts';
import type { FieldJoinedBooth } from '../src/lib/field-joined-booths.ts';
import type { TaskEntryCatalog, TaskEntryHall } from '../src/lib/task-entry.ts';
import type { TweetAiBoothCandidate, TweetAiBoothMatch, TweetAiParseResult } from '../src/lib/tweet-ai-autofill.ts';
import * as adapters from '../src/lib/tweet-ai-entry-adapters.ts';
import {
  detectPublicAutofillUrlFromInput,
  matchFieldTempTargetBooth,
  resolveCatalogBoothStateForAi,
  resolveEntryTargetLocationFromAi,
  type TweetAiAdapterApplyPayload,
} from '../src/lib/tweet-ai-entry-adapters.ts';
import { SUPPORTED_LOCALES } from '../src/i18n/index.ts';
import { fieldDeepRoomsZh } from '../src/i18n/field-deep-rooms-zh.ts';
import { fieldDeepRoomsJa } from '../src/i18n/field-deep-rooms-ja.ts';
import { fieldDeepRoomsEn } from '../src/i18n/field-deep-rooms-en.ts';
import { tasksEntryZh } from '../src/i18n/tasks-entry-zh.ts';
import { tasksEntryJa } from '../src/i18n/tasks-entry-ja.ts';
import { tasksEntryEn } from '../src/i18n/tasks-entry-en.ts';
import { portalFormsZh } from '../src/i18n/portal-forms-zh.ts';
import { portalFormsJa } from '../src/i18n/portal-forms-ja.ts';
import { portalFormsEn } from '../src/i18n/portal-forms-en.ts';
import type { FieldActivity } from '../src/components/live-field/FieldSheet.tsx';

const DAY1 = '2026-12-30';
const DAY2 = '2026-12-31';
const DAY3 = '2027-01-01';

const HALL_EAST_123 = '11111111-0000-4000-8000-000000000123';
const HALL_EAST_456 = '11111111-0000-4000-8000-000000000456';
const HALL_WEST_12 = '22222222-0000-4000-8000-000000000012';
const HALL_SOUTH_34 = '33333333-0000-4000-8000-000000000034';
const HALL_EAST_10 = '11111111-0000-4000-8000-000000000010';
const HALL_EAST_1 = '11111111-0000-4000-8000-000000000001';

const BOOTH_E123_A1 = 'aaaaaaaa-1111-4111-8111-000000000001';
const BOOTH_E456_B2 = 'bbbbbbbb-2222-4222-8222-000000000002';
const BOOTH_W12_ME12 = 'cccccccc-3333-4333-8333-000000000003';
const BOOTH_W12_A1 = 'cccccccc-3333-4333-8333-000000000004';
const BOOTH_D2_S34_Z9 = 'dddddddd-4444-4444-8444-000000000005';
const BOOTH_D2_W12_ME12 = 'dddddddd-4444-4444-8444-000000000006';

const VENUE = '東京ビッグサイト';

function makeFile(name: string, type = 'image/webp'): File {
  return new File([new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4])], name, { type });
}

function makePayload(overrides: Partial<TweetAiAdapterApplyPayload> = {}): TweetAiAdapterApplyPayload {
  return {
    eventDay: DAY1,
    hallId: HALL_EAST_123,
    hallName: '東123',
    boothCode: 'A-01a',
    circleName: '青空工房',
    boothInfoUrl: 'https://x.com/circle_a/status/1900000000000000001',
    boothNotice: null,
    products: [],
    catalogImageFiles: [],
    uploadCatalogImages: false,
    boothMatch: null,
    hasPersonalPurchaseNote: false,
    ...overrides,
  };
}

function makeMultiHallCatalog(options?: { day2Loaded?: boolean }): TaskEntryCatalog {
  const day2Loaded = options?.day2Loaded ?? true;
  const numbering = { format: 'hyphenated' as const, numberWidth: 2, splitNumbering: 'suffix' as const };
  const halls: TaskEntryHall[] = [
    {
      id: HALL_EAST_123,
      day: DAY1,
      name: '東123',
      venueName: VENUE,
      canAdd: true,
      boothsLoaded: true,
      numbering,
      booths: [
        {
          id: BOOTH_E123_A1,
          code: 'A-01a',
          prefix: 'A',
          number: 1,
          suffix: 'a',
          cellId: 'c-e123-a1',
          boothName: '東123社团',
          boothInfoUrl: null,
          catalogImages: [],
        },
      ],
    },
    {
      id: HALL_EAST_456,
      day: DAY1,
      name: '東456',
      venueName: VENUE,
      canAdd: true,
      boothsLoaded: true,
      numbering,
      booths: [
        {
          id: BOOTH_E456_B2,
          code: 'B-02b',
          prefix: 'B',
          number: 2,
          suffix: 'b',
          cellId: 'c-e456-b2',
          boothName: '東456社团',
          boothInfoUrl: 'https://x.com/e456/status/1',
          catalogImages: [{ path: 't/e/b/cat.webp', url: '', alt: '' }],
        },
      ],
    },
    {
      id: HALL_WEST_12,
      day: DAY1,
      name: '西12',
      venueName: VENUE,
      canAdd: true,
      boothsLoaded: true,
      numbering,
      booths: [
        {
          id: BOOTH_W12_A1,
          code: 'A-01a',
          prefix: 'A',
          number: 1,
          suffix: 'a',
          cellId: 'c-w12-a1',
          boothName: '西12同名摊位社团',
          boothInfoUrl: null,
          catalogImages: [],
        },
        {
          id: BOOTH_W12_ME12,
          code: 'め-12b',
          prefix: 'め',
          number: 12,
          suffix: 'b',
          cellId: 'c-w12-me12',
          boothName: '西12唯一社团',
          boothInfoUrl: null,
          catalogImages: [],
        },
      ],
    },
    {
      id: HALL_SOUTH_34,
      day: DAY2,
      name: '南34',
      venueName: VENUE,
      canAdd: true,
      boothsLoaded: day2Loaded,
      numbering,
      booths: day2Loaded
        ? [
            {
              id: BOOTH_D2_S34_Z9,
              code: 'Z-09a',
              prefix: 'Z',
              number: 9,
              suffix: 'a',
              cellId: 'c-d2-s34-z9',
              boothName: 'Day2南34社团',
              boothInfoUrl: null,
              catalogImages: [],
            },
          ]
        : [],
    },
    {
      id: HALL_WEST_12,
      day: DAY2,
      name: '西12',
      venueName: VENUE,
      canAdd: true,
      boothsLoaded: day2Loaded,
      numbering,
      booths: day2Loaded
        ? [
            {
              id: BOOTH_D2_W12_ME12,
              code: 'り-05a',
              prefix: 'り',
              number: 5,
              suffix: 'a',
              cellId: 'c-d2-w12-ri05',
              boothName: 'Day2西12社团',
              boothInfoUrl: null,
              catalogImages: [],
            },
          ]
        : [],
    },
  ];
  return {
    days: [DAY1, DAY2],
    canAdd: true,
    customers: ['Alice'],
    halls,
  };
}

let vite: ViteDevServer;

before(async () => {
  vite = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
});

after(async () => {
  await vite?.close();
});

function installReactActGlobals() {
  const doc = new EventTarget();
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  const win = Object.assign(new EventTarget(), {
    document: doc,
    HTMLIFrameElement: class {},
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  const globals: Record<string, unknown> = {
    document: doc,
    window: win,
    requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1; },
    cancelAnimationFrame: () => {},
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  Object.assign(globalThis, globals);
  const container = Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: doc }) as unknown as DocumentFragment;
  const root = createRoot(container);
  return {
    root,
    async cleanup() {
      await act(async () => root.unmount());
      for (const key of Object.keys(globals)) {
        if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

function getMatchActivityHallByName() {
  const fn = (adapters as Record<string, unknown>).matchActivityHallByName as
    | (<T extends { name: string; venueName?: string | null }>(halls: readonly T[], rawHallName: string | null | undefined) => T[])
    | undefined;
  assert.equal(typeof fn, 'function', 'matchActivityHallByName must be exported from src/lib/tweet-ai-entry-adapters.ts');
  return fn!;
}

function getResolveFieldTargetMapFromAi() {
  const fn = (adapters as Record<string, unknown>).resolveFieldTargetMapFromAi as
    | ((options: {
      maps: readonly { id: string; eventDay: string | null; hallId: string | null; hallName: string; venueName?: string | null }[];
      activeMapId: string;
      activeEventDay?: string | null;
      activeHallId?: string | null;
      activeHallName?: string | null;
      payload: Pick<TweetAiAdapterApplyPayload, 'eventDay' | 'hallId' | 'hallName' | 'boothMatch'>;
    }) => { kind: 'current' } | { kind: 'switch'; targetMap: { id: string; hallId: string | null; hallName: string; eventDay: string | null } } | { kind: 'none' })
    | undefined;
  assert.equal(typeof fn, 'function', 'resolveFieldTargetMapFromAi must be exported from src/lib/tweet-ai-entry-adapters.ts');
  return fn!;
}

describe('Wave M (a): matchActivityHallByName, resolveInitialAiLocation & resolveCatalogBoothStateForAi', () => {
  test('matchActivityHallByName aligns simplified/traditional, NFKC, stripped suffixes, combined halls, ranges, and rejects multi-digit false positives', () => {
    const matchActivityHallByName = getMatchActivityHallByName();
    const comiketHalls = [
      { id: HALL_EAST_123, name: '東123', venueName: VENUE },
      { id: HALL_EAST_456, name: '東456', venueName: VENUE },
      { id: HALL_WEST_12, name: '西12', venueName: VENUE },
      { id: HALL_SOUTH_34, name: '南34', venueName: VENUE },
      { id: HALL_EAST_10, name: '東10', venueName: VENUE },
    ];

    // Core combined hall mappings + simp/trad + NFKC + suffix stripping
    assert.deepEqual(matchActivityHallByName(comiketHalls, '东2').map(h => h.id), [HALL_EAST_123]);
    assert.deepEqual(matchActivityHallByName(comiketHalls, '東２ホール').map(h => h.id), [HALL_EAST_123]);
    assert.deepEqual(matchActivityHallByName(comiketHalls, '东3馆').map(h => h.id), [HALL_EAST_123]);
    assert.deepEqual(matchActivityHallByName(comiketHalls, '東5').map(h => h.id), [HALL_EAST_456]);
    assert.deepEqual(matchActivityHallByName(comiketHalls, '东6展示场').map(h => h.id), [HALL_EAST_456]);
    assert.deepEqual(matchActivityHallByName(comiketHalls, '西2').map(h => h.id), [HALL_WEST_12]);
    assert.deepEqual(matchActivityHallByName(comiketHalls, '西1Hall').map(h => h.id), [HALL_WEST_12]);
    assert.deepEqual(matchActivityHallByName(comiketHalls, '南3').map(h => h.id), [HALL_SOUTH_34]);
    assert.deepEqual(matchActivityHallByName(comiketHalls, '南４棟').map(h => h.id), [HALL_SOUTH_34]);
    assert.deepEqual(matchActivityHallByName(comiketHalls, '东1-3').map(h => h.id), [HALL_EAST_123]);
    assert.deepEqual(matchActivityHallByName(comiketHalls, '東1・2・3ホール').map(h => h.id), [HALL_EAST_123]);
    assert.deepEqual(matchActivityHallByName(comiketHalls, '東京ビッグサイト 东5馆').map(h => h.id), [HALL_EAST_456]);

    // Range & dot-separated activity hall names
    const rangeHalls = [
      { id: 'r1', name: '東1-3ホール', venueName: VENUE },
      { id: 'r2', name: '東4・5・6展示棟', venueName: VENUE },
      { id: 'r3', name: '西1・2', venueName: VENUE },
    ];
    assert.deepEqual(matchActivityHallByName(rangeHalls, '东2').map(h => h.id), ['r1']);
    assert.deepEqual(matchActivityHallByName(rangeHalls, '東5').map(h => h.id), ['r2']);
    assert.deepEqual(matchActivityHallByName(rangeHalls, '西2').map(h => h.id), ['r3']);

    // Multi-digit protection: 東1 MUST NOT match 東10, 東11, 東13
    const multiDigitHalls = [
      { id: HALL_EAST_10, name: '東10', venueName: VENUE },
      { id: 'e11', name: '東11', venueName: VENUE },
      { id: 'e13', name: '東13', venueName: VENUE },
    ];
    assert.deepEqual(matchActivityHallByName(multiDigitHalls, '東1'), []);
    assert.deepEqual(matchActivityHallByName(multiDigitHalls, '东1馆'), []);
    assert.deepEqual(matchActivityHallByName(multiDigitHalls, '東10').map(h => h.id), [HALL_EAST_10]);

    // Exact single hall takes precedence over combined hall when both exist
    const bothHalls = [
      { id: HALL_EAST_1, name: '東1', venueName: VENUE },
      { id: HALL_EAST_123, name: '東123', venueName: VENUE },
    ];
    assert.deepEqual(matchActivityHallByName(bothHalls, '东1').map(h => h.id), [HALL_EAST_1]);
  });

  test('resolveInitialAiLocation prioritizes verified server boothMatch, applies fuzzy hall match with day fill, and preserves #portal strictScope', async () => {
    const { resolveInitialAiLocation } = await vite.ssrLoadModule('/src/components/tweet-ai/autofill-model.ts') as typeof import('../src/components/tweet-ai/autofill-model.ts');
    const halls = [
      { id: HALL_EAST_123, day: DAY1, name: '東123', venueName: VENUE },
      { id: HALL_EAST_456, day: DAY1, name: '東456', venueName: VENUE },
      { id: HALL_SOUTH_34, day: DAY2, name: '南34', venueName: VENUE },
    ];

    // 1. Backend matched booth takes priority over imprecise AI draft day/hall
    const serverMatch: TweetAiBoothMatch = {
      matched: true,
      boothId: BOOTH_D2_S34_Z9,
      joinedBoothId: null,
      hallId: HALL_SOUTH_34,
      hallName: '南34',
      eventDay: DAY2,
      boothCode: 'Z-09a',
      existingBoothName: 'Day2南34社团',
      existingBoothInfoUrl: null,
      hasCatalogImages: false,
    };
    const fromMatch = resolveInitialAiLocation(
      { days: [DAY1, DAY2], halls },
      DAY1,
      HALL_EAST_123,
      '東123',
      serverMatch,
    );
    assert.deepEqual(fromMatch, { eventDay: DAY2, hallId: HALL_SOUTH_34, hallName: '南34' });

    // 2. Fuzzy hall name match fills both hallId AND hall.day when aiDay is null
    const fromFuzzy = resolveInitialAiLocation(
      { days: [DAY1, DAY2], halls },
      null,
      null,
      '南3ホール',
      null,
    );
    assert.deepEqual(fromFuzzy, { eventDay: DAY2, hallId: HALL_SOUTH_34, hallName: '南34' });

    // 3. strictScope preserves out-of-scope day AND out-of-scope hall instead of remapping onto single open slot
    const strictContext = {
      strictScope: true,
      days: [DAY1],
      halls: [{ id: HALL_EAST_123, day: DAY1, name: '東123', venueName: VENUE }],
    };
    const outOfScopeDay = resolveInitialAiLocation(strictContext, DAY2, null, '南3', null);
    assert.deepEqual(outOfScopeDay, { eventDay: DAY2, hallId: '', hallName: '南3' });

    const outOfScopeHall = resolveInitialAiLocation(strictContext, DAY1, null, '西2', null);
    assert.equal(outOfScopeHall.eventDay, DAY1);
    assert.equal(outOfScopeHall.hallId, '', 'strictScope must NOT remap out-of-scope 西2 onto single open 東123');
    assert.equal(outOfScopeHall.hallName, '西2');

    // Out-of-scope server match MUST NOT bypass strictScope
    const outOfScopeMatch = resolveInitialAiLocation(strictContext, null, null, null, serverMatch);
    assert.equal(outOfScopeMatch.eventDay, DAY2);
    assert.equal(outOfScopeMatch.hallId, '');

    // In-scope fuzzy hall name DOES match single open 東123 under strictScope
    const inScopeFuzzy = resolveInitialAiLocation(strictContext, DAY1, null, '东2馆', null);
    assert.deepEqual(inScopeFuzzy, { eventDay: DAY1, hallId: HALL_EAST_123, hallName: '東123' });
  });

  test('resolveCatalogBoothStateForAi relaxes hallId to same-day halls with autoSwitched: true and returns candidates on ambiguity', () => {
    const { halls } = makeMultiHallCatalog();

    // 1. Specified hallId (東123) misses B-02b -> relaxes to same-day halls -> uniquely hits 東456 with autoSwitched: true
    const switched = resolveCatalogBoothStateForAi(halls, {
      eventDay: DAY1,
      hallId: HALL_EAST_123,
      boothCode: 'B-02b',
    });
    assert.equal(switched?.matched, true);
    assert.equal(switched?.boothId, BOOTH_E456_B2);
    assert.equal(switched?.hallId, HALL_EAST_456);
    assert.equal(switched?.hallName, '東456');
    assert.equal(switched?.eventDay, DAY1);
    assert.equal(switched?.boothCode, 'B-02b');
    assert.equal(switched?.autoSwitched, true);
    assert.equal(switched?.hasCatalogImages, true);

    // 2. Specified hallId (東456) misses A-01a -> relaxes to same-day halls -> hits BOTH 東123 and 西12 -> candidates!
    const ambiguous = resolveCatalogBoothStateForAi(halls, {
      eventDay: DAY1,
      hallId: HALL_EAST_456,
      boothCode: 'A-01a',
    });
    assert.equal(ambiguous?.matched, false);
    assert.equal(ambiguous?.hasCatalogImages, false);
    assert.equal(ambiguous?.candidates?.length, 2);
    assert.deepEqual(
      ambiguous?.candidates?.map(c => c.hallId).sort(),
      [HALL_EAST_123, HALL_WEST_12].sort(),
    );

    // 3. eventDay === null searches across all halls; unique hit returns target hallId & eventDay
    const crossDayUnique = resolveCatalogBoothStateForAi(halls, {
      eventDay: null,
      hallId: null,
      boothCode: 'Z-09a',
    });
    assert.equal(crossDayUnique?.matched, true);
    assert.equal(crossDayUnique?.eventDay, DAY2);
    assert.equal(crossDayUnique?.hallId, HALL_SOUTH_34);
    assert.equal(crossDayUnique?.hallName, '南34');
    assert.equal(crossDayUnique?.boothId, BOOTH_D2_S34_Z9);
  });
});

describe('Wave M (b): useTweetAiConfirmation & TweetAiConfirmModal cross-day hall decoding, auto-switch, candidates & zero aiHallDayMismatch', () => {
  test('useTweetAiConfirmation supports cross-day ${day}::${hallId}, booth-code auto-switch, candidate chips, and clearing autoSwitchedHallName', async t => {
    const {
      resolvePanelOptions,
      encodeCrossDayHallValue,
    } = await vite.ssrLoadModule('/src/components/tweet-ai/autofill-model.ts') as typeof import('../src/components/tweet-ai/autofill-model.ts');
    const { useTweetAiSession } = await vite.ssrLoadModule('/src/components/tweet-ai/useTweetAiSession.ts') as typeof import('../src/components/tweet-ai/useTweetAiSession.ts');
    const { useTweetAiRecognition } = await vite.ssrLoadModule('/src/components/tweet-ai/useTweetAiRecognition.ts') as typeof import('../src/components/tweet-ai/useTweetAiRecognition.ts');
    const { useTweetAiConfirmation } = await vite.ssrLoadModule('/src/components/tweet-ai/useTweetAiConfirmation.ts') as typeof import('../src/components/tweet-ai/useTweetAiConfirmation.ts');
    const env = installReactActGlobals();
    t.after(() => env.cleanup());

    const catalog = makeMultiHallCatalog();
    const ensuredDays: (string | null)[] = [];
    let session!: ReturnType<typeof useTweetAiSession>;
    let recognition!: ReturnType<typeof useTweetAiRecognition>;
    let confirmation!: ReturnType<typeof useTweetAiConfirmation>;

    const parseResult: Extract<TweetAiParseResult, { status: 'ok' }> = {
      status: 'ok',
      cacheHit: false,
      scrapeSourceTier: 'manual',
      modelId: 'gemini',
      includeVision: false,
      quota: { monthlyLimit: 100, usedCalls: 1, remainingCalls: 99, usageYm: '2026-12', hourlyLimit: 20, hourlyUsed: 1, totalLimit: null, totalUsed: null },
      tweet: null,
      fetchedImages: [],
      boothMatch: null,
      draft: {
        eventDay: DAY1,
        hallId: HALL_EAST_123,
        hallName: '東123',
        boothCode: 'A-01a',
        circleName: '青空工房',
        boothNotice: null,
        products: [
          { name: '新刊', selected: true, referenceUnitPriceMinor: 1000, quantity: 1, purchaseLimitText: null, cropBox: null },
        ],
      },
    };

    function Probe() {
      const opts = resolvePanelOptions({
        client: null,
        scope: null,
        confirmInModal: false,
        defaultExpanded: true,
        boothContext: {
          days: catalog.days,
          halls: catalog.halls.map(h => ({ id: h.id, day: h.day, name: h.name, venueName: h.venueName, canAdd: h.canAdd })),
          ensureDayLoaded: d => { ensuredDays.push(d); },
          resolveBoothState: query => resolveCatalogBoothStateForAi(catalog.halls, query),
        },
        parseOverride: async () => parseResult,
        onApply: () => {},
      });
      session = useTweetAiSession(opts);
      recognition = useTweetAiRecognition(opts, session);
      confirmation = useTweetAiConfirmation(opts, session, recognition.runCropForProduct);
      return null;
    }

    await act(async () => env.root.render(createElement(Probe)));
    await act(async () => { session.input.setManualText('A-01a 新刊 1000円'); });
    await act(async () => { await recognition.handleParse(); });

    assert.equal(session.draft.draftEventDay, DAY1);
    assert.equal(session.draft.draftHallId, HALL_EAST_123);
    assert.equal(confirmation.autoSwitchedHallName, null);

    // 1. Typing booth code that uniquely exists in 東456 on DAY1 auto-switches hall & sets autoSwitchedHallName
    await act(async () => { confirmation.handleDraftBoothCodeChange('B-02b'); });
    assert.equal(session.draft.draftHallId, HALL_EAST_456);
    assert.equal(session.draft.draftEventDay, DAY1);
    assert.equal(confirmation.autoSwitchedHallName, '東456');

    // 2. Manual hall change clears autoSwitchedHallName
    await act(async () => { confirmation.handleDraftHallChange(HALL_EAST_123); });
    assert.equal(session.draft.draftHallId, HALL_EAST_123);
    assert.equal(confirmation.autoSwitchedHallName, null);

    // 3. Typing ambiguous code A-01a from 東456 exposes 2 candidates (東123 & 西12)
    await act(async () => { confirmation.handleDraftHallChange(HALL_EAST_456); });
    await act(async () => { confirmation.handleDraftBoothCodeChange('A-01a'); });
    assert.equal(confirmation.resolvedBoothState.matched, false);
    assert.equal(confirmation.boothCandidates.length, 2);

    // 4. One-click handleSelectBoothCandidate applies candidate day/hall/code and calls ensureDayLoaded
    const westCandidate: TweetAiBoothCandidate = confirmation.boothCandidates.find(c => c.hallId === HALL_WEST_12)!;
    assert.ok(westCandidate);
    await act(async () => { confirmation.handleSelectBoothCandidate(westCandidate); });
    assert.equal(session.draft.draftEventDay, DAY1);
    assert.equal(session.draft.draftHallId, HALL_WEST_12);
    assert.equal(session.draft.draftBoothCode, 'A-01a');
    assert.equal(confirmation.resolvedBoothState.matched, true);
    assert.equal(confirmation.autoSwitchedHallName, null);

    // 5. Cross-day encoded hall value (${day}::${hallId}) when day is null updates BOTH day & hallId
    await act(async () => { confirmation.handleDraftDayChange('__none__'); });
    assert.equal(session.draft.draftEventDay, null);
    await act(async () => { confirmation.handleDraftHallChange(encodeCrossDayHallValue(DAY2, HALL_WEST_12)); });
    assert.equal(session.draft.draftEventDay, DAY2);
    assert.equal(session.draft.draftHallId, HALL_WEST_12);
    assert.ok(ensuredDays.includes(DAY2));

    // 6. Clearing draft clears autoSwitchedHallName
    await act(async () => { confirmation.handleDraftBoothCodeChange('Z-09a'); });
    assert.equal(session.draft.draftHallId, HALL_SOUTH_34);
    assert.equal(confirmation.autoSwitchedHallName, '南34');
    await act(async () => { session.resources.clearDraftResources(); });
    assert.equal(confirmation.autoSwitchedHallName, null);
  });

  test('TweetAiConfirmModal eliminates aiHallDayMismatch on confirm, reconciles day/hall, and wires autoSwitchedHallName + candidates into TweetAiDualConfirmView', async t => {
    const modalSource = readFileSync(new URL('../src/components/TweetAiConfirmModal.tsx', import.meta.url), 'utf8');
    assert.doesNotMatch(modalSource, /aiHallDayMismatch/, 'TweetAiConfirmModal must completely remove aiHallDayMismatch error interception');

    // Intercept TweetAiDualConfirmView to verify modal props and invoke handlers directly in React act()
    let capturedViewProps: Record<string, unknown> | null = null;
    const modalServer = await createServer({
      configFile: false,
      appType: 'custom',
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true, include: [] },
      plugins: [{
        name: 'wave-m-modal-probe',
        enforce: 'pre',
        transform(source, id) {
          if (!id.endsWith('/components/TweetAiConfirmModal.tsx')) return;
          return source
            .replace("from './tweet-ai/TweetAiDualConfirmView.tsx';", "from 'virtual:wave-m-dual-view';")
            .replace("from '../ui/index.ts';", "from 'virtual:wave-m-dialog';")
            .replace("from './TweetAiCropModal.tsx';", "from 'virtual:wave-m-crop-modal';");
        },
        resolveId(id) {
          if (id === 'virtual:wave-m-dual-view') return '\0wave-m-dual-view';
          if (id === 'virtual:wave-m-dialog') return '\0wave-m-dialog';
          if (id === 'virtual:wave-m-crop-modal') return '\0wave-m-crop-modal';
        },
        load(id) {
          if (id === '\0wave-m-dual-view') {
            return `export function TweetAiDualConfirmView(props) { globalThis.__waveMModalViewProps = props; return null; }`;
          }
          if (id === '\0wave-m-dialog') {
            return `
              export function Dialog({ children }) { return children; }
              export function DialogContent({ children }) { return children; }
              export function DialogHeader() { return null; }
              export function DialogTitle() { return null; }
              export function DialogDescription() { return null; }
            `;
          }
          if (id === '\0wave-m-crop-modal') {
            return `export function TweetAiCropModal() { return null; }`;
          }
        },
      }],
    });
    t.after(() => {
      Reflect.deleteProperty(globalThis, '__waveMModalViewProps');
      return modalServer.close();
    });

    const { TweetAiConfirmModal } = await modalServer.ssrLoadModule('/src/components/TweetAiConfirmModal.tsx') as typeof import('../src/components/TweetAiConfirmModal.tsx');
    const env = installReactActGlobals();
    t.after(() => env.cleanup());

    const catalog = makeMultiHallCatalog();
    const confirmedPayloads: unknown[] = [];
    const ensuredDays: (string | null)[] = [];

    const seed = {
      id: 1,
      manualFiles: [],
      fallbackBoothInfoUrl: null,
      hasPersonalPurchaseNote: false,
      result: {
        status: 'ok' as const,
        cacheHit: false,
        scrapeSourceTier: 'manual' as const,
        modelId: 'gemini' as const,
        includeVision: false,
        quota: { monthlyLimit: 100, usedCalls: 1, remainingCalls: 99, usageYm: '2026-12', hourlyLimit: 20, hourlyUsed: 1, totalLimit: null, totalUsed: null },
        tweet: null,
        fetchedImages: [],
        boothMatch: null,
        draft: {
          eventDay: DAY1,
          hallId: HALL_SOUTH_34, // Intentionally mismatched: 南34 only exists on DAY2!
          hallName: '南34',
          boothCode: 'Z-09a',
          circleName: 'Day2南34社团',
          boothNotice: null,
          products: [
            { name: '新刊', selected: true, referenceUnitPriceMinor: 1000, quantity: 1, purchaseLimitText: null, cropBox: null },
          ],
        },
      },
    };

    await act(async () => env.root.render(createElement(TweetAiConfirmModal, {
      open: true,
      onOpenChange: () => {},
      seed,
      boothContext: {
        days: catalog.days,
        halls: catalog.halls.map(h => ({ id: h.id, day: h.day, name: h.name, venueName: h.venueName, canAdd: h.canAdd })),
        ensureDayLoaded: async d => { ensuredDays.push(d); return catalog; },
        resolveBoothState: query => resolveCatalogBoothStateForAi(catalog.halls, query),
      },
      onConfirm: payload => { confirmedPayloads.push(payload); },
      onDiscard: () => {},
    })));

    capturedViewProps = (globalThis as Record<string, unknown>).__waveMModalViewProps as Record<string, unknown>;
    assert.ok(capturedViewProps, 'TweetAiDualConfirmView must be rendered inside TweetAiConfirmModal');
    const boothProp = capturedViewProps.booth as Record<string, unknown>;
    assert.equal(typeof boothProp.onSelectCandidate, 'function', 'modal must pass onSelectCandidate to TweetAiDualConfirmView');
    assert.ok('autoSwitchedHallName' in boothProp, 'modal must pass autoSwitchedHallName to TweetAiDualConfirmView');
    assert.ok(Array.isArray(boothProp.candidates), 'modal must pass candidates array to TweetAiDualConfirmView');

    // Confirming must NEVER fail with aiHallDayMismatch; it reconciles to DAY2 + 南34 and awaits ensureDayLoaded(DAY2)
    await act(async () => {
      await (capturedViewProps!.onConfirm as () => Promise<void> | void)();
    });
    const refreshedViewProps = (globalThis as Record<string, unknown>).__waveMModalViewProps as Record<string, unknown>;
    assert.equal(refreshedViewProps.applyError, null, 'confirm must succeed without aiHallDayMismatch');
    assert.equal(confirmedPayloads.length, 1);
    const confirmed = confirmedPayloads[0] as { eventDay: string | null; hallId: string | null; boothCode: string | null };
    assert.equal(confirmed.eventDay, DAY2);
    assert.equal(confirmed.hallId, HALL_SOUTH_34);
    assert.ok(ensuredDays.includes(DAY2));
  });
});

describe('Wave M (c): resolveEntryTargetLocationFromAi cross-hall/cross-day auto-search & lazy-day preheat in TaskEntryPanel and Portal', () => {
  test('resolveEntryTargetLocationFromAi searches same-day open halls, then other unlocked open days, while respecting lockedDays and allowed scope', () => {
    const { halls } = makeMultiHallCatalog();

    // 1. Same-day cross-hall auto-search: payload says 東123 but B-02b is uniquely in 東456 on DAY1
    const sameDaySwitch = resolveEntryTargetLocationFromAi(
      halls,
      makePayload({ eventDay: DAY1, hallId: HALL_EAST_123, hallName: '東123', boothCode: 'B-02b' }),
      { requireCanAdd: true },
    );
    assert.equal(sameDaySwitch.matched, true);
    assert.equal(sameDaySwitch.day, DAY1);
    assert.equal(sameDaySwitch.hallId, HALL_EAST_456);
    assert.equal((sameDaySwitch as { hallName?: string | null }).hallName, '東456');
    assert.equal((sameDaySwitch as { autoSwitchedHall?: boolean }).autoSwitchedHall, true);
    assert.equal(sameDaySwitch.boothId, BOOTH_E456_B2);

    // 2. Cross-day auto-search onto unlocked open day: payload says DAY1 東123, Z-09a is uniquely on DAY2 南34
    const crossDaySwitch = resolveEntryTargetLocationFromAi(
      halls,
      makePayload({ eventDay: DAY1, hallId: HALL_EAST_123, hallName: '東123', boothCode: 'Z-09a' }),
      { requireCanAdd: true },
    );
    assert.equal(crossDaySwitch.matched, true);
    assert.equal(crossDaySwitch.day, DAY2);
    assert.equal(crossDaySwitch.hallId, HALL_SOUTH_34);
    assert.equal((crossDaySwitch as { hallName?: string | null }).hallName, '南34');
    assert.equal((crossDaySwitch as { autoSwitchedHall?: boolean }).autoSwitchedHall, true);
    assert.equal(crossDaySwitch.boothId, BOOTH_D2_S34_Z9);

    // 3. Locked Day 2 is NEVER auto-switched into
    const blockedByLock = resolveEntryTargetLocationFromAi(
      halls,
      makePayload({ eventDay: DAY1, hallId: HALL_EAST_123, hallName: '東123', boothCode: 'Z-09a' }),
      { lockedDays: [DAY2], requireCanAdd: true },
    );
    assert.equal(blockedByLock.matched, false);

    // 4. Restricted portal scope: explicit out-of-scope day (DAY3) is NEVER remapped onto DAY1/DAY2
    const outOfScopeDay = resolveEntryTargetLocationFromAi(
      halls,
      makePayload({ eventDay: DAY3, hallId: null, hallName: null, boothCode: 'B-02b' }),
      { allowedEventDays: [DAY1, DAY2] } as Parameters<typeof resolveEntryTargetLocationFromAi>[2],
    );
    assert.equal(outOfScopeDay.matched, false);

    // 5. Combined hall fuzzy name works directly in candidateHallsForQuery (东2 -> 東123)
    const fuzzyDirect = resolveEntryTargetLocationFromAi(
      halls,
      makePayload({ eventDay: DAY1, hallId: null, hallName: '东2馆', boothCode: 'A-01a' }),
      { requireCanAdd: true },
    );
    assert.equal(fuzzyDirect.matched, true);
    assert.equal(fuzzyDirect.hallId, HALL_EAST_123);
    assert.equal(fuzzyDirect.boothId, BOOTH_E123_A1);
  });

  test('applyPortalDemandAi preheats unloaded open days, auto-switches hall with gentle notice, and enforces scope restrictions', async t => {
    const { useAddDemandDraft } = await vite.ssrLoadModule('/src/components/customer-portal/useAddDemandDraft.ts') as typeof import('../src/components/customer-portal/useAddDemandDraft.ts');
    const { applyPortalDemandAi } = await vite.ssrLoadModule('/src/components/customer-portal/add-demand-actions.ts') as typeof import('../src/components/customer-portal/add-demand-actions.ts');
    const env = installReactActGlobals();
    t.after(() => env.cleanup());

    const toPortalCatalog = (day2Loaded: boolean): CustomerPortalCatalog => {
      const cat = makeMultiHallCatalog({ day2Loaded });
      return {
        days: cat.days,
        canAdd: true,
        halls: cat.halls.map((h, idx) => ({
          id: h.id,
          day: h.day,
          name: h.name,
          venueName: h.venueName,
          mapId: `map-${idx}`,
          canAdd: true,
          boothsLoaded: h.boothsLoaded,
          boothCount: 1,
          numbering: h.numbering,
          booths: h.booths.map(b => ({
            id: b.id,
            code: b.code,
            prefix: b.prefix,
            number: b.number,
            suffix: b.suffix,
            cellId: b.cellId,
            boothName: b.boothName ?? null,
            boothInfoUrl: b.boothInfoUrl ?? null,
            hasCatalogImages: Boolean(b.catalogImages?.length),
          })),
        })),
      };
    };

    const unloadedCatalog = toPortalCatalog(false);
    const loadedCatalog = toPortalCatalog(true);
    const ensuredDays: (string | null)[] = [];
    const sessions = { current: new Map() };
    const imageDraft = createCustomerPortalDemandImageDraft(() => {});

    const props = {
      aiBoothNoteEnabled: false,
      scene: 'crisp' as const,
      compact: false,
      client: {} as never,
      token: 'aa'.repeat(32),
      sessionKey: 1,
      draft: imageDraft,
      sessions,
      transitioning: false,
      catalog: portalCatalogIndex(unloadedCatalog, []),
      existingTasks: [],
      productQuickPresets: [],
      fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      effectiveAi: { aiAutofillEnabled: true, allowedAiModels: null, allowAiVision: true, allowCatalogImageUpload: true },
      priorityMode: 'three_tier' as const,
      allowedPriorities: ['high', 'normal', 'low'] as const,
      frozenDays: [] as const,
      days: [DAY1, DAY2],
      target: { day: DAY1, hallId: HALL_EAST_123 },
      actions: {
        edit: async () => { throw new Error('unused'); },
        add: async () => { throw new Error('unused'); },
        updateBoothPriority: async () => { throw new Error('unused'); },
        uploadDemandImage: async () => { throw new Error('unused'); },
        discardDemandImages: () => {},
        getEditDraft: () => imageDraft,
        signedUrls: new Map(),
        failedImagePaths: new Set<string>(),
        onImageError: () => {},
        onRetryImage: () => {},
        onOpenPreview: () => {},
        reportError: (cause: unknown) => String(cause),
        reload: () => {},
        ensureDayLoaded: async (targetDay: string | null) => {
          ensuredDays.push(targetDay);
          return targetDay === DAY2 ? loadedCatalog : unloadedCatalog;
        },
      },
      onClose: () => {},
      onAdded: async () => {},
      onDirtyChange: () => {},
      detectSourceUrl: detectPublicAutofillUrlFromInput,
    };

    let draftState!: ReturnType<typeof useAddDemandDraft>;
    function Probe() {
      draftState = useAddDemandDraft(props);
      return null;
    }
    await act(async () => env.root.render(createElement(Probe)));

    // AI payload points to DAY1 東123, but Z-09a lives on unloaded DAY2 南34 -> preheats DAY2, switches, shows gentle notice!
    await act(async () => {
      await applyPortalDemandAi(props, draftState, makePayload({
        eventDay: DAY1,
        hallId: HALL_EAST_123,
        hallName: '東123',
        boothCode: 'Z-09a',
        products: [{ name: '新刊', referenceUnitPriceMinor: 1000, quantity: 1, purchaseLimitText: null, croppedImageFile: null, cropBox: null }],
      }));
    });

    assert.ok(ensuredDays.includes(DAY2), 'must preheat unloaded open DAY2 when DAY1 misses');
    assert.equal(draftState.day, DAY2);
    assert.equal(draftState.hallId, HALL_SOUTH_34);
    assert.equal(draftState.field.value, 'Z-09a');
    assert.equal(draftState.feedbackTone, 'info');
    assert.match(draftState.feedback, /已自动切换至.*南34/, `expected gentle auto-switch notice, got: ${draftState.feedback}`);
  });

  test('TaskEntryPanel preheats unloaded open days on AI apply and shows gentle auto-switched hall notice', async t => {
    let capturedOnApply: ((payload: TweetAiAdapterApplyPayload) => Promise<void>) | undefined;
    const entryServer = await createServer({
      configFile: false,
      appType: 'custom',
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true, include: [] },
      plugins: [{
        name: 'wave-m-task-entry-probe',
        enforce: 'pre',
        transform(source, id) {
          if (!id.endsWith('/components/TaskEntryPanel.tsx')) return;
          return source.replace("from './TweetAiAutofillPanel.tsx';", "from 'virtual:wave-m-entry-ai';");
        },
        resolveId(id) { if (id === 'virtual:wave-m-entry-ai') return '\0wave-m-entry-ai'; },
        load(id) {
          if (id === '\0wave-m-entry-ai') return `
            export function TweetAiHeaderTrigger() { return null; }
            export function TweetUrlQuickTrigger() { return null; }
            export default function TweetAiAutofillPanel(props) {
              globalThis.__waveMEntryAiOnApply = props.onApply;
              return null;
            }
          `;
        },
      }],
    });
    t.after(() => {
      Reflect.deleteProperty(globalThis, '__waveMEntryAiOnApply');
      return entryServer.close();
    });

    const { default: TaskEntryPanel } = await entryServer.ssrLoadModule('/src/components/TaskEntryPanel.tsx') as typeof import('../src/components/TaskEntryPanel.tsx');
    const env = installReactActGlobals();
    t.after(() => env.cleanup());

    const unloadedCatalog = makeMultiHallCatalog({ day2Loaded: false });
    const loadedCatalog = makeMultiHallCatalog({ day2Loaded: true });
    let activeCatalog = unloadedCatalog;
    const ensuredDays: (string | null)[] = [];
    let latestTarget: { day: string | null; hallId?: string; boothId?: string } | undefined;
    let latestNotice = '';

    function Probe({ catalog }: { catalog: TaskEntryCatalog }) {
      const el = TaskEntryPanel({
        catalog,
        scope: { client: {} as SupabaseClient, teamId: 't1', eventId: 'e1', userId: 'u1' },
        initialDay: DAY1,
        initialHallId: HALL_EAST_123,
        onSave: async () => {},
        onClose: () => {},
        onTargetChange: target => { latestTarget = target; },
        onEnsureDayLoaded: async d => {
          ensuredDays.push(d);
          if (d === DAY2) activeCatalog = loadedCatalog;
          return activeCatalog;
        },
      });
      // Extract the aiNotice paragraph and invoke TweetAiAutofillPanel probe
      const children = Array.isArray(el?.props?.children) ? el.props.children : [];
      for (const child of children) {
        if (!child || typeof child !== 'object') continue;
        if ('type' in child && typeof child.type === 'function' && child.props?.onApply) {
          child.type(child.props);
        }
        if ('type' in child && child.type === 'p' && child.props?.role === 'status') {
          latestNotice = String(child.props.children ?? '');
        }
      }
      return null;
    }

    await act(async () => env.root.render(createElement(Probe, { catalog: activeCatalog })));
    capturedOnApply = (globalThis as Record<string, unknown>).__waveMEntryAiOnApply as typeof capturedOnApply;
    assert.equal(typeof capturedOnApply, 'function');

    await act(async () => {
      await capturedOnApply!(makePayload({
        eventDay: DAY1,
        hallId: HALL_EAST_123,
        hallName: '東123',
        boothCode: 'Z-09a',
      }));
    });
    await act(async () => env.root.render(createElement(Probe, { catalog: activeCatalog })));

    assert.ok(ensuredDays.includes(DAY2), 'TaskEntryPanel must preheat unloaded open DAY2');
    assert.equal(latestTarget?.day, DAY2);
    assert.equal(latestTarget?.hallId, HALL_SOUTH_34);
    assert.equal(latestTarget?.boothId, BOOTH_D2_S34_Z9);
    assert.match(latestNotice, /已自动切换至.*南34/, `expected gentle notice in TaskEntryPanel, got: ${latestNotice}`);
  });
});

describe('Wave M (d): FieldTemporaryOrder cross-map auto-switch & LiveFieldPage anti-unmount draft protection', () => {
  test('resolveFieldTargetMapFromAi resolves cross-hall/cross-day target map and matchFieldTempTargetBooth accepts combined-hall aliases', () => {
    const resolveFieldTargetMapFromAi = getResolveFieldTargetMapFromAi();
    const maps = [
      { id: 'map-e123', eventDay: DAY1, hallId: HALL_EAST_123, hallName: '東123', venueName: VENUE },
      { id: 'map-w12', eventDay: DAY1, hallId: HALL_WEST_12, hallName: '西12', venueName: VENUE },
      { id: 'map-d2-s34', eventDay: DAY2, hallId: HALL_SOUTH_34, hallName: '南34', venueName: VENUE },
    ];

    // Fuzzy hall name on same map -> current
    assert.deepEqual(
      resolveFieldTargetMapFromAi({
        maps,
        activeMapId: 'map-e123',
        activeEventDay: DAY1,
        activeHallId: HALL_EAST_123,
        activeHallName: '東123',
        payload: makePayload({ eventDay: DAY1, hallId: null, hallName: '东2馆' }),
      }),
      { kind: 'current' },
    );

    // Fuzzy hall name pointing to another map on same day -> switch
    const switchSameDay = resolveFieldTargetMapFromAi({
      maps,
      activeMapId: 'map-e123',
      activeEventDay: DAY1,
      activeHallId: HALL_EAST_123,
      activeHallName: '東123',
      payload: makePayload({ eventDay: DAY1, hallId: null, hallName: '西2ホール' }),
    });
    assert.equal(switchSameDay.kind, 'switch');
    if (switchSameDay.kind === 'switch') {
      assert.equal(switchSameDay.targetMap.id, 'map-w12');
    }

    // Cross-day hall match via boothMatch -> switch
    const switchCrossDay = resolveFieldTargetMapFromAi({
      maps,
      activeMapId: 'map-e123',
      activeEventDay: DAY1,
      activeHallId: HALL_EAST_123,
      activeHallName: '東123',
      payload: makePayload({
        eventDay: null,
        hallId: null,
        hallName: null,
        boothMatch: {
          matched: true,
          boothId: BOOTH_D2_S34_Z9,
          joinedBoothId: null,
          hallId: HALL_SOUTH_34,
          hallName: '南34',
          eventDay: DAY2,
          boothCode: 'Z-09a',
          existingBoothName: null,
          existingBoothInfoUrl: null,
          hasCatalogImages: false,
        },
      }),
    });
    assert.equal(switchCrossDay.kind, 'switch');
    if (switchCrossDay.kind === 'switch') {
      assert.equal(switchCrossDay.targetMap.id, 'map-d2-s34');
    }

    // matchFieldTempTargetBooth must NOT report hall mismatch for 东2 against active 東123
    const sameHallFuzzy = matchFieldTempTargetBooth({
      units: [{ id: BOOTH_E123_A1, code: 'A-01a' }],
      joinedBooths: new Map<string, FieldJoinedBooth>(),
      payload: makePayload({ eventDay: DAY1, hallId: null, hallName: '东2', boothCode: 'A-01a' }),
      activeEventDay: DAY1,
      activeHallId: HALL_EAST_123,
      activeHallName: '東123',
    });
    assert.deepEqual(sameHallFuzzy, { status: 'matched', boothId: BOOTH_E123_A1, code: 'A-01a', isJoined: false });
  });

  test('FieldTemporaryOrder switches maps seamlessly without losing items/cropped images/notes and auto-selects target booth upon arrival', async t => {
    const fieldServer = await createServer({
      configFile: false,
      appType: 'custom',
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true, include: [] },
      plugins: [{
        name: 'wave-m-field-temp-probe',
        enforce: 'pre',
        transform(source, id) {
          if (!id.endsWith('/components/FieldTemporaryOrder.tsx')) return;
          return source
            .replace("from './TweetAiAutofillPanel.tsx';", "from 'virtual:wave-m-field-ai';")
            .replace("from './FieldTempBoothPicker.tsx';", "from 'virtual:wave-m-field-picker';")
            .replace("from './useTeamProductQuickPresets.ts';", "from 'virtual:wave-m-field-presets';")
            .replace("from './BoothProductNameCombobox.tsx';", "from 'virtual:wave-m-field-combo';");
        },
        resolveId(id) {
          if (id === 'virtual:wave-m-field-ai') return '\0wave-m-field-ai';
          if (id === 'virtual:wave-m-field-picker') return '\0wave-m-field-picker';
          if (id === 'virtual:wave-m-field-presets') return '\0wave-m-field-presets';
          if (id === 'virtual:wave-m-field-combo') return '\0wave-m-field-combo';
        },
        load(id) {
          if (id === '\0wave-m-field-ai') {
            return `export default function TweetAiAutofillPanel(props) { globalThis.__waveMFieldAiProps = props; return null; }`;
          }
          if (id === '\0wave-m-field-picker') {
            return `export default function FieldTempBoothPicker(props) { globalThis.__waveMFieldPickerProps = props; return null; }`;
          }
          if (id === '\0wave-m-field-presets') {
            return `export function useTeamProductQuickPresets() { return { presets: [], canManage: false, revision: '1', save: async () => {}, reload: () => {} }; }`;
          }
          if (id === '\0wave-m-field-combo') {
            return `export default function BoothProductNameCombobox(props) {
              globalThis.__waveMFieldComboValues = globalThis.__waveMFieldComboValues || [];
              globalThis.__waveMFieldComboValues.push(props.value);
              return null;
            }`;
          }
        },
      }],
    });
    t.after(() => {
      Reflect.deleteProperty(globalThis, '__waveMFieldAiProps');
      Reflect.deleteProperty(globalThis, '__waveMFieldPickerProps');
      Reflect.deleteProperty(globalThis, '__waveMFieldComboValues');
      return fieldServer.close();
    });

    const { default: FieldTemporaryOrder } = await fieldServer.ssrLoadModule('/src/components/FieldTemporaryOrder.tsx') as typeof import('../src/components/FieldTemporaryOrder.tsx');
    const env = installReactActGlobals();
    t.after(() => env.cleanup());

    const prevCreateObjUrl = URL.createObjectURL;
    const prevRevokeObjUrl = URL.revokeObjectURL;
    let urlSeq = 0;
    URL.createObjectURL = () => `blob:wave-m-${++urlSeq}`;
    URL.revokeObjectURL = () => {};
    t.after(() => {
      URL.createObjectURL = prevCreateObjUrl;
      URL.revokeObjectURL = prevRevokeObjUrl;
    });

    const orderedMaps: EventMapRow[] = [
      {
        id: 'map-e123',
        name: '東123',
        event_day: DAY1,
        hall: { id: HALL_EAST_123, name: '東123', venue: { id: 'v1', name: VENUE } },
        template: { version: 1 },
      },
      {
        id: 'map-w12',
        name: '西12',
        event_day: DAY1,
        hall: { id: HALL_WEST_12, name: '西12', venue: { id: 'v1', name: VENUE } },
        template: { version: 1 },
      },
    ];

    const activityEast: FieldActivity = {
      scope: 'test:east',
      eventName: 'C109',
      eventDay: DAY1,
      venueName: VENUE,
      hallName: '東123',
      map: {
        id: 'map-e123',
        name: '東123',
        units: [{ id: BOOTH_E123_A1, cellId: 'c1', prefix: 'A', number: 1, suffix: 'a', code: 'A-01a', hitArea: { x: 0, y: 0, width: 10, height: 10 } }],
        numbering: { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' },
      },
    } as unknown as FieldActivity;

    const activityWest: FieldActivity = {
      scope: 'test:west',
      eventName: 'C109',
      eventDay: DAY1,
      venueName: VENUE,
      hallName: '西12',
      map: {
        id: 'map-w12',
        name: '西12',
        units: [{ id: BOOTH_W12_ME12, cellId: 'c2', prefix: 'め', number: 12, suffix: 'b', code: 'め-12b', hitArea: { x: 0, y: 0, width: 10, height: 10 } }],
        numbering: { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' },
      },
    } as unknown as FieldActivity;

    const switchedTo: string[] = [];
    let latestNotices: string[] = [];

    function walkTree(node: unknown, onEl: (el: { type: unknown; props: Record<string, unknown> }) => void) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) walkTree(item, onEl);
        return;
      }
      const el = node as { type?: unknown; props?: Record<string, unknown> };
      if ('type' in el && el.props) {
        onEl({ type: el.type, props: el.props });
        if (typeof el.type === 'function') {
          el.type(el.props);
        }
        walkTree(el.props.children, onEl);
      }
    }

    function Harness({ activity, hallId, mapSwitching }: { activity: FieldActivity; hallId?: string; mapSwitching: boolean }) {
      (globalThis as Record<string, unknown>).__waveMFieldComboValues = [];
      latestNotices = [];
      const tree = FieldTemporaryOrder({
        client: {} as SupabaseClient,
        teamId: 't1',
        eventId: 'e1',
        userId: 'u1',
        activity,
        hallId,
        maps: orderedMaps,
        mapSwitching,
        onSwitchMap: id => switchedTo.push(id),
        joinedBooths: new Map(),
        busy: false,
        canManageEvent: true,
        onSave: async () => true,
      } as Parameters<typeof FieldTemporaryOrder>[0]);
      walkTree(tree, el => {
        if (el.type === 'p' && el.props.role === 'status') {
          latestNotices.push(String(el.props.children ?? ''));
        }
      });
      return null;
    }

    // 1. Mount on Map East (東123)
    await act(async () => env.root.render(createElement(Harness, { activity: activityEast, hallId: HALL_EAST_123, mapSwitching: false })));

    const aiProps = (globalThis as Record<string, unknown>).__waveMFieldAiProps as {
      boothContext: { halls: readonly { id: string; name: string }[]; defaultLocation?: { hallId: string | null } };
      onApply: (payload: TweetAiAdapterApplyPayload) => void;
    };
    assert.equal(aiProps.boothContext.halls.length, 2, 'FieldTemporaryOrder aiBoothContext must include all available maps');
    assert.equal(aiProps.boothContext.defaultLocation?.hallId, HALL_EAST_123, 'defaultLocation retains current map');

    // 2. Apply AI result targeting 西12 (め-12b) with cropped product image & booth metadata
    const cropFile = makeFile('item-crop.webp');
    await act(async () => {
      aiProps.onApply(makePayload({
        eventDay: DAY1,
        hallId: HALL_WEST_12,
        hallName: '西2',
        boothCode: 'め-12b',
        circleName: '西馆新社团',
        boothNotice: '每人限购1本',
        products: [
          {
            name: '冬コミ新刊セット',
            referenceUnitPriceMinor: 2000,
            quantity: 1,
            purchaseLimitText: '1人1部',
            croppedImageFile: cropFile,
            cropBox: { imageIndex: 0, xmin: 0, ymin: 0, xmax: 500, ymax: 500 },
          },
        ],
      }));
    });

    assert.deepEqual(switchedTo, ['map-w12'], 'must immediately trigger onSwitchMap to map-w12');
    assert.ok(
      latestNotices.every(msg => !msg.includes('不一致，未自动选定')),
      `must NOT show tempAiLocationMismatch; got: ${JSON.stringify(latestNotices)}`,
    );

    // 3. Simulate EventFieldPage switchMap transient state: mapSwitching=true while retaining previous activity (no unmount!)
    await act(async () => env.root.render(createElement(Harness, { activity: activityEast, hallId: HALL_EAST_123, mapSwitching: true })));
    const midItems = (globalThis as Record<string, unknown>).__waveMFieldComboValues as string[];
    assert.ok(midItems.includes('冬コミ新刊セット'), 'recognized product draft must survive mapSwitching=true without unmount');

    // 4. Target map arrives: activity=activityWest, mapSwitching=false -> booth auto-selected & gentle notice shown!
    await act(async () => env.root.render(createElement(Harness, { activity: activityWest, hallId: HALL_WEST_12, mapSwitching: false })));
    const pickerProps = (globalThis as Record<string, unknown>).__waveMFieldPickerProps as { value: string; hallName: string };
    assert.equal(pickerProps.hallName, '西12');
    assert.equal(pickerProps.value, BOOTH_W12_ME12, 'target booth め-12b must be auto-selected once target map arrives');
    const postItems = (globalThis as Record<string, unknown>).__waveMFieldComboValues as string[];
    assert.ok(postItems.includes('冬コミ新刊セット'), 'product draft preserved after target map finishes loading');
    assert.ok(
      latestNotices.some(msg => /已自动切换至.*西12/.test(msg)),
      `expected gentle auto-switched notice after map arrival; got: ${JSON.stringify(latestNotices)}`,
    );
  });

  test('LiveFieldPage retains last valid activity via ref while add sheet is open and passes maps/mapSwitching/onSwitchMap', () => {
    const src = readFileSync(new URL('../src/components/LiveFieldPage.tsx', import.meta.url), 'utf8');
    assert.match(src, /maps=\{orderedMaps\}/, 'LiveFieldPage must pass orderedMaps to FieldTemporaryOrder');
    assert.match(src, /mapSwitching=\{!activity\b/, 'LiveFieldPage must pass mapSwitching={!activity...} to FieldTemporaryOrder');
    assert.match(src, /onSwitchMap=\{/, 'LiveFieldPage must pass onSwitchMap to FieldTemporaryOrder');
    assert.doesNotMatch(
      src,
      /\{sheet\.kind === 'add' && activity && <FieldTemporaryOrder/,
      'LiveFieldPage must NOT unmount FieldTemporaryOrder when !activity during map switching',
    );
  });

  test('Wave M i18n additions maintain 100% zh-CN/ja/en parity, placeholder parity, <= 350 lines, and zero ブース in ja', () => {
    const extractVars = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]!))].sort();
    const groups = [
      { name: 'tasks-entry', zh: tasksEntryZh as Record<string, string>, ja: tasksEntryJa as Record<string, string>, en: tasksEntryEn as Record<string, string>, files: ['tasks-entry-zh.ts', 'tasks-entry-ja.ts', 'tasks-entry-en.ts'] },
      { name: 'portal-forms', zh: portalFormsZh as Record<string, string>, ja: portalFormsJa as Record<string, string>, en: portalFormsEn as Record<string, string>, files: ['portal-forms-zh.ts', 'portal-forms-ja.ts', 'portal-forms-en.ts'] },
      { name: 'field-deep-rooms', zh: fieldDeepRoomsZh as Record<string, string>, ja: fieldDeepRoomsJa as Record<string, string>, en: fieldDeepRoomsEn as Record<string, string>, files: ['field-deep-rooms-zh.ts', 'field-deep-rooms-ja.ts', 'field-deep-rooms-en.ts'] },
    ];
    for (const group of groups) {
      const zhKeys = Object.keys(group.zh).sort();
      assert.deepEqual(Object.keys(group.ja).sort(), zhKeys, `${group.name}: ja keys must match zh`);
      assert.deepEqual(Object.keys(group.en).sort(), zhKeys, `${group.name}: en keys must match zh`);
      for (const key of zhKeys) {
        for (const loc of SUPPORTED_LOCALES) {
          const val = loc === 'zh-CN' ? group.zh[key] : loc === 'ja' ? group.ja[key] : group.en[key];
          assert.ok(val.trim().length > 0, `${group.name}.${key} (${loc}) non-empty`);
          assert.deepEqual(extractVars(val), extractVars(group.zh[key]), `${group.name}.${key} (${loc}) placeholders`);
        }
        assert.equal(group.ja[key].includes('ブース'), false, `${group.name}.${key} (ja) must not contain ブース`);
      }
      for (const file of group.files) {
        const lines = readFileSync(new URL(`../src/i18n/${file}`, import.meta.url), 'utf8').replace(/\r?\n$/, '').split(/\r?\n/).length;
        assert.ok(lines <= 350, `${file} has ${lines} lines (limit <= 350)`);
      }
    }
    // Verify new Wave M auto-switch keys exist across all 3 namespaces
    assert.ok(Object.values(tasksEntryZh).some(v => v.includes('已自动切换至')), 'tasks-entry-zh must contain auto-switch notice');
    assert.ok(Object.values(portalFormsZh).some(v => v.includes('已自动切换至')), 'portal-forms-zh must contain auto-switch notice');
    assert.ok(Object.values(fieldDeepRoomsZh).some(v => v.includes('已自动切换至')), 'field-deep-rooms-zh must contain auto-switch notice');
  });
});

const reviewProduct = {
  name: '新刊', referenceUnitPriceMinor: 1000, quantity: 1, purchaseLimitText: '限购一件', croppedImageFile: null, cropBox: null,
};

test('Whole hall numbers and ranges precede compass-zone digit expansion', () => {
  function match(query: string, ...names: string[]) {
    return adapters.matchActivityHallByName(names.map(name => ({ name })), query).map(h => h.name);
  }
  assert.deepEqual(match('12号馆', '9-12号馆'), ['9-12号馆']);
  assert.deepEqual(match('東12', '東123', '東9-12'), ['東9-12']);
  for (const n of [1, 2]) {
    assert.deepEqual(match(n + '号馆', '12号馆', '12ホール'), []);
    assert.deepEqual(match('A' + n, 'A12'), []);
  }
  assert.deepEqual(match('西2', '西12'), ['西12']);
  assert.deepEqual(match('东2', '東123'), ['東123']);
});

test('Deferred dictionaries prevent fallback away from the selected day and unverified global hits', async () => {
  const { resolveAiDraftBooth } = await vite.ssrLoadModule('/src/components/tweet-ai/autofill-model.ts') as typeof import('../src/components/tweet-ai/autofill-model.ts');
  const { halls } = makeMultiHallCatalog({ day2Loaded: false });
  const days: (string | null)[] = [];
  const context: Parameters<typeof resolveAiDraftBooth>[0] = {
    halls, resolveBoothState(query) {
      days.push(query.eventDay);
      return resolveCatalogBoothStateForAi(halls, query);
    },
  };
  const draft = makePayload({ eventDay: DAY2, hallId: HALL_SOUTH_34, hallName: '南34', boothCode: 'B-02b' });
  assert.equal(resolveAiDraftBooth(context, draft), null);
  assert.deepEqual(days, [DAY2]);
  const partial = halls.map(h => h.id === HALL_EAST_123 ? { ...h, booths: [], boothsLoaded: false } : h);
  assert.equal(resolveCatalogBoothStateForAi(partial, makePayload({ boothCode: 'B-02b' })), null);

  const global = { ...draft, eventDay: null, hallId: null, hallName: null };
  const tentative = resolveCatalogBoothStateForAi(halls, global);
  assert.equal(tentative?.matched, false);
  assert.equal(tentative?.hasCatalogImages, false);
  assert.equal(tentative?.candidates?.[0].boothId, BOOTH_E456_B2);
  const loadedHit = resolveCatalogBoothStateForAi(makeMultiHallCatalog().halls, global);
  assert.ok(loadedHit?.matched);
  for (const resolver of [context.resolveBoothState, () => loadedHit]) {
    const result = resolveAiDraftBooth({ halls, resolveBoothState: resolver }, global);
    assert.equal(result?.switchTo, null);
    assert.equal(result?.boothMatch.matched, false);
    assert.equal(result?.boothMatch.candidates?.[0].hallId, HALL_EAST_456);
  }
});

test('Entry preheat verifies uniqueness after both unlocked days load', async () => {
  const { halls } = makeMultiHallCatalog();
  const third = { ...halls[3], day: DAY3, booths: halls[3].booths.map(b => ({ ...b, id: 'day3-copy' })) };
  const visits: (string | null)[] = [];
  const lookups: number[] = [];
  const payload = makePayload({ boothCode: 'Z-09a' });
  const { resolved } = await adapters.resolveAiEntryWithDayLoading(payload, {
    targetDay: DAY1,
    ensureDayLoaded: async day => {
      visits.push(day);
      return [...halls, third].map(h => visits.includes(h.day) ? h : { ...h, booths: [], boothsLoaded: false });
    },
  }, fresh => {
    assert.ok(fresh);
    lookups.push(visits.length);
    return { halls: fresh, resolved: resolveEntryTargetLocationFromAi(fresh, payload) };
  });
  assert.deepEqual(visits, [DAY1, DAY2, DAY3]);
  assert.deepEqual(lookups, [1, 3]);
  assert.equal(resolved.matched, false);
});

async function mountReviewConfirmation(t: import('node:test').TestContext, catalog = makeMultiHallCatalog(), fresh = catalog) {
  const { resolvePanelOptions } = await vite.ssrLoadModule('/src/components/tweet-ai/autofill-model.ts') as typeof import('../src/components/tweet-ai/autofill-model.ts');
  const { useTweetAiSession } = await vite.ssrLoadModule('/src/components/tweet-ai/useTweetAiSession.ts') as typeof import('../src/components/tweet-ai/useTweetAiSession.ts');
  const { useTweetAiConfirmation } = await vite.ssrLoadModule('/src/components/tweet-ai/useTweetAiConfirmation.ts') as typeof import('../src/components/tweet-ai/useTweetAiConfirmation.ts');
  const env = installReactActGlobals();
  t.after(() => env.cleanup());
  let session!: ReturnType<typeof useTweetAiSession>;
  let ui!: ReturnType<typeof useTweetAiConfirmation>;
  const sent: TweetAiAdapterApplyPayload[] = [];
  const applied: TweetAiAdapterApplyPayload[] = [];
  const options = resolvePanelOptions({
    client: null, scope: null, confirmInModal: false, defaultExpanded: true,
    boothContext: {
      days: catalog.days, halls: catalog.halls, ensureDayLoaded: async () => fresh,
      resolveBoothState: (query, hydrated) => resolveCatalogBoothStateForAi((hydrated ?? catalog).halls, query),
    },
    onApply(payload) { applied.push(payload); }, onDirectSubmit(payload) { sent.push(payload); return true; }, canDirectSubmit: () => true,
  });
  function Probe() {
    session = useTweetAiSession(options);
    ui = useTweetAiConfirmation(options, session, async () => {});
    return null;
  }
  await act(async () => env.root.render(createElement(Probe)));
  await act(async () => {
    const draft = session.draft;
    draft.setParseMeta({
      initialEventDay: DAY1, initialHallId: HALL_EAST_123, initialBoothCode: 'A-01a', serverBoothMatch: null,
      cacheHit: false, scrapeSourceTier: 'manual', modelId: 'gemini', includeVision: false, hasPersonalPurchaseNote: false,
    });
    draft.setDraftEventDay(DAY1);
    draft.setDraftHallId(HALL_EAST_123);
    draft.setDraftHallName('東123');
    draft.setDraftBoothCode('A-01a');
    ui.handleAddManualProductRow();
  });
  await act(async () => ui.updateProductRow(session.draft.draftProducts[0].id, { name: '新刊' }));
  return { get ui() { return ui; }, get draft() { return session.draft; }, sent, applied };
}

test('Manual hall and day choices leave relaxed hits as candidates until the user selects one', async t => {
  const probe = await mountReviewConfirmation(t);
  await act(async () => probe.ui.handleDraftBoothCodeChange('B-02b'));
  assert.equal(probe.ui.canDirectSubmit, true);
  for (const [day, hall] of [[DAY1, HALL_EAST_123], [DAY2, HALL_SOUTH_34]]) {
    await act(async () => probe.ui.handleDraftHallChange(day + '::' + hall));
    assert.equal(probe.draft.draftEventDay, day);
    assert.equal(probe.draft.draftHallId, hall);
    assert.equal(probe.ui.autoSwitchedHallName, null);
    assert.equal(probe.ui.resolvedBoothState.matched, false);
    assert.equal(probe.ui.resolvedBoothState.targetHasCatalogImages, false);
    assert.deepEqual(probe.ui.boothCandidates.map(c => c.boothId), [BOOTH_E456_B2]);
    assert.equal(probe.ui.canDirectSubmit, false);
    await act(async () => probe.ui.handleDirectSubmit());
    assert.equal(probe.sent.length, 0);
  }
  await act(async () => probe.ui.handleSelectBoothCandidate(probe.ui.boothCandidates[0]));
  assert.equal(probe.ui.canDirectSubmit, true);
  await act(async () => probe.ui.handleDirectSubmit());
  assert.equal(probe.sent[0].hallId, HALL_EAST_456);
});

test('Applying a manually selected location keeps suggestions separate from the target', async t => {
  const probe = await mountReviewConfirmation(t);
  await act(async () => probe.ui.handleDraftBoothCodeChange('B-02b'));
  await act(async () => probe.ui.handleDraftHallChange(HALL_EAST_123));
  await act(async () => probe.ui.handleConfirmApply());
  const [payload] = probe.applied;
  assert.equal(payload.hallId, HALL_EAST_123);
  assert.equal(payload.boothMatch?.matched, false);
  assert.equal(payload.boothMatch?.candidates?.[0].hallId, HALL_EAST_456);
  const target = resolveEntryTargetLocationFromAi(makeMultiHallCatalog().halls, payload);
  assert.equal(target.hallId, HALL_EAST_123);
  assert.equal(target.matched, false);
});

test('Hydration changes the displayed hall and requires a new confirmation before direct submission', async t => {
  const catalog = makeMultiHallCatalog();
  const fresh = { ...catalog, halls: catalog.halls.map(h => h.id === HALL_EAST_123 ? { ...h, booths: [] } : h) };
  const probe = await mountReviewConfirmation(t, catalog, fresh);
  assert.equal(probe.ui.canDirectSubmit, true);
  await act(async () => probe.ui.handleDirectSubmit());
  assert.equal(probe.sent.length, 0);
  assert.equal(probe.draft.draftHallId, HALL_WEST_12);
  assert.equal(probe.ui.autoSwitchedHallName, '西12');
});

test('Edited booth codes resolve from the initial or manually selected baseline', async t => {
  const catalog = makeMultiHallCatalog();
  const shared = { ...catalog.halls[0].booths[0], id: 'shared-day2' };
  const probe = await mountReviewConfirmation(t, {
    ...catalog, halls: catalog.halls.map(h => h.id === HALL_SOUTH_34 ? { ...h, booths: [...h.booths, shared] } : h),
  });
  for (const code of ['A-01a', '']) {
    await act(async () => probe.ui.handleDraftBoothCodeChange('Z-09a'));
    assert.equal(probe.draft.draftEventDay, DAY2);
    assert.equal(probe.ui.autoSwitchedHallName, '南34');
    await act(async () => probe.ui.handleDraftBoothCodeChange(code));
    assert.equal(probe.draft.draftEventDay, DAY1);
    assert.equal(probe.draft.draftHallId, HALL_EAST_123);
    assert.equal(probe.ui.autoSwitchedHallName, null);
  }
  await act(async () => probe.ui.handleDraftHallChange(HALL_WEST_12));
  await act(async () => probe.ui.handleDraftBoothCodeChange('Z-09a'));
  await act(async () => probe.ui.handleDraftBoothCodeChange('A-01a'));
  assert.equal(probe.draft.draftHallId, HALL_WEST_12);
  assert.equal(probe.ui.autoSwitchedHallName, null);
});

test('Portal rejects switches on direct submit and preserves intervening edits on normal apply', async t => {
  const { useAddDemandDraft } = await vite.ssrLoadModule('/src/components/customer-portal/useAddDemandDraft.ts') as typeof import('../src/components/customer-portal/useAddDemandDraft.ts');
  const { directSubmitPortalDemandAi, applyPortalDemandAi } = await vite.ssrLoadModule('/src/components/customer-portal/add-demand-actions.ts') as typeof import('../src/components/customer-portal/add-demand-actions.ts');
  const env = installReactActGlobals();
  t.after(() => env.cleanup());
  const { days, halls } = makeMultiHallCatalog();
  const catalog: CustomerPortalCatalog = {
    days, canAdd: true, halls: halls.map((h, idx) => ({
      ...h, canAdd: true, mapId: 'm' + idx, boothCount: h.booths.length,
      booths: h.booths.map(b => ({
        ...b, boothName: b.boothName ?? null, boothInfoUrl: b.boothInfoUrl ?? null, hasCatalogImages: !!b.catalogImages?.length,
      })),
    })),
  };
  let pause = false;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let sends = 0;
  const draft = createCustomerPortalDemandImageDraft(() => {});
  const props: Parameters<typeof useAddDemandDraft>[0] = {
    aiBoothNoteEnabled: false, scene: 'crisp', compact: false, client: {} as never, token: 'aa'.repeat(32),
    sessionKey: 1, draft, sessions: { current: new Map() }, transitioning: false, catalog: portalCatalogIndex(catalog, []),
    existingTasks: [], productQuickPresets: [], fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    effectiveAi: { aiAutofillEnabled: true, allowedAiModels: null, allowAiVision: true, allowCatalogImageUpload: true },
    priorityMode: 'three_tier', allowedPriorities: ['high', 'normal', 'low'], frozenDays: [], days: [DAY1, DAY2],
    target: { day: DAY1, hallId: HALL_EAST_123 },
    actions: {
      edit: async () => { throw new Error('unused'); },
      add: async () => { sends++; throw new Error('unexpected submission'); },
      updateBoothPriority: async () => { throw new Error('unused'); },
      uploadDemandImage: async () => { throw new Error('unused'); },
      discardDemandImages() {}, getEditDraft: () => draft, signedUrls: new Map(), failedImagePaths: new Set(),
      onImageError() {}, onRetryImage() {}, onOpenPreview() {}, reportError: String, reload() {},
      ensureDayLoaded: async () => { if (pause) await gate; return catalog; },
    },
    onClose() {}, onAdded: async () => {}, onDirtyChange() {}, detectSourceUrl: detectPublicAutofillUrlFromInput,
  };
  let state!: ReturnType<typeof useAddDemandDraft>;
  function Probe() { state = useAddDemandDraft(props); return null; }
  await act(async () => env.root.render(createElement(Probe)));
  const context = {
    matched: true, boothId: BOOTH_E123_A1, joinedBoothId: null, eventDay: DAY1, hallId: HALL_EAST_123, boothCode: 'A-01a',
    selectedProducts: [{ name: '新刊', priceText: '1000', quantityText: '1', purchaseLimitText: '' }],
    boothNotice: '', includeBoothNotice: false,
  };
  assert.equal(state.canDirectSubmitAi(context), true);
  assert.equal(state.canDirectSubmitAi({ ...context, hallId: null }), false);
  assert.equal(state.canDirectSubmitAi({ ...context, boothId: BOOTH_E456_B2 }), false);
  assert.equal(state.canDirectSubmitAi({ ...context, hallId: HALL_WEST_12, boothId: BOOTH_D2_W12_ME12 }), false);
  for (const boothCode of ['B-02b', 'Z-09a']) {
    await act(async () => {
      await assert.rejects(directSubmitPortalDemandAi(props, state, makePayload({ boothCode, products: [reviewProduct] })),
        error => String(error).includes(portalFormsZh.errSelectBoothFromMap));
    });
  }
  assert.equal(sends, 0);
  // #196: if the portal already has a valid selection, never mix a different day's AI result into it.
  await act(async () => state.field.reset('A-01a'));
  assert.equal(state.field.booth?.id, BOOTH_E123_A1);
  const restricted = { ...props, allowedEventDays: [DAY1] };
  for (const boothCode of ['A-01a', null]) {
    const otherDay = makePayload({ eventDay: DAY2, boothCode, products: [reviewProduct] });
    await act(async () => { await applyPortalDemandAi(restricted, state, otherDay); });
    assert.equal(state.feedbackTone, 'warn');
    assert.equal(state.day, DAY1);
    assert.equal(state.products[0].name, '', 'a scope warning cannot leave a valid order with another day’s products');
    assert.equal(state.draftBoothName, '');
    await act(async () => { await assert.rejects(directSubmitPortalDemandAi(restricted, state, otherDay)); });
    assert.equal(sends, 0);
  }
  pause = true;
  let pending!: Promise<void>;
  await act(async () => {
    pending = applyPortalDemandAi(props, state, makePayload({ boothCode: 'Z-09a', products: [reviewProduct] }));
  });
  await act(async () => state.updateProduct(state.products[0].id, { name: '手动商品' }));
  await act(async () => { release(); await pending; });
  assert.deepEqual(state.products.map(row => row.name), ['手动商品', '新刊']);
  assert.ok(state.feedback.includes(DAY2 + ' · 南34'), state.feedback);
  assert.equal(state.feedbackTone, 'info');
});

// Inspect the element tree returned by each mounted form without mounting its unrelated child dialogs.
function reviewElements(node: unknown): { type: unknown; props: Record<string, any> }[] {
  if (Array.isArray(node)) return node.flatMap(reviewElements);
  if (!node || typeof node !== 'object' || !('type' in node) || !('props' in node)) return [];
  const props = node.props as Record<string, any>;
  return [{ type: node.type, props }, ...reviewElements(props.children)];
}

test('Task entry keeps customer, product and note edits during preheat and names the destination day', async t => {
  const { default: TaskEntryPanel } = await vite.ssrLoadModule('/src/components/TaskEntryPanel.tsx') as typeof import('../src/components/TaskEntryPanel.tsx');
  const env = installReactActGlobals();
  t.after(() => env.cleanup());
  const catalog = makeMultiHallCatalog({ day2Loaded: false });
  const scope = { client: {} as SupabaseClient, userId: 'u1', teamId: 't1', eventId: 'e1' };
  let release!: (catalog: TaskEntryCatalog) => void;
  const gate = new Promise<TaskEntryCatalog>(resolve => { release = resolve; });
  let waiting = false;
  let controls!: Record<string, any>[];
  function Probe() {
    controls = reviewElements(TaskEntryPanel({
      catalog, scope, initialDay: DAY1, initialHallId: HALL_EAST_123, onSave: async () => {}, onClose() {},
      initialBoothId: BOOTH_E123_A1, lockedDays: [DAY3],
      onEnsureDayLoaded: async day => {
        if (day !== DAY2) return catalog;
        waiting = true;
        return gate;
      },
    })).map(node => node.props);
    return null;
  }
  await act(async () => env.root.render(createElement(Probe)));
  const ai = controls.find(p => p.boothContext && p.onApply)!;
  assert.equal(ai.boothContext.halls.find((h: TaskEntryHall) => h.day === DAY2).boothsLoaded, false);
  for (const boothCode of ['A-01a', null]) {
    await act(async () => ai.onApply(makePayload({ boothCode, eventDay: DAY3, products: [reviewProduct] })));
    assert.equal(controls.find(p => p.onUpdateProduct)!.product.name, '', 'settled day must not populate the previously selected booth');
  }
  let pending!: Promise<void>;
  await act(async () => { pending = ai.onApply(makePayload({ boothCode: 'Z-09a', products: [reviewProduct] })); });
  assert.equal(waiting, true);
  const customer = () => controls.find(p => p.onChoose && p.suggestions)!;
  const note = () => controls.find(p => p.rows === 2 && p.maxLength === 2000)!;
  const products = () => controls.filter(p => p.onUpdateProduct);
  await act(async () => {
    customer().onChoose({ label: 'Alice' });
    products()[0].onUpdateProduct({ name: '手动商品' });
    note().onChange({ currentTarget: { value: '保留备注' } });
  });
  await act(async () => { release(makeMultiHallCatalog()); await pending; });
  assert.equal(customer().value, 'Alice');
  assert.deepEqual(products().map(p => p.product.name), ['手动商品', '新刊']);
  assert.match(note().value, /保留备注/);
  assert.match(note().value, /限购一件/);
  assert.ok(controls.some(p => p.role === 'status' && String(p.children).includes(DAY2 + ' · 南34')));
});

test('Field order blocks frozen maps and offers working recovery controls outside the disabled form', async t => {
  const { default: FieldTemporaryOrder } = await vite.ssrLoadModule('/src/components/FieldTemporaryOrder.tsx') as typeof import('../src/components/FieldTemporaryOrder.tsx');
  const env = installReactActGlobals();
  t.after(() => env.cleanup());
  const maps: EventMapRow[] = [
    { id: 'first', name: '東123', event_day: DAY1, hall: { id: HALL_EAST_123, name: '東123', venue: null }, template: null },
    { id: 'second', name: '南34', event_day: DAY2, hall: { id: HALL_SOUTH_34, name: '南34', venue: null }, template: null },
  ];
  const activity = {
    eventDay: DAY1, hallName: '東123', map: { id: 'first', units: [{ id: BOOTH_E123_A1, code: 'A-01a' }] },
  } as unknown as FieldActivity;
  const switches: string[] = [];
  let retries = 0;
  const savedCommands: unknown[] = [];
  const common = {
    maps, activity, boothCode: 'A-01a', client: {} as SupabaseClient, userId: 'u1', teamId: 't1', eventId: 'e1', busy: false,
    joinedBooths: new Map<string, FieldJoinedBooth>(), onSave: async (cmd: unknown) => { savedCommands.push(cmd); return true; },
    onSwitchMap(id: string) { switches.push(id); }, onRetryMap() { retries++; },
  };
  let tree!: ReturnType<typeof reviewElements>;
  function Probe(options: { frozenDays?: string[]; mapSwitching?: boolean; mapError?: string }) {
    tree = reviewElements(FieldTemporaryOrder({ ...common, ...options }));
    return null;
  }
  const ai = () => tree.find(n => n.props.boothContext && n.props.onApply)!.props;
  const boothPicker = () => tree.find(n => 'units' in n.props && 'onChange' in n.props && 'value' in n.props)!.props;
  const payload = makePayload({ eventDay: DAY2, hallId: HALL_SOUTH_34, hallName: '南34', boothCode: 'Z-09a' });
  await act(async () => env.root.render(createElement(Probe, { frozenDays: [DAY2] })));
  assert.equal(boothPicker().value, BOOTH_E123_A1);
  assert.deepEqual(ai().boothContext.days, [DAY1]);
  assert.deepEqual(ai().boothContext.halls.map((h: TaskEntryHall) => h.id), [HALL_EAST_123]);
  await act(async () => ai().onApply({ ...payload, products: [reviewProduct], boothNotice: '保留备注' }));
  assert.deepEqual(switches, []);
  assert.equal(boothPicker().value, '', 'frozen-day rejection must clear stale booth selection on current map');
  assert.ok(tree.some(n => n.props.children === fieldDeepRoomsZh.tempAiFrozenDayNotice));
  const form = tree.find(n => n.type === 'form')!;
  await act(async () => { await form.props.onSubmit({ preventDefault() {} }); });
  assert.deepEqual(savedCommands, [], 'form submit must not save frozen-day AI items onto stale current-day booth');
  const checkDraft = () => {
    assert.ok(tree.some(n => n.props.item?.name === '新刊'));
    assert.ok(tree.some(n => n.type === 'textarea' && String(n.props.value).includes('保留备注')));
  };
  checkDraft();
  await act(async () => env.root.render(createElement(Probe, { frozenDays: [] })));
  await act(async () => ai().onApply(payload));
  assert.deepEqual(switches, ['second']);
  await act(async () => env.root.render(createElement(Probe, { mapSwitching: true, mapError: 'offline' })));
  const fieldset = tree.find(n => n.type === 'fieldset')!;
  assert.equal(fieldset.props.disabled, true);
  const alert = tree.find(n => n.props.role === 'alert')!;
  assert.ok(alert);
  assert.ok(!reviewElements(fieldset.props.children).some(n => n.props === alert.props));
  const banner = reviewElements(alert.props.children);
  assert.ok(banner.some(n => /南34/.test(String(n.props.children)) && /offline/.test(String(n.props.children))));
  const button = (text: string) => banner.find(n => n.type === 'button' && n.props.children === text && !n.props.disabled)!.props;
  await act(async () => button(fieldDeepRoomsZh.tempAiRetryMapBtn).onClick());
  assert.equal(retries, 1);
  checkDraft();
  await act(async () => button(fieldDeepRoomsZh.tempAiReturnPrevMapBtn).onClick());
  assert.deepEqual(switches, ['second', 'first']);
  assert.ok(!tree.some(n => n.props.role === 'alert'));
  checkDraft();
});

test('resolveEntryTargetLocationFromAi preserves same-day ambiguity instead of jumping to a unique match on another day', () => {
  const { halls } = makeMultiHallCatalog();
  // Suppose DAY1 has "X-77a" in TWO other halls (東456 & 西12), while DAY2 has "X-77a" in ONE hall (南34).
  const ambiguousHalls: TaskEntryHall[] = halls.map(hall => {
    if (hall.id === HALL_EAST_456) {
      return {
        ...hall,
        booths: [...hall.booths, {
          id: 'b-e456-x77', code: 'X-77a', prefix: 'X', number: 77, suffix: 'a',
          cellId: 'c-e456-x77', boothName: '東456 X77', boothInfoUrl: null, catalogImages: [],
        }],
      };
    }
    if (hall.id === HALL_WEST_12) {
      return {
        ...hall,
        booths: [...hall.booths, {
          id: 'b-w12-x77', code: 'X-77a', prefix: 'X', number: 77, suffix: 'a',
          cellId: 'c-w12-x77', boothName: '西12 X77', boothInfoUrl: null, catalogImages: [],
        }],
      };
    }
    if (hall.id === HALL_SOUTH_34) {
      return {
        ...hall,
        booths: [...hall.booths, {
          id: 'b-s34-x77', code: 'X-77a', prefix: 'X', number: 77, suffix: 'a',
          cellId: 'c-s34-x77', boothName: '南34 X77', boothInfoUrl: null, catalogImages: [],
        }],
      };
    }
    return hall;
  });
  const result = resolveEntryTargetLocationFromAi(
    ambiguousHalls,
    makePayload({ eventDay: DAY1, hallId: HALL_EAST_123, hallName: '東123', boothCode: 'X-77a' }),
    { requireCanAdd: true },
  );
  assert.equal(result.matched, false, 'must not jump to DAY2 when DAY1 has ambiguous matches');
  assert.notEqual(result.day, DAY2, 'must stay on requested DAY1 rather than moving to DAY2');
});

test('Field AI resolves a joined code only to the sole occupied half and never submits an unrelated prior selection', async t => {
  const { default: FieldTemporaryOrder } = await vite.ssrLoadModule('/src/components/FieldTemporaryOrder.tsx') as typeof import('../src/components/FieldTemporaryOrder.tsx');
  const env = installReactActGlobals();
  t.after(() => env.cleanup());
  const units = [
    { id: 'original', code: 'A-01a', prefix: 'A', number: 1, suffix: 'a', cellId: 'old' },
    ...['a', 'b'].map(suffix => ({ id: suffix, code: 'ア-53' + suffix, prefix: 'ア', number: 53, suffix, cellId: 'pair' })),
  ];
  const activity = { eventDay: DAY1, hallName: '東123', map: { id: 'first', units } } as unknown as FieldActivity;
  const saved: string[] = [];
  let tree!: ReturnType<typeof reviewElements>;
  function Probe({ occupied }: { occupied: string[] }) {
    tree = reviewElements(FieldTemporaryOrder({
      client: {} as SupabaseClient, userId: 'u', teamId: 't', eventId: 'e', busy: false,
      activity, hallId: HALL_EAST_123, boothCode: 'A-01a', joinedBooths: new Map(),
      authoritativeBoothIds: new Set(occupied),
      boothMetaIndex: new Map([['b', { boothName: '既有社團', boothInfoUrl: null, hasCatalogImages: true }]]),
      onSave: async cmd => { saved.push(cmd.boothId); return true; },
    }));
    return null;
  }
  const ai = () => tree.find(n => n.props.boothContext && n.props.onApply)!.props;
  const selected = () => tree.find(n => 'units' in n.props && 'onChange' in n.props && 'value' in n.props)!.props.value;
  const submit = () => tree.find(n => n.type === 'form')!.props.onSubmit({ preventDefault() {} });
  const payload = makePayload({ boothCode: 'ア-53ab', products: [reviewProduct] });
  await act(async () => env.root.render(createElement(Probe, { occupied: ['b'] })));
  assert.equal(selected(), 'original');
  const preview = ai().boothContext.resolveBoothState(payload);
  assert.equal(preview?.boothId, 'b');
  assert.equal(preview?.hasCatalogImages, true);
  assert.equal(preview?.existingBoothName, '既有社團');
  await act(async () => ai().onApply(payload));
  assert.equal(selected(), 'b');
  await act(async () => env.root.render(createElement(Probe, { occupied: ['a', 'b'] })));
  await act(async () => ai().onApply(payload));
  assert.equal(selected(), '', 'ambiguous pair cannot inherit the prior selection');
  await act(async () => { await submit(); });
  assert.deepEqual(saved, []);
  await act(async () => env.root.render(createElement(Probe, { occupied: ['a'] })));
  await act(async () => ai().onApply({ ...payload, products: [] }));
  assert.equal(selected(), 'a');
  await act(async () => ai().onApply(makePayload({ boothCode: 'Z-99b' })));
  assert.equal(selected(), '', 'unknown booth requires an explicit selection');
});

test('Field confirmation cannot rewrite an inaccessible day to the current day even if the booth code exists', async t => {
  const { default: FieldTemporaryOrder } = await vite.ssrLoadModule('/src/components/FieldTemporaryOrder.tsx') as typeof import('../src/components/FieldTemporaryOrder.tsx');
  const { resolveInitialAiLocation } = await vite.ssrLoadModule('/src/components/tweet-ai/autofill-model.ts');
  const env = installReactActGlobals();
  t.after(() => env.cleanup());
  const activity = {
    eventDay: DAY1, hallName: '東123', map: { id: 'first', units: [{ id: BOOTH_E123_A1, code: 'A-01a' }] },
  } as unknown as FieldActivity;
  let tree!: ReturnType<typeof reviewElements>;
  function Probe() {
    tree = reviewElements(FieldTemporaryOrder({
      client: {} as SupabaseClient, userId: 'u', teamId: 't', eventId: 'e', busy: false,
      activity, hallId: HALL_EAST_123, boothCode: 'A-01a', joinedBooths: new Map(), onSave: async () => true,
    }));
    return null;
  }
  await act(async () => env.root.render(createElement(Probe)));
  const ai = tree.find(n => n.props.boothContext && n.props.onApply)!.props;
  const location = resolveInitialAiLocation(ai.boothContext, DAY2, HALL_EAST_123, '東123', null);
  assert.equal(location.eventDay, DAY2);
  await act(async () => ai.onApply(makePayload({ ...location, products: [reviewProduct] })));
  assert.equal(tree.find(n => 'units' in n.props && 'onChange' in n.props && 'value' in n.props)!.props.value, '');
});

test('An explicit hall or day outside a restricted AI context survives recognition even without a booth code', async () => {
  const { initialAiDraftLocation } = await vite.ssrLoadModule('/src/components/tweet-ai/autofill-model.ts');
  const context = {
    strictScope: true, days: [DAY1], halls: [{ id: HALL_EAST_123, name: '東123', day: DAY1 }],
    defaultLocation: { eventDay: DAY1, hallId: HALL_EAST_123, hallName: '東123', boothCode: 'A-01a' },
  };
  const outOfDay = initialAiDraftLocation(context, { draft: { eventDay: DAY2, boothCode: null }, boothMatch: null });
  assert.equal(outOfDay.eventDay, DAY2);
  assert.equal(outOfDay.nextBoothCode, '');
  const settledTask = initialAiDraftLocation({ ...context, strictScope: false, crossDay: { lockedDays: [DAY2] } },
    { draft: { eventDay: DAY2, boothCode: null }, boothMatch: null });
  assert.equal(settledTask.eventDay, DAY2, 'a settled task date cannot inherit the current selection');
  const outOfHall = initialAiDraftLocation(context, {
    draft: { eventDay: DAY1, hallName: '西12', boothCode: 'A-01a' },
    boothMatch: { matched: true, ...context.defaultLocation, boothId: BOOTH_E123_A1 },
  });
  assert.equal(outOfHall.hallName, '西12');
  assert.equal(outOfHall.serverBoothMatch, null, 'matching code in the wrong hall cannot restore direct submit');
});

test('Copilot field handoff survives switching routes, revokes old previews and never targets another event or account', async t => {
  const { default: CopilotDrawer } = await vite.ssrLoadModule('/src/components/copilot/CopilotDrawer.tsx');
  const handoff = await vite.ssrLoadModule('/src/lib/ai-bulk-handoff.ts') as typeof import('../src/lib/ai-bulk-handoff.ts');
  const env = installReactActGlobals();
  Object.assign(document, { body: { nodeType: 1 } });
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
  Object.assign(globalThis, { HTMLElement: class {} });
  t.after(async () => {
    await env.cleanup();
    handoff.clearAiBulkHandoff();
    if (previous) Object.defineProperty(globalThis, 'HTMLElement', previous);
    else Reflect.deleteProperty(globalThis, 'HTMLElement');
  });
  const revoked: string[] = [];
  t.mock.method(URL, 'revokeObjectURL', (url: string) => revoked.push(url));
  const navigation: string[] = [];
  let signIn: ((event: string, session: { user: { id: string } }) => void) | undefined;
  const client = { auth: { onAuthStateChange(callback: typeof signIn) {
    signIn = callback;
    return { data: { subscription: { unsubscribe() { signIn = undefined; } } } };
  } } };
  const joined = { teamId: 'team', id: 'other', name: 'Other', joined: true, canManage: true };
  let composer!: Record<string, any>;
  function Probe({ preview, canManage = true }: { preview?: boolean; canManage?: boolean }) {
    const body = CopilotDrawer({
      client, userId: 'user', open: false, onClose() {}, activeTeamId: 'team', desktopEntryMode: 'floating',
      activeEventId: preview ? null : 'target', previewEventId: preview ? 'target' : null,
      events: preview ? [joined] : [joined, { ...joined, id: 'target', canManage }],
      onNavigate: (action: {eventId: string}) => navigation.push(action.eventId),
    });
    const content = body.type(body.props);
    composer = reviewElements(content.children).find(el => el.props.onAttachFiles)!.props;
    return null;
  }
  const trigger = () => composer.topSlot.props.onTriggerBulkHandoff();
  const files = Array.from({ length: 20 }, (_, i) => makeFile(i + '.webp'));
  await act(async () => env.root.render(createElement(Probe, { preview: true })));
  await act(async () => { composer.onChange('my order'); composer.onAttachFiles(files); });
  await act(async () => trigger());
  assert.deepEqual(navigation, [], 'an unjoined preview cannot fall back to the first managed event');
  assert.equal(handoff.peekAiBulkHandoff(), null);
  await act(async () => env.root.render(createElement(Probe, { canManage: false })));
  await act(async () => trigger());
  assert.equal(handoff.peekAiBulkHandoff(), null);
  assert.equal(composer.pendingImages.length, 20);
  await act(async () => env.root.render(createElement(Probe, {})));
  await act(async () => trigger());
  assert.deepEqual(navigation, ['target']);
  const id = handoff.peekAiBulkHandoff()?.id;
  assert.ok(id);
  await act(async () => env.root.render(null));
  assert.equal(new Set(revoked).size, 20);
  const pending = handoff.peekAiBulkHandoff();
  assert.equal(pending?.id, id, 'field drawer unmount must not destroy the pending files before Tasks loads');
  assert.deepEqual(pending?.files, files);
  assert.equal(pending?.text, 'my order');
  assert.equal(handoff.matchesBulkHandoffScope(pending!, { userId: 'other', teamId: 'team', eventId: 'target' }), false);
  signIn?.('SIGNED_IN', { user: { id: 'other' } });
  assert.equal(handoff.consumeAiBulkHandoff(id), null);
  assert.equal(signIn, undefined);
});

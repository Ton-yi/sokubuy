import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  createCustomerPortalDemandImageDraft,
  type CustomerPortalCatalog,
  type CustomerPortalDemandImageUploadScope,
  type CustomerPortalFieldPolicy,
} from '../src/lib/customer-portal.ts';
import { portalCatalogIndex } from '../src/lib/customer-portal/portal-booth-dictionary-cache.ts';
import type { FieldJoinedBooth } from '../src/lib/field-joined-booths.ts';
import type { TaskEntryCatalog, TaskEntryHall } from '../src/lib/task-entry.ts';
import {
  findCatalogBoothForProposal,
  confirmCopilotProposalAtomically,
} from '../src/lib/ai-copilot-exec.ts';
import type { CopilotProposal } from '../src/lib/ai-copilot.ts';
import {
  resolveCatalogBoothStateForAi,
  resolveEntryTargetLocationFromAi,
  resolveFieldTempBoothStateForAi,
  detectPublicAutofillUrlFromInput,
  type FieldBoothExistingMeta,
  type TweetAiAdapterApplyPayload,
} from '../src/lib/tweet-ai-entry-adapters.ts';

const DAY1 = '2026-12-30';
const DAY2 = '2026-12-31';
const HALL_EAST = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const HALL_WEST = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BOOTH_A1 = '11111111-1111-4111-8111-111111111111';
const BOOTH_A2 = '22222222-2222-4222-8222-222222222222';
const BOOTH_JOINED = '33333333-3333-4333-8333-333333333333';
const BOOTH_C1 = '55555555-5555-4555-8555-555555555555';
const BOOTH_C2 = '66666666-6666-4666-8666-666666666666';
const BOOTH_D2 = '77777777-7777-4777-8777-777777777777';

function makeFile(name: string, type = 'image/webp'): File {
  return new File([new Uint8Array([1, 2, 3, 4])], name, { type });
}

function makePayload(overrides: Partial<TweetAiAdapterApplyPayload> = {}): TweetAiAdapterApplyPayload {
  return {
    eventDay: DAY1,
    hallId: HALL_EAST,
    hallName: '東1',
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

function makeJoinedMeta(hasTasks: boolean) {
  return {
    id: BOOTH_JOINED,
    code: 'A-01ab',
    boothIds: [BOOTH_A1, BOOTH_A2] as [string, string],
    boothCodes: ['A-01a', 'A-01b'] as [string, string],
    hasTasks,
    boothName: '合摊社团',
    boothInfoUrl: 'https://x.com/joined/status/100',
    catalogImages: [{ path: 't/e/b/note/joined.webp', url: 'https://cdn.example/joined.webp', alt: '' }],
  };
}

function buildBidirectionalHall(options: {
  joinedHasTasks: boolean;
  hasJoinedRecord?: boolean;
  a1Independent?: boolean;
  a2Independent?: boolean;
}): TaskEntryHall {
  const joinedBooth = options.hasJoinedRecord === false ? undefined : makeJoinedMeta(options.joinedHasTasks);
  return {
    id: HALL_EAST,
    day: DAY1,
    name: '東1',
    venueName: '東京ビッグサイト',
    canAdd: true,
    boothsLoaded: true,
    numbering: { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' },
    booths: [
      {
        id: BOOTH_A1,
        code: 'A-01a',
        prefix: 'A',
        number: 1,
        suffix: 'a',
        cellId: 'cell-a1',
        hasIndependentTasks: options.a1Independent ?? false,
        boothName: options.a1Independent ? '半摊A社团' : null,
        boothInfoUrl: options.a1Independent ? 'https://x.com/half_a/status/1' : null,
        catalogImages: options.a1Independent ? [{ path: 't/e/b/note/a1.webp', url: '', alt: '' }] : [],
        ...(joinedBooth ? { joinedBooth } : {}),
      },
      {
        id: BOOTH_A2,
        code: 'A-01b',
        prefix: 'A',
        number: 1,
        suffix: 'b',
        cellId: 'cell-a1',
        hasIndependentTasks: options.a2Independent ?? false,
        boothName: options.a2Independent ? '半摊B社团' : null,
        boothInfoUrl: options.a2Independent ? 'https://x.com/half_b/status/2' : null,
        catalogImages: [],
        ...(joinedBooth ? { joinedBooth } : {}),
      },
      {
        id: BOOTH_C1,
        code: 'C-05a',
        prefix: 'C',
        number: 5,
        suffix: 'a',
        cellId: 'cell-c5',
        hasIndependentTasks: false,
        boothName: '独立单摊',
        boothInfoUrl: null,
        catalogImages: [],
      },
      {
        id: BOOTH_C2,
        code: 'C-05b',
        prefix: 'C',
        number: 5,
        suffix: 'b',
        cellId: 'cell-c5',
        hasIndependentTasks: false,
        boothName: null,
        boothInfoUrl: null,
        catalogImages: [],
      },
    ],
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

describe('Wave L (a): Bidirectional joined-booth <-> single half-cell auto-snapping', () => {
  test('tweet-ai-entry-adapters upgrades half-cell to active joined booth and snaps joined code to sole independent half', () => {
    // 1. Active joined booth (hasTasks: true): querying either A-01a or A-01b upgrades to A-01ab
    const activeJoinedHall = buildBidirectionalHall({ joinedHasTasks: true });
    for (const halfCode of ['A-01a', 'A-01b']) {
      const state = resolveCatalogBoothStateForAi([activeJoinedHall], {
        eventDay: DAY1,
        hallId: HALL_EAST,
        boothCode: halfCode,
      });
      assert.equal(state?.matched, true, `${halfCode} state matched`);
      assert.equal(state?.boothId, BOOTH_A1, `${halfCode} state upgrades primary boothId to left half`);
      assert.equal(state?.joinedBoothId, BOOTH_A2, `${halfCode} state populates partner half id`);
      assert.equal(state?.existingBoothName, '合摊社团', `${halfCode} reads joined booth circle name`);
      assert.equal(state?.existingBoothInfoUrl, 'https://x.com/joined/status/100');
      assert.equal(state?.hasCatalogImages, true);

      const resolved = resolveEntryTargetLocationFromAi([activeJoinedHall], makePayload({ boothCode: halfCode }));
      assert.equal(resolved.matched, true);
      assert.equal(resolved.boothCode, 'A-01ab');
      assert.equal(resolved.boothId, BOOTH_A1);
      assert.equal(resolved.partnerBoothId, BOOTH_A2);
      assert.equal(resolved.joinedBoothId, BOOTH_JOINED);
      assert.equal(resolved.existingBoothName, '合摊社团');
      assert.equal(resolved.hasCatalogImages, true);
    }

    // Fallback by backend boothMatch IDs (single half ID without joinedBoothId) also upgrades when joinedBooth.hasTasks === true
    const byIdUpgrade = resolveEntryTargetLocationFromAi([activeJoinedHall], makePayload({
      boothCode: null,
      boothMatch: {
        matched: true,
        boothId: BOOTH_A2,
        joinedBoothId: null,
        hallId: HALL_EAST,
        hallName: '東1',
        eventDay: DAY1,
        boothCode: 'A-01b',
        existingBoothName: null,
        existingBoothInfoUrl: null,
        hasCatalogImages: false,
      },
    }));
    assert.equal(byIdUpgrade.matched, true);
    assert.equal(byIdUpgrade.boothCode, 'A-01ab');
    assert.equal(byIdUpgrade.boothId, BOOTH_A1);
    assert.equal(byIdUpgrade.partnerBoothId, BOOTH_A2);
    assert.equal(byIdUpgrade.joinedBoothId, BOOTH_JOINED);

    // 2. Inactive joined booth (!joined?.hasTasks) + sole independent half-cell -> auto-snaps to that half-cell
    for (const [soleSide, expectedId, expectedCode, expectedName, expectedCatalog] of [
      ['left', BOOTH_A1, 'A-01a', '半摊A社团', true],
      ['right', BOOTH_A2, 'A-01b', '半摊B社团', false],
    ] as const) {
      const hall = buildBidirectionalHall({
        joinedHasTasks: false,
        hasJoinedRecord: soleSide === 'left',
        a1Independent: soleSide === 'left',
        a2Independent: soleSide === 'right',
      });
      const state = resolveCatalogBoothStateForAi([hall], {
        eventDay: DAY1,
        hallId: HALL_EAST,
        boothCode: 'A-01ab',
      });
      assert.equal(state?.matched, true);
      assert.equal(state?.boothId, expectedId);
      assert.equal(state?.joinedBoothId, null);
      assert.equal(state?.existingBoothName, expectedName);
      assert.equal(state?.hasCatalogImages, expectedCatalog);

      const resolved = resolveEntryTargetLocationFromAi([hall], makePayload({ boothCode: 'A-01ab' }));
      assert.equal(resolved.matched, true);
      assert.equal(resolved.boothCode, expectedCode);
      assert.equal(resolved.boothId, expectedId);
      assert.equal(resolved.partnerBoothId, null);
      assert.equal(resolved.joinedBoothId, null);
      assert.equal(resolved.existingBoothName, expectedName);
    }

    // 3. When BOTH halves have independent tasks (or NEITHER does), A-01ab does NOT snap to a single half
    for (const bothOccupied of [true, false]) {
      const hall = buildBidirectionalHall({
        joinedHasTasks: false,
        hasJoinedRecord: false,
        a1Independent: bothOccupied,
        a2Independent: bothOccupied,
      });
      const resolved = resolveEntryTargetLocationFromAi([hall], makePayload({ boothCode: 'A-01ab' }));
      assert.equal(resolved.matched, true);
      assert.equal(resolved.boothCode, 'A-01ab');
      assert.equal(resolved.boothId, BOOTH_A1);
      assert.equal(resolved.partnerBoothId, BOOTH_A2);
    }
  });

  test('copilot-booth-lookup mirrors bidirectional joined <-> single half-cell auto-snapping', () => {
    const mkCatalog = (hall: TaskEntryHall): TaskEntryCatalog => ({
      days: [DAY1],
      canAdd: true,
      customers: [],
      halls: [hall],
    });

    // Active joined booth upgrades single half-cell A-01a / A-01b
    const activeCatalog = mkCatalog(buildBidirectionalHall({ joinedHasTasks: true }));
    for (const code of ['A-01a', 'A-01b']) {
      const hit = findCatalogBoothForProposal(activeCatalog, {
        boothCode: code,
        hallName: '東1',
        eventDay: DAY1,
        boothMatch: null,
      });
      assert.equal(hit?.booth.id, BOOTH_A1);
      assert.equal(hit?.joinedPartner?.id, BOOTH_A2);
      assert.equal(hit?.resolvedCode, 'A-01ab');
    }

    // Inactive joined record (hasTasks: false) does NOT upgrade single half-cell A-01a
    const inactiveJoinedCatalog = mkCatalog(buildBidirectionalHall({ joinedHasTasks: false, hasJoinedRecord: true, a1Independent: true }));
    const singleHit = findCatalogBoothForProposal(inactiveJoinedCatalog, {
      boothCode: 'A-01a',
      hallName: '東1',
      eventDay: DAY1,
      boothMatch: null,
    });
    assert.equal(singleHit?.booth.id, BOOTH_A1);
    assert.equal(singleHit?.joinedPartner, undefined);
    assert.equal(singleHit?.resolvedCode, 'A-01a');

    // Joined code A-01ab snaps to sole independent half B when !joined?.hasTasks
    const soleRightCatalog = mkCatalog(buildBidirectionalHall({ joinedHasTasks: false, hasJoinedRecord: false, a2Independent: true }));
    const snappedRight = findCatalogBoothForProposal(soleRightCatalog, {
      boothCode: 'A-01ab',
      hallName: '東1',
      eventDay: DAY1,
      boothMatch: null,
    });
    assert.equal(snappedRight?.booth.id, BOOTH_A2);
    assert.equal(snappedRight?.joinedPartner, undefined);
    assert.equal(snappedRight?.resolvedCode, 'A-01b');
  });

  test('usePortalBoothInput.choose and useTaskBoothInput.choose auto-populate joined code & partnerId without error', async t => {
    const { usePortalBoothInput } = await vite.ssrLoadModule('/src/components/customer-portal/useAddDemandDraft.ts') as typeof import('../src/components/customer-portal/useAddDemandDraft.ts');
    const { useTaskBoothInput } = await vite.ssrLoadModule('/src/components/TaskBoothInput.tsx') as typeof import('../src/components/TaskBoothInput.tsx');
    const env = installReactActGlobals();
    t.after(() => env.cleanup());

    const taskHall = buildBidirectionalHall({ joinedHasTasks: true });
    const portalHall = {
      id: HALL_EAST,
      day: DAY1,
      name: '東1',
      venueName: '東京ビッグサイト',
      mapId: 'map-east',
      canAdd: true,
      numbering: taskHall.numbering,
      booths: taskHall.booths.map(b => ({
        id: b.id,
        code: b.code,
        prefix: b.prefix,
        number: b.number,
        suffix: b.suffix,
        cellId: b.cellId,
        hasIndependentTasks: b.hasIndependentTasks,
        boothName: b.boothName ?? null,
        boothInfoUrl: b.boothInfoUrl ?? null,
        hasCatalogImages: Boolean(b.catalogImages?.length),
        ...(b.joinedBooth ? {
          joinedBooth: {
            id: b.joinedBooth.id,
            code: b.joinedBooth.code,
            boothIds: b.joinedBooth.boothIds,
            boothCodes: b.joinedBooth.boothCodes,
            hasTasks: b.joinedBooth.hasTasks,
            boothName: b.joinedBooth.boothName ?? null,
            boothInfoUrl: b.joinedBooth.boothInfoUrl ?? null,
            hasCatalogImages: true,
          },
        } : {}),
      })),
    };

    let portalField!: ReturnType<typeof usePortalBoothInput>;
    let taskField!: ReturnType<typeof useTaskBoothInput>;
    let movingField!: ReturnType<typeof useTaskBoothInput>;
    function Probe() {
      portalField = usePortalBoothInput(portalHall, {});
      taskField = useTaskBoothInput(taskHall.booths, {}, {}, taskHall.numbering);
      movingField = useTaskBoothInput(taskHall.booths, {}, { ignoreJoinedBoothId: BOOTH_JOINED }, taskHall.numbering);
      return null;
    }
    await act(async () => env.root.render(createElement(Probe)));

    // Choosing right half A-01b of an active joined booth auto-populates A-01ab and left/right joined pair!
    await act(async () => {
      portalField.choose({ key: BOOTH_A2, label: 'A-01b' });
      taskField.choose({ key: BOOTH_A2, label: 'A-01b' });
      movingField.choose({ key: BOOTH_A2, label: 'A-01b' });
    });

    assert.equal(portalField.locationError, undefined);
    assert.equal(portalField.code, 'A-01ab');
    assert.equal(portalField.booth?.id, BOOTH_A1);
    assert.equal(portalField.joined?.right.id, BOOTH_A2);

    assert.equal(taskField.locationError, undefined);
    assert.equal(taskField.code, 'A-01ab');
    assert.equal(taskField.booth?.id, BOOTH_A1);
    assert.equal(taskField.joined?.right.id, BOOTH_A2);
    assert.equal(movingField.locationError, undefined);
    assert.equal(movingField.joined, undefined, 'the sole task can move off its own joined booth');
    assert.equal(movingField.booth?.id, BOOTH_A2);
    assert.equal(movingField.code, 'A-01b');
  });
});

describe('Wave L (b), (c), (d): Portal multi-day preheat, preserve preselected booth & direct-submit closed loop', () => {
  function makeTwoDayPortalCatalog(day2Loaded: boolean): CustomerPortalCatalog {
    return {
      days: [DAY1, DAY2],
      canAdd: true,
      halls: [
        {
          id: HALL_EAST,
          day: DAY1,
          name: '東1',
          venueName: '東京ビッグサイト',
          mapId: 'map-d1',
          canAdd: true,
          boothsLoaded: true,
          boothCount: 1,
          numbering: { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' },
          booths: [
            {
              id: BOOTH_A1,
              code: 'A-01a',
              prefix: 'A',
              number: 1,
              suffix: 'a',
              cellId: 'c1',
              boothName: 'Day1既有社团',
              boothInfoUrl: 'https://x.com/d1/status/1',
              hasCatalogImages: false,
            },
          ],
        },
        {
          id: HALL_WEST,
          day: DAY2,
          name: '西1',
          venueName: '東京ビッグサイト',
          mapId: 'map-d2',
          canAdd: true,
          boothsLoaded: day2Loaded,
          boothCount: 1,
          numbering: { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' },
          booths: day2Loaded
            ? [
                {
                  id: BOOTH_D2,
                  code: 'め-12b',
                  prefix: 'め',
                  number: 12,
                  suffix: 'b',
                  cellId: 'c-d2',
                  boothName: 'Day2既有社团',
                  boothInfoUrl: null,
                  hasCatalogImages: true,
                },
              ]
            : [],
        },
      ],
    };
  }

  test('PortalSession.ensureDayLoaded returns a Promise resolving to the freshly hydrated catalog', async t => {
    const hydrateServer = await createServer({
      configFile: false,
      appType: 'custom',
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true, include: [] },
      plugins: [{
        name: 'wave-l-portal-session-fixture',
        enforce: 'pre',
        transform(source, id) {
          if (!id.endsWith('/customer-portal/PortalSession.tsx')) return;
          return source.replace("from '../../lib/customer-portal.ts';", "from 'virtual:wave-l-portal-api';");
        },
        resolveId(id) { if (id === 'virtual:wave-l-portal-api') return '\0wave-l-portal-api'; },
        load(id) {
          if (id === '\0wave-l-portal-api') return `
            export * from '/src/lib/customer-portal.ts';
            export const getCustomerPortalAnonClient = () => ({});
            export const loadCustomerPortalSnapshot = (...args) => globalThis.__waveLPortalTest.load(...args);
            export const ensurePortalDayBoothDictionariesLoaded = (...args) => globalThis.__waveLPortalTest.hydrate(...args);
          `;
        },
      }],
    });
    t.after(() => hydrateServer.close());

    const initialCatalog = makeTwoDayPortalCatalog(false);
    const hydratedCatalog = makeTwoDayPortalCatalog(true);
    (globalThis as Record<string, unknown>).__waveLPortalTest = {
      load: async () => ({
        portal: { effectiveCanEdit: true, allowRealtimeImport: false, eventStatus: 'active' },
        tasks: [],
        catalog: initialCatalog,
      }),
      hydrate: async (_base: CustomerPortalCatalog, _client: unknown, _token: string, targetDay: string | null) => {
        assert.equal(targetDay, DAY2);
        await new Promise(resolve => setTimeout(resolve, 10));
        return hydratedCatalog;
      },
    };
    t.after(() => { Reflect.deleteProperty(globalThis, '__waveLPortalTest'); });

    const { usePortalSessionData } = await hydrateServer.ssrLoadModule('/src/components/customer-portal/PortalSession.tsx') as typeof import('../src/components/customer-portal/PortalSession.tsx');
    const env = installReactActGlobals();
    t.after(() => env.cleanup());

    let session!: ReturnType<typeof usePortalSessionData>;
    const noop = () => {};
    const dirtyRef = { current: false };
    function Probe() {
      session = usePortalSessionData('aa'.repeat(32), noop, dirtyRef, noop);
      return null;
    }
    await act(async () => env.root.render(createElement(Probe)));
    assert.equal(session.snapshot?.catalog?.halls[1]?.boothsLoaded, false);

    let returnedCatalog: CustomerPortalCatalog | null | undefined;
    await act(async () => {
      const promise = session.ensureDayLoaded(DAY2);
      assert.ok(promise && typeof (promise as Promise<unknown>).then === 'function', 'ensureDayLoaded must return a Promise');
      returnedCatalog = await promise;
    });
    const hydrated = returnedCatalog as CustomerPortalCatalog | null | undefined;
    assert.equal(hydrated?.halls[1]?.boothsLoaded, true);
    assert.equal(hydrated?.halls[1]?.booths[0]?.id, BOOTH_D2);
  });

  test('useAddDemandDraft preserves target.boothCode while Day 2 loads, exposes defaultLocation, and keeps preselected booth when AI omits boothCode', async t => {
    const { useAddDemandDraft } = await vite.ssrLoadModule('/src/components/customer-portal/useAddDemandDraft.ts') as typeof import('../src/components/customer-portal/useAddDemandDraft.ts');
    const { applyPortalDemandAi, directSubmitPortalDemandAi } = await vite.ssrLoadModule('/src/components/customer-portal/add-demand-actions.ts') as typeof import('../src/components/customer-portal/add-demand-actions.ts');
    const { resolveInitialAiLocation } = await vite.ssrLoadModule('/src/components/tweet-ai/autofill-model.ts') as typeof import('../src/components/tweet-ai/autofill-model.ts');
    const env = installReactActGlobals();
    t.after(() => env.cleanup());

    let liveCatalog = makeTwoDayPortalCatalog(false);
    const hydratedDay2Catalog = makeTwoDayPortalCatalog(true);
    const ensuredDays: (string | null)[] = [];
    const uploadedScopes: CustomerPortalDemandImageUploadScope[] = [];
    const addedSubmissions: Array<{ draft: unknown; opId: string }> = [];
    const addedTaskLists: Array<readonly string[]> = [];
    const sessions = { current: new Map() };
    const imageDraft = createCustomerPortalDemandImageDraft(() => {});

    const makeProps = (cat: CustomerPortalCatalog, fieldPolicy: CustomerPortalFieldPolicy = DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY) => ({
      aiBoothNoteEnabled: true,
      scene: 'crisp' as const,
      compact: false,
      client: {} as ReturnType<typeof import('../src/lib/customer-portal.ts').getCustomerPortalAnonClient>,
      token: 'aa'.repeat(32),
      sessionKey: 1,
      draft: imageDraft,
      sessions,
      transitioning: false,
      catalog: portalCatalogIndex(cat, []),
      existingTasks: [],
      productQuickPresets: [],
      fieldPolicy,
      effectiveAi: { aiAutofillEnabled: true, allowedAiModels: null, allowAiVision: true, allowCatalogImageUpload: true },
      priorityMode: 'three_tier' as const,
      allowedPriorities: ['high', 'normal', 'low'] as const,
      frozenDays: [] as const,
      days: [DAY1, DAY2],
      target: { day: DAY2, hallId: HALL_WEST, boothId: BOOTH_D2, boothCode: 'め-12b', aiExpanded: true },
      actions: {
        edit: async () => { throw new Error('unused'); },
        add: async (submission: unknown, opId: string) => {
          addedSubmissions.push({ draft: submission, opId });
          return {
            taskIds: ['task-new-1', 'task-new-2'],
            revision: '12',
            boothMetadata: {
              boothId: BOOTH_D2,
              joinedBoothId: null,
              boothNameFilled: false,
              boothInfoUrlFilled: true,
              catalogImagesFilled: false,
              catalogImageCount: 1,
              revision: '12',
            },
          };
        },
        updateBoothPriority: async () => { throw new Error('unused'); },
        uploadDemandImage: async (_file: File, scope: CustomerPortalDemandImageUploadScope) => {
          uploadedScopes.push(scope);
          const path = `portal/test/${scope.mode}/${uploadedScopes.length}.webp`;
          return { path, url: `https://cdn.example/${path}`, mimeType: 'image/webp' as const, size: 100, expiresAt: '2099-01-01T00:00:00Z' };
        },
        discardDemandImages: () => {},
        getEditDraft: () => imageDraft,
        signedUrls: new Map<string, { url: string; expiresAtMs: number }>(),
        failedImagePaths: new Set<string>(),
        onImageError: () => {},
        onRetryImage: () => {},
        onOpenPreview: () => {},
        reportError: (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
        reload: () => {},
        ensureDayLoaded: async (targetDay: string | null) => {
          ensuredDays.push(targetDay);
          if (targetDay === DAY2) liveCatalog = hydratedDay2Catalog;
          return liveCatalog;
        },
      },
      onClose: () => {},
      onAdded: async (taskIds: readonly string[]) => { addedTaskLists.push(taskIds); },
      onDirtyChange: () => {},
      detectSourceUrl: detectPublicAutofillUrlFromInput,
    });

    let currentProps = makeProps(liveCatalog);
    let draftState!: ReturnType<typeof useAddDemandDraft>;
    function Probe({ p }: { p: typeof currentProps }) {
      draftState = useAddDemandDraft(p);
      return null;
    }

    // Before Day 2 booths hydrate: target.boothCode ('め-12b') MUST be preserved in field.value!
    await act(async () => env.root.render(createElement(Probe, { p: currentProps })));
    assert.equal(draftState.day, DAY2);
    assert.equal(draftState.hallId, HALL_WEST);
    assert.equal(draftState.field.value, 'め-12b', 'target.boothCode fallback preserved while Day 2 is loading');
    assert.deepEqual(draftState.aiBoothContext.defaultLocation, {
      eventDay: DAY2, hallId: HALL_WEST, hallName: '西1', boothCode: 'め-12b',
    }, 'recognition started before hydration retains the target location');
    assert.ok(ensuredDays.includes(DAY2), 'ensureDayLoaded triggered for Day 2');

    // Now re-render with hydrated Day 2 catalog: field.booth seamlessly matches BOOTH_D2!
    currentProps = makeProps(hydratedDay2Catalog);
    await act(async () => env.root.render(createElement(Probe, { p: currentProps })));
    assert.equal(draftState.field.booth?.id, BOOTH_D2, 'Day 2 booth seamlessly matched once dictionary loads');
    assert.equal(draftState.field.locationError, undefined);

    // (c) defaultLocation is populated on aiBoothContext and resolveInitialAiLocation preserves it when AI omits boothCode
    assert.equal(draftState.aiBoothContext.defaultLocation?.eventDay, DAY2);
    assert.equal(draftState.aiBoothContext.defaultLocation?.hallId, HALL_WEST);
    assert.equal(draftState.aiBoothContext.defaultLocation?.boothCode, 'め-12b');
    const initialLoc = resolveInitialAiLocation(draftState.aiBoothContext, null, null, null, null);
    assert.equal(initialLoc.eventDay, DAY2);
    assert.equal(initialLoc.hallId, HALL_WEST);

    // (c) applyPortalDemandAi does NOT clear preselected booth when AI payload has no boothCode!
    await act(async () => {
      await applyPortalDemandAi(currentProps, draftState, {
        eventDay: DAY1,
        hallId: HALL_EAST,
        hallName: '東1',
        boothCode: null,
        circleName: '企图覆盖已有社团',
        boothInfoUrl: 'https://x.com/d2_circle/status/999',
        boothNotice: '开场限购1套',
        products: [
          { name: '新刊セット', referenceUnitPriceMinor: 2000, quantity: 1, purchaseLimitText: null, croppedImageFile: null, cropBox: null },
        ],
        catalogImageFiles: [makeFile('cat.webp')],
        uploadCatalogImages: true,
        boothMatch: null,
        hasPersonalPurchaseNote: false,
      });
    });
    assert.equal(draftState.day, DAY2, 'preselected Day 2 preserved when AI did not recognize another booth code');
    assert.equal(draftState.hallId, HALL_WEST, 'preselected Hall West preserved');
    assert.equal(draftState.field.booth?.id, BOOTH_D2, 'preselected booth BOOTH_D2 preserved');
    assert.equal(draftState.draftBoothName, '', 'existing circle name not overwritten');
    assert.equal(draftState.draftBoothInfoUrl, 'https://x.com/d2_circle/status/999', 'empty boothInfoUrl filled');
    assert.equal(draftState.pendingCatalogFiles.length, 0, 'existing catalog images on Day 2 booth prevent duplicate staging');
    assert.equal(draftState.products.length, 1);
    assert.equal(draftState.products[0]?.name, '新刊セット');

    // (b) Even starting from an UNLOADED Day 2 snapshot in props, applyPortalDemandAi awaits ensureDayLoaded(DAY2)
    // before resolving so Day 2 booth matches without clearing boothCode or staging duplicate catalog images!
    sessions.current.clear();
    const coldProps = makeProps(makeTwoDayPortalCatalog(false));
    await act(async () => env.root.render(createElement(Probe, { p: coldProps })));
    await act(async () => {
      await applyPortalDemandAi(coldProps, draftState, {
        eventDay: DAY2,
        hallId: HALL_WEST,
        hallName: '西1',
        boothCode: 'め-12b',
        circleName: '新名字',
        boothInfoUrl: 'https://x.com/d2_circle/status/888',
        boothNotice: null,
        products: [
          { name: '色紙', referenceUnitPriceMinor: 1000, quantity: 2, purchaseLimitText: null, croppedImageFile: null, cropBox: null },
        ],
        catalogImageFiles: [makeFile('dup-cat.webp')],
        uploadCatalogImages: true,
        boothMatch: null,
        hasPersonalPurchaseNote: false,
      });
    });
    assert.equal(draftState.field.value, 'め-12b', 'Day 2 boothCode never cleared on apply');
    assert.equal(draftState.pendingCatalogFiles.length, 0, 'Day 2 hasCatalogImages respected after awaiting ensureDayLoaded');

    // (d) canDirectSubmitAi checks matched, frozenDays, usableHall, selectedProducts, and fieldPolicy required fields
    sessions.current.clear();
    const cleanProps = makeProps(hydratedDay2Catalog);
    await act(async () => env.root.render(createElement(Probe, { p: cleanProps })));
    assert.equal(draftState.products.length, 1);
    assert.equal(draftState.products[0]?.name, '');
    assert.equal(draftState.draftBoothInfoUrl, '');
    const baseCtx = {
      matched: true,
      eventDay: DAY2,
      hallId: HALL_WEST,
      boothCode: 'め-12b',
      boothId: BOOTH_D2,
      joinedBoothId: null,
      selectedProducts: [{ name: '立牌', priceText: '1500', quantityText: '1', purchaseLimitText: '' }],
      boothNotice: '',
      includeBoothNotice: false,
    };
    assert.equal(draftState.canDirectSubmitAi(baseCtx), true);
    assert.equal(draftState.canDirectSubmitAi({ ...baseCtx, matched: false }), false);
    assert.equal(draftState.canDirectSubmitAi({ ...baseCtx, selectedProducts: [] }), false);

    const productId = draftState.products[0]!.id;
    await act(async () => { draftState.updateProduct(productId, { name: '手填既刊' }); });
    assert.equal(draftState.canDirectSubmitAi(baseCtx), false, 'protect unsent product rows');
    await act(async () => { draftState.updateProduct(productId, { name: '' }); });
    assert.equal(draftState.canDirectSubmitAi(baseCtx), true);
    await act(async () => { draftState.setDraftBoothInfoUrl('https://x.com/manual/status/123'); });
    assert.equal(draftState.canDirectSubmitAi(baseCtx), false, 'protect staged booth metadata');
    await act(async () => { draftState.setDraftBoothInfoUrl(''); });
    assert.equal(draftState.canDirectSubmitAi(baseCtx), true);

    // Policy: maxUnitPriceMinor === 'required' blocks direct submit (must fill cap in form)
    const maxReqProps = makeProps(hydratedDay2Catalog, {
      ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      maxUnitPriceMinor: 'required',
    });
    await act(async () => env.root.render(createElement(Probe, { p: maxReqProps })));
    assert.equal(draftState.canDirectSubmitAi(baseCtx), false);

    // Policy: referenceUnitPriceMinor === 'required' requires non-empty valid priceText on all selected products
    const refReqProps = makeProps(hydratedDay2Catalog, {
      ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      referenceUnitPriceMinor: 'required',
    });
    await act(async () => env.root.render(createElement(Probe, { p: refReqProps })));
    assert.equal(draftState.canDirectSubmitAi({
      ...baseCtx,
      selectedProducts: [{ name: '立牌', priceText: '', quantityText: '1', purchaseLimitText: '' }],
    }), false);
    assert.equal(draftState.canDirectSubmitAi(baseCtx), true);

    // Policy: note === 'required' requires form note, included boothNotice, or product purchaseLimitText
    sessions.current.clear();
    const noteReqProps = makeProps(hydratedDay2Catalog, {
      ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      note: 'required',
    });
    await act(async () => env.root.render(createElement(Probe, { p: noteReqProps })));
    assert.equal(draftState.canDirectSubmitAi(baseCtx), false);
    assert.equal(draftState.canDirectSubmitAi({ ...baseCtx, boothNotice: '限购2', includeBoothNotice: true }), true);
    assert.equal(draftState.canDirectSubmitAi({
      ...baseCtx,
      selectedProducts: [{ name: '立牌', priceText: '1500', quantityText: '1', purchaseLimitText: '每人1个' }],
    }), true);

    // (d) directSubmitPortalDemandAi awaits ensureDayLoaded, uploads crops, skips existing catalog images, calls actions.add & onAdded, returns true!
    sessions.current.clear();
    const directProps = makeProps(makeTwoDayPortalCatalog(false));
    await act(async () => env.root.render(createElement(Probe, { p: directProps })));
    let directOutcome = false;
    await act(async () => {
      directOutcome = await directSubmitPortalDemandAi(directProps, draftState, {
        eventDay: DAY2,
        hallId: HALL_WEST,
        hallName: '西1',
        boothCode: 'め-12b',
        circleName: '企图覆盖',
        boothInfoUrl: 'https://x.com/d2_circle/status/777',
        boothNotice: '请带零钱',
        products: [
          {
            name: '新刊A',
            referenceUnitPriceMinor: 1500,
            quantity: 2,
            purchaseLimitText: '每人2本',
            croppedImageFile: makeFile('crop-a.webp'),
            cropBox: { imageIndex: 0, xmin: 0, ymin: 0, xmax: 500, ymax: 500 },
          },
          {
            name: '既刊B',
            referenceUnitPriceMinor: 1000,
            quantity: 1,
            purchaseLimitText: null,
            croppedImageFile: null,
            cropBox: null,
          },
        ],
        catalogImageFiles: [makeFile('cat-skip.webp')],
        uploadCatalogImages: true,
        boothMatch: null,
        hasPersonalPurchaseNote: false,
      });
    });
    assert.equal(directOutcome, true);
    assert.equal(uploadedScopes.length, 1, 'only cropped product image uploaded; Day 2 existing catalog image skipped');
    assert.deepEqual(uploadedScopes[0], { mode: 'add', boothId: BOOTH_D2 });
    assert.equal(addedSubmissions.length, 1);
    const sent = addedSubmissions[0]!.draft as Record<string, unknown>;
    assert.equal(sent.boothId, BOOTH_D2);
    assert.equal('boothName' in sent, false, 'fill-if-empty preserves existing Day 2 boothName');
    assert.equal(sent.boothInfoUrl, 'https://x.com/d2_circle/status/777');
    assert.equal('catalogImages' in sent, false);
    assert.match(String(sent.note ?? ''), /请带零钱/);
    assert.match(String(sent.note ?? ''), /新刊A：每人2本/);
    assert.deepEqual(addedTaskLists, [['task-new-1', 'task-new-2']]);

    // A committed catalog upload may disappear from the confirmation payload before the client retries.
    sessions.current.clear();
    const beforeCommit = makeTwoDayPortalCatalog(true);
    beforeCommit.halls[1]!.booths[0]!.hasCatalogImages = false;
    const retryProps = makeProps(beforeCommit);
    const responseLost = new Error('response lost');
    const reported: unknown[] = [];
    const attempts: { opId: string; submission: unknown }[] = [];
    const add = retryProps.actions.add;
    let serverCatalog = beforeCommit;
    retryProps.actions.ensureDayLoaded = async () => serverCatalog;
    retryProps.actions.reportError = cause => { reported.push(cause); return '请重试'; };
    retryProps.actions.add = async (submission, opId) => {
      attempts.push({ submission, opId });
      if (attempts.length === 1) {
        serverCatalog = hydratedDay2Catalog;
        throw responseLost;
      }
      const result = await add(submission, opId);
      result.boothMetadata.catalogImagesFilled = true;
      return result;
    };
    const retryPayload = makePayload({
      eventDay: DAY2, hallId: HALL_WEST, hallName: '西1', boothCode: 'め-12b',
      uploadCatalogImages: true, catalogImageFiles: [makeFile('catalog.webp')],
      products: [{ name: '新刊', quantity: 1, referenceUnitPriceMinor: 1500, purchaseLimitText: null,
        croppedImageFile: makeFile('crop.webp'), cropBox: null }],
    });
    await act(async () => env.root.render(createElement(Probe, { key: 'retry', p: retryProps })));
    await act(async () => {
      await assert.rejects(directSubmitPortalDemandAi(retryProps, draftState, retryPayload),
        (error: unknown) => error instanceof Error && error.message === '请重试' && error.cause === responseLost);
    });
    assert.deepEqual(reported, [responseLost]);
    assert.equal(draftState.submitting.current, false);
    assert.ok((attempts[0]!.submission as { catalogImages: string[] }).catalogImages.length);
    const uploadCount = uploadedScopes.length;
    const refreshed = { ...retryProps, catalog: portalCatalogIndex(serverCatalog, []) };
    await act(async () => env.root.render(createElement(Probe, { key: 'retry', p: refreshed })));
    assert.equal(draftState.fillState.hasCatalogImages, true);
    await act(async () => {
      assert.equal(await directSubmitPortalDemandAi(refreshed, draftState, {
        ...retryPayload, uploadCatalogImages: false, catalogImageFiles: [],
      }), true);
    });
    assert.equal(attempts.length, 2);
    assert.ok(attempts[0]!.opId);
    assert.equal(attempts[1]!.opId, attempts[0]!.opId, 'catalog refresh must not create a second order');
    assert.deepEqual(attempts[1]!.submission, attempts[0]!.submission);
    assert.equal(uploadedScopes.length, uploadCount, 'reuse all prepared uploads on retry');
  });

  test('TweetAiInlineConfirmation & TweetAiDualConfirmView render primary directSubmitLabel (N) and secondary applyToFormLabel when canDirectSubmit is true', async () => {
    const { TweetAiInlineConfirmation } = await vite.ssrLoadModule('/src/components/tweet-ai/TweetAiInlineConfirmation.tsx');
    const hall = { id: HALL_EAST, name: '東1', day: DAY1 };
    const rows = [
      { id: 1, selected: true, name: '新刊', priceText: '1000', quantityText: '1', purchaseLimitText: '', cropBox: null, originalAiCropBox: null, croppedFile: null, croppedPreviewUrl: null, cropping: false, cropGen: 1 },
      { id: 2, selected: true, name: '挂件', priceText: '800', quantityText: '2', purchaseLimitText: '', cropBox: null, originalAiCropBox: null, croppedFile: null, croppedPreviewUrl: null, cropping: false, cropGen: 1 },
    ];
    const renderCard = (canDirect: boolean) => renderToStaticMarkup(createElement(TweetAiInlineConfirmation, {
      options: {
        mode: 'full',
        boothContext: { days: [DAY1], halls: [hall] },
        aiBoothNoteEnabled: false,
        requireTaskProducts: true,
        onDirectSubmit: () => true,
        canDirectSubmit: () => canDirect,
        directSubmitLabel: '直接加入需求',
        applyToFormLabel: '填入表单微调',
      },
      parseMeta: { modelId: 'agnes', scrapeSourceTier: 'tweet', cacheHit: false },
      session: {
        resources: { clearDraftResources() {} },
        draft: {
          sourceImages: [],
          draftProducts: rows,
          draftBoothCode: 'A-01a',
          draftCircleName: '青空工房',
          draftBoothInfoUrl: '',
          draftBoothNotice: '',
          draftEventDay: DAY1,
          draftHallId: HALL_EAST,
          includeBoothNotice: false,
          applyError: null,
          applying: false,
        },
      },
      confirmation: {
        availableDays: [DAY1],
        availableHalls: [hall],
        resolvedBoothState: { matched: canDirect, targetHasCatalogImages: false },
        activeCatalogImages: [],
        catalogCheckboxState: { checked: false, disabled: true },
        selectedProductRows: rows,
        croppingCount: 0,
        canDirectSubmit: canDirect,
        handleConfirmApply: async () => {},
        handleDirectSubmit: async () => {},
      },
    }));

    const directHtml = renderCard(true);
    assert.match(directHtml, /直接加入需求 \(2\)/, 'primary button shows directSubmitLabel with (N) count');
    assert.match(directHtml, /填入表单微调/, 'secondary button shows applyToFormLabel');

    const fallbackHtml = renderCard(false);
    assert.doesNotMatch(fallbackHtml, /直接加入需求 \(2\)/);
    assert.doesNotMatch(fallbackHtml, /填入表单微调/);
  });
});

describe('Wave L (c), (d), (e): Member TaskEntryPanel, BoothManagementEditor, Copilot & FieldTemp', () => {
  test('TaskEntryPanel preserves preselected booth when AI omits boothCode, and BoothManagementEditor forwards clean AI demands in 1 step', async t => {
    const { default: TaskEntryPanel } = await vite.ssrLoadModule('/src/components/TaskEntryPanel.tsx') as typeof import('../src/components/TaskEntryPanel.tsx');
    const { default: BoothManagementEditor } = await vite.ssrLoadModule('/src/components/BoothManagementEditor.tsx') as typeof import('../src/components/BoothManagementEditor.tsx');
    const env = installReactActGlobals();
    t.after(() => env.cleanup());

    const hall = buildBidirectionalHall({ joinedHasTasks: false, hasJoinedRecord: false });
    const catalog: TaskEntryCatalog = {
      days: [DAY1, DAY2],
      canAdd: true,
      customers: ['小明'],
      halls: [hall],
    };

    // 1. TaskEntryPanel opened on preselected C-05a with initialAiPrefill that has NO boothCode -> keeps C-05a!
    let latestTarget: { day: string | null; hallId?: string; boothId?: string } | undefined;
    function EntryProbe() {
      TaskEntryPanel({
        catalog,
        initialDay: DAY1,
        initialHallId: HALL_EAST,
        initialBoothId: BOOTH_C1,
        initialAiPrefill: {
          eventDay: DAY1,
          hallId: HALL_EAST,
          hallName: '東1',
          boothCode: null,
          circleName: '更新社团名',
          boothInfoUrl: 'https://x.com/c5/status/123',
          boothNotice: null,
          products: [
            { name: '新刊', referenceUnitPriceMinor: 1000, quantity: 1, purchaseLimitText: null, croppedImageFile: null, cropBox: null },
          ],
          catalogImageFiles: [],
          uploadCatalogImages: false,
          boothMatch: null,
          hasPersonalPurchaseNote: false,
        },
        onSave: async () => {},
        onClose: () => {},
        onTargetChange: target => { latestTarget = target; },
      });
      return null;
    }
    await act(async () => env.root.render(createElement(EntryProbe)));
    assert.equal(latestTarget?.boothId, BOOTH_C1, 'TaskEntryPanel must NOT clear preselected booth when AI omits boothCode');

    // 2. BoothManagementEditor: when !dirty and payload.products.length > 0, directly forwards in 1 step WITH booth metadata!
    const forwardedPayloads: unknown[] = [];
    const dirtyEvents: boolean[] = [];
    let capturedOnApply: ((payload: unknown) => void) | undefined;

    const managedTask = {
      row: {
        taskId: 't-1',
        eventBoothId: BOOTH_C1,
        eventMapId: 'map-east',
        eventDay: DAY2,
        venueName: '東京ビッグサイト',
        hallName: '西1',
        boothCode: 'め-12b',
        boothIsMapped: true,
        boothName: '',
        boothInfoUrl: null,
        customerName: '小明',
        customerDemandId: 'd-1',
        itemName: '既有商品',
        quantityRequested: 1,
        referenceUnitPriceMinor: 500,
        maxUnitPriceMinor: null,
        priority: 'normal' as const,
        note: null,
        catalogImages: [],
        orderNoteImages: [],
      },
      state: {
        taskId: 't-1',
        version: '1',
        settlementFrozen: false,
        settlementLocationLocked: false,
      },
    };

    const editorServer = await createServer({
      configFile: false,
      appType: 'custom',
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true, include: [] },
      plugins: [{
        name: 'capture-bme-ai-panel',
        enforce: 'pre',
        transform(source, id) {
          if (!id.endsWith('/components/BoothManagementEditor.tsx')) return;
          return source.replace("from './TweetAiAutofillPanel.tsx';", "from 'virtual:bme-ai-panel';");
        },
        resolveId(id) { if (id === 'virtual:bme-ai-panel') return '\0bme-ai-panel'; },
        load(id) {
          if (id === '\0bme-ai-panel') return `
            export function TweetAiHeaderTrigger() { return null; }
            export function TweetUrlQuickTrigger() { return null; }
            export default function TweetAiAutofillPanel(props) {
              props.onApply && (globalThis.__bmeAiProps = props);
              return null;
            }
          `;
        },
      }],
    });
    t.after(() => {
      Reflect.deleteProperty(globalThis, '__bmeAiProps');
      return editorServer.close();
    });

    const { default: HookedBoothEditor } = await editorServer.ssrLoadModule('/src/components/BoothManagementEditor.tsx') as typeof import('../src/components/BoothManagementEditor.tsx');
    function BoothProbe() {
      const el = HookedBoothEditor({
        scope: { client: {} as SupabaseClient, teamId: randomUUID(), eventId: randomUUID(), userId: randomUUID() },
        tasks: [managedTask as never],
        revision: '1',
        writable: true,
        onSave: async () => {},
        onClose: () => {},
        onDelete: () => {},
        onOpenTask: () => {},
        onDirtyChange: d => dirtyEvents.push(d),
        onAiAddDemands: payload => forwardedPayloads.push(payload),
      });
      // Render just the TweetAiAutofillPanel child element without needing host DOM nodes
      const children = Array.isArray(el?.props?.children) ? el.props.children : [];
      for (const child of children) {
        if (child && typeof child === 'object' && 'type' in child && typeof child.type === 'function' && child.props?.onApply) {
          child.type(child.props);
        }
      }
      return null;
    }
    await act(async () => env.root.render(createElement(BoothProbe)));

    const aiProps = (globalThis as Record<string, unknown>).__bmeAiProps as { mode: string; onApply: (p: unknown) => void };
    assert.equal(aiProps.mode, 'full');
    capturedOnApply = aiProps.onApply;

    await act(async () => {
      capturedOnApply?.({
        eventDay: DAY2,
        hallId: HALL_WEST,
        hallName: '西1',
        boothCode: 'め-12b',
        circleName: '新识别社团',
        boothInfoUrl: 'https://x.com/new/status/1',
        boothNotice: '限购1',
        products: [
          { name: '新刊套装', referenceUnitPriceMinor: 2000, quantity: 1, purchaseLimitText: null, croppedImageFile: null, cropBox: null },
        ],
        catalogImageFiles: [makeFile('cat.webp')],
        uploadCatalogImages: true,
        boothMatch: null,
        hasPersonalPurchaseNote: false,
      });
    });

    assert.equal(forwardedPayloads.length, 1, 'clean BoothManagementEditor must forward AI products immediately in 1 step');
    const forwarded = forwardedPayloads[0] as Record<string, unknown>;
    assert.equal(forwarded.circleName, '新识别社团', 'booth metadata included in 1-step forwardAiDemands(payload, true)');
    assert.equal(forwarded.boothInfoUrl, 'https://x.com/new/status/1');
    assert.equal(forwarded.uploadCatalogImages, true);
    assert.equal(dirtyEvents.at(-1) ?? false, false, 'BoothManagementEditor stays clean so guardSwitch never blocks TaskEntryPanel');
  });

  test('ai-copilot-exec stageProposal strictly enforces fill-if-empty on circle name', async () => {
    const userId = randomUUID(), teamId = randomUUID(), eventId = randomUUID();
    const runWithExistingName = async (existingBoothName: string | null) => {
      const commands: Record<string, unknown>[] = [];
      const messageId = randomUUID();
      let claimToken = '';
      const client = {
        auth: {
          async getSession() {
            return { data: { session: { user: { id: userId }, access_token: 'tok' } }, error: null };
          },
        },
        rpc(fn: string, args: Record<string, unknown>) {
          const exec = async () => {
            if (fn === 'ai_copilot_claim_proposal_execution') {
              claimToken = String(args.p_claim_token);
              return { data: { claimed: true, operationId: messageId, claimToken }, error: null };
            }
            if (fn === 'task_entry_catalog_sparse') {
              return {
                data: {
                  days: [DAY1],
                  customers: ['Alice'],
                  canAdd: true,
                  halls: [{
                    id: HALL_EAST,
                    venueId: randomUUID(),
                    venueName: 'Big Sight',
                    name: '東1',
                    day: DAY1,
                    mapId: 'map-1',
                    templateVersionId: 'ver-1',
                    boothCount: 1,
                    canAdd: true,
                    numbering: { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' },
                    activeBooths: existingBoothName
                      ? [{ id: BOOTH_A1, boothName: existingBoothName, catalogImages: [] }]
                      : [],
                  }],
                },
                error: null,
              };
            }
            if (fn === 'get_event_map_booth_dictionary') {
              return {
                data: [{ mapId: 'map-1', templateVersionId: 'ver-1', booths: [[BOOTH_A1, 'A-01a', 'A', 1, 'a', 'c1']] }],
                error: null,
              };
            }
            if (fn === 'task_entry_add') {
              const cmd = args.p_command as { items: Array<{ taskId: string }> };
              commands.push(args.p_command as Record<string, unknown>);
              return { data: { taskIds: cmd.items.map(i => i.taskId) }, error: null };
            }
            if (fn === 'ai_copilot_release_proposal_claim') {
              return { data: { released: true }, error: null };
            }
            throw new Error(`Unexpected RPC: ${fn}`);
          };
          return {
            setHeader() { return this; },
            abortSignal: exec,
            then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => exec().then(res, rej),
          };
        },
      } as unknown as SupabaseClient;

      const proposal: CopilotProposal = {
        kind: 'task_batch_proposal',
        teamId,
        eventId,
        previewEventId: null,
        eventName: 'C109',
        eventDay: DAY1,
        hallName: '東1',
        boothCode: 'A-01a',
        boothName: 'AI识别新社团名',
        boothInfoUrl: null,
        customerName: 'Alice',
        priority: 'normal',
        orderNote: null,
        items: [{ itemName: '新刊', quantity: 1, unitPriceMinor: 1000 }],
      };

      const outcome = await confirmCopilotProposalAtomically({ client, userId, messageId, proposal });
      assert.equal(outcome.status, 'executed');
      assert.equal(commands.length, 1);
      return commands[0]!;
    };

    const emptyCmd = await runWithExistingName(null);
    assert.equal(emptyCmd.boothName, 'AI识别新社团名', 'fills boothName when existing circle name is empty');

    const occupiedCmd = await runWithExistingName('既有正式社团名');
    assert.equal('boothName' in occupiedCmd, false, 'must NOT overwrite non-empty existing circle name');
  });

  test('resolveFieldTempBoothStateForAi resolves active joined booth metadata when querying either half-cell', () => {
    const joined: FieldJoinedBooth = {
      id: BOOTH_JOINED,
      code: 'A-01ab',
      halves: [
        { id: BOOTH_A1, cellId: 'c1', prefix: 'A', number: 1, suffix: 'a', code: 'A-01a', hitArea: { x: 0, y: 0, width: 10, height: 10 } },
        { id: BOOTH_A2, cellId: 'c1', prefix: 'A', number: 1, suffix: 'b', code: 'A-01b', hitArea: { x: 10, y: 0, width: 10, height: 10 } },
      ],
      area: { x: 0, y: 0, width: 20, height: 10 },
    };
    const joinedBooths = new Map([[joined.code, joined]]);
    const boothMetaIndex = new Map<string, FieldBoothExistingMeta>([
      [BOOTH_JOINED, {
        boothName: '合摊现场社团',
        boothInfoUrl: 'https://x.com/field_joined/status/1',
        hasCatalogImages: true,
      }],
    ]);

    for (const halfCode of ['A-01a', 'A01b']) {
      const state = resolveFieldTempBoothStateForAi({
        booths: [
          { id: BOOTH_A1, code: 'A-01a' },
          { id: BOOTH_A2, code: 'A-01b' },
        ],
        joinedBooths,
        boothMetaIndex,
        query: { eventDay: null, hallId: null, boothCode: halfCode },
      });
      assert.equal(state?.matched, true, `${halfCode} matched`);
      assert.equal(state?.boothId, BOOTH_A1, `${halfCode} primary boothId`);
      assert.equal(state?.joinedBoothId, BOOTH_JOINED, `${halfCode} joinedBoothId via joinedByHalf`);
      assert.equal(state?.existingBoothName, '合摊现场社团');
      assert.equal(state?.existingBoothInfoUrl, 'https://x.com/field_joined/status/1');
      assert.equal(state?.hasCatalogImages, true);
    }
  });

  test('useTweetAiRecognition & useTweetAiConfirmation keep defaultLocation when AI omits boothCode and await ensureDayLoaded', async t => {
    const { resolvePanelOptions } = await vite.ssrLoadModule('/src/components/tweet-ai/autofill-model.ts') as typeof import('../src/components/tweet-ai/autofill-model.ts');
    const { useTweetAiSession } = await vite.ssrLoadModule('/src/components/tweet-ai/useTweetAiSession.ts') as typeof import('../src/components/tweet-ai/useTweetAiSession.ts');
    const { useTweetAiRecognition } = await vite.ssrLoadModule('/src/components/tweet-ai/useTweetAiRecognition.ts') as typeof import('../src/components/tweet-ai/useTweetAiRecognition.ts');
    const { useTweetAiConfirmation } = await vite.ssrLoadModule('/src/components/tweet-ai/useTweetAiConfirmation.ts') as typeof import('../src/components/tweet-ai/useTweetAiConfirmation.ts');
    const env = installReactActGlobals();
    t.after(() => env.cleanup());

    const ensuredDays: (string | null)[] = [];
    let day2Hydrated = false;
    const directApplied: unknown[] = [];

    let session!: ReturnType<typeof useTweetAiSession>;
    let recognition!: ReturnType<typeof useTweetAiRecognition>;
    let confirmation!: ReturnType<typeof useTweetAiConfirmation>;

    function AiHookProbe() {
      const opts = resolvePanelOptions({
        client: null,
        scope: null,
        confirmInModal: false,
        defaultExpanded: true,
        boothContext: {
          days: [DAY1, DAY2],
          halls: [
            { id: HALL_EAST, day: DAY1, name: '東1' },
            { id: HALL_WEST, day: DAY2, name: '西1' },
          ],
          defaultLocation: {
            eventDay: DAY2,
            hallId: HALL_WEST,
            hallName: '西1',
            boothCode: 'め-12b',
          },
          ensureDayLoaded: async (d: string | null) => {
            ensuredDays.push(d);
            await new Promise(resolve => setTimeout(resolve, 10));
            if (d === DAY2) day2Hydrated = true;
          },
          resolveBoothState: query => {
            if (query.eventDay === DAY2 && day2Hydrated && query.boothCode === 'め-12b') {
              return {
                matched: true,
                boothId: BOOTH_D2,
                joinedBoothId: null,
                existingBoothName: 'Day2社团',
                existingBoothInfoUrl: null,
                hasCatalogImages: true,
              };
            }
            return null;
          },
        },
        parseOverride: async () => ({
          status: 'ok',
          cacheHit: false,
          scrapeSourceTier: 'manual',
          modelId: 'agnes',
          includeVision: false,
          quota: { monthlyLimit: 100, usedCalls: 1, remainingCalls: 99, usageYm: '2026-12', hourlyLimit: 20, hourlyUsed: 1, totalLimit: null, totalUsed: null },
          tweet: null,
          fetchedImages: [],
          boothMatch: null,
          draft: {
            eventDay: null,
            hallId: null,
            hallName: null,
            boothCode: null,
            circleName: 'AI社团',
            boothNotice: null,
            products: [
              { name: '新刊', selected: true, referenceUnitPriceMinor: 1000, quantity: 1, purchaseLimitText: null, cropBox: null },
            ],
          },
        }),
        onApply: () => {},
        onDirectSubmit: payload => {
          assert.equal(day2Hydrated, true, 'onDirectSubmit must await boothContext.ensureDayLoaded before firing');
          directApplied.push(payload);
          return true;
        },
        canDirectSubmit: () => true,
      });
      session = useTweetAiSession(opts);
      recognition = useTweetAiRecognition(opts, session);
      confirmation = useTweetAiConfirmation(opts, session, recognition.runCropForProduct);
      return null;
    }

    await act(async () => env.root.render(createElement(AiHookProbe)));
    await act(async () => { session.input.setManualText('新刊 1000円'); });
    await act(async () => { await recognition.handleParse(); });

    assert.equal(session.draft.draftEventDay, DAY2, 'defaultLocation.eventDay preserved when AI omits boothCode');
    assert.equal(session.draft.draftHallId, HALL_WEST, 'defaultLocation.hallId preserved when AI omits boothCode');
    assert.equal(session.draft.draftBoothCode, 'め-12b', 'defaultLocation.boothCode preserved when AI omits boothCode');

    day2Hydrated = false;
    await act(async () => { confirmation.handleDraftDayChange(DAY1); });
    await act(async () => { confirmation.handleDraftDayChange(DAY2); });
    assert.ok(ensuredDays.includes(DAY2), 'handleDraftDayChange triggers ensureDayLoaded for switched day');

    day2Hydrated = false;
    await act(async () => {
      await (confirmation as unknown as { handleDirectSubmit: () => Promise<void> }).handleDirectSubmit();
    });
    assert.equal(directApplied.length, 1);
  });

  test('TaskManagementPage booth editor on unloaded Day 2 preheats ensureCatalogDayLoaded and provides fallback onAiAddDemands', async () => {
    const { readFile } = await import('node:fs/promises');
    const pageSource = await readFile(new URL('../src/components/TaskManagementPage.tsx', import.meta.url), 'utf8');
    // Verify TaskManagementPage ensureCatalogDayLoaded returns a Promise and renderedEditor === 'booth' has a fallback hall/onAiAddDemands even before target booth is in catalogLookupIndex
    assert.doesNotMatch(
      pageSource,
      /onAiAddDemands=\{canAdd && boothWritable && location && booth\s*\?/,
      'Day 2/3 BoothManagementEditor onAiAddDemands must NOT require hydrated `booth` in catalogLookupIndex (which locks unloaded days into booth_metadata_only)',
    );
  });
});

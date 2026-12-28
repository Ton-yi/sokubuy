import assert from 'node:assert/strict';
import test from 'node:test';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import {
  CustomerPortalConflictError,
  type CustomerPortalCatalog,
  type CustomerPortalDemandImageUploadScope,
} from '../src/lib/customer-portal.ts';
import type { FieldJoinedBooth } from '../src/lib/field-joined-booths.ts';
import type { TaskEntryHall } from '../src/lib/task-entry.ts';
import {
  buildFieldBoothExistingMetaIndex,
  buildFieldTempProductsFromAi,
  buildPortalProductsFromAi,
  buildTaskEntryProductsFromAi,
  collectPurchaseLimitNoteLines,
  computeBoothEditorMetadataUpdate,
  computeFieldBoothFillIfEmptyDraft,
  computePortalFillIfEmptyState,
  computePortalMetadataPatch,
  detectTweetUrlFromInput,
  finalizePortalSubmissionDraft,
  findPortalCatalogSelectedBooth,
  isCatalogAlreadyExistsError,
  matchFieldTempTargetBooth,
  mergeBoothNoticeIntoNote,
  mergePurchaseLimitsIntoOrderNote,
  PORTAL_MAX_UNUSED_UPLOADS,
  preparePortalSubmissionWithUploads,
  resolveBoothNameApplyAction,
  resolveCatalogBoothStateForAi,
  resolveEntryTargetLocationFromAi,
  resolveFieldTempBoothStateForAi,
  resolveFieldTempTargetBooth,
  type TweetAiAdapterApplyPayload,
} from '../src/lib/tweet-ai-entry-adapters.ts';

const BOOTH_A1 = '11111111-1111-4111-8111-111111111111';
const BOOTH_A2 = '22222222-2222-4222-8222-222222222222';
const BOOTH_JOINED = '33333333-3333-4333-8333-333333333333';
const BOOTH_B1 = '44444444-4444-4444-8444-444444444444';
const HALL_EAST = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const HALL_WEST = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function makeFile(name: string, type = 'image/webp'): File {
  return new File([new Uint8Array([1, 2, 3, 4])], name, { type });
}

function makePayload(overrides: Partial<TweetAiAdapterApplyPayload> = {}): TweetAiAdapterApplyPayload {
  return {
    eventDay: '2026-12-30',
    hallId: HALL_EAST,
    hallName: '东1',
    boothCode: 'A-01a',
    circleName: '青空工房',
    boothInfoUrl: 'https://x.com/circle_a/status/1900000000000000001',
    boothNotice: '开场前30分钟不找零',
    products: [],
    catalogImageFiles: [],
    uploadCatalogImages: false,
    boothMatch: null,
    hasPersonalPurchaseNote: false,
    ...overrides,
  };
}

function sampleHalls(): TaskEntryHall[] {
  return [
    {
      id: HALL_EAST,
      day: '2026-12-30',
      name: '东1',
      venueName: '东京国际展示场',
      canAdd: true,
      booths: [
        {
          id: BOOTH_A1,
          code: 'A-01a',
          prefix: 'A',
          number: 1,
          suffix: 'a',
          cellId: 'cell-1',
          boothName: null,
          boothInfoUrl: null,
          catalogImages: [],
          joinedBooth: {
            id: BOOTH_JOINED,
            code: 'A-01ab',
            boothIds: [BOOTH_A1, BOOTH_A2],
            boothCodes: ['A-01a', 'A-01b'],
            hasTasks: true,
            boothName: '合摊社团',
            boothInfoUrl: 'https://x.com/joined/status/123456',
            catalogImages: [{ path: 't/e/b/note/cat.webp', url: 'https://cdn.example/cat.webp', alt: '' }],
          },
        },
        {
          id: BOOTH_A2,
          code: 'A-01b',
          prefix: 'A',
          number: 1,
          suffix: 'b',
          cellId: 'cell-1',
          boothName: '已有社团',
          boothInfoUrl: 'https://x.com/existing/status/111',
          note: { text: '原有备注', version: '2', images: [{ path: 't/e/b/note/a2.webp', url: '', alt: '' }] },
        },
      ],
    },
    {
      id: HALL_WEST,
      day: '2026-12-31',
      name: '西2',
      venueName: '东京国际展示场',
      canAdd: true,
      booths: [
        {
          id: BOOTH_B1,
          code: 'B-08',
          prefix: 'B',
          number: 8,
          suffix: '',
          cellId: 'cell-2',
          boothName: null,
          boothInfoUrl: null,
        },
      ],
    },
  ];
}

function samplePortalCatalog(): CustomerPortalCatalog {
  return {
    days: ['2026-12-30', '2026-12-31'],
    canAdd: true,
    halls: [
      {
        id: HALL_EAST,
        day: '2026-12-30',
        name: '东1',
        venueName: '东京国际展示场',
        mapId: 'map-east',
        canAdd: true,
        booths: [
          {
            id: BOOTH_A1,
            code: 'A-01a',
            prefix: 'A',
            number: 1,
            suffix: 'a',
            cellId: 'cell-1',
            boothName: null,
            boothInfoUrl: null,
            hasCatalogImages: false,
            joinedBooth: {
              id: BOOTH_JOINED,
              code: 'A-01ab',
              boothIds: [BOOTH_A1, BOOTH_A2],
              boothCodes: ['A-01a', 'A-01b'],
              hasTasks: true,
              boothName: '合摊社团',
              boothInfoUrl: 'https://x.com/joined/status/123456',
              hasCatalogImages: true,
            },
          },
          {
            id: BOOTH_A2,
            code: 'A-01b',
            prefix: 'A',
            number: 1,
            suffix: 'b',
            cellId: 'cell-1',
            boothName: '已有社团',
            boothInfoUrl: 'https://x.com/existing/status/111',
            hasCatalogImages: true,
          },
        ],
      },
    ],
  };
}

test('detectTweetUrlFromInput extracts canonical X/Twitter status URLs and ignores profiles/other sites', () => {
  const direct = detectTweetUrlFromInput('https://twitter.com/Maker_01/status/1901234567890123456?s=20');
  assert.equal(direct?.canonicalUrl, 'https://x.com/Maker_01/status/1901234567890123456');

  const pasted = detectTweetUrlFromInput('【品书】新刊情报 https://x.com/circle_x/status/1909998887776665554）');
  assert.equal(pasted?.canonicalUrl, 'https://x.com/circle_x/status/1909998887776665554');

  assert.equal(detectTweetUrlFromInput('https://x.com/circle_x'), null);
  assert.equal(detectTweetUrlFromInput('https://example.com/status/12345'), null);
  assert.equal(detectTweetUrlFromInput('青空工房'), null);
});

test('purchase limit lines merge into notes without duplication and never leak into maxUnitPriceMinor/cap', () => {
  const cropFile = makeFile('item-1.webp');
  const aiProducts = [
    {
      name: '新刊套装',
      referenceUnitPriceMinor: 2500,
      quantity: 2,
      purchaseLimitText: '每人限购1套',
      croppedImageFile: cropFile,
      cropBox: { imageIndex: 0, ymin: 10, xmin: 10, ymax: 300, xmax: 300 },
    },
    {
      name: '纯文字既刊',
      referenceUnitPriceMinor: 500,
      quantity: 1,
      purchaseLimitText: null,
      croppedImageFile: null,
      cropBox: null,
    },
  ];

  const lines = collectPurchaseLimitNoteLines(aiProducts);
  assert.deepEqual(lines, ['新刊套装：每人限购1套']);

  const mergedOnce = mergePurchaseLimitsIntoOrderNote('', aiProducts);
  assert.equal(mergedOnce, '新刊套装：每人限购1套');
  const mergedTwice = mergePurchaseLimitsIntoOrderNote(mergedOnce, aiProducts);
  assert.equal(mergedTwice, mergedOnce);

  const singleShared = collectPurchaseLimitNoteLines([
    { name: '挂件', purchaseLimitText: '2个' },
  ]);
  assert.deepEqual(singleShared, ['限购：2个']);

  // TaskEntryPanel adapter
  let nextId = 1;
  const taskEntryRes = buildTaskEntryProductsFromAi(
    [{ id: 0, name: '', price: '', quantity: '1', cap: '', productImages: [] }],
    aiProducts,
    () => nextId++,
  );
  assert.equal(taskEntryRes.products.length, 2);
  assert.equal(taskEntryRes.products[0]!.cap, '');
  assert.equal(taskEntryRes.products[0]!.price, '2500');
  assert.equal(taskEntryRes.products[0]!.quantity, '2');
  assert.equal(taskEntryRes.products[0]!.productImages.length, 1);
  assert.equal(taskEntryRes.products[0]!.productImages[0]!.file, cropFile);
  // Pure-text item has NO image attached.
  assert.equal(taskEntryRes.products[1]!.cap, '');
  assert.deepEqual(taskEntryRes.products[1]!.productImages, []);

  // CustomerPortal adapter respects showRef=false and keeps cap empty
  let pId = 1;
  const portalRes = buildPortalProductsFromAi(
    [{ id: 0, name: '', price: '', quantity: '1', cap: '' }],
    aiProducts,
    { showRef: false, allocateId: () => pId++, createPreviewUrl: f => `blob:${f.name}` },
  );
  assert.equal(portalRes.products[0]!.price, '');
  assert.equal(portalRes.products[0]!.cap, '');
  assert.equal(portalRes.products[0]!.croppedImages?.length, 1);
  assert.deepEqual(portalRes.products[1]!.croppedImages, []);

  // FieldTemporaryOrder adapter keeps limit empty and appends when non-blank exists
  let fSeq = 1;
  const fieldRes = buildFieldTempProductsFromAi(
    [{ id: 'existing', taskId: 't0', name: '手填商品', price: '1000', quantity: '1', limit: '1500', images: [], hdImages: false }],
    aiProducts,
    { allocateId: () => `id-${fSeq++}`, createPreviewUrl: f => `blob:${f.name}` },
  );
  assert.equal(fieldRes.products.length, 3);
  assert.equal(fieldRes.products[0]!.name, '手填商品');
  assert.equal(fieldRes.products[1]!.limit, '');
  assert.equal(fieldRes.products[1]!.images.length, 1);
  assert.equal(fieldRes.products[2]!.limit, '');
  assert.deepEqual(fieldRes.products[2]!.images, []);
});

test('mergeBoothNoticeIntoNote is idempotent and preserves existing notes', () => {
  const first = mergeBoothNoticeIntoNote('需确认赠品', '每人限购2份');
  assert.equal(first, '需确认赠品\n每人限购2份');
  const second = mergeBoothNoticeIntoNote(first, '每人限购2份');
  assert.equal(second, first);
});

test('catalog booth matching resolves single, joined, locked days, and portal hasCatalogImages', () => {
  const halls = sampleHalls();
  const portalCatalog = samplePortalCatalog();

  const singleState = resolveCatalogBoothStateForAi(halls, {
    eventDay: '2026-12-31',
    hallId: HALL_WEST,
    boothCode: 'B-08',
  }, { portalCatalog });
  assert.equal(singleState?.matched, true);
  assert.equal(singleState?.boothId, BOOTH_B1);
  assert.equal(singleState?.joinedBoothId, null);
  assert.equal(singleState?.hasCatalogImages, false);

  const joinedState = resolveCatalogBoothStateForAi(halls, {
    eventDay: '2026-12-30',
    hallId: HALL_EAST,
    boothCode: 'A-01ab',
  }, { portalCatalog });
  assert.equal(joinedState?.matched, true);
  assert.equal(joinedState?.boothId, BOOTH_A1);
  assert.equal(joinedState?.joinedBoothId, BOOTH_A2);
  assert.equal(joinedState?.existingBoothName, '合摊社团');
  assert.equal(joinedState?.hasCatalogImages, true);
  assert.deepEqual(resolveCatalogBoothStateForAi(halls, {
    eventDay: '2026-12-30', hallId: HALL_EAST, boothCode: 'A-01a',
  }, { portalCatalog }), joinedState);

  // Locked day blocks auto-switch
  const locked = resolveEntryTargetLocationFromAi(
    halls,
    makePayload({ eventDay: '2026-12-31', hallId: HALL_WEST, boothCode: 'B-08' }),
    { lockedDays: ['2026-12-31'] },
  );
  assert.equal(locked.matched, false);
  assert.equal(locked.lockedDayBlocked, true);

  // User-edited boothCode takes precedence over stale boothMatch
  const editedTarget = resolveEntryTargetLocationFromAi(
    halls,
    makePayload({
      eventDay: '2026-12-30',
      hallId: HALL_EAST,
      boothCode: 'A-01b',
      boothMatch: {
        matched: true,
        boothId: BOOTH_A1,
        joinedBoothId: null,
        hallId: HALL_EAST,
        hallName: '东1',
        eventDay: '2026-12-30',
        boothCode: 'A-01a',
        existingBoothName: null,
        existingBoothInfoUrl: null,
        hasCatalogImages: false,
      },
    }),
  );
  assert.equal(editedTarget.matched, true);
  assert.equal(editedTarget.boothId, BOOTH_A2);
  assert.equal(editedTarget.hasCatalogImages, true);

  // Uncreated joined booth in portal returns empty metadata
  const uncreatedJoined = findPortalCatalogSelectedBooth(portalCatalog, BOOTH_A1, '99999999-9999-4999-8999-999999999999');
  assert.deepEqual(uncreatedJoined, { boothName: null, boothInfoUrl: null, hasCatalogImages: false });
});

test('fill-if-empty rules protect existing booth metadata in portal and member editors', () => {
  assert.equal(
    resolveBoothNameApplyAction({ existingBoothName: '旧社团', aiCircleName: '新社团', mode: 'fill_if_empty' }),
    null,
  );
  assert.equal(
    resolveBoothNameApplyAction({ existingBoothName: '', aiCircleName: '新社团', mode: 'fill_if_empty' }),
    '新社团',
  );
  assert.equal(
    resolveBoothNameApplyAction({ existingBoothName: '旧社团', aiCircleName: null, mode: 'member' }),
    null,
  );
  assert.equal(
    resolveBoothNameApplyAction({ existingBoothName: '旧社团', aiCircleName: '修改后的社团', mode: 'member' }),
    '修改后的社团',
  );

  const policyState = computePortalFillIfEmptyState({
    selectedBooth: { boothName: '已有社团', boothInfoUrl: null, hasCatalogImages: true },
    allowCatalogImageUpload: true,
  });
  assert.equal(policyState.canFillBoothName, false);
  assert.equal(policyState.canFillBoothInfoUrl, true);
  assert.equal(policyState.canFillCatalogImages, false);

  const patch = computePortalMetadataPatch({
    canFillBoothName: false,
    canFillBoothInfoUrl: true,
    canFillCatalogImages: false,
    draftBoothName: '恶意覆盖',
    draftBoothInfoUrl: 'https://x.com/circle/status/123456',
    uploadedCatalogImagePaths: ['portal/a/b/c/1.webp'],
  });
  assert.deepEqual(patch, { boothInfoUrl: 'https://x.com/circle/status/123456' });

  // BoothManagementEditor metadata update skips catalogImages if booth already has images
  const catFile = makeFile('catalog.png', 'image/png');
  const existingEdit = computeBoothEditorMetadataUpdate({
    current: {
      boothName: '已有社团',
      boothInfoUrl: '',
      boothNote: '既有说明',
      catalogImages: ['t/e/b/note/existing.webp'],
    },
    supportsBoothInfoUrl: true,
    payload: makePayload({
      circleName: '已有社团',
      boothInfoUrl: 'https://x.com/circle/status/999',
      boothNotice: '限购2个',
      catalogImageFiles: [catFile],
      uploadCatalogImages: true,
    }),
  });
  assert.equal(existingEdit.changed, true);
  assert.equal(existingEdit.catalogImagesAdded, 0);
  assert.equal(existingEdit.next.catalogImages.length, 1);
  assert.equal(existingEdit.next.boothInfoUrl, 'https://x.com/circle/status/999');
  assert.equal(existingEdit.next.boothNote, '既有说明\n限购2个');

  // Empty booth receives catalog image draft
  const emptyEdit = computeBoothEditorMetadataUpdate({
    current: { boothName: '', boothInfoUrl: '', boothNote: '', catalogImages: [] },
    supportsBoothInfoUrl: true,
    payload: makePayload({
      circleName: '新社团',
      catalogImageFiles: [catFile],
      uploadCatalogImages: true,
    }),
  });
  assert.equal(emptyEdit.catalogImagesAdded, 1);
  assert.equal(emptyEdit.next.catalogImages[0], catFile);
});

test('preparePortalSubmissionWithUploads separates product vs catalog uploads and prevents orphans', async () => {
  const cropFile = makeFile('crop.webp');
  const catalogFile = makeFile('catalog.jpg', 'image/jpeg');
  const uploadCalls: { file: File; scope: CustomerPortalDemandImageUploadScope }[] = [];
  const pending = new Set<string>();
  const discarded: string[][] = [];
  const draft = {
    add(path: string) { pending.add(path); },
    commit(paths: readonly string[] = []) { for (const p of paths) pending.delete(p); },
    retain(paths: readonly string[] = []) {
      const removed = [...pending].filter(p => !paths.includes(p));
      for (const p of removed) pending.delete(p);
      if (removed.length) discarded.push(removed);
    },
  };

  let seq = 1;
  const prepared = await preparePortalSubmissionWithUploads({
    boothId: BOOTH_A1,
    joinedBoothId: BOOTH_A2,
    sharedDemandImages: ['portal/shared/1.webp'],
    items: [
      { name: '立牌', quantity: 1, referenceUnitPriceMinor: 1500, croppedFiles: [cropFile] },
      { name: '纯文字本', quantity: 2, referenceUnitPriceMinor: 500, croppedFiles: [] },
    ],
    pendingCatalogFiles: [catalogFile],
    canFillBoothName: true,
    draftBoothName: '青空工房',
    canFillBoothInfoUrl: true,
    draftBoothInfoUrl: 'https://x.com/circle/status/123456',
    canFillCatalogImages: true,
    uploadDemandImage: async (file, scope) => {
      uploadCalls.push({ file, scope });
      const path = `portal/upload/${scope.mode}/${seq++}.webp`;
      return { path, url: `https://cdn.example/${path}`, mimeType: 'image/webp', size: 100, expiresAt: new Date(Date.now() + 60_000).toISOString() };
    },
    draft,
    signal: new AbortController().signal,
  });

  assert.equal(uploadCalls.length, 2);
  assert.deepEqual(uploadCalls[0]!.scope, { mode: 'add', boothId: BOOTH_A1 });
  assert.deepEqual(uploadCalls[1]!.scope, { mode: 'catalog', boothId: BOOTH_A1, joinedBoothId: BOOTH_A2 });
  assert.deepEqual(prepared.submission.items[0]!.images, ['portal/upload/add/1.webp', 'portal/shared/1.webp']);
  assert.deepEqual(prepared.submission.items[1]!.images, ['portal/shared/1.webp']);
  assert.deepEqual(prepared.submission.catalogImages, ['portal/upload/catalog/2.webp']);
  assert.equal(prepared.catalogSkippedAlreadyExists, false);

  // If server RPC reports catalogImagesFilled=false (raced fill-if-empty), finalize discards the unreferenced catalog path!
  const finalized = finalizePortalSubmissionDraft({
    draft,
    sharedDemandImages: ['portal/shared/1.webp'],
    prepared,
    result: {
      taskIds: ['t1', 't2'],
      revision: '10',
      boothMetadata: {
        boothId: BOOTH_A1,
        joinedBoothId: BOOTH_A2,
        boothNameFilled: true,
        boothInfoUrlFilled: true,
        catalogImagesFilled: false,
        catalogImageCount: 0,
        revision: '10',
      },
    },
  });
  assert.equal(finalized.catalogSkippedAlreadyExists, true);
  assert.deepEqual(discarded, [['portal/upload/catalog/2.webp']]);
  assert.equal(pending.size, 0);
});

test('preparePortalSubmissionWithUploads gracefully handles catalog_already_exists and cleans up on hard failure', async () => {
  const cropFile = makeFile('crop.webp');
  const catalog1 = makeFile('cat1.jpg', 'image/jpeg');
  const catalog2 = makeFile('cat2.jpg', 'image/jpeg');
  const pending = new Set<string>();
  const discarded: string[][] = [];
  const draft = {
    add(path: string) { pending.add(path); },
    commit(paths: readonly string[] = []) { for (const p of paths) pending.delete(p); },
    retain(paths: readonly string[] = []) {
      const removed = [...pending].filter(p => !paths.includes(p));
      for (const p of removed) pending.delete(p);
      if (removed.length) discarded.push(removed);
    },
  };

  let catAttempt = 0;
  const prepared = await preparePortalSubmissionWithUploads({
    boothId: BOOTH_A1,
    sharedDemandImages: [],
    items: [{ name: '色纸', quantity: 1, croppedFiles: [cropFile] }],
    pendingCatalogFiles: [catalog1, catalog2],
    canFillBoothName: true,
    draftBoothName: '社团A',
    canFillBoothInfoUrl: false,
    draftBoothInfoUrl: '',
    canFillCatalogImages: true,
    uploadDemandImage: async (_file, scope) => {
      if (scope.mode === 'catalog') {
        catAttempt += 1;
        if (catAttempt === 2) {
          throw new CustomerPortalConflictError('此摊位已有品书图，不重复追加。');
        }
        return { path: 'portal/cat/first.webp', url: 'https://cdn.example/c1', mimeType: 'image/webp', size: 10, expiresAt: new Date(Date.now() + 60_000).toISOString() };
      }
      return { path: 'portal/item/1.webp', url: 'https://cdn.example/i1', mimeType: 'image/webp', size: 10, expiresAt: new Date(Date.now() + 60_000).toISOString() };
    },
    draft,
    signal: new AbortController().signal,
  });

  assert.equal(prepared.catalogSkippedAlreadyExists, true);
  assert.equal(prepared.submission.catalogImages, undefined);
  assert.deepEqual(prepared.submission.items[0]!.images, ['portal/item/1.webp']);
  assert.deepEqual(discarded, [['portal/cat/first.webp']]);
  assert.equal(isCatalogAlreadyExistsError(new CustomerPortalConflictError('此摊位已有品书图，不重复追加。')), true);

  // Invalid boothInfoUrl rejects before any upload is attempted
  let uploadCount = 0;
  await assert.rejects(
    preparePortalSubmissionWithUploads({
      boothId: BOOTH_A1,
      sharedDemandImages: [],
      items: [{ name: '本子', quantity: 1, croppedFiles: [cropFile] }],
      pendingCatalogFiles: [catalog1],
      canFillBoothName: false,
      draftBoothName: '',
      canFillBoothInfoUrl: true,
      draftBoothInfoUrl: 'javascript:alert(1)',
      canFillCatalogImages: true,
      uploadDemandImage: async () => {
        uploadCount += 1;
        throw new Error('should not be called');
      },
      draft,
      signal: new AbortController().signal,
    }),
    /有效的摊位链接/,
  );
  assert.equal(uploadCount, 0);
});

test('field temporary order adapters resolve booths and enforce manager-only fill-if-empty', () => {
  const joined: FieldJoinedBooth = {
    id: BOOTH_JOINED,
    code: 'A-01ab',
    halves: [
      { id: BOOTH_A1, cellId: 'c1', prefix: 'A', number: 1, suffix: 'a', code: 'A-01a', hitArea: { x: 0, y: 0, width: 10, height: 10 } },
      { id: BOOTH_A2, cellId: 'c1', prefix: 'A', number: 1, suffix: 'b', code: 'A-01b', hitArea: { x: 10, y: 0, width: 10, height: 10 } },
    ],
    area: { x: 0, y: 0, width: 20, height: 10 },
  };
  const joinedMap = new Map([[joined.code, joined]]);
  const units = [
    { id: BOOTH_A1, code: 'A-01a' },
    { id: BOOTH_A2, code: 'A-01b' },
    { id: BOOTH_B1, code: 'B-08' },
  ];

  const rows = [
    {
      taskId: 't1',
      eventMapId: 'map-1',
      eventBoothId: BOOTH_JOINED,
      boothIsMapped: true,
      boothCode: 'A-01ab',
      boothName: '现场已有社团',
      boothInfoUrl: null,
      catalogImages: [],
    },
  ] as unknown as CloudDemandTask[];

  const metaIndex = buildFieldBoothExistingMetaIndex(rows, [], 'map-1');
  const aiState = resolveFieldTempBoothStateForAi({
    booths: [{ id: BOOTH_B1, code: 'B-08' }, { id: BOOTH_JOINED, code: 'A-01ab' }],
    joinedBooths: joinedMap,
    boothMetaIndex: metaIndex,
    query: { eventDay: null, hallId: null, boothCode: 'A01ab' },
  });
  assert.equal(aiState?.matched, true);
  assert.equal(aiState?.existingBoothName, '现场已有社团');
  assert.equal(aiState?.hasCatalogImages, false);

  const targetJoined = resolveFieldTempTargetBooth({
    units,
    joinedBooths: joinedMap,
    payload: makePayload({ boothCode: 'A-01ab' }),
  });
  assert.deepEqual(targetJoined, { boothId: BOOTH_JOINED, code: 'A-01ab', isJoined: true });

  const targetOtherHall = resolveFieldTempTargetBooth({
    units,
    joinedBooths: joinedMap,
    payload: makePayload({ boothCode: 'Z-99' }),
  });
  assert.equal(targetOtherHall, null);

  // Non-manager cannot fill booth metadata
  const catFile = makeFile('cat.webp');
  assert.equal(
    computeFieldBoothFillIfEmptyDraft({
      canManageEvent: false,
      boothId: BOOTH_JOINED,
      expectedEventRevision: '42',
      existing: { boothName: null, boothInfoUrl: null, hasCatalogImages: false },
      pending: { boothName: '新社团', boothInfoUrl: 'https://x.com/a/status/1', catalogImageFiles: [catFile] },
    }),
    null,
  );

  // Manager fills ONLY empty fields
  const managerDraft = computeFieldBoothFillIfEmptyDraft({
    canManageEvent: true,
    boothId: BOOTH_JOINED,
    expectedEventRevision: '42',
    existing: { boothName: '现场已有社团', boothInfoUrl: null, hasCatalogImages: false },
    pending: { boothName: '企图覆盖', boothInfoUrl: 'https://x.com/a/status/1', catalogImageFiles: [catFile] },
  });
  assert.deepEqual(managerDraft, {
    boothId: BOOTH_JOINED,
    expectedEventRevision: '42',
    boothInfoUrl: 'https://x.com/a/status/1',
    catalogImages: [catFile],
  });

  // Cross-day and cross-hall matches are strictly rejected even when booth code exists on active map
  const dayMismatch = matchFieldTempTargetBooth({
    units,
    joinedBooths: joinedMap,
    payload: makePayload({ eventDay: '2026-12-31', boothCode: 'A-01ab' }),
    activeEventDay: '2026-12-30',
    activeHallId: HALL_EAST,
    activeHallName: '東1',
  });
  assert.deepEqual(dayMismatch, { status: 'mismatch', reason: 'day' });
  assert.equal(
    resolveFieldTempTargetBooth({
      units,
      joinedBooths: joinedMap,
      payload: makePayload({ eventDay: '2026-12-31', boothCode: 'A-01ab' }),
      activeEventDay: '2026-12-30',
      activeHallId: HALL_EAST,
      activeHallName: '東1',
    }),
    null,
  );
  assert.equal(
    resolveFieldTempBoothStateForAi({
      booths: [{ id: BOOTH_B1, code: 'B-08' }],
      joinedBooths: joinedMap,
      boothMetaIndex: metaIndex,
      activeEventDay: '2026-12-30',
      activeHallId: HALL_EAST,
      query: { eventDay: '2026-12-31', hallId: HALL_EAST, boothCode: 'A-01ab' },
    }),
    null,
  );
  const hallMismatch = matchFieldTempTargetBooth({
    units,
    joinedBooths: joinedMap,
    payload: makePayload({ eventDay: '2026-12-30', hallId: null, hallName: '西2', boothCode: 'B-08' }),
    activeEventDay: '2026-12-30',
    activeHallId: HALL_EAST,
    activeHallName: '東1',
  });
  assert.deepEqual(hallMismatch, { status: 'mismatch', reason: 'hall' });
});

test('preparePortalSubmissionWithUploads validates combined per-item limit and 20-file draft quota before any upload', async () => {
  let uploadCalls = 0;
  const dummyDraft = {
    add: () => {},
    commit: () => {},
    retain: () => {},
  };
  const uploadStub = async () => {
    uploadCalls += 1;
    return {
      path: `portal/a/b/c/${uploadCalls}.webp`,
      url: 'https://example.invalid/x.webp',
      mimeType: 'image/webp' as const,
      size: 123,
      expiresAt: '2099-01-01T00:00:00Z',
    };
  };

  // 6 shared images + 1 crop on an item exceeds 6-image per-item limit before any upload runs
  const sixShared = Array.from({ length: 6 }, (_, i) => `portal/t/e/l/shared-${i}.webp`);
  await assert.rejects(
    () => preparePortalSubmissionWithUploads({
      boothId: BOOTH_A1,
      sharedDemandImages: sixShared,
      items: [{ name: '新刊', quantity: 1, croppedFiles: [makeFile('crop.webp')] }],
      pendingCatalogFiles: [],
      canFillBoothName: false,
      draftBoothName: '',
      canFillBoothInfoUrl: false,
      draftBoothInfoUrl: '',
      canFillCatalogImages: false,
      uploadDemandImage: uploadStub,
      draft: dummyDraft,
      signal: new AbortController().signal,
    }),
    /合计超过 6 张/,
  );
  assert.equal(uploadCalls, 0);

  // 21 cropped items exceeds the 20 unused upload quota before any upload runs
  const twentyOneItems = Array.from({ length: PORTAL_MAX_UNUSED_UPLOADS + 1 }, (_, i) => ({
    name: `商品 ${i + 1}`,
    quantity: 1,
    croppedFiles: [makeFile(`crop-${i}.webp`)],
  }));
  await assert.rejects(
    () => preparePortalSubmissionWithUploads({
      boothId: BOOTH_A1,
      sharedDemandImages: [],
      items: twentyOneItems,
      pendingCatalogFiles: [],
      canFillBoothName: false,
      draftBoothName: '',
      canFillBoothInfoUrl: false,
      draftBoothInfoUrl: '',
      canFillCatalogImages: false,
      uploadDemandImage: uploadStub,
      draft: dummyDraft,
      signal: new AbortController().signal,
    }),
    /最多可附带 20 张/,
  );
  assert.equal(uploadCalls, 0);
});

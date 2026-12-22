import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  addCustomerSlot,
  addSharedProduct,
  applyAiProductsToMultiCustomerState,
  buildMultiCustomerDraftCustomers,
  createInitialEntryState,
  filterAvailableCustomerCandidates,
  isMultiCustomerMode,
  removeCustomerSlot,
  removeSharedProduct,
  requiresSharedProductDeleteConfirm,
  summarizeCustomerSlot,
  summarizeMultiCustomerBooth,
  toggleCustomerProductSelection,
  updateCustomerSelection,
  updateCustomerSlot,
  updateSharedProduct,
} from '../src/lib/task-entry-multi-customer.ts';
import { createTaskEntryWriter, type TaskEntryDraft } from '../src/lib/task-entry.ts';
import { classifyTaskEntryCatalogImpact } from '../src/lib/task-catalog-throttle.ts';
import {
  appendManagedExtraCustomer,
  appendManagedSharedProduct,
  buildManagedTaskEntryDraft,
  buildManagedTaskMultiCustomerState,
  managedTaskSubmitLabel,
  PRIMARY_CUSTOMER_SLOT_ID,
  PRIMARY_PRODUCT_ID,
  removeManagedExtraCustomer,
  type ManagedAppendedProduct,
} from '../src/lib/managed-task-multi-customer.ts';

function makeAllocator(start = 1) {
  let seq = start;
  return () => seq++;
}

function makePngFile(tag: number): File {
  return new File(
    [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 73, 68, 65, 84, tag)],
    `img-${tag}.png`,
    { type: 'image/png' },
  );
}

type UploadItem = { path: string; bucket: string; mimeType: string; byteSize: number };
type MediaAction = { action: string; items?: UploadItem[]; uploadIds?: string[] };

function createWriterFixture(options?: { failFirstRpc?: boolean; badTaskCount?: boolean }) {
  const ids = { userId: randomUUID(), teamId: randomUUID(), eventId: randomUUID() };
  const boothId = randomUUID();
  const mediaCalls: MediaAction[] = [];
  const rpcCalls: { name: string; operationId: string; command: Record<string, unknown> }[] = [];
  let rpcCount = 0;
  let putCount = 0;

  const client = {
    supabaseUrl: 'https://fixture.example',
    auth: {
      async getSession() {
        return { data: { session: { user: { id: ids.userId }, access_token: 'tok-1' } } };
      },
    },
    functions: {
      async invoke(_name: string, { body }: { body: MediaAction }) {
        mediaCalls.push(body);
        if (body.action === 'prepare_upload_batch') {
          return {
            data: {
              items: (body.items ?? []).map((item, i) => ({
                mode: 's3',
                uploadId: `up-${mediaCalls.length}-${i}`,
                putUrl: `https://storage.example/up-${mediaCalls.length}-${i}`,
                headers: { 'x-amz-meta-path': item.path },
              })),
            },
          };
        }
        if (body.action === 'finalize_upload_batch') {
          return { data: { items: (body.uploadIds ?? []).map(() => ({ status: 'ready' })) } };
        }
        return { data: { mode: 'already_exists' } };
      },
    },
    rpc(name: string, args: { p_operation_id: string; p_command: Record<string, unknown> }) {
      rpcCount += 1;
      rpcCalls.push({ name, operationId: args.p_operation_id, command: args.p_command });
      return {
        setHeader: () => ({
          abortSignal: async () => {
            if (options?.failFirstRpc && rpcCount === 1) {
              return { data: null, error: { code: '08006', message: 'transient' } };
            }
            const cmd = args.p_command as {
              items?: { taskId: string }[];
              customers?: { items: { taskId: string }[] }[];
            };
            const taskIds = cmd.customers
              ? cmd.customers.flatMap(c => c.items.map(i => i.taskId))
              : (cmd.items ?? []).map(i => i.taskId);
            const returnedIds = options?.badTaskCount ? taskIds.slice(0, -1) : taskIds;
            return { data: { taskIds: returnedIds, revision: '42' }, error: null };
          },
        }),
      };
    },
  } as unknown as SupabaseClient;

  async function runWithMockFetch<T>(fn: () => Promise<T>): Promise<T> {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      putCount += 1;
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    try {
      return await fn();
    } finally {
      globalThis.fetch = original;
    }
  }

  return {
    scope: { ...ids, client },
    boothId,
    mediaCalls,
    rpcCalls,
    getPutCount: () => putCount,
    runWithMockFetch,
  };
}

describe('Wave 10 Multi-Customer Focused Entry — Copy-on-Add & Post-Add Decoupling', () => {
  test('copy-on-add (+) copies pool products, quantities & priority verbatim, clears orderNote & cap, and focuses new customer', () => {
    const alloc = makeAllocator(10);
    const noteImg = makePngFile(1);
    const prodImg = makePngFile(2);

    let state = createInitialEntryState({
      customerName: '张三',
      customerId: 'cust-1',
      priority: 'high',
      allocateId: alloc,
    });
    assert.equal(isMultiCustomerMode(state), false);
    const p1 = state.products[0]!.id;
    const c1 = state.customers[0]!.id;

    state = updateSharedProduct(state, p1, {
      name: '新刊套组',
      price: '1500',
      productImages: [{ id: alloc(), file: prodImg }],
    });
    state = updateCustomerSelection(state, c1, p1, { quantity: '3', cap: '2000' });
    state = addSharedProduct(state, alloc);
    const p2 = state.products[1]!.id;
    state = updateSharedProduct(state, p2, { name: '无料折页', price: '0' });
    state = updateCustomerSelection(state, c1, p2, { quantity: '2' });
    state = updateCustomerSlot(state, c1, {
      orderNote: '请优先去排队',
      orderPictures: [{ id: alloc(), file: noteImg }],
      orderNoteImagesHd: true,
    });

    // Click '+' to add Customer 2
    state = addCustomerSlot(state, alloc);
    assert.equal(isMultiCustomerMode(state), true);
    assert.equal(state.customers.length, 2);
    const c2 = state.customers[1]!;
    assert.equal(state.focusedCustomerId, c2.id, 'new customer slot must immediately gain focus');
    assert.equal(c2.customerName, '');
    assert.equal(c2.customerId, undefined);
    assert.equal(c2.priority, 'high', 'priority copied verbatim from previously focused customer');
    assert.equal(c2.orderNote, '', 'orderNote text MUST start empty');
    assert.deepEqual(c2.orderPictures, [], 'orderNote images MUST start empty');
    assert.equal(c2.orderNoteImagesHd, false);
    assert.deepEqual(c2.selections[p1], { checked: true, quantity: '3', cap: '' }, 'copies quantity, leaves cap empty');
    assert.deepEqual(c2.selections[p2], { checked: true, quantity: '2', cap: '' });

    // Customer 1 remains completely intact
    const c1After = state.customers[0]!;
    assert.equal(c1After.orderNote, '请优先去排队');
    assert.equal(c1After.orderPictures.length, 1);
    assert.equal(c1After.selections[p1]?.cap, '2000');

    // Modify Customer 2 priority/qty then click '+' again -> Customer 3 copies from Customer 2 (focused)
    state = updateCustomerSlot(state, c2.id, { customerName: '李四', priority: 'must', orderNote: '李四备注' });
    state = updateCustomerSelection(state, c2.id, p1, { quantity: '5', cap: '1800' });
    state = addCustomerSlot(state, alloc);
    assert.equal(state.customers.length, 3);
    const c3 = state.customers[2]!;
    assert.equal(state.focusedCustomerId, c3.id);
    assert.equal(c3.priority, 'must');
    assert.equal(c3.orderNote, '');
    assert.deepEqual(c3.selections[p1], { checked: true, quantity: '5', cap: '' });
  });

  test('post-add decoupling: manual +product and AI autofill append check ONLY for focused customer, unchecked for others', () => {
    const alloc = makeAllocator(100);
    let state = createInitialEntryState({ customerName: '张三', priority: 'normal', allocateId: alloc });
    const p1 = state.products[0]!.id;
    state = updateSharedProduct(state, p1, { name: '既刊', price: '1000' });
    state = addCustomerSlot(state, alloc);
    const c1 = state.customers[0]!.id;
    const c2 = state.customers[1]!.id;
    state = updateCustomerSlot(state, c2, { customerName: '李四' });
    assert.equal(state.focusedCustomerId, c2);

    // Manual add while c2 is focused
    state = addSharedProduct(state, alloc);
    const p2 = state.products[1]!.id;
    assert.equal(state.customers[0]!.selections[p2]?.checked, false, 'other customer must remain unchecked');
    assert.equal(state.customers[1]!.selections[p2]?.checked, true, 'focused customer must be checked');
    assert.equal(state.customers[1]!.selections[p2]?.quantity, '1');

    // AI autofill append while c2 is focused
    const cropFile = makePngFile(9);
    const aiRes = applyAiProductsToMultiCustomerState(
      state,
      [
        { name: 'AI挂画', referenceUnitPriceMinor: 3500, quantity: 2, purchaseLimitText: '每人限2', croppedImageFile: cropFile, cropBox: null },
        { name: 'AI色纸', referenceUnitPriceMinor: null, quantity: 1, purchaseLimitText: null, croppedImageFile: null, cropBox: null },
      ],
      alloc,
    );
    state = aiRes.state;
    assert.equal(aiRes.truncatedCount, 0);
    assert.equal(aiRes.addedProductIds.length, 2);
    const [aiP1, aiP2] = aiRes.addedProductIds;

    // Focused customer (c2) has AI products checked with AI quantities & blank cap
    assert.deepEqual(state.customers[1]!.selections[aiP1!], { checked: true, quantity: '2', cap: '' });
    assert.deepEqual(state.customers[1]!.selections[aiP2!], { checked: true, quantity: '1', cap: '' });
    // Non-focused customer (c1) has AI products UNCHECKED
    assert.equal(state.customers[0]!.selections[aiP1!]?.checked, false);
    assert.equal(state.customers[0]!.selections[aiP2!]?.checked, false);

    // Switching to c1 and ticking aiP1 includes it without changing shared pool name/image
    state = toggleCustomerProductSelection(state, c1, aiP1!, true);
    assert.equal(state.customers[0]!.selections[aiP1!]?.checked, true);
    assert.equal(state.products.find(p => p.id === aiP1)?.productImages[0]?.file, cropFile);
  });
});

describe('Wave 10 Multi-Customer Focused Entry — Smooth Exit & Safe Shared Deletion', () => {
  test('deleting down to 1 customer exits multi-customer mode preserving remaining checked items', () => {
    const alloc = makeAllocator(200);
    let state = createInitialEntryState({ customerName: '张三', priority: 'high', allocateId: alloc });
    const p1 = state.products[0]!.id;
    state = updateSharedProduct(state, p1, { name: '新刊', price: '1000' });
    state = updateCustomerSelection(state, state.customers[0]!.id, p1, { quantity: '2', cap: '1200' });

    state = addCustomerSlot(state, alloc);
    const c2 = state.customers[1]!.id;
    state = updateCustomerSlot(state, c2, { customerName: '李四' });
    state = addSharedProduct(state, alloc);
    const p2 = state.products[1]!.id;
    state = updateSharedProduct(state, p2, { name: '李四专属周边', price: '2500' });

    // Remove c2 -> exits multi-customer mode; c1 only had p1 checked so p2 is cleanly dropped
    state = removeCustomerSlot(state, c2, alloc, { requireTaskProducts: true });
    assert.equal(isMultiCustomerMode(state), false);
    assert.equal(state.customers.length, 1);
    assert.equal(state.customers[0]!.customerName, '张三');
    assert.deepEqual(state.products.map(p => p.name), ['新刊']);
    assert.deepEqual(state.customers[0]!.selections[p1], { checked: true, quantity: '2', cap: '1200' });
  });

  test('deleting down to 1 customer when remaining customer has 0 checked items avoids silent loss or preserves productless mode', () => {
    const alloc = makeAllocator(300);
    let state = createInitialEntryState({ customerName: '张三', priority: 'normal', allocateId: alloc });
    const p1 = state.products[0]!.id;
    const c1 = state.customers[0]!.id;
    state = updateSharedProduct(state, p1, { name: '画集', price: '2000' });
    state = addCustomerSlot(state, alloc);
    const c2 = state.customers[1]!.id;
    state = toggleCustomerProductSelection(state, c1, p1, false);

    // requireTaskProducts = true -> retains non-empty pool item active so typed product is not silently lost
    const requiredExit = removeCustomerSlot(state, c2, alloc, { requireTaskProducts: true });
    assert.equal(isMultiCustomerMode(requiredExit), false);
    assert.deepEqual(requiredExit.products.map(p => p.name), ['画集']);
    assert.equal(requiredExit.customers[0]!.selections[p1]?.checked, true);

    // requireTaskProducts = false -> cleanly exits in productless mode without forcing c2's product onto c1
    const productlessExit = removeCustomerSlot(state, c2, alloc, { requireTaskProducts: false });
    assert.equal(isMultiCustomerMode(productlessExit), false);
    assert.equal(productlessExit.products.length, 0);
  });

  test('requiresSharedProductDeleteConfirm triggers iff >= 2 customers check that shared product', () => {
    const alloc = makeAllocator(400);
    let state = createInitialEntryState({ customerName: '张三', priority: 'normal', allocateId: alloc });
    const p1 = state.products[0]!.id;
    state = updateSharedProduct(state, p1, { name: '套组', price: '3000' });
    assert.equal(requiresSharedProductDeleteConfirm(state, p1), false, 'single-customer mode needs no confirm');

    state = addCustomerSlot(state, alloc);
    const c2 = state.customers[1]!.id;
    assert.equal(requiresSharedProductDeleteConfirm(state, p1), true, '2 customers checking p1 requires inline confirm');

    // Add p2 (only c2 checks it)
    state = addSharedProduct(state, alloc);
    const p2 = state.products[1]!.id;
    assert.equal(requiresSharedProductDeleteConfirm(state, p2), false, 'only 1 customer checking p2 needs no confirm');

    // Uncheck p1 for c2 -> only 1 customer left -> no confirm needed
    state = toggleCustomerProductSelection(state, c2, p1, false);
    assert.equal(requiresSharedProductDeleteConfirm(state, p1), false);

    // Removing p1 cleans it from pool and all customer selections
    state = removeSharedProduct(state, p1, { requireTaskProducts: true });
    assert.deepEqual(state.products.map(p => p.id), [p2]);
    assert.equal(state.customers[0]!.selections[p1], undefined);
    assert.equal(state.customers[1]!.selections[p1], undefined);
  });
});

describe('Wave 10 Multi-Customer Focused Entry — Summaries & highestPriority Rule', () => {
  test('per-customer summary and bottom booth summary handle ¥0, blank待补价, totals, and highestPriority across 5-tier/3-tier/off', () => {
    const alloc = makeAllocator(500);
    let state = createInitialEntryState({ customerName: '张三', priority: 'low', allocateId: alloc });
    const c1 = state.customers[0]!.id;
    const p1 = state.products[0]!.id;
    state = updateSharedProduct(state, p1, { name: '新刊', price: '1500' });
    state = updateCustomerSelection(state, c1, p1, { quantity: '2' });

    state = addSharedProduct(state, alloc);
    const p2 = state.products[1]!.id;
    state = updateSharedProduct(state, p2, { name: '无料折页', price: '0' });

    state = addCustomerSlot(state, alloc);
    const c2 = state.customers[1]!.id;
    // Leave c2 name blank to verify placeholder '客户 2', give priority 'must'
    state = updateCustomerSlot(state, c2, { priority: 'must' });
    state = updateCustomerSelection(state, c2, p1, { quantity: '1' });
    state = toggleCustomerProductSelection(state, c2, p2, false);

    // Add a blank-price product only checked by c2
    state = addSharedProduct(state, alloc);
    const p3 = state.products[2]!.id;
    state = updateSharedProduct(state, p3, { name: '待定价挂画', price: '' });
    state = updateCustomerSelection(state, c2, p3, { quantity: '1' });

    // Add c3 who ONLY checks ¥0 free item
    state = addCustomerSlot(state, alloc);
    const c3 = state.customers[2]!.id;
    state = updateCustomerSlot(state, c3, { customerName: '王五', priority: 'casual' });
    state = toggleCustomerProductSelection(state, c3, p1, false);
    state = toggleCustomerProductSelection(state, c3, p3, false);
    state = toggleCustomerProductSelection(state, c3, p2, true);
    state = updateCustomerSelection(state, c3, p2, { quantity: '3' });

    const s1 = summarizeCustomerSlot(state, state.customers[0]!, 0);
    assert.equal(s1.displayName, '张三');
    assert.equal(s1.selectedItemCount, 2);
    assert.equal(s1.totalPieces, 3);
    assert.equal(s1.knownTotalMinor, 3000);
    assert.equal(s1.hasPendingPrice, false);

    const s2 = summarizeCustomerSlot(state, state.customers[1]!, 1);
    assert.equal(s2.displayName, '客户 2');
    assert.equal(s2.isPlaceholderName, true);
    assert.equal(s2.selectedItemCount, 2);
    assert.equal(s2.totalPieces, 2);
    assert.equal(s2.knownTotalMinor, 1500);
    assert.equal(s2.hasPendingPrice, true);
    assert.equal(s2.unknownPriceCount, 1);

    const s3 = summarizeCustomerSlot(state, state.customers[2]!, 2);
    assert.equal(s3.displayName, '王五');
    assert.equal(s3.selectedItemCount, 1);
    assert.equal(s3.totalPieces, 3);
    assert.equal(s3.knownTotalMinor, 0, '¥0 free item MUST report 0, not null');
    assert.equal(s3.hasPendingPrice, false);

    // Bottom booth summary (five_tier)
    const boothFive = summarizeMultiCustomerBooth(state, 'five_tier');
    assert.equal(boothFive.highestPriority, 'must');
    assert.equal(boothFive.totalProductCount, 3);
    assert.equal(boothFive.totalPieces, 8);
    assert.equal(boothFive.knownTotalMinor, 4500);
    assert.equal(boothFive.hasPendingPrice, true);
    assert.equal(boothFive.unknownPriceProductCount, 1);
    assert.deepEqual(
      boothFive.productRows.map(r => ({
        name: r.name,
        unit: r.referenceUnitPriceMinor,
        qty: r.totalQuantity,
        sub: r.subtotalMinor,
        alloc: r.allocations.map(a => `${a.displayName}×${a.quantity}`),
      })),
      [
        { name: '新刊', unit: 1500, qty: 3, sub: 4500, alloc: ['张三×2', '客户 2×1'] },
        { name: '无料折页', unit: 0, qty: 4, sub: 0, alloc: ['张三×1', '王五×3'] },
        { name: '待定价挂画', unit: null, qty: 1, sub: null, alloc: ['客户 2×1'] },
      ],
    );

    // three_tier clamps legacy must/casual to normal, while explicit high wins over low
    const stateThree = updateCustomerSlot(state, c1, { priority: 'high' });
    const boothThree = summarizeMultiCustomerBooth(stateThree, 'three_tier');
    assert.equal(boothThree.highestPriority, 'high');

    // off hides priority completely
    const boothOff = summarizeMultiCustomerBooth(state, 'off');
    assert.equal(boothOff.highestPriority, null);
  });
});

describe('Wave 10 Wire Contract — Zero-Duplicate Shared Product Images & Productless Multi-Customer', () => {
  test('createTaskEntryWriter uploads shared product File ONCE across 3 customers, keeps orderNote images private, and emits pure customers wire payload', async () => {
    const f = createWriterFixture();
    const sharedProductFile = makePngFile(11);
    const noteFile1 = makePngFile(21);
    const noteFile2 = makePngFile(22);

    const save = createTaskEntryWriter(f.scope);
    const draft: TaskEntryDraft = {
      boothId: f.boothId,
      boothName: '青空工房',
      expectedBoothName: null,
      customerName: '张三',
      priority: 'high',
      items: [],
      customers: [
        {
          customerName: '张三',
          priority: 'high',
          orderNote: { text: '张三备注', images: [noteFile1] },
          items: [
            { name: '限定套组', referenceUnitPriceMinor: 3000, quantity: 2, maxUnitPriceMinor: 3500, productImages: [sharedProductFile] },
          ],
        },
        {
          customerName: '李四',
          priority: 'normal',
          orderNote: { text: '李四备注', images: [noteFile2] },
          items: [
            { name: '限定套组', referenceUnitPriceMinor: 3000, quantity: 1, maxUnitPriceMinor: null, productImages: [sharedProductFile] },
          ],
        },
        {
          customerName: '王五',
          priority: 'low',
          items: [
            { name: '限定套组', referenceUnitPriceMinor: 3000, quantity: 3, maxUnitPriceMinor: null, productImages: [sharedProductFile] },
          ],
        },
      ],
    };

    const taskIds = await f.runWithMockFetch(() => save(draft, new AbortController().signal));
    assert.equal(taskIds.length, 3);
    assert.equal(new Set(taskIds).size, 3, 'all taskIds must be unique across batch');

    // Exactly 1 prepare_upload_batch with 3 total files: 1 shared product + 2 private orderNote images!
    const prepareCall = f.mediaCalls.find(c => c.action === 'prepare_upload_batch');
    assert.ok(prepareCall);
    assert.equal(prepareCall.items?.length, 3, 'shared product image must be uploaded ONCE across 3 customers');
    assert.equal(f.getPutCount(), 3);

    // Wire payload shape check
    assert.equal(f.rpcCalls.length, 1);
    const cmd = f.rpcCalls[0]!.command as {
      boothId: string;
      boothName?: string;
      customers?: {
        demandId: string;
        customerName: string;
        priority: string;
        items: { taskId: string; name: string; quantity: number; images: string[]; orderNote?: { text: string; images: string[] } }[];
      }[];
      [key: string]: unknown;
    };

    // Strict wire contract: NO legacy top-level single-customer keys when customers is sent
    for (const forbidden of ['customerName', 'customerId', 'anchorTaskId', 'priority', 'items', 'orderNote']) {
      assert.equal(Object.hasOwn(cmd, forbidden), false, `p_command must NOT contain legacy key "${forbidden}"`);
    }

    assert.equal(cmd.customers?.length, 3);
    const demandIds = cmd.customers!.map(c => c.demandId);
    assert.equal(new Set(demandIds).size, 3, 'every customer must have a distinct demandId');

    const img0 = cmd.customers![0]!.items[0]!.images[0]!;
    const img1 = cmd.customers![1]!.items[0]!.images[0]!;
    const img2 = cmd.customers![2]!.items[0]!.images[0]!;
    assert.equal(img0, img1, 'Customer 2 must reuse Customer 1 shared product image path');
    assert.equal(img0, img2, 'Customer 3 must reuse Customer 1 shared product image path');
    assert.ok(img0.startsWith(`${f.scope.teamId}/${f.scope.eventId}/${f.boothId}/${cmd.customers![0]!.items[0]!.taskId}/`));

    // Per-customer orderNote images are strictly private to each customer's own taskId
    const notePath0 = cmd.customers![0]!.items[0]!.orderNote?.images[0]!;
    const notePath1 = cmd.customers![1]!.items[0]!.orderNote?.images[0]!;
    assert.notEqual(notePath0, notePath1);
    assert.ok(notePath0.includes(`/${cmd.customers![0]!.items[0]!.taskId}/`));
    assert.ok(notePath1.includes(`/${cmd.customers![1]!.items[0]!.taskId}/`));
    assert.equal(cmd.customers![2]!.items[0]!.orderNote, undefined);
  });

  test('createTaskEntryWriter preserves idempotent retry without duplicate upload on transient RPC error', async () => {
    const f = createWriterFixture({ failFirstRpc: true });
    const sharedFile = makePngFile(31);
    const save = createTaskEntryWriter(f.scope);
    const draft: TaskEntryDraft = {
      boothId: f.boothId,
      customerName: 'A',
      priority: 'normal',
      items: [],
      customers: [
        { customerName: 'A', priority: 'normal', items: [{ name: '书', referenceUnitPriceMinor: 500, quantity: 1, maxUnitPriceMinor: null, productImages: [sharedFile] }] },
        { customerName: 'B', priority: 'high', items: [{ name: '书', referenceUnitPriceMinor: 500, quantity: 2, maxUnitPriceMinor: null, productImages: [sharedFile] }] },
      ],
    };

    await assert.rejects(() => f.runWithMockFetch(() => save(draft, new AbortController().signal)));
    assert.equal(f.getPutCount(), 1);

    const taskIds = await f.runWithMockFetch(() => save(draft, new AbortController().signal));
    assert.equal(taskIds.length, 2);
    assert.equal(f.getPutCount(), 1, 'retry must NOT re-upload already uploaded shared image');
    assert.equal(f.rpcCalls.length, 2);
    assert.equal(f.rpcCalls[0]!.operationId, f.rpcCalls[1]!.operationId, 'retry must reuse exact p_operation_id');
  });

  test('requireTaskProducts = false supports productless multi-customer drafts with private priorities and orderNotes', async () => {
    const alloc = makeAllocator(700);
    const noteImg = makePngFile(41);
    let state = createInitialEntryState({ customerName: '张三', priority: 'high', allocateId: alloc });
    const c1 = state.customers[0]!.id;
    const p1 = state.products[0]!.id;
    state = updateSharedProduct(state, p1, { name: '新刊', price: '1000' });
    state = updateCustomerSlot(state, c1, { orderNote: '路过顺便看看', orderPictures: [{ id: alloc(), file: noteImg }] });
    state = addCustomerSlot(state, alloc);
    const c2 = state.customers[1]!.id;
    state = updateCustomerSlot(state, c2, { customerName: '李四', priority: 'low', orderNote: '只买新刊' });
    // Uncheck p1 for c1 so c1 is productless while c2 buys p1
    state = toggleCustomerProductSelection(state, c1, p1, false);

    // Must reject when requireTaskProducts = true
    assert.throws(
      () => buildMultiCustomerDraftCustomers(state, { requireTaskProducts: true, priorityMode: 'three_tier' }),
      /至少.*勾选 1 项商品/,
    );

    // Succeeds when requireTaskProducts = false
    const built = buildMultiCustomerDraftCustomers(state, { requireTaskProducts: false, priorityMode: 'three_tier' });
    assert.equal(built.customers.length, 2);
    assert.equal(built.totalTaskCount, 2);
    assert.equal(built.customers[0]!.items.length, 0);
    assert.equal(built.customers[0]!.priority, 'high');
    assert.equal(built.customers[0]!.orderNote?.text, '路过顺便看看');
    assert.equal(built.customers[0]!.orderNote?.images.length, 1);
    assert.equal(built.customers[1]!.items.length, 1);
    assert.equal(built.customers[1]!.priority, 'low');

    // Verify createTaskEntryWriter synthesizes single productless item with explicit taskId & orderNote image
    const f = createWriterFixture();
    const save = createTaskEntryWriter(f.scope);
    const taskIds = await f.runWithMockFetch(() => save({
      boothId: f.boothId,
      customerName: '张三',
      priority: built.highestPriority,
      items: built.summaryItems,
      customers: built.customers,
    }, new AbortController().signal));
    assert.equal(taskIds.length, 2);

    const cmd = f.rpcCalls[0]!.command as {
      customers: {
        customerName: string;
        priority: string;
        items: { taskId: string; name: string; quantity: number; referenceUnitPriceMinor: number | null; images: string[]; orderNote?: { text: string; images: string[] } }[];
      }[];
    };
    const c1Item = cmd.customers[0]!.items[0]!;
    assert.equal(c1Item.name, '');
    assert.equal(c1Item.quantity, 1);
    assert.equal(c1Item.referenceUnitPriceMinor, null);
    assert.equal(c1Item.orderNote?.text, '路过顺便看看');
    assert.equal(c1Item.orderNote?.images.length, 1);
    assert.ok(c1Item.orderNote!.images[0]!.includes(`/${c1Item.taskId}/`), 'productless orderNote image owned by synthetic taskId');
  });

  test('legacy single-customer createTaskEntryWriter path stays 100% backward compatible and works with classifyTaskEntryCatalogImpact', async () => {
    const f = createWriterFixture();
    const save = createTaskEntryWriter(f.scope);
    const draft: TaskEntryDraft = {
      boothId: f.boothId,
      customerName: '老客户',
      priority: 'normal',
      items: [{ name: '旧刊', referenceUnitPriceMinor: 800, quantity: 1, maxUnitPriceMinor: null, productImages: [] }],
    };
    const taskIds = await f.runWithMockFetch(() => save(draft, new AbortController().signal));
    assert.equal(taskIds.length, 1);
    const cmd = f.rpcCalls[0]!.command;
    assert.equal(cmd.customerName, '老客户');
    assert.equal(Object.hasOwn(cmd, 'customers'), false);

    // Verify catalog throttle compatibility when draft carries top-level fallback customerName & items
    const impact = classifyTaskEntryCatalogImpact(
      { ...draft, customerName: '全新客户', customers: [{ customerName: '全新客户', priority: 'normal', items: draft.items }] },
      {
        canAdd: true,
        days: ['2026-12-30'],
        customers: ['老客户'],
        halls: [{ id: 'h1', day: '2026-12-30', name: '东1', venueName: '展馆', booths: [{ id: f.boothId, code: 'A-01', prefix: 'A', number: 1, suffix: '', hasIndependentTasks: true }] }],
      },
    );
    assert.equal(impact.catalogAffected, true);
  });
});

describe('Wave 10 UI Components — OKLCH Hygiene & SSR Verification', () => {
  test('all new task-entry components and task-entry.css contain zero color literals and zero dashed borders', () => {
    const colorLiteral = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;
    const dashedBorder = /border[^;]*dashed/i;
    const files = [
      '../src/components/task-entry.css',
      '../src/components/TaskEntryPanel.tsx',
      '../src/components/task-entry/DraftImageStrip.tsx',
      '../src/components/task-entry/TaskEntryHeader.tsx',
      '../src/components/task-entry/MultiCustomerFocusBar.tsx',
      '../src/components/task-entry/MultiCustomerProductCard.tsx',
      '../src/components/task-entry/MultiCustomerBoothSummary.tsx',
      '../src/components/task-entry/ManagedTaskExtraCustomerSection.tsx',
    ];
    for (const rel of files) {
      const content = readFileSync(new URL(rel, import.meta.url), 'utf8');
      const withoutComments = content.replace(/\/\*[\s\S]*?\*\//g, '');
      assert.doesNotMatch(content, colorLiteral, `${rel} must use only OKLCH tokens`);
      assert.doesNotMatch(withoutComments, dashedBorder, `${rel} must not contain dashed borders`);
    }
  });

  test('SSR renders MultiCustomerFocusBar, MultiCustomerProductCard, MultiCustomerBoothSummary (single highestPriority badge) and TaskEntryPanel (+ button)', async t => {
    const server = await createServer({
      configFile: false,
      appType: 'custom',
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    t.after(() => server.close());

    const [
      { MultiCustomerFocusBar },
      { MultiCustomerProductCard },
      { MultiCustomerBoothSummary },
      { default: TaskEntryPanel },
    ] = await Promise.all([
      server.ssrLoadModule('/src/components/task-entry/MultiCustomerFocusBar.tsx') as Promise<typeof import('../src/components/task-entry/MultiCustomerFocusBar.tsx')>,
      server.ssrLoadModule('/src/components/task-entry/MultiCustomerProductCard.tsx') as Promise<typeof import('../src/components/task-entry/MultiCustomerProductCard.tsx')>,
      server.ssrLoadModule('/src/components/task-entry/MultiCustomerBoothSummary.tsx') as Promise<typeof import('../src/components/task-entry/MultiCustomerBoothSummary.tsx')>,
      server.ssrLoadModule('/src/components/TaskEntryPanel.tsx') as Promise<typeof import('../src/components/TaskEntryPanel.tsx')>,
    ]);

    const alloc = makeAllocator(900);
    let state = createInitialEntryState({ customerName: '张三', priority: 'low', allocateId: alloc });
    const p1 = state.products[0]!.id;
    state = updateSharedProduct(state, p1, { name: '限定画集', price: '2500' });
    state = updateCustomerSelection(state, state.customers[0]!.id, p1, { quantity: '2' });
    state = addCustomerSlot(state, alloc);
    const c2 = state.customers[1]!.id;
    state = updateCustomerSlot(state, c2, { priority: 'must' });
    state = addSharedProduct(state, alloc);
    const p2 = state.products[1]!.id;
    state = updateSharedProduct(state, p2, { name: '无料小卡', price: '0' });

    const summaries = state.customers.map((c, idx) => summarizeCustomerSlot(state, c, idx));
    const barHtml = renderToStaticMarkup(createElement(MultiCustomerFocusBar, {
      summaries,
      focusedCustomerId: c2,
      canAddMore: true,
      onSelectCustomer() {},
      onAddCustomer() {},
      onRemoveCustomer() {},
    }));
    assert.match(barHtml, /张三/);
    assert.match(barHtml, /客户 2/);
    assert.match(barHtml, /1项 · 2件 · ¥5,000/);
    assert.match(barHtml, /2项 · 3件 · ¥5,000/);
    assert.match(barHtml, /再加一位客户/);

    const uncheckedCardHtml = renderToStaticMarkup(createElement(MultiCustomerProductCard, {
      product: state.products[1]!,
      index: 1,
      totalCount: 2,
      notesId: 'n1',
      multiCustomer: true,
      checked: false,
      quantity: '1',
      cap: '',
      selectedCustomerCount: 1,
      requireDeleteConfirm: false,
      canRemove: true,
      capOpen: false,
      fieldsDisabled: false,
      productImagesDisabled: false,
      dragOver: false,
      boothExistingProducts: [],
      quickPresets: [],
      canManagePresets: false,
      onToggleChecked() {},
      onUpdateProduct() {},
      onUpdateSelection() {},
      onToggleCapOpen() {},
      onRemoveProduct() {},
      onAddProductImages() {},
      onRemoveProductImage() {},
      onToggleProductImagesHd() {},
      productImageEvents: { onPaste() {}, onDragEnter() {}, onDragOver() {}, onDragLeave() {}, onDrop() {} },
    }));
    assert.match(uncheckedCardHtml, /data-multi=""/);
    assert.match(uncheckedCardHtml, /data-unchecked=""/);
    assert.match(uncheckedCardHtml, /type="checkbox"/);

    const boothFive = summarizeMultiCustomerBooth(state, 'five_tier');
    const summaryFiveHtml = renderToStaticMarkup(createElement(MultiCustomerBoothSummary, {
      boothCode: 'A-01',
      boothName: '青空工房',
      priorityMode: 'five_tier',
      summary: boothFive,
      focusedCustomerId: c2,
    }));
    assert.equal((summaryFiveHtml.match(/class="mc-priority-badge"/g) ?? []).length, 1, 'must render EXACTLY ONE highestPriority badge');
    assert.match(summaryFiveHtml, /必得/);
    assert.match(summaryFiveHtml, /限定画集/);
    assert.match(summaryFiveHtml, /¥0/);
    assert.match(summaryFiveHtml, /张三 ×2/);

    const boothOff = summarizeMultiCustomerBooth(state, 'off');
    const summaryOffHtml = renderToStaticMarkup(createElement(MultiCustomerBoothSummary, {
      boothCode: 'A-01',
      priorityMode: 'off',
      summary: boothOff,
      focusedCustomerId: c2,
    }));
    assert.equal((summaryOffHtml.match(/class="mc-priority-badge"/g) ?? []).length, 0, 'priority badge must be hidden when mode=off');

    const panelHtml = renderToStaticMarkup(createElement(TaskEntryPanel, {
      catalog: {
        canAdd: true,
        days: ['2026-12-30'],
        customers: ['张三'],
        halls: [{
          id: 'h1', day: '2026-12-30', name: '东1', venueName: '展馆', canAdd: true,
          booths: [{ id: 'b1', code: 'A-01', prefix: 'A', number: 1, suffix: '' }],
        }],
      },
      initialDay: '2026-12-30',
      initialHallId: 'h1',
      initialBoothId: 'b1',
      initialCustomer: '张三',
      onSave: async () => {},
      onClose() {},
    }));
    assert.match(panelHtml, /task-entry-customer-add-btn/);
    assert.match(panelHtml, /添加客户/);
    assert.doesNotMatch(panelHtml, /mc-focus-bar/);
    assert.doesNotMatch(panelHtml, /mc-booth-summary/);
  });

  test('classifyTaskEntryCatalogImpact inspects all multi-customer names and items', () => {
    const catalog = {
      canAdd: true,
      days: ['2026-12-30'],
      customers: ['张三'],
      halls: [{
        id: 'h1', day: '2026-12-30', name: '东1', venueName: '展馆', canAdd: true,
        booths: [{
          id: 'b1', code: 'A-01', prefix: 'A', number: 1, suffix: '',
          hasIndependentTasks: true,
          existingProducts: [{ name: '新刊', referenceUnitPriceMinor: 1000 }],
        }],
      }],
    };
    const newCustomerDraft: TaskEntryDraft = {
      boothId: 'b1',
      customerName: '张三',
      priority: 'normal',
      items: [],
      customers: [
        { customerName: '张三', priority: 'normal', items: [{ name: '新刊', quantity: 1, referenceUnitPriceMinor: 1000, maxUnitPriceMinor: null, productImages: [] }] },
        { customerName: '全新客户', priority: 'high', items: [{ name: '新刊', quantity: 1, referenceUnitPriceMinor: 1000, maxUnitPriceMinor: null, productImages: [] }] },
      ],
    };
    assert.deepEqual(classifyTaskEntryCatalogImpact(newCustomerDraft, catalog), { catalogAffected: true, markCatalogStale: false });

    const newPresetDraft: TaskEntryDraft = {
      boothId: 'b1',
      customerName: '张三',
      priority: 'normal',
      items: [],
      customers: [
        { customerName: '张三', priority: 'normal', items: [{ name: '新刊', quantity: 1, referenceUnitPriceMinor: 1000, maxUnitPriceMinor: null, productImages: [] }] },
        { customerName: '张三', priority: 'high', items: [{ name: '限定立牌', quantity: 1, referenceUnitPriceMinor: 1500, maxUnitPriceMinor: null, productImages: [] }] },
      ],
    };
    assert.deepEqual(classifyTaskEntryCatalogImpact(newPresetDraft, catalog), { catalogAffected: false, markCatalogStale: true });
  });

  test('requireTaskProducts=false excludes untouched blank optional products from tabs and booth previews', () => {
    const alloc = makeAllocator(700);
    let state = createInitialEntryState({ allocateId: alloc, customerName: '张三', priority: 'high' });
    state = addCustomerSlot(state, alloc);
    const c2 = state.focusedCustomerId;
    state = updateCustomerSlot(state, c2, { customerName: '李四' });

    const s1 = summarizeCustomerSlot(state, state.customers[0]!, 0, false);
    const s2 = summarizeCustomerSlot(state, state.customers[1]!, 1, false);
    assert.equal(s1.selectedItemCount, 0);
    assert.equal(s1.totalPieces, 0);
    assert.equal(s1.isProductless, true);
    assert.equal(s2.selectedItemCount, 0);
    assert.equal(s2.totalPieces, 0);
    assert.equal(s2.isProductless, true);

    const booth = summarizeMultiCustomerBooth(state, 'three_tier', false);
    assert.equal(booth.totalProductCount, 0);
    assert.equal(booth.totalPieces, 0);
    assert.equal(booth.productRows.length, 0);
    assert.equal(booth.productlessCustomers.length, 2);
    assert.equal(booth.highestPriority, 'high');

    const built = buildMultiCustomerDraftCustomers(state, { requireTaskProducts: false, priorityMode: 'three_tier' });
    assert.equal(built.customers[0]!.items.length, 0);
    assert.equal(built.customers[1]!.items.length, 0);
    assert.equal(built.totalTaskCount, 2);
  });

  test('filterAvailableCustomerCandidates excludes customer names already chosen in other multi-customer slots', () => {
    const candidates = ['张三', '李四', '王五', 'Alice'];
    const single = [{ id: 1, customerName: '张三' }];
    assert.deepEqual(filterAvailableCustomerCandidates(candidates, single, 1), candidates);

    const multi = [
      { id: 1, customerName: ' 张三 ' },
      { id: 2, customerName: '' },
      { id: 3, customerName: 'ａｌｉｃｅ' },
    ];
    assert.deepEqual(filterAvailableCustomerCandidates(candidates, multi, 2), ['李四', '王五']);
    assert.deepEqual(filterAvailableCustomerCandidates(candidates, multi, 1), ['张三', '李四', '王五']);
  });

  test('ManagedTaskEditor multi-customer mode copies existing task pool, decouples new products, strips server image paths, and builds atomic batch drafts', () => {
    const alloc = makeAllocator(900);
    const localFile = makePngFile(77);
    const primaryProduct = {
      itemName: '新刊画集',
      referencePrice: '1500',
      maxPrice: '2000',
      quantity: '2',
      productImages: ['existing/server/path.webp', localFile] as (string | File)[],
      productImagesHd: false,
    };
    const initialAppended: ManagedAppendedProduct[] = [];
    const baseState = buildManagedTaskMultiCustomerState({
      primaryCustomerName: '张三',
      primaryPriority: 'high',
      primaryOrderNote: '张三私有备注',
      primaryProduct,
      appended: initialAppended,
      extraCustomers: [],
      focusedCustomerId: PRIMARY_CUSTOMER_SLOT_ID,
    });

    // Click + to add Customer 2 -> copies Product 0 quantity (2) and priority ('high'), clears orderNote & cap
    const added1 = appendManagedExtraCustomer(baseState, alloc);
    assert.equal(added1.extraCustomers.length, 1);
    const c2Id = added1.focusedCustomerId;
    const c2 = added1.extraCustomers[0]!;
    assert.equal(c2.priority, 'high');
    assert.equal(c2.orderNote, '');
    assert.equal(c2.selections[PRIMARY_PRODUCT_ID]?.checked, true);
    assert.equal(c2.selections[PRIMARY_PRODUCT_ID]?.quantity, '2');
    assert.equal(c2.selections[PRIMARY_PRODUCT_ID]?.cap, '');

    // Add a new shared product while focused on Customer 2 -> checked ONLY for Customer 2 (post-add decoupling)
    const withNewProduct = appendManagedSharedProduct(initialAppended, added1.extraCustomers, c2Id, 1);
    assert.equal(withNewProduct.appended[0]!.checkedForPrimary, false);
    assert.equal(withNewProduct.extraCustomers[0]!.selections[1]?.checked, true);
    withNewProduct.appended[0]!.itemName = '限定徽章';
    withNewProduct.appended[0]!.referencePrice = '500';
    withNewProduct.extraCustomers[0]!.customerName = '李四';

    // Add Customer 3 from Customer 2 -> copies both Product 0 and appended Product 1
    const state2 = buildManagedTaskMultiCustomerState({
      primaryCustomerName: '张三',
      primaryPriority: 'high',
      primaryOrderNote: '张三私有备注',
      primaryProduct,
      appended: withNewProduct.appended,
      extraCustomers: withNewProduct.extraCustomers,
      focusedCustomerId: c2Id,
    });
    const added2 = appendManagedExtraCustomer(state2, alloc);
    const c3 = added2.extraCustomers[1]!;
    c3.customerName = '王五';
    assert.equal(c3.selections[PRIMARY_PRODUCT_ID]?.checked, true);
    assert.equal(c3.selections[1]?.checked, true);

    // Exclude already-selected customers when focused on Customer 3
    const state3 = buildManagedTaskMultiCustomerState({
      primaryCustomerName: '张三',
      primaryPriority: 'high',
      primaryOrderNote: '张三私有备注',
      primaryProduct,
      appended: withNewProduct.appended,
      extraCustomers: added2.extraCustomers,
      focusedCustomerId: c3.id,
    });
    assert.deepEqual(
      filterAvailableCustomerCandidates(['张三', '李四', '王五', '赵六'], state3.customers, c3.id),
      ['王五', '赵六'],
    );

    // Build entry draft: 2 extra customers (primary had no checked appended item) -> atomic customers[2], strips server string path!
    const draft = buildManagedTaskEntryDraft({
      boothId: 'booth-1',
      primaryCustomerName: '张三',
      primaryPriority: 'high',
      primaryProduct,
      appended: withNewProduct.appended,
      extraCustomers: added2.extraCustomers,
      requireTaskProducts: true,
      priorityMode: 'three_tier',
    });
    assert.ok(draft?.customers);
    assert.equal(draft.customers.length, 2);
    assert.equal(draft.customers[0]!.customerName, '李四');
    assert.equal(draft.customers[0]!.items.length, 2);
    assert.deepEqual(draft.customers[0]!.items[0]!.productImages, [localFile]);
    assert.equal(draft.customers[1]!.customerName, '王五');
    assert.deepEqual(draft.customers[1]!.items[0]!.productImages, [localFile]);

    // Removing all extra customers cleans up extra-only unchecked appended products and returns to primary focus
    const afterRemoveOne = removeManagedExtraCustomer(added2.extraCustomers, withNewProduct.appended, c3.id, c3.id);
    assert.equal(afterRemoveOne.extraCustomers.length, 1);
    assert.equal(afterRemoveOne.appended.length, 1);
    const afterRemoveAll = removeManagedExtraCustomer(afterRemoveOne.extraCustomers, afterRemoveOne.appended, c2Id, c2Id);
    assert.equal(afterRemoveAll.extraCustomers.length, 0);
    assert.equal(afterRemoveAll.focusedCustomerId, PRIMARY_CUSTOMER_SLOT_ID);
    assert.equal(afterRemoveAll.appended.length, 0);

    assert.equal(managedTaskSubmitLabel(false, 0, 2), '添加 2 位客户');
    assert.equal(managedTaskSubmitLabel(true, 0, 2), '保存并添加 2 位客户');
  });

  test('ManagedTaskEditor single productless extra customer synthesizes blank item and preserves orderNote through createTaskEntryWriter', async () => {
    const f = createWriterFixture();
    const noteImg = makePngFile(88);
    const draft = buildManagedTaskEntryDraft({
      boothId: f.boothId,
      primaryCustomerName: '张三',
      primaryPriority: 'normal',
      primaryProduct: { itemName: '', referencePrice: '', maxPrice: '', quantity: '1', productImages: [] },
      appended: [],
      extraCustomers: [{
        id: 2,
        customerName: '李四',
        priority: 'high',
        orderNote: '纯摊位请帮忙看看现场限定',
        orderPictures: [{ id: 1, file: noteImg }],
        orderNoteImagesHd: false,
        selections: { [PRIMARY_PRODUCT_ID]: { checked: false, quantity: '1', cap: '' } },
      }],
      requireTaskProducts: false,
      priorityMode: 'three_tier',
    });
    assert.ok(draft);
    assert.equal(draft.customers, undefined);
    assert.equal(draft.items.length, 1);
    assert.equal(draft.items[0]!.name, '');
    assert.equal(draft.orderNote?.text, '纯摊位请帮忙看看现场限定');

    const save = createTaskEntryWriter(f.scope);
    const taskIds = await f.runWithMockFetch(() => save(draft, new AbortController().signal));
    assert.equal(taskIds.length, 1);
    assert.equal(f.getPutCount(), 1);
    const cmd = f.rpcCalls[0]!.command as { items: Array<{ name: string; orderNote?: { text: string; images: string[] } }> };
    assert.equal(cmd.items.length, 1);
    assert.equal(cmd.items[0]!.name, '');
    assert.equal(cmd.items[0]!.orderNote?.text, '纯摊位请帮忙看看现场限定');
    assert.equal(cmd.items[0]!.orderNote?.images.length, 1);
  });
});

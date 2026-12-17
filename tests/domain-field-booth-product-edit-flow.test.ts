import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Table } from 'dexie';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createBoothProductEditSession } from '../src/components/useBoothProductEdits.ts';
import { useBoothProductInputs } from '../src/components/useBoothProductInputs.ts';
import { type CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { FieldWriteRejectedError, type FieldTaskState } from '../src/lib/field-operations.ts';
import { fieldBoothProductGroups, groupFieldBoothTodos } from '../src/lib/field-booth-todos.ts';
import { boothAmountInput, boothProductSummary, boothPurchaseSubmission, boothWorkingProductBounds, editBoothProduct,
  fromBoothSubmission, initialBoothPurchaseInput, MAX_FIELD_PRODUCT_QUANTITY, migrateBoothPurchaseInput, productLineTotal, productQuantityInput,
  stepBoothProductQuantity, withBoothProductEdits } from '../src/lib/field-booth-purchase-draft.ts';
import { allocateBoothPurchase, prepareBoothPurchasePayload, saveBoothPurchase, type BoothProductEdit, type BoothPurchaseDraft } from '../src/lib/field-booth-purchase.ts';
import { blockedProductEdits, projectedBoothProductEdits, type ProductEditEntry } from '../src/lib/field-booth-product-outbox.ts';

const rows: CloudDemandTask[] = ['A', 'B', 'C'].map((customer, index) => ({
  taskId:customer, requestId:customer, eventMapId:'map', eventBoothId:'booth', boothCode:'A-01', eventDay:'2026-11-18',
  venueName:'会场', hallName:'展厅', customerRef:customer, customerName:customer, itemName:index === 2 ? '徽章' : '场刊', quantityRequested:1,
  unitLabel:'件', referenceUnitPriceMinor:index === 2 ? 700 : 500, maxUnitPriceMinor:null, priority:'normal', note:null,
  boothCustomerNote:null, boothURL:null, executionStatus:'assigned', resultStatus:'not_recorded',
}));
const [group] = groupFieldBoothTodos(rows);
const products = fieldBoothProductGroups(rows);
const book = products[0].key;
const states = new Map<string,FieldTaskState>(rows.map(row => [row.taskId,{
  taskId:row.taskId, version:'1', executionStatus:'assigned', resultStatus:'not_recorded', provisional:null, purchase:null,
}]));
const versions = { A:'1', B:'1', C:'1' };
function change(id:string, field:ProductEditEntry['field'], value:number | null, parent:string | null = null): ProductEditEntry {
  return { operationId:id, key:book, groupId:group.id, anchorTaskId:'A', scope:'scope', field, value,
    expectedRevision:parent, versions, created:1000 };
}

test('blur revisions project a pooled count and a changed price into one receipt without modifying the orders or completion flags', () => {
  const adjustments = [change('new-price','price',700),change('new-count','quantity',1)];
  const shared = projectedBoothProductEdits(group,states,adjustments);
  const original = initialBoothPurchaseInput(rows,products,states,versions);
  const summary = withBoothProductEdits(original,products,shared);
  const receipt = boothPurchaseSubmission(summary,products);
  assert.equal(receipt.outcome,'partial');
  assert.deepEqual(receipt.products.map(item => [item.key,item.quantity,item.actualUnitPriceMinor]), [
    [book,1,700],[products[1].key,1,700],
  ]);
  assert.equal(receipt.amountMinor,1400);
  // The other item with an original price of 700 remains a distinct group even after the actual prices agree.
  assert.deepEqual(products.map(item => [item.unitPriceMinor,item.quantity]),[[500,2],[700,1]]);
  assert.ok([...states.values()].every(row => row.purchase === null && row.executionStatus === 'assigned'));
  assert.equal(withBoothProductEdits(summary,products,shared),summary);
  assert.equal(original.outcome,'purchased');
});

test('boothProductSummary combined quantity has exact {price,quantity} shape; boothWorkingProductBounds tracks working quantity and max', () => {
  const allRows: CloudDemandTask[] = ['P', 'Q', 'R', 'S', 'T'].map(customer => ({
    taskId: customer, requestId: customer, eventMapId: 'map', eventBoothId: 'boothX', boothCode: 'X-01',
    eventDay: '2026-11-18', venueName: '会场', hallName: '展厅', customerRef: customer, customerName: customer,
    itemName: '画册', quantityRequested: 1, unitLabel: '册', referenceUnitPriceMinor: 800, maxUnitPriceMinor: null,
    priority: 'normal', note: null, boothCustomerNote: null, boothURL: null,
    executionStatus: 'assigned', resultStatus: 'not_recorded',
  }));
  const albumKey = fieldBoothProductGroups(allRows)[0].key;
  const baseState = (taskId: string): FieldTaskState => ({
    taskId, version: '1', executionStatus: 'assigned', resultStatus: 'not_recorded', provisional: null, purchase: null,
  });
  const boughtState = (taskId: string): FieldTaskState => ({
    ...baseState(taskId), executionStatus: 'done', resultStatus: 'purchased',
    purchase: { id: 'pur-' + taskId, quantity: 1, unitPriceMinor: 800, amountMinor: 800, note: '', resultStatus: 'purchased', recordedBy: 'user', recordedAt: '2026-11-18T00:00:00Z' },
  });
  const allStates = new Map<string, FieldTaskState>(allRows.map(row => [row.taskId, baseState(row.taskId)]));
  allStates.set('P', boughtState('P'));
  allStates.set('Q', boughtState('Q'));
  const workingRows = allRows.filter(row => ['R', 'S', 'T'].includes(row.taskId));

  // 2 bought (P, Q) + 3 open (R, S, T) = 5 combined; exact {price,quantity} shape
  const noEdits = new Map<string, BoothProductEdit>();
  const summary1 = boothProductSummary(allRows, workingRows, allStates, noEdits);
  assert.deepEqual(summary1.get(albumKey), { price: 800, quantity: 5 });
  const bounds1 = boothWorkingProductBounds(workingRows, allStates, noEdits);
  assert.deepEqual(bounds1.get(albumKey), { quantity: 3, max: MAX_FIELD_PRODUCT_QUANTITY });

  // Editing the working rows keeps the two previously bought copies.
  const withEdit = new Map<string, BoothProductEdit>([[albumKey, { key: albumKey, quantity: 2, quantityRevision: 'rev1' }]]);
  const summary2 = boothProductSummary(allRows, workingRows, allStates, withEdit);
  assert.deepEqual(summary2.get(albumKey), { price: 800, quantity: 4 });
  const bounds2 = boothWorkingProductBounds(workingRows, allStates, withEdit);
  assert.deepEqual(bounds2.get(albumKey), { quantity: 2, max: MAX_FIELD_PRODUCT_QUANTITY });
  const excess = new Map([[albumKey, { key: albumKey, quantity: 1_000_000, quantityRevision: 'rev2' }]]);
  assert.deepEqual(boothWorkingProductBounds(workingRows, allStates, excess).get(albumKey),
    { quantity: 1_000_000, max: 1_000_000 });
  assert.deepEqual(boothProductSummary(allRows, workingRows, allStates, excess).get(albumKey),
    { price: 800, quantity: 1_000_002 });
});

test('quantity edits and restored drafts preserve excess through status changes and update the paid total', () => {
  const [first, second] = products;
  const initial = initialBoothPurchaseInput(rows, products, states, versions);
  const over = editBoothProduct(initial, products, first.key, 'quantity', '３');
  assert.equal(over.outcome, 'purchased');
  assert.equal(productLineTotal(over, first), 1500);
  assert.equal(boothAmountInput(over, products), '2200');
  const mixed = editBoothProduct(over, products, second.key, 'quantity', '0');
  assert.equal(mixed.outcome, 'partial');
  assert.equal(boothPurchaseSubmission(mixed, products).amountMinor, 1500);
  const full = { ...mixed, outcome: 'purchased' as const };
  const receipt = boothPurchaseSubmission(full, products);
  assert.deepEqual(receipt.products.map(p => p.quantity), [3, 1]);
  assert.equal(receipt.amountMinor, 2200);
  const restored = fromBoothSubmission(receipt, versions, 'retry');
  assert.equal(productQuantityInput(restored, first), '3');
  assert.equal(boothPurchaseSubmission(restored, products).amountMinor, 2200);
  assert.equal(productQuantityInput({ ...restored, outcome: 'unavailable' }, first), '0');
  const backAtDemand = editBoothProduct(restored, products, first.key, 'quantity', '2');
  assert.equal(backAtDemand.outcome, 'purchased');
  assert.equal(boothPurchaseSubmission(backAtDemand, products).amountMinor, 1700);
  const atLimit = editBoothProduct(initial, products, first.key, 'quantity', '1000000');
  assert.equal(boothPurchaseSubmission(atLimit, products).products[0].quantity, 1_000_000);
  const beyondLimit = editBoothProduct(atLimit, products, first.key, 'quantity', '1000001');
  assert.throws(() => boothPurchaseSubmission(beyondLimit, products), /1000000/);
});

test('individual legacy purchases with offsetting shortages and excess retain their partial outcome', () => {
  const recorded = new Map(states);
  for (const [id, quantity] of [['A', 3], ['B', 0], ['C', 0]] as const) {
    const status = quantity ? 'purchased' : 'unavailable';
    recorded.set(id, { ...states.get(id)!, executionStatus: 'done', resultStatus: status,
      purchase: { id, quantity, unitPriceMinor: 500, amountMinor: quantity * 500, resultStatus: status,
        note: '', recordedBy: 'buyer', recordedAt: '2026-11-18' } });
  }
  const input = initialBoothPurchaseInput(rows, products, recorded, versions);
  assert.equal(input.outcome, 'partial');
  assert.deepEqual(boothPurchaseSubmission(input, products).products.map(product => product.quantity), [3, 0]);
});

test('the cloud writer sends excess quantities and keeps the original allocation payload for zero unallocated copies', async () => {
  const args: Record<string, unknown>[] = [];
  const scope = { userId: '00000000-0000-4000-8000-000000000001', teamId: 'team', eventId: 'event' };
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: scope.userId }, access_token: 'fixture' } } }) },
    rpc(_name: string, payload: Record<string, unknown>) {
      args.push(payload);
      return { setHeader: () => ({ abortSignal: async () => ({ data: { revision: '2', purchaseIds: [] } }) }) };
    },
  } as unknown as SupabaseClient;
  const signal = new AbortController().signal;
  const initial = initialBoothPurchaseInput(rows, products, states, versions);
  const excess = editBoothProduct(initial, products, book, 'quantity', '1000000');
  const draft = boothPurchaseSubmission(excess, products);
  await saveBoothPurchase(client, scope, 'record', rows, states, draft, signal);
  const record = args[0].p_record as { amountMinor: number; products: { quantity: number; amountMinor: number }[] };
  assert.equal(record.amountMinor, 500_000_700);
  assert.deepEqual(record.products.map(line => [line.quantity, line.amountMinor]), [[1_000_000, 500_000_000], [1, 700]]);
  const aboveLimit = { ...draft, products: [{ ...draft.products[0], quantity: 1_000_001 }, draft.products[1]] };
  await assert.rejects(saveBoothPurchase(client, scope, 'invalid', rows, states, aboveLimit, signal), /实际购买数/);
  const allocation = { id: 'receipt', revision: '1', eventDay: null, boothCode: 'A-01', note: '', amountMinor: null, products: [] };
  const counts = { A: 3, B: 1 };
  await allocateBoothPurchase(client, scope, 'allocate', allocation, counts, signal);
  await allocateBoothPurchase(client, scope, 'allocate', allocation, counts, signal, { book: 0 });
  assert.deepEqual(args[1], args[2]);
  assert.equal(Object.hasOwn(args[1], 'p_unallocated'), false);
  await allocateBoothPurchase(client, scope, 'allocate', allocation, counts, signal, { book: 2 });
  assert.deepEqual(args[3], { ...args[1], p_unallocated: { book: 2 } });
});

test('a persisted purchase retries the exact RPC and attachment paths after the anchor, grouping and draft change', async () => {
  const scope = { teamId: 'team', eventId: 'event', userId: crypto.randomUUID() };
  const file = new File([Uint8Array.of(137,80,78,71,13,10,26,10,0,0,0,0,73,68,65,84)], 'note.png', { type: 'image/png' });
  const revision = { [book]: { quantityRevision: 'q1' } };
  const draft: BoothPurchaseDraft = { outcome: 'partial', amountMinor: 1200, amountSource: 'manual', note: 'original',
    products: products.map(product => ({ key: product.key, quantity: 1, actualUnitPriceMinor: product.unitPriceMinor })),
    images: [{ id: 'photo', file }], productEditRevisions: revision };
  const payload = prepareBoothPurchasePayload(scope, rows, states, draft);
  const persisted = structuredClone(payload);
  const expectedPath = 'team/event/A/' + scope.userId + '-photo';
  assert.deepEqual(payload.record.imagePaths, [expectedPath]);
  assert.equal(payload.anchorTaskId, 'A');
  const uploads: string[] = [], requests: string[] = [];
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: scope.userId }, access_token: 'fixture' } } }) },
    storage: { url: 'https://example.test/storage/v1', fetch: async (url: string) => {
      uploads.push(url);
      return new Response(null, { status: uploads.length === 1 ? 200 : 409 });
    } },
    rpc(name: string, args: unknown) {
      assert.equal(name, 'record_field_booth_purchase');
      requests.push(JSON.stringify(args));
      return { setHeader: () => ({ abortSignal: async () => {
        if (requests.length === 1) throw new Error('lost acknowledgement');
        return { data: { revision: '2', purchaseIds: [] } };
      } }) };
    },
  } as unknown as SupabaseClient;
  const signal = new AbortController().signal;
  await assert.rejects(saveBoothPurchase(client, scope, 'original-op', rows, states, draft, signal, payload), /lost acknowledgement/);
  revision[book].quantityRevision = 'q2';
  assert.deepEqual(payload, persisted);
  const changedRows = [{ ...rows[1], taskVersion: '7', itemName: 'renamed' }];
  const changedDraft = { ...draft, note: 'changed', products: [], images: [{ id: 'changed', file }] };
  await saveBoothPurchase(client, scope, 'original-op', changedRows, new Map(), changedDraft, signal, persisted);
  assert.equal(requests.length, 2);
  assert.equal(requests[1], requests[0]);
  const replay = JSON.parse(requests[1]);
  assert.equal(replay.p_anchor_task_id, persisted.anchorTaskId);
  assert.deepEqual(replay.p_record, persisted.record);
  assert.deepEqual(uploads, Array(2).fill('https://example.test/storage/v1/object/stallrun-booth-notes/' + expectedPath));
});

test('unprepared split or duplicate keys are rejected before sending and the old split draft reopens for review', async () => {
  const scope = { teamId: 'team', eventId: 'event', userId: crypto.randomUUID() };
  const working = [rows[0], { ...rows[1], referenceUnitPriceMinor: null }];
  const merged = fieldBoothProductGroups(working);
  const [product] = merged;
  const legacy: BoothPurchaseDraft = { outcome: 'purchased', amountMinor: 3300, amountSource: 'products', note: 'old', images: [],
    products: [{ key: product.key, quantity: 3, actualUnitPriceMinor: 500 },
      { key: '["场刊",null,"件"]', quantity: 3, actualUnitPriceMinor: 600 }],
    productEditRevisions: { [product.key]: { quantityRevision: 'only-half' } },
  };
  const isGroupRejection = (error: unknown) => error instanceof FieldWriteRejectedError && error.message.includes('商品分组已更新');
  for (const overrides of [legacy.products, [legacy.products[1]], [legacy.products[0], legacy.products[0]]]) {
    const draft = { ...legacy, products: overrides };
    assert.throws(() => prepareBoothPurchasePayload(scope, working, states, draft), isGroupRejection);
    await assert.rejects(saveBoothPurchase({} as SupabaseClient, scope, 'old-op', working, states, draft, new AbortController().signal), isGroupRejection);
  }
  const restored = fromBoothSubmission(legacy, versions, 'old-op', merged);
  assert.equal(restored.restoredOperationId, 'old-op');
  assert.equal(restored.amount, '3300');
  assert.equal(restored.amountSource, 'manual');
  assert.deepEqual(restored.counts, { [product.key]: '6' });
  assert.deepEqual(restored.unitPrices, { [product.key]: '' });
  assert.equal(restored.productEditRevisions, undefined);
  assert.deepEqual(boothPurchaseSubmission(restored, merged).products, [{ key: product.key, quantity: 6, actualUnitPriceMinor: null }]);
  assert.equal(boothPurchaseSubmission(restored, merged).amountMinor, 3300);
});

test('in-flight retries preserve field ordering and obsolete revisions never overwrite a newer shared value or receipt', () => {
  const first = change('z-first','price',null);
  const second = change('a-second','price',0,first.operationId);
  const quantity = change('q','quantity',0);
  // Same timestamps even in reverse order, e.g. after tab reload.
  const edits = [second, quantity, first];
  assert.deepEqual(projectedBoothProductEdits(group,states,edits).get(book), {
    key:book, priceRevision:'a-second', actualUnitPriceMinor:0, quantityRevision:'q', quantity:0,
  });
  assert.deepEqual(projectedBoothProductEdits(group,states,[first]).get(book)?.actualUnitPriceMinor,null);
  const newer = new Map(states);
  newer.set('A',{ ...states.get('A')!, boothProductEdit:{ key:book,actualUnitPriceMinor:480,priceRevision:'peer-version' } });
  const interleaved = projectedBoothProductEdits(group,newer,edits).get(book);
  assert.equal(interleaved?.actualUnitPriceMinor,480);
  assert.equal(interleaved?.quantity,0);
  const afterPurchase = new Map(states);
  afterPurchase.set('C',{ ...states.get('C')!, version:'2',executionStatus:'done' });
  assert.equal(projectedBoothProductEdits(group,afterPurchase,edits).size,0);
  const conflict = { ...first, rejected:'已变更' };
  assert.deepEqual([...blockedProductEdits([second,quantity,conflict])].sort(),['a-second','z-first']);
});

function productEditSession(t: TestContext, options: {
  restored?: ProductEditEntry; rejectExcess?: boolean; failedReads?: number; deniedStorage?: boolean;
} = {}) {
  const browser = Object.assign(new EventTarget(), { setInterval, clearInterval });
  const network = { onLine: true };
  const restoreGlobals: (() => void)[] = [];
  for (const [key, value] of Object.entries({ window: browser, document: new EventTarget(), navigator: network })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    restoreGlobals.push(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const rowsOnDisk = new Map<string, ProductEditEntry>();
  if (options.restored) rowsOnDisk.set(options.restored.operationId, options.restored);
  let readAttempts = 0;
  function checkStorage() { if (options.deniedStorage) throw new DOMException('IndexedDB unavailable', 'SecurityError'); }
  const store = {
    where: () => ({ equals: () => ({ toArray: async () => {
      checkStorage();
      if (readAttempts++ < (options.failedReads ?? 0)) throw new Error('disk busy');
      return [...rowsOnDisk.values()];
    } }) }),
    add: async (entry: ProductEditEntry) => { checkStorage(); rowsOnDisk.set(entry.operationId, entry); },
    delete: async (id: string) => { rowsOnDisk.delete(id); },
    bulkDelete: async (ids: string[]) => { for (const id of ids) rowsOnDisk.delete(id); },
    // Leave the old disk row behind on purpose. A stale disk read must never reinstate a rejected edit.
    update: () => { throw new Error('storage unavailable'); },
  } as unknown as Table<ProductEditEntry, string>;
  const scope = { projectRef: 'test', teamId: 'team', eventId: 'event', userId: '00000000-0000-4000-8000-000000000001' };
  const calls: { id: string; field: 'price' | 'quantity'; value: number; parent: string | null }[] = [];
  const revisions = { quantity: null, price: null } as Record<'price' | 'quantity', string | null>;
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: scope.userId }, access_token: 'fixture' } } }) },
    rpc(name: string, args: { p_operation_id: string; p_field: 'price' | 'quantity'; p_value: number; p_expected_revision: string | null }) {
      assert.equal(name, 'save_field_booth_product_edit');
      const { p_operation_id: id, p_field: field, p_value: value, p_expected_revision: parent } = args;
      calls.push({ id, field, value, parent });
      const error = field === 'quantity' && options.rejectExcess && value > products[0].quantity
        ? { code: '22023', message: 'Invalid quantity.' }
        : revisions[field] !== parent ? { code: 'PT409', message: 'Product field changed.' } : null;
      if (!error) revisions[field] = id;
      return { setHeader: () => ({ abortSignal: async () => ({
        data: error ? null : { key: book, [field + 'Revision']: id }, error,
      }) }) };
    },
  } as unknown as SupabaseClient;
  let hydrated!: () => void;
  const ready = new Promise<void>(resolve => { hydrated = resolve; });
  const session = createBoothProductEditSession('scope', client, scope, () => {}, hydrated, store);
  t.after(() => {
    session.close();
    for (const restore of restoreGlobals) restore();
  });
  const current = () => session.forGroup(group, states).get(book);
  const baseline = initialBoothPurchaseInput(rows, products, states, versions);
  function step(delta: -1 | 1) {
    const next = stepBoothProductQuantity(baseline, products, book, delta, session.forGroup(group, states),
      (value, revision) => session.save(group, versions, book, 'quantity', value, revision));
    const operation = next?.productEditRevisions?.[book]?.quantityRevision;
    assert.ok(operation);
    return operation;
  }
  return { session, ready, current, step, calls, rowsOnDisk, network };
}

test('a real product edit session hydrates first, then serializes rapid over-purchase taps against the preceding operation', async t => {
  const requested = products[0].quantity;
  const restored = change('restored', 'quantity', requested);
  const { session, ready, step, current, calls, rowsOnDisk } = productEditSession(t, { restored });
  assert.equal(session.ready, false);
  assert.throws(() => step(1), /读取本机商品修改/);
  await ready;
  assert.equal(session.ready, true);
  const first = step(1);
  const second = step(1);
  assert.equal(current()?.quantity, requested + 2);
  const third = step(-1);
  await session.flush(group);
  assert.deepEqual(calls.map(({ id, value, parent }) => [id, value, parent]), [
    [restored.operationId, requested, null], [first, requested + 1, restored.operationId],
    [second, requested + 2, first], [third, requested + 1, second],
  ]);
  assert.equal(current()?.quantityRevision, third);
  assert.equal(session.status(group), undefined);
  assert.equal(rowsOnDisk.size, 0);
});

test('an old server quantity rejection rolls back its whole chain; retry discards it and a fresh edit uses the shared revision', async t => {
  const { session, ready, step, current, calls, rowsOnDisk } = productEditSession(t, { rejectExcess: true });
  await ready;
  const rejected = step(1);
  const dependent = step(1);
  const price = session.save(group, versions, book, 'price', 600, null);
  await assert.rejects(session.flush(group), /服务器未接受这项实购数量/);
  assert.deepEqual(calls.map(call => call.id), [rejected, price]);
  assert.deepEqual([...rowsOnDisk.keys()], [rejected, dependent]);
  assert.deepEqual(current(), { key: book, actualUnitPriceMinor: 600, priceRevision: price });
  assert.match(session.status(group)!, /服务器未接受这项实购数量/);
  await session.retry(group);
  await session.flush(group);
  assert.equal(rowsOnDisk.size, 0);
  assert.equal(session.status(group), undefined);
  const fresh = step(-1);
  await session.flush(group);
  assert.deepEqual(calls.map(call => call.id), [rejected, price, fresh]);
  assert.deepEqual(calls.at(-1), { id: fresh, field: 'quantity', value: products[0].quantity - 1, parent: null });
  assert.equal(current()?.priceRevision, price);
  assert.equal(current()?.quantityRevision, fresh);
});

test('quantity taps resume after retry discards a typed conflict while an unrelated price stays offline', async t => {
  const { session, ready, current, network, rowsOnDisk } = productEditSession(t);
  await ready;
  const baseline = initialBoothPurchaseInput(rows, products, states, versions);
  const errors: string[] = [];
  let controls!: ReturnType<typeof useBoothProductInputs>;
  renderToStaticMarkup(createElement(function ProductInputs() {
    controls = useBoothProductInputs({
      products, baseline, source: baseline, applyEdits: true, productEditsReady: true,
      getProductEdits: () => session.forGroup(group, states), hasPendingEdit: session.hasPendingEdit,
      onProductEdit: (key, field, value, revision) => session.save(group, versions, key, field, value, revision),
      onApply() {}, onError(message) { if (message) errors.push(message); },
    });
    return null;
  }));
  controls.focusProduct(book, 'quantity', String(products[0].quantity));
  controls.changeProduct(book, 'quantity', '8');
  const peer = session.save(group, versions, book, 'quantity', 5, null);
  await session.flush(group);
  controls.commitProduct();
  await assert.rejects(session.flush(group), /请核对最新记录/);

  network.onLine = false;
  const price = session.save(group, versions, book, 'price', 600, null);
  controls.stepProductQuantity(book, 1);
  assert.deepEqual(errors, ['商品数量已在别处更新，请核对后再调整。']);
  await session.retry(group);
  await assert.rejects(session.flush(group), /联网后自动同步/);
  assert.deepEqual([...rowsOnDisk.keys()], [price]);

  controls.stepProductQuantity(book, 1);
  assert.equal(current()?.quantity, 6);
  const plus = current()!.quantityRevision;
  controls.stepProductQuantity(book, -1);
  assert.equal(current()?.quantity, 5);
  await assert.rejects(session.flush(group), /联网后自动同步/);
  assert.deepEqual([...rowsOnDisk.values()].map(edit => [edit.field, edit.value, edit.expectedRevision]), [
    ['price', 600, null], ['quantity', 6, peer], ['quantity', 5, plus],
  ]);
});

test('retrying a failed initial outbox read recovers the pending revision before allowing new quantity edits', async t => {
  const restored = change('restored', 'quantity', products[0].quantity + 1);
  const { session, ready, step, calls } = productEditSession(t, { restored, failedReads: 1 });
  await ready;
  assert.equal(session.ready, false);
  assert.match(session.status(group)!, /暂时无法读取本机商品修改/);
  assert.throws(() => step(1), /读取本机商品修改/);
  await session.retry(group);
  assert.equal(session.ready, true);
  const next = step(1);
  await session.flush(group);
  assert.deepEqual(calls.at(-1), { id: next, field: 'quantity', value: products[0].quantity + 2, parent: restored.operationId });
});

test('retrying an outbox read shows a recovered rejection and keeps its chain until the next retry', async t => {
  const rejected = { ...change('rejected', 'quantity', 8), rejected: '商品数量已在别处更新。' };
  const dependent = change('dependent', 'quantity', 9, rejected.operationId);
  const { session, ready, calls, rowsOnDisk } = productEditSession(t, { restored: rejected, failedReads: 1 });
  rowsOnDisk.set(dependent.operationId, dependent);
  await ready;
  assert.match(session.status(group)!, /暂时无法读取本机商品修改/);

  await session.retry(group);
  assert.equal(session.ready, true);
  assert.equal(session.status(group), rejected.rejected);
  assert.deepEqual([...rowsOnDisk.values()], [rejected, dependent]);
  await assert.rejects(session.flush(group), { message: rejected.rejected });

  await session.retry(group);
  await session.flush(group);
  assert.equal(session.status(group), undefined);
  assert.equal(rowsOnDisk.size, 0);
  assert.deepEqual(calls, []);
});

test('an online wake clears read errors for every group and reveals their recovered rejections', async t => {
  const other = { ...group, id: 'other' };
  const rejected = { ...change('rejected', 'quantity', 8), rejected: '商品数量已在别处更新。' };
  const otherRejected = { ...change('other-price', 'price', 500), groupId: other.id, rejected: '单价已在别处更新。' };
  const { session, ready, calls, rowsOnDisk } = productEditSession(t, { restored: rejected, failedReads: 3 });
  rowsOnDisk.set(otherRejected.operationId, otherRejected);
  await ready;
  for (const booth of [group, other]) {
    await session.retry(booth);
    assert.match(session.status(booth)!, /暂时无法读取本机商品修改/);
  }

  window.dispatchEvent(new Event('online'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(session.ready, true);
  assert.equal(session.status(group), rejected.rejected);
  assert.equal(session.status(other), otherRejected.rejected);
  assert.deepEqual(calls, []);
});

test('a successful read retry sends pending edits while leaving a rejected group available for review', async t => {
  const rejected = { ...change('rejected', 'quantity', 8), rejected: '商品数量已在别处更新。' };
  const other = { ...group, id: 'other' };
  const unsent = { ...change('unsent', 'price', 600), groupId: other.id };
  const { session, ready, calls, rowsOnDisk } = productEditSession(t, { restored: rejected, failedReads: 1 });
  rowsOnDisk.set(unsent.operationId, unsent);
  await ready;
  assert.equal(session.ready, false);

  await session.retry(group);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.map(call => call.id), [unsent.operationId]);
  assert.deepEqual([...rowsOnDisk.values()], [rejected]);
  assert.equal(session.status(group), rejected.rejected);
  assert.equal(session.status(other), undefined);
});

test('with IndexedDB denied the online session can discard a memory-only rejection and save a supported quantity', async t => {
  const { session, ready, step, calls } = productEditSession(t, { deniedStorage: true, rejectExcess: true });
  await ready;
  assert.equal(session.ready, true);
  const rejected = step(1);
  await assert.rejects(session.flush(group), /服务器未接受这项实购数量/);
  await session.retry(group);
  const fresh = step(-1);
  await session.flush(group);
  assert.deepEqual(calls.map(call => [call.id, call.parent]), [[rejected, null], [fresh, null]]);
  assert.equal(session.status(group), undefined);
});

test('persisted local purchase drafts migrate legacy split keys by summing counts and handling price conflicts', () => {
  const splitRows: CloudDemandTask[] = [
    { ...rows[0], taskId: 'A', itemName: 'Book', quantityRequested: 2, referenceUnitPriceMinor: 500 },
    { ...rows[1], taskId: 'B', itemName: 'Book', quantityRequested: 2, referenceUnitPriceMinor: null },
  ];
  const merged = fieldBoothProductGroups(splitRows);
  assert.equal(merged.length, 1);
  const mergedKey = merged[0].key;
  const legacyUnpricedKey = JSON.stringify(['Book', null, '件']);

  const partialDraft = migrateBoothPurchaseInput({
    outcome: 'partial',
    amount: '1100',
    amountSource: 'products',
    note: '现场拆单草稿',
    counts: { [mergedKey]: '1', [legacyUnpricedKey]: '1' },
    unitPrices: { [mergedKey]: '500', [legacyUnpricedKey]: '600' },
    productEditRevisions: { [mergedKey]: { quantityRevision: 'rev-1' } },
    images: [],
    versions: { A: '1', B: '1' },
  }, merged);
  assert.equal(partialDraft.counts[mergedKey], '2');
  assert.equal(partialDraft.unitPrices?.[mergedKey], '');
  assert.equal(partialDraft.amountSource, 'manual');
  assert.equal(partialDraft.amount, '1100');
  assert.equal(partialDraft.productEditRevisions, undefined);
  const submittedPartial = boothPurchaseSubmission(partialDraft, merged);
  assert.deepEqual(submittedPartial.products, [{ key: mergedKey, quantity: 2, actualUnitPriceMinor: null }]);
  assert.equal(submittedPartial.amountMinor, 1100);

  const unanimousInput = {
    outcome: 'purchased' as const,
    amount: '2200',
    amountSource: 'products' as const,
    note: '',
    counts: { [mergedKey]: '2', [legacyUnpricedKey]: '2' },
    unitPrices: { [mergedKey]: '550', [legacyUnpricedKey]: '550' },
    images: [],
    versions: { A: '1', B: '1' },
  };
  const unanimousDraft = migrateBoothPurchaseInput(unanimousInput, merged);
  assert.equal(unanimousDraft.outcome, 'purchased');
  const manualPartial = migrateBoothPurchaseInput({ ...unanimousInput, outcome: 'partial' }, merged);
  assert.equal(manualPartial.outcome, 'partial');
  assert.equal(boothPurchaseSubmission(manualPartial, merged).amountMinor, 2200);
  assert.equal(unanimousDraft.counts[mergedKey], '4');
  assert.equal(unanimousDraft.unitPrices?.[mergedKey], '550');
  assert.equal(unanimousDraft.amountSource, 'products');
  const submittedFull = boothPurchaseSubmission(unanimousDraft, merged);
  assert.deepEqual(submittedFull.products, [{ key: mergedKey, quantity: 4, actualUnitPriceMinor: 550 }]);
  assert.equal(submittedFull.amountMinor, 2200);

  // Already migrated draft returns untouched reference.
  assert.equal(migrateBoothPurchaseInput(unanimousDraft, merged), unanimousDraft);
});

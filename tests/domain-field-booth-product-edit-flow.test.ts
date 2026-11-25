import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { type CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { type FieldTaskState } from '../src/lib/field-operations.ts';
import { fieldBoothProductGroups, groupFieldBoothTodos } from '../src/lib/field-booth-todos.ts';
import { boothAmountInput, boothProductSummary, boothPurchaseSubmission, boothWorkingProductBounds, editBoothProduct,
  fromBoothSubmission, initialBoothPurchaseInput, MAX_FIELD_PRODUCT_QUANTITY, productLineTotal, productQuantityInput,
  withBoothProductEdits } from '../src/lib/field-booth-purchase-draft.ts';
import { allocateBoothPurchase, saveBoothPurchase, type BoothProductEdit } from '../src/lib/field-booth-purchase.ts';
import { blockedProductEdits, projectedBoothProductEdits, type ProductEditEntry } from '../src/lib/field-booth-product-outbox.ts';

const rows: CloudDemandTask[] = ['A', 'B', 'C'].map((customer, index) => ({
  taskId:customer, requestId:customer, eventMapId:'map', eventBoothId:'booth', boothCode:'A-01', eventDay:'2026-11-18',
  venueName:'会场', hallName:'展厅', customerRef:customer, customerName:customer, itemName:'场刊', quantityRequested:1,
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

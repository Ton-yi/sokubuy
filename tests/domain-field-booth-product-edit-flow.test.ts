import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { type FieldTaskState } from '../src/lib/field-operations.ts';
import { fieldBoothProductGroups, groupFieldBoothTodos } from '../src/lib/field-booth-todos.ts';
import { boothProductSummary, boothWorkingProductBounds, boothPurchaseSubmission, initialBoothPurchaseInput, withBoothProductEdits } from '../src/lib/field-booth-purchase-draft.ts';
import type { BoothProductEdit } from '../src/lib/field-booth-purchase.ts';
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
  assert.deepEqual(bounds1.get(albumKey), { quantity: 3, max: 3 });

  // After an edit reducing working quantity to 2: 2+2=4 combined; working quantity=2, max=3
  const withEdit = new Map<string, BoothProductEdit>([[albumKey, { key: albumKey, quantity: 2, quantityRevision: 'rev1' }]]);
  const summary2 = boothProductSummary(allRows, workingRows, allStates, withEdit);
  assert.deepEqual(summary2.get(albumKey), { price: 800, quantity: 4 });
  const bounds2 = boothWorkingProductBounds(workingRows, allStates, withEdit);
  assert.deepEqual(bounds2.get(albumKey), { quantity: 2, max: 3 });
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

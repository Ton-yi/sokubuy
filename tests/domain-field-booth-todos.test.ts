import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boothAmountInput, boothProductSummary, boothPurchaseSubmission, editBoothProduct, fromBoothSubmission, initialBoothPurchaseInput, productLineTotal, productUnitPriceInput, withBoothProductEdits } from '../src/lib/field-booth-purchase-draft.ts';
import type { FieldTaskState } from '../src/lib/field-operations.ts';
import { fieldOrderNotes } from '../src/lib/field-order-notes.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { fieldBoothProductGroups, fieldBoothTodoKey, groupFieldBoothTodos, summarizeFieldBoothTodos } from '../src/lib/field-booth-todos.ts';
import { displayBoothCompletions } from '../src/lib/field-booth-actions.ts';
import { matchesBoothPurchaseFilter } from '../src/lib/field-task-search.ts';

function demand(taskId: string, partial: Partial<CloudDemandTask> = {}): CloudDemandTask {
  return {
    taskId, requestId: 'request-' + taskId, eventMapId: 'map-a', eventBoothId: 'booth-a',
    eventDay: '2026-11-17', boothCode: 'A-08', venueName: '会场', hallName: '东展厅', customerRef: taskId,
    customerName: '客户 ' + taskId, itemName: '场刊', quantityRequested: 1, unitLabel: '件',
    maxUnitPriceMinor: null, referenceUnitPriceMinor: 500, priority: 'normal',
    note: null, boothCustomerNote: null, boothURL: null, executionStatus: 'assigned', resultStatus: 'not_recorded', ...partial,
  };
}

test('checking and reopening a booth keeps its shortage, actual spend and unrelated task progress', () => {
  const rows = [demand('book', { quantityRequested: 3 }), demand('other', { eventBoothId: 'booth-b' })];
  const [group, other] = groupFieldBoothTodos(rows);
  const groups = new Map([[group.id, group], [other.id, other]]);
  const purchase: NonNullable<FieldTaskState['purchase']> = { id: 'receipt', resultStatus: 'partial', quantity: 1,
    unitPriceMinor: 430, amountMinor: 440, note: '另收袋费', recordedBy: 'operator', recordedAt: '2026-11-17' };
  const states = new Map<string, FieldTaskState>([
    ['book', { taskId: 'book', version: '7', executionStatus: 'buying', resultStatus: 'partial', provisional: null, purchase }],
    ['other', { taskId: 'other', version: '9', executionStatus: 'queuing', resultStatus: 'not_recorded', provisional: 'unavailable', purchase: null }],
  ]);
  const attempt = { rows: group.rows, states, target: true, completed: true };
  const toggled = (completed: boolean) => new Map([[group.id, { ...attempt, target: completed, completed }]]);
  const checked = displayBoothCompletions(states, groups, toggled(true));
  const reopened = displayBoothCompletions(checked, groups, toggled(false));
  assert.equal(checked.get('book')?.executionStatus, 'done');
  assert.equal(reopened.get('book')?.executionStatus, 'assigned');
  assert.equal(matchesBoothPurchaseFilter(group, checked, 'pending'), false);
  assert.equal(matchesBoothPurchaseFilter(group, reopened, 'pending'), true);
  for (const display of [checked, reopened]) {
    assert.equal(display.get('book')?.purchase, purchase);
    assert.equal(display.get('other'), states.get('other'));
    assert.equal(matchesBoothPurchaseFilter(group, display, 'partial'), true);
    assert.equal(matchesBoothPurchaseFilter(group, display, 'purchased'), false);
  }
  assert.equal(states.get('book')?.executionStatus, 'buying');
  const provisional = displayBoothCompletions(states, groups, new Map([[other.id, { ...attempt, rows: other.rows }]]));
  assert.deepEqual(provisional.get('other'), { ...states.get('other'), executionStatus: 'done' });
  assert.equal(matchesBoothPurchaseFilter(other, provisional, 'unavailable'), true);
  assert.equal(displayBoothCompletions(states, groups, new Map([[group.id, { ...attempt, rejected: '版本已变更' }]])), states);
  assert.equal(displayBoothCompletions(states, groups, new Map([[group.id, { ...attempt, rows: other.rows }]])), states);
  const teammateReopened = new Map(states);
  teammateReopened.set('book', { ...states.get('book')!, version: '9', executionStatus: 'assigned' });
  const acknowledged = new Map([[group.id, { ...attempt, acknowledged: true }]]);
  assert.equal(displayBoothCompletions(teammateReopened, groups, acknowledged), teammateReopened);
});

test('uses the shared booth identity across customers and preserves independent booths, dates and merged halves', () => {
  const first = demand('first');
  const next = demand('next', { boothName: '月刊小组', quantityRequested: 3 });
  const otherHall = demand('otherHall', { eventMapId: 'map-b', eventBoothId: 'booth-b', hallName: '西展厅', boothName: '月刊小组' });
  const otherDay = demand('otherDay', { eventDay: '2026-11-18' });
  const joined = demand('joined', { eventBoothId: 'joined-ab', boothCode: 'A-08ab', joinedBoothIds: ['booth-a', 'booth-2'] });
  const joinedNext = demand('joinedNext', { eventBoothId: 'joined-ab', boothCode: 'A-08ab', joinedBoothIds: ['booth-a', 'booth-2'] });
  const groups = groupFieldBoothTodos([first, otherHall, next, otherDay, joined, joinedNext]);

  assert.deepEqual(groups.map(({ rows }) => rows.map(row => row.taskId)), [
    ['first', 'next'], ['otherHall'], ['otherDay'], ['joined', 'joinedNext'],
  ]);
  assert.equal(groups[0].task.boothName, '月刊小组');
  assert.equal(groups[0].summary.totalMinor, 2000);
  assert.deepEqual(groups.map(({ id, rows }) => rows.every(row => fieldBoothTodoKey(row) === id)), [true, true, true, true]);
});

test('groups versioned unmapped identities and uses map or complete hall scope for older rows without a booth ID', () => {
  const unknown = { eventBoothId: '', eventMapId: '', boothIsMapped: false };
  const noMap = demand('noMap', { ...unknown, eventBoothId: 'unmapped-day-hall-code' });
  const noMapNext = demand('noMapNext', { ...unknown, eventBoothId: 'unmapped-day-hall-code' });
  const legacy = demand('legacy', { ...unknown, eventDay: null, day: 1, boothCode: ' Ａ－０８ ' });
  const same = demand('same', { ...unknown, eventDay: null, day: 1, boothCode: 'A-08' });
  const otherVenue = demand('otherVenue', { ...unknown, eventDay: null, day: 1, venueName: '另一会场' });
  const anotherDay = demand('anotherDay', { ...unknown, eventDay: null, day: 2 });
  const ambiguous = demand('ambiguous', { ...unknown, hallName: '' });
  const ambiguousNext = demand('ambiguousNext', { ...unknown, hallName: '' });
  const oldMap = demand('oldMap', { ...unknown, eventMapId: 'legacy-map' });
  const oldMapNext = demand('oldMapNext', { ...unknown, eventMapId: 'legacy-map' });
  const anotherMap = demand('anotherMap', { ...unknown, eventMapId: 'another-map' });
  const groups = groupFieldBoothTodos([noMap, noMapNext, legacy, same, otherVenue, anotherDay,
    ambiguous, ambiguousNext, oldMap, oldMapNext, anotherMap]);

  assert.deepEqual(groups.map(({ rows }) => rows.map(row => row.taskId)), [
    ['noMap', 'noMapNext'], ['legacy', 'same'], ['otherVenue'], ['anotherDay'], ['ambiguous'], ['ambiguousNext'],
    ['oldMap', 'oldMapNext'], ['anotherMap'],
  ]);
});

test('consolidates product names across prices and units and excludes conflicts from the priced subtotal', () => {
  const rows = [
    demand('book1', { quantityRequested: 2 }), demand('book2', { quantityRequested: 3 }),
    demand('different-price', { referenceUnitPriceMinor: 600 }), demand('set', { unitLabel: '套' }),
    demand('unknown', { referenceUnitPriceMinor: null, maxUnitPriceMinor: 700 }),
    demand('no-reference', { itemName: '卡片', referenceUnitPriceMinor: undefined, customerDemandId: 'current-demand', maxUnitPriceMinor: 700 }),
    demand('legacy-price', { itemName: '贴纸', referenceUnitPriceMinor: undefined, maxUnitPriceMinor: 350 }),
    demand('free', { itemName: '赠品', referenceUnitPriceMinor: 0 }),
  ];
  const groups = fieldBoothProductGroups(rows);
  assert.deepEqual(groups.map(group => group.rows.map(row => row.taskId)), [
    ['book1', 'book2', 'different-price', 'set', 'unknown'], ['no-reference'], ['legacy-price'], ['free'],
  ]);
  assert.equal(groups[0].key, JSON.stringify(['场刊', null, '件']));
  assert.equal(new Set(groups.map(group => group.key)).size, groups.length);
  const summary = summarizeFieldBoothTodos(rows);
  assert.deepEqual(groups.map(({ key, unitLabel, rows, ...product }) => product), summary.products);
  assert.deepEqual(summary, {
    products: [
      { name: '场刊', normalizedName: '场刊', unitPriceMinor: null, quantity: 8, referencePrices: [500, 600], unpricedRowCount: 1 },
      { name: '卡片', normalizedName: '卡片', unitPriceMinor: null, quantity: 1, referencePrices: [], unpricedRowCount: 1 },
      { name: '贴纸', normalizedName: '贴纸', unitPriceMinor: 350, quantity: 1, referencePrices: [350], unpricedRowCount: 0 },
      { name: '赠品', normalizedName: '赠品', unitPriceMinor: 0, quantity: 1, referencePrices: [0], unpricedRowCount: 0 },
    ],
    quantity: 11,
    pricedSubtotalMinor: 350,
    totalMinor: null,
    unpricedCount: 2,
  });
  assert.equal(summarizeFieldBoothTodos([rows[7]]).totalMinor, 0);
  assert.equal(summarizeFieldBoothTodos([rows[4]]).pricedSubtotalMinor, null);
  assert.equal(summarizeFieldBoothTodos(rows.slice(0, 2)).totalMinor, 2500);
});

test('keeps precise per-product quantities and omits an unsafe aggregate', () => {
  const over = summarizeFieldBoothTodos([
    demand('first', { quantityRequested: Number.MAX_SAFE_INTEGER, referenceUnitPriceMinor: 1 }),
    demand('second', { quantityRequested: 1, referenceUnitPriceMinor: 1 }),
  ]);
  assert.equal(over.quantity, null);
  assert.equal(over.totalMinor, null);
  assert.equal(over.pricedSubtotalMinor, null);
  assert.deepEqual(over.products.map(product => product.quantity), [Number.MAX_SAFE_INTEGER, 1]);
});


test('reopening mixed receipts counts each unallocated product once and preserves legacy purchases', () => {
  const rows = ['one', 'two', 'three'].map(id => demand(id));
  const products = fieldBoothProductGroups(rows);
  const key = products[0].key;
  const oldPurchase: NonNullable<FieldTaskState['purchase']> = {
    id: 'legacy', resultStatus: 'purchased', quantity: 1, unitPriceMinor: 500, amountMinor: 500,
    note: '旧记录', recordedBy: 'operator', recordedAt: '2026-11-17',
  };
  const receipt: NonNullable<FieldTaskState['boothPurchase']> = {
    id: 'receipt', outcome: 'partial', products: [{ key, quantity: 1, amountMinor: 480 }],
    amountMinor: 480, note: '限购', pendingAllocation: true, memberPendingAllocation: true,
  };
  const states = new Map<string, FieldTaskState>(rows.map(row => [row.taskId, {
    taskId: row.taskId, version: '3', executionStatus: 'done', resultStatus: 'purchased',
    provisional: null, purchase: oldPurchase, boothPurchase: row.taskId === 'three' ? undefined : receipt,
  }]));
  const value = initialBoothPurchaseInput(rows, products, states, {});
  assert.equal(value.outcome, 'partial');
  assert.equal(value.counts[key], '2');
  assert.equal(value.amount, '980');
  assert.equal(value.note, '限购\n旧记录');
});

function allocatedSplitReceipt(secondPrice: number, withRequested = true) {
  const rows = [demand('A', { quantityRequested: 2 }), demand('B', { quantityRequested: 2, referenceUnitPriceMinor: null })];
  const keys = [JSON.stringify(['场刊', 500, '件']), 'old opaque member key'];
  const prices = [500, secondPrice];
  const receipt: NonNullable<FieldTaskState['boothPurchase']> = {
    id: 'historical', outcome: 'purchased', amountSource: 'products', amountMinor: 1500 + 3 * secondPrice,
    note: '含两件未分配', pendingAllocation: false, products: keys.map((key, i) => ({
      key, quantity: 3, ...(withRequested && { requestedQuantity: 2 }), actualUnitPriceMinor: prices[i], amountMinor: 3 * prices[i],
    })),
  };
  const states = new Map<string, FieldTaskState>(rows.map((row, i) => [row.taskId, {
    taskId: row.taskId, version: '2', executionStatus: 'done', resultStatus: 'purchased', provisional: null,
    boothPurchase: { ...receipt, memberProductKey: keys[i] },
    purchase: { id: row.taskId, quantity: 2, amountMinor: 2 * prices[i], unitPriceMinor: prices[i],
      resultStatus: 'purchased', note: '', recordedBy: 'buyer', recordedAt: '2026-12-01' },
  }]));
  return { rows, states, receipt };
}

test('reopening and resaving a split receipt retains all six copies and the full payment after four copies were allocated', () => {
  for (const price of [500, 600]) {
    const { rows, states, receipt } = allocatedSplitReceipt(price);
    const products = fieldBoothProductGroups(rows);
    const input = initialBoothPurchaseInput(rows, products, states, {});
    const key = products[0].key;
    assert.deepEqual(input.counts, { [key]: '6' });
    assert.deepEqual(input.unitPrices, { [key]: price === 500 ? '500' : '' });
    assert.equal(input.amountSource, price === 500 ? 'products' : 'manual');
    assert.equal(input.amount, String(receipt.amountMinor));
    const saved = boothPurchaseSubmission(input, products);
    assert.equal(saved.amountMinor, receipt.amountMinor);
    assert.deepEqual(saved.products, [{ key, quantity: 6, actualUnitPriceMinor: price === 500 ? 500 : null }]);
  }
});

test('mixed receipts include surplus only for a fully represented product with requested quantities', () => {
  for (const withRequested of [true, false]) {
    const { rows, states, receipt } = allocatedSplitReceipt(600, withRequested);
    const third = demand('C');
    const member = states.get('A')!;
    states.set('C', { ...member, taskId: 'C', boothPurchase: {
      id: 'later', outcome: 'purchased', note: '再购', amountMinor: 500, pendingAllocation: false,
      products: [{ key: receipt.products[0].key, quantity: 1, requestedQuantity: 1, amountMinor: 500, actualUnitPriceMinor: 500 }],
    }, purchase: { ...member.purchase!, id: 'C', quantity: 1, amountMinor: 500 } });
    const all = [...rows, third];
    const [product] = fieldBoothProductGroups(all);
    const input = initialBoothPurchaseInput(all, [product], states, {});
    assert.equal(input.counts[product.key], withRequested ? '7' : '5');
    assert.equal(input.amount, withRequested ? '3800' : '2700');
    assert.equal(input.amountSource, 'manual');
    assert.equal(input.unitPrices?.[product.key], '');
  }
  const { rows, states, receipt } = allocatedSplitReceipt(500);
  // A newer receipt is also present, but only one of two members of the old line is in this slice.
  const first = states.get('A')!;
  states.set('A', { ...first, boothPurchase: { ...first.boothPurchase!, products: [
    { ...receipt.products[0], requestedQuantity: 4, quantity: 6, amountMinor: 3000 },
  ] } });
  const second = states.get('B')!;
  states.set('B', { ...second, boothPurchase: { ...second.boothPurchase!, id: 'later', products: [receipt.products[1]] } });
  const products = fieldBoothProductGroups(rows);
  const input = initialBoothPurchaseInput(rows, products, states, {});
  assert.equal(input.counts[products[0].key], '5');
  assert.equal(input.amount, '2500');
});


test('observed prices and quantities recalculate the visible total without distributing a manual total back to goods', () => {
  const rows = [demand('first', { quantityRequested: 3 }), demand('second', { itemName: '吊饰', referenceUnitPriceMinor: null })];
  const products = fieldBoothProductGroups(rows);
  let input = initialBoothPurchaseInput(rows, products, new Map(), {});
  const [book, charm] = products;
  assert.equal(productUnitPriceInput(input,book), '500');
  assert.equal(boothAmountInput(input,products), '');
  input = editBoothProduct(input, products, charm.key, 'price', '０');
  assert.equal(boothAmountInput(input, products), '1500');
  input = editBoothProduct(input, products, book.key, 'quantity', '2');
  input = editBoothProduct(input, products, book.key, 'price', '４５０');
  assert.equal(input.outcome, 'partial');
  assert.equal(productLineTotal(input, book), 900);
  input = { ...input, amount: '812', amountSource: 'manual' };
  const saved = boothPurchaseSubmission(input, products);
  assert.equal(saved.amountMinor, 812);
  assert.equal(saved.amountSource, 'manual');
  assert.deepEqual(saved.products.map(({ quantity, actualUnitPriceMinor }) => [quantity, actualUnitPriceMinor]), [[2,450],[1,0]]);
  input = fromBoothSubmission(saved, {});
  assert.equal(boothAmountInput(input,products), '812');
  input = editBoothProduct(input, products, book.key, 'quantity', '1');
  assert.equal(boothAmountInput(input,products), '450');
  input = { ...input, amount: '', amountSource: 'manual' };
  assert.equal(boothPurchaseSubmission(input,products).amountMinor, null);
  input = { ...input, outcome: 'unavailable', amount: '200' };
  assert.equal(boothPurchaseSubmission(input,products).amountMinor, 200);
});


test('keeps customer order notes and shared text distinct even for customers sharing a name', () => {
  const catalog = { url: 'https://example.test/catalog', alt: 'catalog' };
  const imageA = { url: 'https://example.test/a', alt: 'A' };
  const imageB = { url: 'https://example.test/b', alt: 'B' };
  const first = demand('first', { customerName: '同名', orderNoteCustomerId: 'A', boothTaskNote: { text: 'Shared', images: [catalog], version: '1' },
    catalogImages: [catalog], productImages: [catalog], note: 'Order A', orderNoteImages: [imageA] });
  const second = demand('second', { customerName: '同名', orderNoteCustomerId: 'B', importedOrderNote: {
    customerId: 'B', customerName: '同名', text: '', images: [imageB],
  } });
  assert.deepEqual(fieldOrderNotes([first, first, second]), [
    { id: 'shared', label: '摊位', text: 'Shared', images: [] },
    { id: 'A', label: '同名', text: 'Order A', images: [imageA] },
    { id: 'B', label: '同名', text: '', images: [imageB] },
  ]);
});


test('an untouched v0.1.93 operation retries its exact old payload', () => {
  const rows = [demand('old')];
  const products = fieldBoothProductGroups(rows);
  const input = initialBoothPurchaseInput(rows, products, new Map(), {});
  const payload = boothPurchaseSubmission(input, products, true);
  assert.deepEqual(payload, { outcome: 'purchased', amountMinor: null, note: '', images: [],
    products: [{key: products[0].key, quantity: 1}] });
});

test('blurred booth edits hydrate one pooled line, preserve unknown or free prices and independent confirmed intent', () => {
  const rows = [demand('first', { quantityRequested: 2 }), demand('second')];
  const products = fieldBoothProductGroups(rows);
  const key = products[0].key;
  const initial = initialBoothPurchaseInput(rows, products, new Map(), {});
  const edit = {key, actualUnitPriceMinor: 0, quantity: 2, priceRevision: 'p1', quantityRevision: 'q1'};
  const edits = new Map([[key, edit]]);
  const hydrated = withBoothProductEdits(initial, products, edits);
  assert.equal(hydrated.outcome, 'partial');
  assert.deepEqual(boothPurchaseSubmission(hydrated, products).products, [{key, quantity: 2, actualUnitPriceMinor: 0}]);
  assert.deepEqual(boothProductSummary(rows, rows, new Map(), edits).get(key), {price: 0, quantity: 2});
  const manual = {...hydrated, outcome: 'unavailable' as const, amountSource:'manual' as const, amount:'150'};
  assert.equal(withBoothProductEdits(manual, products, edits), manual);
  assert.equal(boothPurchaseSubmission(manual, products).amountMinor, 150);
  const revised = withBoothProductEdits(hydrated, products, new Map([[key, {...edit, priceRevision:'p2', actualUnitPriceMinor:null}]]));
  assert.equal(productUnitPriceInput(revised, products[0]), '');
  assert.deepEqual(boothPurchaseSubmission(revised, products).productEditRevisions, {[key]:{priceRevision:'p2', quantityRevision:'q1'}});
  assert.deepEqual(boothProductSummary(rows, rows, new Map(), new Map([[key,{key,quantityRevision:'q0',quantity:0}]])).get(key),
    {price:500,quantity:0});
});

test('goods summary combines previously recorded units and the shared quantity for the remaining customers', () => {
  const old = demand('old', {quantityRequested:4}), open = demand('open', {quantityRequested:5});
  const key = fieldBoothProductGroups([open])[0].key;
  const states = new Map<string, FieldTaskState>([['old', {taskId:'old',version:'1',executionStatus:'done',resultStatus:'partial',provisional:null,
    purchase:{id:'receipt',resultStatus:'partial',quantity:2,unitPriceMinor:500,amountMinor:1000,note:'',recordedBy:'operator',recordedAt:'2026-11-17'}}]]);
  const stored = new Map([[key,{key,actualUnitPriceMinor:450,quantity:3,priceRevision:'price',quantityRevision:'quantity'}]]);
  assert.deepEqual(boothProductSummary([old,open], [open], states, stored).get(key), {price:450,quantity:5});
});

test('a rejected optimistic unit price never survives in a separate note or manual payment draft', () => {
  const rows = [demand('book')], products = fieldBoothProductGroups(rows), key = products[0].key;
  const base = initialBoothPurchaseInput(rows, products, new Map(), {});
  const pending = withBoothProductEdits(base, products, new Map([[key, {key,actualUnitPriceMinor:700,priceRevision:'mine'}]]));
  const local = {...pending, note:'棚番号', amount:'825', amountSource:'manual' as const};
  const rejected = withBoothProductEdits(local, products, new Map(), base);
  assert.equal(productUnitPriceInput(rejected, products[0]), '500');
  assert.equal(rejected.note, '棚番号');
  assert.equal(boothAmountInput(rejected, products), '825');
  assert.equal(rejected.productEditRevisions, undefined);
  const newer = withBoothProductEdits(local, products, new Map([[key,{key,actualUnitPriceMinor:650,priceRevision:'theirs'}]]), base);
  assert.equal(productUnitPriceInput(newer, products[0]), '650');
  assert.equal(newer.productEditRevisions?.[key].priceRevision, 'theirs');
  assert.equal(boothAmountInput(newer, products), '825');
});

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import Dexie from 'dexie';
import { act, Children, createElement, isValidElement, type ComponentProps, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createServer } from 'vite';
import type FieldBoothPurchaseEditor from '../src/components/FieldBoothPurchaseEditor.tsx';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import type { BoothPurchaseDraft } from '../src/lib/field-booth-purchase.ts';
import { fieldBoothProductGroups, groupFieldBoothTodos } from '../src/lib/field-booth-todos.ts';

const row: CloudDemandTask = {
  taskId: 'task', requestId: 'request', eventMapId: 'map', eventBoothId: 'booth', boothCode: 'A-01a',
  venueName: '会场', hallName: '东1厅', eventDay: '2026-12-30', customerRef: 'C1', customerName: '甲',
  itemName: '画册', quantityRequested: 2, unitLabel: '册', referenceUnitPriceMinor: 500,
  maxUnitPriceMinor: null, priority: 'normal', note: null, boothCustomerNote: null, boothURL: null,
  executionStatus: 'assigned', resultStatus: 'not_recorded',
};
const [group] = groupFieldBoothTodos([row]);
const [{ key }] = fieldBoothProductGroups([row]);
type EditorProps = ComponentProps<typeof FieldBoothPurchaseEditor>;
type Control = {
  children?: ReactNode; disabled?: boolean; readOnly?: boolean; value?: string; 'data-outcome'?: string;
  onClick?: (event: { currentTarget?: HTMLElement }) => void;
  onChange?: (event: { target?: { value: string }; currentTarget?: { files: File[]; value: string } }) => void;
};

async function mountEditor(t: TestContext, inputs: Partial<EditorProps>) {
  const server = await createServer({ configFile: false, appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { default: Editor } = await server.ssrLoadModule('/src/components/FieldBoothPurchaseEditor.tsx') as { default: typeof FieldBoothPurchaseEditor };
  // Run the real draft serialization and restore paths with in-memory tables in Node.
  type StoredRow = { scope: string; note?: string; pendingOutcome?: BoothPurchaseDraft['outcome'] };
  type StoredPhoto = BoothPurchaseDraft['images'][number] & { scope: string };
  const draftRows = new Map<string, StoredRow>();
  const photoRows = new Map<string, StoredPhoto>();
  t.mock.method(Dexie.prototype, 'transaction', (_mode: string, drafts: object, photos: object, run: () => Promise<unknown>) => {
    Object.assign(drafts, {
      get: (scope: string) => draftRows.get(scope),
      put: (row: StoredRow) => draftRows.set(row.scope, row),
      delete: (scope: string) => draftRows.delete(scope),
    });
    Object.assign(photos, {
      put: (row: StoredPhoto) => photoRows.set(JSON.stringify([row.scope, row.id]), row),
      bulkGet: (keys: string[][]) => keys.map(key => photoRows.get(JSON.stringify(key))),
      delete: (key: string[]) => photoRows.delete(JSON.stringify(key)),
      bulkDelete: (keys: string[][]) => keys.forEach(key => photoRows.delete(JSON.stringify(key))),
    });
    return run();
  });
  const ownerDocument = new EventTarget();
  const browser = { document: ownerDocument, HTMLIFrameElement: class {} };
  let frame: FrameRequestCallback | undefined;
  const globals = {
    window: browser, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame(callback: FrameRequestCallback) { frame = callback; return 1; },
    cancelAnimationFrame() { frame = undefined; },
  };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const fragment = Object.assign(new EventTarget(), { nodeType: 11, ownerDocument });
  const root = createRoot(fragment as unknown as DocumentFragment);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const name of Object.keys(globals)) {
      if (previous[name]) Object.defineProperty(globalThis, name, previous[name]);
      else Reflect.deleteProperty(globalThis, name);
    }
  });

  // Mount the entry's hooks and effects. Capture its controls before DOM layout and portals.
  let controls: (Control & Record<string, unknown>)[] = [];
  function collect(node: ReactNode) {
    Children.forEach(node, child => {
      if (!isValidElement<Control & Record<string, unknown>>(child)) return;
      if (typeof child.type === 'string') controls.push(child.props);
      collect(child.props.children);
    });
  }
  function Probe(props: EditorProps) {
    const entry = Editor(props);
    controls = [];
    collect(entry.type(entry.props));
    return null;
  }
  let props: EditorProps = { group, states: new Map(), canEdit: true, storageKey: 'editor-test',
    onSave: async () => true, ...inputs };
  async function render(changes?: Partial<EditorProps>, beforeFrame?: () => Promise<void>) {
    props = { ...props, ...changes };
    await act(async () => root.render(createElement(Probe, props)));
    await beforeFrame?.();
    const callback = frame;
    frame = undefined;
    if (callback) await act(async () => callback(0));
  }
  await render();
  function queryControl(attribute: string, value: unknown) {
    return controls.find(item => item[attribute] === value);
  }
  function control(attribute: string, value: unknown) {
    const result = queryControl(attribute, value);
    assert.ok(result, 'Missing control: ' + attribute + '=' + value);
    return result;
  }
  async function click(attribute: string, value: unknown) {
    const item = control(attribute, value);
    assert.ok(item.onClick && !item.disabled);
    await act(async () => item.onClick!({}));
  }
  async function reopen(changes: Partial<EditorProps>) {
    await act(async () => root.render(null));
    await render(changes);
  }
  return { render, control, queryControl, click, reopen, storedDraft: () => draftRows.get(props.storageKey) };
}

test('resubmitting a rebased rejected purchase checks the outbox even after its last product revision disappears', async t => {
  const restoredDraft: BoothPurchaseDraft = { outcome: 'purchased', amountMinor: 4000, amountSource: 'products',
    products: [{ key, quantity: 8 }], productEditRevisions: { [key]: { quantityRevision: 'rejected' } },
    note: '重试', images: [] };
  const saved: BoothPurchaseDraft[] = [];
  let blocked = true;
  const flush = t.mock.fn(async () => { if (blocked) throw new Error('未解决的商品数量冲突'); });
  const { click, control } = await mountEditor(t, { restoredDraft, restoredOperationId: 'previous-attempt',
    flushProductEdits: flush, onSave: async draft => { saved.push(draft); return true; } });
  await click('className', 'booth-purchase-confirm');
  assert.equal(flush.mock.callCount(), 1);
  assert.equal(saved.length, 0);
  assert.equal(control('role', 'alert').children, '未解决的商品数量冲突');
  blocked = false;
  await click('className', 'booth-purchase-confirm');
  assert.equal(flush.mock.callCount(), 2);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].productEditRevisions, undefined);
  assert.equal(saved[0].products[0].quantity, row.quantityRequested);
});

test('confirming in the first ready frame respects a deferred no-stock intent', async t => {
  const saved: BoothPurchaseDraft[] = [];
  const { click, control, render } = await mountEditor(t, { productEditsReady: false, intent: 'unavailable',
    onSave: async draft => { saved.push(draft); return true; } });
  await render({ productEditsReady: true }, async () => {
    const confirm = control('className', 'booth-purchase-confirm');
    if (!confirm.disabled) assert.equal(control('className', 'booth-purchase-status')['data-outcome'], 'unavailable');
    // Exercise submission's own guard even when the button blocks native clicks this frame.
    assert.ok(confirm.onClick);
    await act(async () => confirm.onClick!({}));
    if (!confirm.disabled) assert.equal(saved.length, 1);
  });
  if (!saved.length) await click('className', 'booth-purchase-confirm');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].outcome, 'unavailable');
  assert.equal(saved[0].products[0].quantity, 0);
});

test('reopening a booth applies the deferred no-stock outcome from its saved note and photo', async t => {
  const saved: BoothPurchaseDraft[] = [];
  const { click, control, reopen, storedDraft } = await mountEditor(t, { productEditsReady: false, intent: 'unavailable',
    onSave: async draft => { saved.push(draft); return true; } });
  await click('aria-label', '购买备注');
  await act(async () => control('aria-label', '购买备注内容').onChange!({ target: { value: '已售罄' } }));
  const photo = new File(['photo'], 'booth.jpg', { type: 'image/jpeg' });
  await act(async () => control('capture', 'environment').onChange!({ currentTarget: { files: [photo], value: '' } }));
  assert.equal(storedDraft()?.pendingOutcome, 'unavailable');

  await reopen({ productEditsReady: true, intent: undefined });
  assert.equal(control('className', 'booth-purchase-status')['data-outcome'], 'unavailable');
  assert.ok(storedDraft());
  assert.equal(storedDraft()?.pendingOutcome, undefined);
  await click('className', 'booth-purchase-confirm');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].outcome, 'unavailable');
  assert.equal(saved[0].products[0].quantity, 0);
  assert.equal(saved[0].note, '已售罄');
  assert.deepEqual(saved[0].images.map(image => image.file), [photo]);
});

test('reopening a deferred amount edit keeps the quantities used for the displayed total', async t => {
  const { click, control, reopen, storedDraft } = await mountEditor(t, { productEditsReady: false });
  await click('aria-label', '实际使用金额');
  assert.equal(control('title', '整摊实付').value, '1000');
  await click('className', 'booth-purchase-note-link');
  await act(async () => control('aria-label', '购买备注内容').onChange!({ target: { value: '待核对数量' } }));
  assert.equal(storedDraft()?.pendingOutcome, 'partial');

  await reopen({ productEditsReady: true });
  assert.equal(control('className', 'booth-purchase-status')['data-outcome'], 'partial');
  await click('aria-label', '实际使用金额');
  assert.equal(control('title', '整摊实付').value, '1000');
});

test('writing a note preserves an explicitly requested partial outcome while quantities load', async t => {
  const { click, control, reopen, storedDraft } = await mountEditor(t, { productEditsReady: false, intent: 'partial' });
  await click('aria-label', '购买备注');
  await act(async () => control('aria-label', '购买备注内容').onChange!({ target: { value: '只剩一册' } }));
  assert.equal(storedDraft()?.pendingOutcome, 'partial');
  await reopen({ productEditsReady: true, intent: 'note' });
  assert.equal(control('className', 'booth-purchase-status')['data-outcome'], 'partial');
  assert.equal(control('aria-label', '购买备注内容').value, '只剩一册');
  assert.equal(storedDraft()?.pendingOutcome, undefined);
});

test('a no-stock intent waits for shared quantities while the operator drafts a note and photo', async t => {
  const saved: BoothPurchaseDraft[] = [];
  const { click, control, render } = await mountEditor(t, { productEditsReady: false, intent: 'unavailable',
    getProductEdits: () => new Map([[key, { key, quantity: 5, quantityRevision: 'peer' }]]),
    onSave: async draft => { saved.push(draft); return true; } });
  const status = () => control('className', 'booth-purchase-status');
  assert.equal(status().disabled, true);
  assert.equal(status()['data-outcome'], 'purchased');
  await click('aria-label', '购买备注');
  assert.equal(status()['data-outcome'], 'purchased');
  const note = control('aria-label', '购买备注内容');
  assert.ok(!note.disabled && !note.readOnly && note.onChange);
  await act(async () => note.onChange!({ target: { value: '已问过摊主' } }));
  for (const label of ['拍摄备注图片', '从图库添加备注图片']) assert.equal(control('aria-label', label).disabled, false);
  const photo = new File(['photo'], 'booth.jpg', { type: 'image/jpeg' });
  await act(async () => control('capture', 'environment').onChange!({ currentTarget: { files: [photo], value: '' } }));
  assert.equal(status()['data-outcome'], 'purchased');
  await render({ productEditsReady: true });
  assert.equal(control('aria-label', '购买备注内容').value, '已问过摊主');
  assert.equal(status().disabled, false);
  assert.equal(status()['data-outcome'], 'unavailable');
  await click('className', 'booth-purchase-confirm');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].outcome, 'unavailable');
  assert.equal(saved[0].products[0].quantity, 0);
  assert.equal(saved[0].note, '已问过摊主');
  assert.deepEqual(saved[0].images.map(image => image.file), [photo]);
});

for (const [entry, outcome] of [['购买备注', 'unavailable'], ['实际使用金额', 'partial']] as const) {
  test(`opening ${entry} before shared quantities load applies ${outcome} once ready`, async t => {
    const { click, control, render } = await mountEditor(t, { productEditsReady: false });
    const status = () => control('className', 'booth-purchase-status')['data-outcome'];
    await click('aria-label', entry);
    assert.equal(status(), 'purchased');
    await render({ productEditsReady: true });
    assert.equal(status(), outcome);
    if (outcome === 'partial') {
      // Opening the amount editor keeps the displayed quantities when it switches to partial.
      assert.equal(control('title', '整摊实付').value, '1000');
    }
  });
}

test('productless amount entry keeps the selected outcome and partial does not prompt for actual amount', async t => {
  const [booth] = groupFieldBoothTodos([{ ...row, itemName: '', quantityRequested: 1, unitLabel: '件', referenceUnitPriceMinor: null }]);
  const saved: BoothPurchaseDraft[] = [];
  const { click, control, queryControl, reopen } = await mountEditor(t, {
    group: booth,
    onSave: async draft => { saved.push(draft); return true; },
  });
  await click('aria-label', '实际使用金额');
  assert.equal(control('className', 'booth-purchase-status')['data-outcome'], 'purchased');
  assert.equal(control('title', '整摊实付').value, '');
  await reopen({ intent: 'complete-partial' });
  assert.equal(control('className', 'booth-purchase-status')['data-outcome'], 'partial');
  assert.equal(queryControl('role', 'dialog'), undefined, 'Choosing partial on a productless booth must not open the actual-amount dialog');
  await click('className', 'booth-purchase-confirm');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].outcome, 'partial');
  assert.equal(saved[0].amountMinor, null);
  assert.equal(saved[0].products[0].quantity, 1);
});

test('toggling status to partial preserves quantities and submits without forcing actual amount entry', async t => {
  const saved: BoothPurchaseDraft[] = [];
  const { click, control, queryControl } = await mountEditor(t, {
    onSave: async draft => { saved.push(draft); return true; },
  });
  assert.equal(control('className', 'booth-purchase-status')['data-outcome'], 'purchased');
  await click('className', 'booth-purchase-status');
  assert.equal(control('className', 'booth-purchase-status')['data-outcome'], 'unavailable');
  await click('className', 'booth-purchase-status');
  assert.equal(control('className', 'booth-purchase-status')['data-outcome'], 'partial');
  assert.equal(queryControl('role', 'dialog'), undefined);
  await click('className', 'booth-purchase-confirm');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].outcome, 'partial');
  assert.equal(saved[0].amountMinor, 1000);
  assert.deepEqual(saved[0].products, [{ key, quantity: 2, actualUnitPriceMinor: 500 }]);
});

test('toggling an unpriced booth to partial confirms without requiring actual amount', async t => {
  const unpricedRow: CloudDemandTask = { ...row, referenceUnitPriceMinor: null };
  const [unpricedGroup] = groupFieldBoothTodos([unpricedRow]);
  const [{ key: unpricedKey }] = fieldBoothProductGroups([unpricedRow]);
  const savedUnpriced: BoothPurchaseDraft[] = [];
  const unpriced = await mountEditor(t, {
    group: unpricedGroup,
    storageKey: 'editor-test-unpriced-partial',
    onSave: async draft => { savedUnpriced.push(draft); return true; },
  });
  await unpriced.click('className', 'booth-purchase-status');
  await unpriced.click('className', 'booth-purchase-status');
  assert.equal(unpriced.control('className', 'booth-purchase-status')['data-outcome'], 'partial');
  await unpriced.click('className', 'booth-purchase-confirm');
  assert.equal(savedUnpriced.length, 1);
  assert.equal(savedUnpriced[0].outcome, 'partial');
  assert.equal(savedUnpriced[0].amountMinor, null);
  assert.deepEqual(savedUnpriced[0].products, [{ key: unpricedKey, quantity: 2, actualUnitPriceMinor: null }]);
});

test('toggling a previously unavailable booth to partial restores quantities and confirms cleanly', async t => {
  const unavailableStates = new Map([[row.taskId, {
    taskId: row.taskId, version: '2', executionStatus: 'done' as const, resultStatus: 'unavailable' as const,
    provisional: null,
    purchase: { id: 'p-unavail', quantity: 0, unitPriceMinor: 500, amountMinor: 0, resultStatus: 'unavailable' as const, note: '', recordedBy: 'u1', recordedAt: '2026-12-30T01:00:00Z' },
    boothPurchase: {
      id: 'r-unavail', outcome: 'unavailable' as const, amountMinor: 0, amountSource: 'products' as const, note: '',
      pendingAllocation: false, memberPendingAllocation: false,
      products: [{ key, quantity: 0, requestedQuantity: 2, actualUnitPriceMinor: 500, amountMinor: 0 }],
    },
  }]]);
  const savedReopened: BoothPurchaseDraft[] = [];
  const reopened = await mountEditor(t, {
    states: unavailableStates,
    storageKey: 'editor-test-reopened-unavailable-partial',
    onSave: async draft => { savedReopened.push(draft); return true; },
  });
  assert.equal(reopened.control('className', 'booth-purchase-status')['data-outcome'], 'unavailable');
  await reopened.click('className', 'booth-purchase-status');
  assert.equal(reopened.control('className', 'booth-purchase-status')['data-outcome'], 'partial');
  await reopened.click('className', 'booth-purchase-confirm');
  assert.equal(savedReopened.length, 1);
  assert.equal(savedReopened[0].outcome, 'partial');
  assert.equal(savedReopened[0].amountMinor, 1000);
  assert.deepEqual(savedReopened[0].products, [{ key, quantity: 2, actualUnitPriceMinor: 500 }]);
});

test('an explicit status choice after loading cancels the deferred amount outcome', async t => {
  const { click, control, render, storedDraft } = await mountEditor(t, { productEditsReady: false });
  await click('aria-label', '实际使用金额');
  await act(async () => control('title', '整摊实付').onChange!({ target: { value: '900' } }));
  assert.equal(storedDraft()?.pendingOutcome, 'partial');
  await render({ productEditsReady: true }, () => click('className', 'booth-purchase-status'));
  assert.equal(control('className', 'booth-purchase-status')['data-outcome'], 'unavailable');
  assert.equal(storedDraft()?.pendingOutcome, undefined);
});

test('failed confirm returning false cleans up phantom draft when none existed before', async t => {
  const fresh = await mountEditor(t, {
    storageKey: 'editor-test-phantom-cleanup',
    onSave: async () => false,
  });
  assert.equal(fresh.storedDraft(), undefined);
  await fresh.click('className', 'booth-purchase-confirm');
  assert.equal(fresh.storedDraft(), undefined, 'Failed confirm without prior draft must not leave a phantom draft');
});

test('throwing confirm cleans up phantom draft when none existed before', async t => {
  const throwing = await mountEditor(t, {
    storageKey: 'editor-test-phantom-throw',
    onSave: async () => { throw new Error('sync pending'); },
  });
  await throwing.click('className', 'booth-purchase-confirm');
  assert.equal(throwing.storedDraft(), undefined, 'Throwing confirm without prior draft must not leave a phantom draft');
});

test('failed confirm preserves a pre-existing user draft', async t => {
  const withUserDraft = await mountEditor(t, {
    storageKey: 'editor-test-preserve-real-draft',
    onSave: async () => false,
  });
  await withUserDraft.click('aria-label', '购买备注');
  await act(async () => withUserDraft.control('aria-label', '购买备注内容').onChange!({ target: { value: '实际备注' } }));
  assert.equal(withUserDraft.storedDraft()?.note, '实际备注');
  await withUserDraft.click('className', 'booth-purchase-confirm');
  assert.equal(withUserDraft.storedDraft()?.note, '实际备注', 'Real user draft must still be preserved if save fails');
});

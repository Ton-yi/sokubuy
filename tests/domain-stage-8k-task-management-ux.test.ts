import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isInteractiveRowTarget, isTaskEntryDraftDirty, resolveListFocus, shouldGuardEditorSwitch, taskTableColSpan,
  type TaskEntryDirtyInput,
} from '../src/lib/task-management-ux.ts';

type FakeNode = {
  tag: string;
  attributes?: Record<string, string>;
  parent?: FakeNode;
  closest?: (selector: string) => FakeNode | null;
};

function matches(node: FakeNode, selector: string): boolean {
  return selector.split(',').map(part => part.trim()).some(part => {
    const attribute = /^\[([\w-]+)\]$/.exec(part);
    if (attribute) return Boolean(node.attributes && attribute[1] in node.attributes);
    return node.tag === part;
  });
}

function element(tag: string, parent?: FakeNode, attributes?: Record<string, string>): FakeNode {
  const node: FakeNode = { tag, parent, attributes };
  node.closest = selector => {
    for (let current: FakeNode | undefined = node; current; current = current.parent) {
      if (matches(current, selector)) return current;
    }
    return null;
  };
  return node;
}

function blankDraft(overrides: Partial<TaskEntryDirtyInput> = {}): TaskEntryDirtyInput {
  return {
    customer: '',
    products: [{ name: '', price: '', quantity: '1', cap: '', productImages: [] }],
    priority: 'normal',
    orderNote: '',
    orderPictures: [],
    boothName: '',
    existingBoothName: '',
    boothDrafts: {},
    boothUrlDrafts: {},
    ...overrides,
  };
}

test('resolveListFocus keeps a single highlighted row per editor mode', () => {
  assert.deepEqual(resolveListFocus('task', 'task-1', 'booth-1'), { activeTaskId: 'task-1', activeBoothId: undefined });
  assert.deepEqual(resolveListFocus('booth', 'task-1', 'booth-1'), { activeTaskId: undefined, activeBoothId: 'booth-1' });
  assert.deepEqual(resolveListFocus('add', 'task-1', 'booth-1'), { activeTaskId: undefined, activeBoothId: undefined });
  assert.deepEqual(resolveListFocus('batch', 'task-1', 'booth-1'), { activeTaskId: undefined, activeBoothId: undefined });
  assert.deepEqual(resolveListFocus('task'), { activeTaskId: undefined, activeBoothId: undefined });
});

test('isTaskEntryDraftDirty ignores a freshly opened prefilled form', () => {
  assert.equal(isTaskEntryDraftDirty(blankDraft()), false);
  assert.equal(isTaskEntryDraftDirty(blankDraft({ boothName: '既有社团', existingBoothName: '既有社团' })), false);
  assert.equal(isTaskEntryDraftDirty(blankDraft({
    products: [{ name: '  ', price: '', quantity: '１', cap: '' }],
    boothDrafts: { 'booth-1': { text: '原备注', original: '原备注', catalogImages: [] } },
    boothUrlDrafts: { 'booth-1': { value: null, original: null } },
  })), false);
});

test('isTaskEntryDraftDirty detects every kind of user input', () => {
  const product = { name: '', price: '', quantity: '1', cap: '', productImages: [] };
  const dirtyCases: [string, TaskEntryDirtyInput][] = [
    ['customer', blankDraft({ customer: '小林' })],
    ['product name', blankDraft({ products: [{ ...product, name: '新刊' }] })],
    ['reference price', blankDraft({ products: [{ ...product, price: '500' }] })],
    ['cap', blankDraft({ products: [{ ...product, cap: '1000' }] })],
    ['quantity other than 1', blankDraft({ products: [{ ...product, quantity: '2' }] })],
    ['cleared quantity', blankDraft({ products: [{ ...product, quantity: '' }] })],
    ['product images', blankDraft({ products: [{ ...product, productImages: [{}] }] })],
    ['multiple products', blankDraft({ products: [product, { ...product }] })],
    ['high priority', blankDraft({ priority: 'high' })],
    ['low priority', blankDraft({ priority: 'low' })],
    ['order note', blankDraft({ orderNote: '请帮忙确认特典' })],
    ['order pictures', blankDraft({ orderPictures: [{}] })],
    ['order picture count', blankDraft({ orderPictures: 1 })],
    ['circle name', blankDraft({ boothName: '新社团', existingBoothName: '' })],
    ['renamed circle', blankDraft({ boothName: '新社团', existingBoothName: '旧社团' })],
    ['booth note', blankDraft({ boothDrafts: { b: { text: '新备注', original: '', catalogImages: [] } } })],
    ['catalog images', blankDraft({ boothDrafts: { b: { text: '', original: '', catalogImages: [{}] } } })],
    ['booth link', blankDraft({ boothUrlDrafts: { b: { value: 'https://example.com', original: null } } })],
    ['removed booth link', blankDraft({ boothUrlDrafts: { b: { value: null, original: 'https://example.com' } } })],
  ];
  for (const [label, input] of dirtyCases) assert.equal(isTaskEntryDraftDirty(input), true, label);
});

test('isTaskEntryDraftDirty keeps full-width and half-width text distinct', () => {
  assert.equal(isTaskEntryDraftDirty(blankDraft({ boothName: 'Ａ社', existingBoothName: 'A社' })), true);
  assert.equal(isTaskEntryDraftDirty(blankDraft({ boothName: 'A社', existingBoothName: 'Ａ社' })), true);
  assert.equal(isTaskEntryDraftDirty(blankDraft({ boothName: ' A社 ', existingBoothName: 'A社' })), false);
  assert.equal(isTaskEntryDraftDirty(blankDraft({
    boothDrafts: { b: { text: 'ＡＢＣ备注', original: 'ABC备注', catalogImages: [] } },
  })), true);
  assert.equal(isTaskEntryDraftDirty(blankDraft({
    boothUrlDrafts: { b: { value: 'https://example.com/Ａ', original: 'https://example.com/A' } },
  })), true);
  assert.equal(isTaskEntryDraftDirty(blankDraft({ products: [{ name: '', price: '５００', quantity: '1', cap: '' }] })), true);
  assert.equal(isTaskEntryDraftDirty(blankDraft({ products: [{ name: '', price: '', quantity: ' １ ', cap: '' }] })), false);
});

test('isTaskEntryDraftDirty treats the kept customer after add-and-continue as clean', () => {
  const product = { name: '', price: '', quantity: '1', cap: '', productImages: [] };
  assert.equal(isTaskEntryDraftDirty(blankDraft({ customer: '小林', baselineCustomer: '小林' })), false);
  assert.equal(isTaskEntryDraftDirty(blankDraft({ customer: ' 小林 ', baselineCustomer: '小林' })), false);
  assert.equal(isTaskEntryDraftDirty(blankDraft({ customer: '小林', baselineCustomer: '' })), true);
  assert.equal(isTaskEntryDraftDirty(blankDraft({ customer: '佐藤', baselineCustomer: '小林' })), true);
  assert.equal(isTaskEntryDraftDirty(blankDraft({ customer: '', baselineCustomer: '小林' })), true);
  assert.equal(isTaskEntryDraftDirty(blankDraft({
    customer: '小林', baselineCustomer: '小林', products: [{ ...product, name: '新刊' }],
  })), true);
});

test('shouldGuardEditorSwitch only blocks dirty switches to a different target', () => {
  assert.equal(shouldGuardEditorSwitch(true, true), false);
  assert.equal(shouldGuardEditorSwitch(false, true), false);
  assert.equal(shouldGuardEditorSwitch(false, false), false);
  assert.equal(shouldGuardEditorSwitch(true, false), true);
});

test('taskTableColSpan matches the slimmed table columns', () => {
  assert.equal(taskTableColSpan(false), 5);
  assert.equal(taskTableColSpan(true), 6);
});

test('isInteractiveRowTarget skips nested controls and stop-row cells', () => {
  const row = element('tr');
  const checkboxCell = element('td', row, { 'data-stop-row': '' });
  const itemCell = element('td', row);
  const statusCell = element('td', row);
  const button = element('button', itemCell);
  const buttonText = element('strong', button);
  const confirm = element('label', element('td', row, { 'data-stop-row': '' }));

  assert.equal(isInteractiveRowTarget(button as unknown as EventTarget), true);
  assert.equal(isInteractiveRowTarget(buttonText as unknown as EventTarget), true);
  assert.equal(isInteractiveRowTarget(element('a', statusCell) as unknown as EventTarget), true);
  assert.equal(isInteractiveRowTarget(element('input', checkboxCell) as unknown as EventTarget), true);
  assert.equal(isInteractiveRowTarget(confirm as unknown as EventTarget), true);
  assert.equal(isInteractiveRowTarget(checkboxCell as unknown as EventTarget), true);
  assert.equal(isInteractiveRowTarget(element('span', statusCell) as unknown as EventTarget), false);
  assert.equal(isInteractiveRowTarget(statusCell as unknown as EventTarget), false);
  assert.equal(isInteractiveRowTarget({ parentElement: element('span', statusCell) } as unknown as EventTarget), false);
  assert.equal(isInteractiveRowTarget({ parentElement: button } as unknown as EventTarget), true);
  assert.equal(isInteractiveRowTarget(null), false);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canHideFieldTab,
  defaultFieldNavItem,
  defaultFieldPreferences,
  FIELD_TAB_LABELS,
  parseFieldPreferences,
  requiredFieldTab,
  resolveVisibleFieldTab,
  setFieldTabVisibility,
  type FieldPreferencesValue,
  type FieldTab,
  type FieldTaskPreferences,
} from '../src/lib/field-preferences.ts';
import {
  cloneFieldTaskPreferences,
  defaultFieldTaskPresetSlots,
  detectFieldTaskPreset,
  FIELD_TASK_PRESET_NAME_MAX,
  FIELD_TASK_PRESETS,
  FIELD_TASK_PRESETS_STORAGE_PREFIX,
  overwriteFieldTaskPresetSlot,
  parseFieldTaskPresetSlots,
  readStoredFieldTaskPresetSlots,
  renameFieldTaskPresetSlot,
  resetFieldTaskPresetSlot,
  serializeFieldTaskPresetSlots,
  writeStoredFieldTaskPresetSlots,
} from '../src/lib/field-settings-presets.ts';

type Nav = FieldPreferencesValue['nav'];
const ALL_TABS = Object.keys(FIELD_TAB_LABELS) as FieldTab[];
const visibleTabs = (nav: Nav) => nav.filter(row => row.visible).map(row => row.tab);
const factoryJson = () => JSON.stringify(FIELD_TASK_PRESETS);

function modifiedTask(): FieldTaskPreferences {
  const task = cloneFieldTaskPreferences(FIELD_TASK_PRESETS[0].task);
  task.controls = 'image';
  task.density = 'medium';
  task.checkbox = { ...task.checkbox, double: 'select' };
  task.swipe.left = { mode: 'icons', actions: ['camera', 'detail'] };
  return task;
}

// ── C2-2 bottom navigation: no locked tabs, keep at least one visible ─────

test('requiredFieldTab no longer locks map or tasks', () => {
  assert.equal(requiredFieldTab('map'), false);
  assert.equal(requiredFieldTab('tasks'), false);
  for (const tab of ALL_TABS) assert.equal(requiredFieldTab(tab), false, tab);
});

test('parseFieldPreferences allows hiding map and tasks, keeps custom order, and round-trips through JSON', () => {
  const nav: Nav = [
    { ...defaultFieldNavItem('chat'), visible: true },
    { ...defaultFieldNavItem('map'), visible: false },
    { ...defaultFieldNavItem('differences'), visible: true },
    { ...defaultFieldNavItem('tasks'), visible: false },
  ];
  const parsed = parseFieldPreferences({ ...defaultFieldPreferences(), nav });
  assert.deepEqual(parsed.nav, nav);
  const persisted = parseFieldPreferences(JSON.parse(JSON.stringify(parsed)));
  assert.deepEqual(persisted, parsed);
  assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(persisted))), parsed);
});

test('setFieldTabVisibility hides down to one tab and then refuses to hide the last one', () => {
  let nav: Nav = defaultFieldPreferences().nav;
  for (const tab of ['map', 'tasks', 'differences'] as const) {
    assert.equal(canHideFieldTab(nav, tab), true, `${tab} should be hideable`);
    nav = setFieldTabVisibility(nav, tab, false);
  }
  assert.deepEqual(visibleTabs(nav), ['chat']);
  assert.equal(canHideFieldTab(nav, 'chat'), false);
  // Hidden tabs remain "hideable" (no-op) and can be turned back on.
  assert.equal(canHideFieldTab(nav, 'map'), true);

  const before = JSON.stringify(nav);
  const refused = setFieldTabVisibility(nav, 'chat', false);
  assert.deepEqual(refused, nav, 'hiding the last visible tab is ignored');
  assert.notEqual(refused, nav, 'a fresh array is still returned');
  assert.equal(JSON.stringify(nav), before, 'input is not mutated');
  assert.deepEqual(visibleTabs(refused), ['chat']);

  const reopened = setFieldTabVisibility(refused, 'tasks', true);
  assert.deepEqual(visibleTabs(reopened), ['tasks', 'chat']);
  assert.equal(canHideFieldTab(reopened, 'chat'), true);
  assert.deepEqual(visibleTabs(setFieldTabVisibility(reopened, 'chat', false)), ['tasks']);
});

test('corrupted storage with every tab hidden restores the first tab', () => {
  const parsed = parseFieldPreferences({
    nav: [
      { tab: 'differences', visible: false },
      { tab: 'chat', visible: false },
      { tab: 'map', visible: false },
      { tab: 'tasks', visible: false },
    ],
  });
  assert.deepEqual(parsed.nav.map(({ tab, visible }) => ({ tab, visible })), [
    { tab: 'differences', visible: true },
    { tab: 'chat', visible: false },
    { tab: 'map', visible: false },
    { tab: 'tasks', visible: false },
  ]);
  assert.equal(visibleTabs(parsed.nav).length, 1);
});

test('resolveVisibleFieldTab returns the target when visible, otherwise the first visible tab in nav order', () => {
  const nav: Nav = [
    { ...defaultFieldNavItem('differences'), visible: false },
    { ...defaultFieldNavItem('chat'), visible: true },
    { ...defaultFieldNavItem('tasks'), visible: false },
    { ...defaultFieldNavItem('map'), visible: true },
  ];
  assert.equal(resolveVisibleFieldTab(nav, 'map'), 'map');
  assert.equal(resolveVisibleFieldTab(nav, 'chat'), 'chat');
  assert.equal(resolveVisibleFieldTab(nav, 'tasks'), 'chat');
  assert.equal(resolveVisibleFieldTab(nav, 'differences'), 'chat');
});

test('hiding tasks moves the deferral trigger to the first visible tab; map forces a long press', () => {
  const toMap = parseFieldPreferences({
    nav: [
      { tab: 'map', visible: true },
      { tab: 'tasks', visible: false },
      { tab: 'differences', visible: true },
      { tab: 'chat', visible: true },
    ],
    deferral: { trigger: { tab: 'tasks', gesture: 'double' } },
  });
  assert.deepEqual(toMap.deferral.trigger, { tab: 'map', gesture: 'hold' });

  const toChat = parseFieldPreferences({
    nav: [
      { tab: 'chat', visible: true },
      { tab: 'tasks', visible: false },
      { tab: 'map', visible: true },
      { tab: 'differences', visible: true },
    ],
    deferral: { trigger: { tab: 'tasks', gesture: 'double' } },
  });
  assert.deepEqual(toChat.deferral.trigger, { tab: 'chat', gesture: 'double' });

  // A stored trigger on a still-visible tab is kept.
  const kept = parseFieldPreferences({
    nav: [{ tab: 'tasks', visible: false }, { tab: 'differences', visible: true }],
    deferral: { trigger: { tab: 'differences', gesture: 'double' } },
  });
  assert.deepEqual(kept.deferral.trigger, { tab: 'differences', gesture: 'double' });
});

// ── C2-3 three customizable preset slots ─────────────────────────────────

test('defaultFieldTaskPresetSlots returns three uncustomized factory slots', () => {
  const slots = defaultFieldTaskPresetSlots();
  assert.equal(slots.length, 3);
  assert.deepEqual(slots.map(slot => slot.id), ['standard', 'one-hand', 'minimal']);
  slots.forEach((slot, index) => {
    const factory = FIELD_TASK_PRESETS[index];
    assert.equal(slot.customized, false);
    assert.equal(slot.label, factory.label);
    assert.equal(slot.caption, factory.caption);
    assert.deepEqual(slot.task, factory.task);
    assert.notEqual(slot.task, factory.task, 'slot tasks are cloned, not shared');
  });
});

test('overwriteFieldTaskPresetSlot stores into one slot only and is detected through that slot', () => {
  const before = factoryJson();
  const slots = defaultFieldTaskPresetSlots();
  const task = modifiedTask();
  assert.equal(detectFieldTaskPreset(task), null, 'modified task matches no factory preset');

  const updated = overwriteFieldTaskPresetSlot(slots, 'one-hand', task);
  const target = updated.find(slot => slot.id === 'one-hand')!;
  assert.equal(target.customized, true);
  assert.equal(target.label, FIELD_TASK_PRESETS[1].label, 'label kept on overwrite');
  assert.deepEqual(target.task, task);
  assert.equal(detectFieldTaskPreset(task, updated), 'one-hand');

  // Other slots and the factory constants stay untouched.
  assert.deepEqual(updated[0], slots[0]);
  assert.deepEqual(updated[2], slots[2]);
  assert.deepEqual(slots, defaultFieldTaskPresetSlots(), 'input slots are not mutated');
  assert.equal(factoryJson(), before, 'FIELD_TASK_PRESETS unchanged');
  assert.equal(detectFieldTaskPreset(FIELD_TASK_PRESETS[1].task, updated), null);

  // Later edits to the source object do not leak into the saved slot.
  task.swipe.left.actions.push('select');
  task.controls = 'none';
  assert.deepEqual(target.task.swipe.left.actions, ['camera', 'detail']);
  assert.equal(target.task.controls, 'image');
});

test('renameFieldTaskPresetSlot trims, truncates and falls back to the factory name', () => {
  const slots = defaultFieldTaskPresetSlots();
  const renamed = renameFieldTaskPresetSlot(slots, 'standard', '  会场早场  ');
  assert.equal(renamed[0].label, '会场早场');
  assert.equal(renamed[0].customized, true);
  assert.deepEqual(renamed[0].task, slots[0].task);
  assert.deepEqual(renamed[1], slots[1]);

  const long = renameFieldTaskPresetSlot(slots, 'minimal', '一二三四五六七八九十甲乙丙丁戊己庚辛');
  assert.equal(long[2].label.length, FIELD_TASK_PRESET_NAME_MAX);
  assert.ok(FIELD_TASK_PRESET_NAME_MAX <= 16);
  assert.equal(long[2].label, '一二三四五六七八九十甲乙丙丁戊己');

  const blank = renameFieldTaskPresetSlot(renamed, 'standard', '   ');
  assert.equal(blank[0].label, FIELD_TASK_PRESETS[0].label);
  assert.equal(blank[0].customized, false);
  assert.equal(renameFieldTaskPresetSlot(slots, 'one-hand', '')[1].label, FIELD_TASK_PRESETS[1].label);
});

test('resetFieldTaskPresetSlot restores one slot and keeps the others customized', () => {
  let slots = defaultFieldTaskPresetSlots();
  slots = renameFieldTaskPresetSlot(slots, 'standard', '我的标准');
  slots = overwriteFieldTaskPresetSlot(slots, 'standard', modifiedTask());
  slots = renameFieldTaskPresetSlot(slots, 'minimal', '速刷');
  slots = overwriteFieldTaskPresetSlot(slots, 'minimal', modifiedTask());
  assert.ok(slots.every(slot => slot.id === 'one-hand' || slot.customized));

  const reset = resetFieldTaskPresetSlot(slots, 'standard');
  assert.deepEqual(reset[0], defaultFieldTaskPresetSlots()[0]);
  assert.equal(reset[0].customized, false);
  assert.equal(reset[2].customized, true);
  assert.equal(reset[2].label, '速刷');
  assert.deepEqual(reset[2].task, modifiedTask());
  assert.equal(detectFieldTaskPreset(modifiedTask(), reset), 'minimal');
});

test('parseFieldTaskPresetSlots round-trips the versioned format', () => {
  let slots = defaultFieldTaskPresetSlots();
  slots = renameFieldTaskPresetSlot(slots, 'one-hand', '拇指流');
  slots = overwriteFieldTaskPresetSlot(slots, 'minimal', modifiedTask());
  const stored = JSON.parse(JSON.stringify(serializeFieldTaskPresetSlots(slots)));
  assert.equal(stored.version, 1);
  assert.deepEqual(parseFieldTaskPresetSlots(stored), slots);
  assert.deepEqual(parseFieldTaskPresetSlots(serializeFieldTaskPresetSlots(defaultFieldTaskPresetSlots())), defaultFieldTaskPresetSlots());
});

test('parseFieldTaskPresetSlots upgrades legacy tasks without density or with thumbnail none', () => {
  const legacy: Record<string, unknown> = JSON.parse(JSON.stringify(FIELD_TASK_PRESETS[0].task));
  delete legacy.density;
  delete legacy.controls;
  legacy.thumbnail = 'none';
  const [slot] = parseFieldTaskPresetSlots({ version: 1, slots: [{ id: 'standard', label: '旧方案', task: legacy }] });
  assert.equal(slot.task.density, 'standard');
  assert.equal(slot.task.controls, 'checkbox');
  assert.equal(slot.task.thumbnail, 'catalog');
  assert.equal(slot.label, '旧方案');
  assert.equal(slot.customized, true);

  const noDensity: Record<string, unknown> = JSON.parse(JSON.stringify(FIELD_TASK_PRESETS[1].task));
  delete noDensity.density;
  const parsed = parseFieldTaskPresetSlots({ version: 1, slots: [{ id: 'one-hand', label: FIELD_TASK_PRESETS[1].label, task: noDensity }] });
  assert.deepEqual(parsed[1].task, FIELD_TASK_PRESETS[1].task);
  assert.equal(parsed[1].customized, false);
});

test('parseFieldTaskPresetSlots fills missing slots and accepts array and id-keyed formats', () => {
  const defaults = defaultFieldTaskPresetSlots();

  const partial = parseFieldTaskPresetSlots({ version: 1, slots: [{ id: 'minimal', label: '只剩这个', task: modifiedTask() }] });
  assert.deepEqual(partial.map(slot => slot.id), ['standard', 'one-hand', 'minimal']);
  assert.deepEqual(partial[0], defaults[0]);
  assert.deepEqual(partial[1], defaults[1]);
  assert.equal(partial[2].label, '只剩这个');
  assert.deepEqual(partial[2].task, modifiedTask());

  const array = parseFieldTaskPresetSlots([{ label: '第一' }, { label: '第二', task: modifiedTask() }]);
  assert.equal(array[0].label, '第一');
  assert.deepEqual(array[0].task, FIELD_TASK_PRESETS[0].task, 'missing task falls back to the factory task');
  assert.equal(array[1].label, '第二');
  assert.deepEqual(array[1].task, modifiedTask());
  assert.deepEqual(array[2], defaults[2]);

  const keyed = parseFieldTaskPresetSlots({ 'one-hand': { label: '拇指', task: modifiedTask() }, bogus: { label: 'x' } });
  assert.deepEqual(keyed[0], defaults[0]);
  assert.equal(keyed[1].label, '拇指');
  assert.deepEqual(keyed[1].task, modifiedTask());
  assert.deepEqual(keyed[2], defaults[2]);
});

test('parseFieldTaskPresetSlots falls back to factory slots for null and invalid data', () => {
  const defaults = defaultFieldTaskPresetSlots();
  for (const raw of [null, undefined, 42, true, '{broken json', '', [], {}, { version: 1, slots: 'nope' }, [null, 7, 'x']]) {
    assert.deepEqual(parseFieldTaskPresetSlots(raw), defaults, `raw=${JSON.stringify(raw)}`);
  }
  const garbage = parseFieldTaskPresetSlots({ version: 1, slots: [{ id: 'standard', label: 99, task: { controls: 'bogus', swipe: 5 } }] });
  assert.equal(garbage[0].label, FIELD_TASK_PRESETS[0].label);
  assert.deepEqual(garbage[0].task, FIELD_TASK_PRESETS[0].task);
});

test('stored slots survive invalid JSON and round-trip through a mocked localStorage', () => {
  const store = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  };
  const hadWindow = Reflect.has(globalThis, 'window');
  const previous: unknown = Reflect.get(globalThis, 'window');
  Reflect.set(globalThis, 'window', { localStorage });
  try {
    const scope = 'test-team:test-event';
    store.set(FIELD_TASK_PRESETS_STORAGE_PREFIX + scope, '{not valid json');
    assert.deepEqual(readStoredFieldTaskPresetSlots(scope), defaultFieldTaskPresetSlots());

    const slots = overwriteFieldTaskPresetSlot(
      renameFieldTaskPresetSlot(defaultFieldTaskPresetSlots(), 'standard', '早场'), 'standard', modifiedTask());
    writeStoredFieldTaskPresetSlots(scope, slots);
    assert.deepEqual(readStoredFieldTaskPresetSlots(scope), slots);
    assert.deepEqual(readStoredFieldTaskPresetSlots('other-scope'), defaultFieldTaskPresetSlots());
  }
  finally {
    if (hadWindow) Reflect.set(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('detectFieldTaskPreset keeps its single-argument behavior', () => {
  for (const preset of FIELD_TASK_PRESETS) {
    assert.equal(detectFieldTaskPreset(preset.task), preset.id);
    assert.equal(detectFieldTaskPreset(cloneFieldTaskPreferences(preset.task)), preset.id);
    assert.equal(detectFieldTaskPreset(preset.task, defaultFieldTaskPresetSlots()), preset.id);
  }
  assert.equal(detectFieldTaskPreset(defaultFieldPreferences().normal), 'standard');
  assert.equal(detectFieldTaskPreset({ ...FIELD_TASK_PRESETS[0].task, checkSide: 'right' as const }), null);
  assert.equal(detectFieldTaskPreset(modifiedTask()), null);
});

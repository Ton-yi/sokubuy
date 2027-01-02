import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { FieldDeferralProps } from '../src/components/FieldDeferral.tsx';
import type { FieldDeferralListSheetProps } from '../src/components/field/FieldDeferralListSheet.tsx';
import { fieldCoreZh } from '../src/i18n/field-core-zh.ts';
import { fieldCoreJa } from '../src/i18n/field-core-ja.ts';
import { fieldCoreEn } from '../src/i18n/field-core-en.ts';
import { fieldDeepCardZh } from '../src/i18n/field-deep-card-zh.ts';
import { fieldDeepCardJa } from '../src/i18n/field-deep-card-ja.ts';
import { fieldDeepCardEn } from '../src/i18n/field-deep-card-en.ts';
import { fieldV090Zh, fieldV090Ja, fieldV090En } from '../src/i18n/field-v090-wave1.ts';
import { fieldV090Wave2Zh, fieldV090Wave2Ja, fieldV090Wave2En } from '../src/i18n/field-v090-wave2.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { DEFAULT_GENERAL_DEFERRAL_LIST, DEFAULT_SIGNING_DEFERRAL_LIST } from '../src/lib/event-preferences.ts';
import {
  DEFERRAL_ACCIDENTAL_TAP_GUARD_MS, isDeferralNoteChanged, isDeferralTapGuarded, isDeferralTimeChanged, resolveDeferralTileIntent,
  type FieldDeferralTileIntent,
} from '../src/lib/field-deferral-intent.ts';
import type { FieldDeferral, FieldDeferralInput } from '../src/lib/field-deferrals.ts';

const day = '2027-01-03';
const dueAt = day + 'T12:30:41+09:00';
const current = { hasExisting: true, isCurrent: true, timeChanged: false, canTapRemove: true };

test('tile intent prioritizes an empty slot, a move, and unsaved edits before allowing removal', () => {
  assert.equal(resolveDeferralTileIntent({ ...current, hasExisting: false, isCurrent: false, timeChanged: true }), 'add');
  assert.equal(resolveDeferralTileIntent({ ...current, isCurrent: false, noteChanged: true }), 'move');
  assert.equal(resolveDeferralTileIntent(current), 'remove');
  assert.equal(resolveDeferralTileIntent({ ...current, canTapRemove: false }), 'update');
  assert.equal(resolveDeferralTileIntent({ ...current, noteChanged: true }), 'update');
  const intents = ['12:30', '12:35', '12:30'].map(time => resolveDeferralTileIntent({
    ...current, timeChanged: isDeferralTimeChanged(dueAt, Date.parse(day + 'T' + time + ':00+09:00')),
  }));
  assert.deepEqual(intents, ['remove', 'update', 'remove']);
});

test('Tokyo minute comparison ignores seconds and offset but includes the calendar day', () => {
  assert.equal(isDeferralTimeChanged(dueAt, Date.parse('2027-01-03T03:30:00Z')), false);
  assert.equal(isDeferralTimeChanged(dueAt, Date.parse('2027-01-03T03:31:00Z')), true);
  assert.equal(isDeferralTimeChanged(dueAt, Date.parse('2027-01-04T03:30:00Z')), true);
  assert.equal(isDeferralTimeChanged('2027-01-02T15:00:59Z', Date.parse(day + 'T00:00:00+09:00')), false);
  assert.equal(isDeferralTimeChanged(null, NaN), false);
  assert.equal(isDeferralTimeChanged(undefined, Date.parse(dueAt)), false);
  assert.equal(isDeferralTimeChanged(dueAt, NaN), true);
  assert.equal(isDeferralTimeChanged(dueAt, Infinity), true);
  assert.equal(isDeferralTimeChanged('invalid', NaN), false);
});

test('only visible, edited notes count, including clearing and whitespace', () => {
  assert.equal(isDeferralNoteChanged('memo', 'edited', false), false);
  assert.equal(isDeferralNoteChanged('memo', undefined, true), false);
  assert.equal(isDeferralNoteChanged(null, '', true), false);
  assert.equal(isDeferralNoteChanged('memo', 'memo', true), false);
  assert.equal(isDeferralNoteChanged('memo', '', true), true);
  assert.equal(isDeferralNoteChanged('memo', 'memo ', true), true);
  assert.equal(isDeferralNoteChanged(undefined, ' ', true), true);
});

test('the accidental tap guard ends exactly 600ms after success', () => {
  assert.equal(DEFERRAL_ACCIDENTAL_TAP_GUARD_MS, 600);
  const until = 1000 + DEFERRAL_ACCIDENTAL_TAP_GUARD_MS;
  assert.equal(isDeferralTapGuarded(1000, until), true);
  assert.equal(isDeferralTapGuarded(1599, until), true);
  assert.equal(isDeferralTapGuarded(1600, until), false);
  assert.equal(isDeferralTapGuarded(1601, until), false);
});

type Gesture = {
  scope: string; disabled: boolean;
  onSingle: () => void; onDouble: () => void; onHold: (button: HTMLElement) => void;
  onPendingTap: () => void; onPendingTapCancel: () => void;
};
type Capture = { gestures: Gesture[]; wheel?: (time: string) => void };
const host = globalThis as typeof globalThis & { deferralCapture?: Capture };
let server: ViteDevServer;
let Picker: typeof import('../src/components/FieldDeferral.tsx').default;
let Sheet: typeof import('../src/components/field/FieldDeferralListSheet.tsx').FieldDeferralListSheet;
let setLocale: typeof import('../src/i18n/index.ts').setLocale;

before(async () => {
  server = await createServer({
    configFile: false, appType: 'custom', server: { middlewareMode: true, hmr: false },
    plugins: [{
      name: 'capture-deferral-gestures', enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/FieldNavDialog.tsx')) return 'export default function Dialog({ children }) { return children }';
        if (id.endsWith('/useFieldGesture.ts')) return 'export function useFieldGesture(g) { globalThis.deferralCapture.gestures.push(g); return {} }';
        if (id.endsWith('/FieldPreferences.tsx')) return 'export function FieldTimeWheel({ onChange }) { globalThis.deferralCapture.wheel = onChange; return null }';
        // Re-render SSR with the real in-memory draft store after exercising the wheel callback.
        if (id.endsWith('/field-deferrals.ts')) return code.replace('useSyncExternalStore(subscribe, read, () => null)', 'useSyncExternalStore(subscribe, read, read)');
      },
    }],
  });
  Picker = (await server.ssrLoadModule('/src/components/FieldDeferral.tsx')).default;
  Sheet = (await server.ssrLoadModule('/src/components/field/FieldDeferralListSheet.tsx')).FieldDeferralListSheet;
  setLocale = (await server.ssrLoadModule('/src/i18n/index.ts')).setLocale;
  setLocale('zh-CN');
});
after(async () => { await server.close(); });

function render(element: ReactNode) {
  const capture: Capture = { gestures: [] };
  host.deferralCapture = capture;
  try {
    const html = renderToStaticMarkup(element);
    const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? [];
    function tile(id: string, intent: FieldDeferralTileIntent, revision: string | null = '7') {
      const button = buttons.find(b => b.includes('data-deferral-kind="' + id + '"') || b.includes('data-deferral-list="' + id + '"'));
      assert.ok(button, id);
      assert.ok(button.includes('data-intent="' + intent + '"'), button);
      const gesture = capture.gestures.find(g => g.scope === JSON.stringify([id, revision, intent]));
      assert.ok(gesture, 'missing gesture for ' + id + ' ' + intent);
      assert.equal(gesture.disabled, button.includes('disabled=""'));
      return { button, ...gesture };
    }
    return { html, tile, wheel(time: string) { assert.ok(capture.wheel); capture.wheel(time); } };
  } finally { delete host.deferralCapture; }
}

const lists = [DEFAULT_GENERAL_DEFERRAL_LIST, DEFAULT_SIGNING_DEFERRAL_LIST,
  { id: 'later', name: 'Queue', icon: 'star', color: 'sky' }] as const;
const row: FieldDeferral = {
  taskId: 't1', deferralKind: 'general', dueAt, leadMinutes: 5, messageTemplate: 'remind', signingNote: 'memo',
  revision: '7', audience: { kind: 'self' }, audienceLabel: '自己', notifyMe: true, canEdit: true,
  recipientId: 'me', recipientName: 'Me', boothCode: 'A01', itemName: 'Book',
};
let scope = 0;
function picker(options: Partial<FieldDeferralProps> = {}) {
  const saves: FieldDeferralInput[] = [];
  const resolutions: Parameters<NonNullable<FieldDeferralProps['onResolve']>>[] = [];
  const afterActions: string[] = [];
  const props: FieldDeferralProps = {
    draftScope: 'deferral-test-' + ++scope, eventDay: day, startsAt: day + 'T10:00:00+09:00', endsAt: day + 'T16:00:00+09:00',
    useActivityDayWindow: true, defaultTime: '12:30', step: 5, leadMinutes: 5, messageTemplate: 'remind',
    deferralLists: lists.slice(0, 1), activeDeferral: row,
    onSave(input) { saves.push(input); }, onResolve(...args) { resolutions.push(args); },
    onAfterSave() { afterActions.push('save'); }, onAfterResolve() { afterActions.push('resolve'); },
    ...options,
  };
  const draw = () => render(createElement(Picker, props));
  return { draw, saves, resolutions, afterActions };
}

for (const compact of [true, false]) {
  for (const count of compact ? [1, 2] : [1, 2, 3]) {
    const options = { compact, deferralLists: lists.slice(0, count), showNote: !compact };
    const layout = (compact ? 'rail' : 'drawer') + ' / ' + count;
    test(layout + ' — unchanged current list removes and never saves', async () => {
      const view = picker(options);
      const { html, tile } = view.draw();
      const current = tile('general', 'remove');
      assert.equal(current.disabled, false);
      assert.match(current.button, /data-current="true"/);
      assert.match(current.button, /lucide-list-minus/);
      assert.match(current.button, /12:30 返摊。单击移出滞后/);
      if (compact) assert.ok(html.includes(fieldV090Wave2Zh.deferralStatusRemove));
      else assert.ok(html.includes(fieldDeepCardZh.deferralResolveCancelAria));
      if (count === 3) assert.match(current.button, /从一般滞后移出/);
      else assert.match(current.button, /field-deferral-badge/);
      current.onPendingTap();
      assert.equal(view.resolutions.length, 0);
      current.onSingle();
      await Promise.resolve();
      assert.deepEqual(view.resolutions, [['cancelled', '7', 'general']]);
      assert.deepEqual(view.saves, []);
      assert.deepEqual(view.afterActions, ['resolve']);
    });

    test(layout + ' — changing time updates the current list and preserves the recipient', async () => {
      const view = picker(options);
      view.draw().wheel('13:05');
      const { html, tile } = view.draw();
      const target = tile('general', 'update');
      assert.match(target.button, /时间改为 13:05/);
      if (count === 3) assert.match(target.button, /更新为 13:05/);
      if (compact) assert.match(html, /12:30 → 13:05，待更新/);
      target.onSingle();
      await Promise.resolve();
      assert.deepEqual(view.resolutions, []);
      assert.equal(view.saves.length, 1);
      assert.equal(view.saves[0].dueAt, '2027-01-03T04:05:00.000Z');
      assert.equal(view.saves[0].expectedRevision, '7');
      assert.equal(view.saves[0].preserveRecipient, true);
      assert.equal(view.saves[0].signingNote, 'memo');
      assert.deepEqual(view.afterActions, ['save']);
    });

    test(layout + ' — a double tap on remove reminds everyone', () => {
      const view = picker(options);
      const target = view.draw().tile('general', 'remove');
      target.onPendingTap();
      target.onPendingTapCancel();
      target.onDouble();
      assert.deepEqual(view.saves.map(s => s.audience), [{ kind: 'all' }]);
      assert.equal(view.saves[0].preserveRecipient, undefined);
      assert.equal(view.saves[0].dueAt, dueAt);
      assert.deepEqual(view.resolutions, []);
    });
  }
}

test('scrolling back clears the staged hint and restores removal even with original seconds', () => {
  const view = picker();
  const start = view.draw();
  start.tile('general', 'remove');
  start.wheel('13:00');
  const edited = view.draw();
  edited.tile('general', 'update');
  assert.ok(edited.html.includes(fieldDeepCardZh.deferralDraftStagedHint));
  edited.wheel('12:30');
  const restored = view.draw();
  assert.ok(!restored.html.includes(fieldDeepCardZh.deferralDraftStagedHint));
  restored.tile('general', 'remove').onSingle();
  assert.deepEqual(view.resolutions, [['cancelled', '7', 'general']]);
  assert.deepEqual(view.saves, []);
});

test('legacy dual mode removes only the pressed slot, even when the other one is selected', () => {
  const view = picker({ compact: true, activeDeferral: undefined, deferralLists: undefined, dualDeferralEnabled: true,
    existing: row, signingExisting: { ...row, deferralKind: 'signing', revision: '11' } });
  const { tile } = view.draw();
  tile('general', 'remove');
  tile('signing', 'remove', '11').onSingle();
  assert.deepEqual(view.resolutions, [['cancelled', '11', 'signing']]);
  assert.deepEqual(view.saves, []);
});

test('another list moves the reminder, retaining its source revision and audience', () => {
  for (const compact of [true, false]) {
    const view = picker({ compact, deferralLists: lists.slice(0, 2) });
    const target = view.draw().tile('signing', 'move');
    assert.match(target.button, /lucide-arrow-right/);
    target.onSingle();
    assert.deepEqual(view.resolutions, []);
    assert.equal(view.saves.length, 1);
    const saved = view.saves[0];
    assert.equal(saved.deferralKind, 'signing');
    assert.equal(saved.expectedSourceKind, 'general');
    assert.equal(saved.expectedSourceRevision, '7');
    assert.deepEqual(saved.audience, row.audience);
    assert.equal(saved.preserveRecipient, true);
  }
});

test('out-of-range current reminders stay removable, while moves and invalid updates stay disabled', () => {
  const activeDeferral = { ...row, dueAt: day + 'T08:00:00+09:00' };
  for (const compact of [true, false]) {
    const view = picker({ activeDeferral, compact, deferralLists: lists.slice(0, 2) });
    const { tile, html } = view.draw();
    const target = tile('general', 'remove');
    assert.equal(target.disabled, false);
    assert.equal(tile('signing', 'move').disabled, true);
    if (compact) assert.ok(!html.includes(fieldDeepCardZh.deferralInvalidInRange));
    target.onSingle();
    assert.deepEqual(view.resolutions, [['cancelled', '7', 'general']]);
    assert.deepEqual(view.saves, []);
  }
  const rail = picker({ activeDeferral, compact: true, deferralLists: lists });
  const unchanged = rail.draw();
  const opener = unchanged.html.match(/<button[^>]*class="field-deferral-rail-button"[^>]*>/)?.[0];
  assert.ok(opener);
  assert.doesNotMatch(opener, /disabled|data-time-changed/);
  unchanged.wheel('08:30');
  assert.match(rail.draw().html, /class="field-deferral-rail-button"[^>]*disabled/);
  unchanged.wheel('13:00');
  assert.match(rail.draw().html, /data-time-changed="true"/);
});

test('add, no removal callback, read-only, and hold paths cannot accidentally resolve', () => {
  const empty = picker({ activeDeferral: undefined });
  const add = empty.draw().tile('general', 'add', null);
  assert.doesNotMatch(add.button, /field-deferral-badge/);
  add.onSingle();
  assert.deepEqual(empty.saves.map(s => s.audience), [{ kind: 'self' }]);
  const fallback = picker({ onResolve: undefined });
  fallback.draw().tile('general', 'update').onSingle();
  assert.equal(fallback.saves.length, 1);
  const locked = picker({ activeDeferral: { ...row, canEdit: false } });
  assert.equal(locked.draw().tile('general', 'update').disabled, true);
  const held = picker();
  held.draw().tile('general', 'remove').onHold({} as HTMLElement);
  assert.deepEqual(held.saves, []);
  assert.deepEqual(held.resolutions, []);
});

test('the same picker guards immediate repeat writes after success, and lets failed removals retry', async t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const view = picker({ onResolve: undefined });
  const update = view.draw().tile('general', 'update');
  update.onSingle();
  await Promise.resolve();
  now = 1599;
  update.onSingle();
  assert.equal(view.saves.length, 1);
  update.onPendingTap();
  now = 1600;
  update.onSingle();
  assert.equal(view.saves.length, 1);
  update.onSingle();
  assert.equal(view.saves.length, 2);

  let attempts = 0;
  const retry = picker({ onResolve() { if (++attempts === 1) throw new Error('retry'); } });
  const remove = retry.draw().tile('general', 'remove');
  remove.onSingle();
  assert.deepEqual(retry.afterActions, []);
  remove.onSingle();
  await Promise.resolve();
  assert.equal(attempts, 2);
  assert.deepEqual(retry.afterActions, ['resolve']);
});

function sheet(options: Partial<FieldDeferralListSheetProps> = {}) {
  const saves: Parameters<FieldDeferralListSheetProps['onSave']>[] = [];
  const removals: string[] = [];
  const view = render(createElement(Sheet, {
    lists, time: '12:30', currentListId: 'general', currentRevision: '7', currentAudience: row.audience,
    canRemove: true, onDismiss() {}, onRemove(id) { removals.push(id); }, onSave(...args) { saves.push(args); },
    ...options,
  }));
  return { ...view, saves, removals };
}

test('the list sheet removes only the current list, preserving recipients for moves and updates', () => {
  const unchanged = sheet();
  const remove = unchanged.tile('general', 'remove');
  assert.match(remove.button, /lucide-list-minus/);
  assert.ok(remove.button.includes(fieldV090Wave2Zh.deferralSheetTileRemove));
  assert.ok(unchanged.html.includes(fieldV090Wave2Zh.deferralSheetHintCurrent));
  remove.onSingle();
  assert.deepEqual(unchanged.removals, ['general']);
  assert.deepEqual(unchanged.saves, []);
  const changed = sheet({ timeChanged: true, time: '13:00' });
  const update = changed.tile('general', 'update');
  assert.match(update.button, /更新为 13:00/);
  assert.match(update.button, /lucide-check/);
  assert.ok(changed.html.includes(fieldV090Wave2Zh.deferralSheetHintChanged));
  update.onSingle();
  assert.deepEqual(changed.saves, [['general', row.audience, true]]);
  assert.deepEqual(changed.removals, []);
  const moving = sheet();
  moving.tile('later', 'move').onSingle();
  assert.deepEqual(moving.saves, [['later', row.audience, true]]);
  assert.deepEqual(moving.removals, []);
});

test('sheet double tap, hold, and removal permission fallback keep distinct actions', () => {
  const all = sheet();
  const target = all.tile('general', 'remove');
  target.onPendingTap();
  target.onPendingTapCancel();
  target.onDouble();
  assert.deepEqual(all.saves, [['general', { kind: 'all' }, false]]);
  assert.deepEqual(all.removals, []);
  const held = sheet();
  held.tile('general', 'remove').onHold({} as HTMLElement);
  assert.deepEqual(held.saves, []);
  assert.deepEqual(held.removals, []);
  const fallback = sheet({ canRemove: false });
  fallback.tile('general', 'update').onSingle();
  assert.deepEqual(fallback.saves, [['general', row.audience, true]]);
  assert.deepEqual(fallback.removals, []);
  const empty = sheet({ currentListId: undefined, currentAudience: undefined, currentRevision: undefined });
  empty.tile('later', 'add', null).onSingle();
  assert.deepEqual(empty.saves, [['later', { kind: 'self' }, false]]);
});

test('the compact panel and menu resolve the same row without completing purchases or clearing unrelated reminders', async () => {
  const { createDeferralPanel } = await server.ssrLoadModule('/src/components/live-field/fieldPurchases.tsx') as
    typeof import('../src/components/live-field/fieldPurchases.tsx');
  const task = { taskId: row.taskId, eventDay: day, eventBoothId: 'booth' } as CloudDemandTask;
  const allDeferrals = new Map([[task.taskId, row]]);
  const notices: string[] = [];
  const calls: unknown[][] = [];
  const reminders = [
    { tab: 'deferred', taskId: task.taskId, deferralKind: 'general' },
    { tab: 'deferred', taskId: task.taskId, deferralKind: 'signing' },
    { tab: 'deferred', taskId: 'other', deferralKind: 'general' },
  ];
  let remaining = reminders;
  let mutations = 0;
  let failure: unknown;
  const snapshot = { canWrite: true, startsAt: null, endsAt: null };
  const session = { online: true, locale: 'zh-CN', preferences: { deferral: { enabled: true } } };
  const model = {
    props: { maps: [] }, session, roster: {}, draftReader: {},
    mapChat: {
      setReminders: (update: (items: typeof reminders) => typeof reminders) => { remaining = update(reminders); },
      setNotice: ({ body }: { body: string }) => notices.push(body),
    },
    updates: {
      boothsById: new Map(), states: new Map(), boothQueue: { completions: new Map(), entries: new Map() },
      pollerRef: { current: { recordLocalMutation() { mutations++; } } },
    },
    sync: {
      allDeferrals, deferralLists: lists.slice(0, 1), purchaseQueue: { tasks: new Map() },
      deferralDefaults: { defaultTime: '12:30', reminderTemplate: 'test', timeStep: 5, leadMinutes: 5 },
    },
    deferralUpdates: { deferrals: { snapshot, async resolveBooth(...args: unknown[]) {
      if (failure) throw failure;
      calls.push(args);
    } } },
  };
  const panel = () => createDeferralPanel(model as unknown as Parameters<typeof createDeferralPanel>[0]);
  assert.equal(panel().canRemoveDeferral(task), true);
  let afterResolve = 0;
  const compact = panel().deferralPanel(task, false, { onAfterResolve() { afterResolve++; } });
  render(compact).tile('general', 'remove').onSingle();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(afterResolve, 1);
  assert.equal(await panel().removeDeferral(task), true);
  const expected = [task, 'cancelled', '7', undefined, 'general'];
  assert.deepEqual(calls, [expected, expected]);
  assert.equal(mutations, 2);
  assert.deepEqual(remaining, reminders.slice(1));
  assert.equal(notices.at(-1), fieldCoreZh.noticeDeferralResolvedCancelled);
  failure = new Error('conflict');
  assert.equal(await panel().removeDeferral(task), false);
  assert.equal(notices.at(-1), 'conflict');
  failure = 'unknown';
  assert.equal(await panel().removeDeferral(task), false);
  assert.equal(notices.at(-1), fieldCoreZh.cancelRevisitError);
  failure = undefined;
  session.online = false;
  assert.equal(panel().canRemoveDeferral(task), true);
  assert.equal(await panel().removeDeferral(task), false);
  session.online = true;
  snapshot.canWrite = false;
  assert.equal(await panel().removeDeferral(task), false);
  snapshot.canWrite = true;
  allDeferrals.set(task.taskId, { ...row, canEdit: false });
  assert.equal(panel().canRemoveDeferral(task), false);
  assert.equal(await panel().removeDeferral(task), false);
  assert.equal(calls.length, 2);
});

test('removal copy is consistent in the drawer, menu, tile and sheet in all three locales', () => {
  const locales = [
    ['zh-CN', fieldDeepCardZh, fieldCoreZh, fieldV090Zh, fieldV090Wave2Zh, '移出滞后', '已移出滞后', '再点一次移出滞后'],
    ['ja', fieldDeepCardJa, fieldCoreJa, fieldV090Ja, fieldV090Wave2Ja, '後回しから外す', '後回しから外しました', 'もう一度タップで外す'],
    ['en', fieldDeepCardEn, fieldCoreEn, fieldV090En, fieldV090Wave2En, 'Remove deferral', 'Removed from deferral', 'Tap again to remove'],
  ] as const;
  try {
    for (const [locale, deep, core, wave1, wave2, label, outcome, hint] of locales) {
      setLocale(locale);
      assert.equal(deep.deferralResolveCancelBtn, label);
      assert.equal(core.cancelRevisitBtn, label);
      assert.ok(deep.deferralResolveCancelAria.includes(label));
      assert.ok(deep.deferralResolveHint.includes(label));
      assert.equal(deep.deferralOutcomeCancelled, outcome);
      assert.match(core.noticeDeferralResolvedCancelled, /留在待办|ToDoに残ります|stays in To-Do/);
      assert.ok(wave1.deferralTileRemoveAria.toLowerCase().includes(label.toLowerCase()));
      assert.equal(wave2.deferralStatusRemove, hint);
      const drawer = picker().draw();
      assert.ok(drawer.html.includes(deep.deferralResolveCancelAria));
      const rail = picker({ compact: true }).draw();
      assert.ok(rail.html.includes(hint));
      assert.ok(rail.tile('general', 'remove').button.includes(wave1.deferralRemoveShort));
      const open = sheet();
      assert.ok(open.html.includes(wave2.deferralSheetHintCurrent));
      assert.ok(open.tile('general', 'remove').button.includes(wave2.deferralSheetTileRemove));
      assert.doesNotMatch(drawer.html + rail.html + open.html, /\{(?:name|time|from|to)\}|undefined/);
    }
  } finally { setLocale('zh-CN'); }
});

test('catalog keys and placeholders stay aligned, and deferral files stay within size and CSS limits', () => {
  const signature = (catalog: Record<string, string>) => Object.fromEntries(Object.entries(catalog)
    .map(([key, value]) => [key, (value.match(/\{\w+\}/g) ?? []).sort()]));
  for (const [zh, ja, en] of [
    [fieldCoreZh, fieldCoreJa, fieldCoreEn], [fieldDeepCardZh, fieldDeepCardJa, fieldDeepCardEn],
    [fieldV090Zh, fieldV090Ja, fieldV090En], [fieldV090Wave2Zh, fieldV090Wave2Ja, fieldV090Wave2En],
  ]) {
    assert.deepEqual(signature(ja), signature(zh));
    assert.deepEqual(signature(en), signature(zh));
  }
  for (const [file, limit] of [['FieldDeferral.tsx', 500], ['live-field/fieldPurchases.tsx', 500], ['field-deferral.css', 350]] as const) {
    const source = readFileSync(new URL('../src/components/' + file, import.meta.url), 'utf8');
    assert.ok(source.split(/\r?\n/).length <= limit, file);
    if (file.endsWith('.css')) {
      assert.doesNotMatch(source, /#[\da-f]{3,8}\b|\b(?:rgb|hsl)a?\s*\(|pan-x|overflow-x:\s*(?:auto|scroll)|overflow:\s*auto\s+hidden/i);
      assert.match(source, /\.field-deferral-confirm-stack\s*\{[^}]*flex-direction:\s*column/);
    }
  }
});

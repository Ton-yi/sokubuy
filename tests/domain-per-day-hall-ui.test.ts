import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { act, createElement, isValidElement, useState, type ReactNode, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createServer } from 'vite';
import { MAP_TEMPLATE_FILE_FORMAT } from '../src/domain/map-template-file.ts';
import type { CloudMapDraft } from '../src/lib/cloud-map-drafts.ts';
import { summarizeHallMultiDayCoverage } from '../src/lib/map-multiday.ts';

const venue = { id: 'venue', name: '会场', address: '', description: '', created_at: '' };
const halls = ['东4', '西1', '南1'].map(name => ({ id: name, name, venue_id: venue.id }));
const [east, west, south] = halls;
const days = [29, 30, 31].map((day, i) => ({ date: '2026-12-' + day, number: i + 1 }));
const template: CloudMapDraft = { id: 'source', scope: 'team', revision: 1, savedAt: '', hallId: east.id,
  file: { format: MAP_TEMPLATE_FILE_FORMAT, name: '东图', numbering: { format: 'compact', numberWidth: 2 }, cells: [
    { id: 'a', prefix: 'A', number: 1, split: 'single', geometry: { x: 0, y: 0, width: 1, height: 1 } }] } };
const configs = [[east, west], [east, south], [west]].flatMap((rows, day) =>
  rows.map(hall => ({ hall, venue, teamId: 'team', eventId: 'event', updatedAt: '', eventDay: days[day].date, configurationRevision: 1 })));
const map = (hall: typeof east, day: number) => ({ id: hall.id + day, name: hall.name, event_day: days[day].date,
  template_version_id: 'v1', hall: { ...hall, venue }, template: { version: 1 } });

test('identical maps on all associated days use the associated denominator; a single publication names its date', () => {
  const coverage = (publishedMaps: ReturnType<typeof map>[]) => summarizeHallMultiDayCoverage({
    hallId: east.id, days, configurations: configs, publishedMaps });
  assert.equal(coverage([map(east, 0), map(east, 1)]).label, '全日程通用 (2/2天)');
  assert.match(coverage([map(east, 1)]).label, /已配.*第2天|第2天.*已套用/);
  assert.doesNotMatch(coverage([map(east, 1)]).label, /待配齐|缺/);
});

type El = ReactElement<Record<string, any>>;
function* elements(value: ReactNode): Generator<El> {
  if (Array.isArray(value)) { for (const child of value) yield* elements(child); }
  else if (isValidElement<Record<string, any>>(value)) { yield value; yield* elements(value.props.children); }
}
function words(value: ReactNode): string {
  if (Array.isArray(value)) return value.map(words).join('');
  return isValidElement<{ children?: ReactNode }>(value) ? words(value.props.children) : typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

async function mount(t: TestContext, live = false) {
  const server = await createServer({ appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { default: Page } = await server.ssrLoadModule('/src/components/MapManagement.tsx') as typeof import('../src/components/MapManagement.tsx');
  const doc = new EventTarget();
  const globals = { document: doc, window: Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: class {} }), IS_REACT_ACT_ENVIRONMENT: true };
  const prev = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: doc }) as unknown as DocumentFragment);
  t.after(async () => { await act(async () => root.unmount()); for (const k of Object.keys(globals)) {
    if (prev[k]) Object.defineProperty(globalThis, k, prev[k]); else Reflect.deleteProperty(globalThis, k);
  } });
  const actions: unknown[][] = [];
  const selected: string[][] = [];
  let view: ReactNode;
  function Probe() {
    const [day, setDay] = useState(days[0].date);
    const publishedMaps = live ? [map(east, 0), map(west, 0)] : [map(west, 0)];
    const activityDraft = { ...template, id: 'draft', eventId: 'event' };
    view = Page({ teamName: '测试', venues: [venue], halls, templates: [template], activityOnly: true,
      canEdit: true, canEditActivity: true, onEditTemplate() {}, onAttachHall: async (...args) => { actions.push(args); },
      onRemoveActivityHall: async (...args) => { actions.push(args); return { removed: true }; },
      onApplyTemplate: async () => {}, onApplyTemplateMultiDay: async (_template, _hall, targets) => {
        selected.push(targets.map(d => d.date)); return { ok: true, appliedDays: [], replacedDays: [], operationKeys: [] }; },
      onSyncActivityMapDays: async (_draft, _hall, targets) => { selected.push(targets.map(d => d.date)); return { ok: true, updatedDays: [], operationKeys: [] }; },
      activity: { id: 'event', name: 'C109', day, dayNumber: days.find(x => x.date === day)!.number, days, onDayChange: setDay,
        venues: [venue], attachedHalls: halls, allConfigurations: configs, publishedMaps,
        removalDirectory: { venueIds: new Set([venue.id]), hallVenues: new Map(halls.map(h => [h.id, venue.id])) },
        halls: configs.filter(c => c.eventDay === day).map(c => ({ ...c, published: publishedMaps.find(m => m.hall.id === c.hall.id && m.event_day === day),
          draft: live && c.hall.id === east.id && day === days[0].date ? activityDraft : undefined })) } });
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  function find(pred: (el: El) => boolean) { const node = [...elements(view)].find(pred); assert.ok(node, 'expected control'); return node; }
  return { nodes: () => [...elements(view)], find, actions, selected,
    click: (el: El) => act(async () => el.props.onClick()), text: () => words(view) };
}

test('day pills switch between East/West and East/South without a missing-date warning', async t => {
  const ui = await mount(t);
  const visible = () => ui.nodes().filter(el => el.type === 'button' && el.props.className === 'map-management-row')
    .map(el => words(el.props.children)).filter(label => halls.some(h => label.startsWith(h.name))).map(label => label.slice(0, 2));
  assert.deepEqual(visible(), ['东4', '西1']);
  assert.doesNotMatch(ui.text(), /待配齐/);
  await ui.click(ui.find(el => el.props.role === 'tab' && el.props.title?.includes(days[1].date)));
  assert.deepEqual(visible(), ['东4', '南1']);
});

test('team template apply preselects attached hall days, leaving other days available for explicit attachment', async t => {
  const ui = await mount(t);
  const tabs = ui.find(el => typeof el.props.renderTemplate === 'function');
  const card = tabs.props.renderTemplate(template);
  await act(async () => card.props.apply.onClick());
  const labels = ui.nodes().filter(el => el.type === 'label' && el.props.className === 'map-management-day-option');
  const boxes = labels.map(label => [...elements(label)].find(el => el.type === 'input')!);
  assert.deepEqual(boxes.map(el => el.props.checked), [true, true, false]);
  assert.match(words(labels[2]), /一并关联此展厅/);
  await act(async () => boxes[2].props.onChange({ currentTarget: { checked: true } }));
  await ui.click(ui.find(el => el.type === 'button' && /复制并套用到 3 个举办日/.test(words(el))));
  assert.deepEqual(ui.selected, [days.map(d => d.date)]);
});

test('activity sync can publish an unassociated day on request; only associated target days start checked', async t => {
  const ui = await mount(t, true);
  const tabs = ui.find(el => typeof el.props.renderTemplate === 'function');
  const card = tabs.props.renderTemplate({ ...template, eventId: 'event', id: 'draft' }, [], { tab: 'applied' });
  await act(async () => card.props.moreItems.find((item: { id: string; hidden?: boolean }) => item.id === 'sync-days' && !item.hidden).onSelect());
  const labels = ui.nodes().filter(el => el.type === 'label' && el.props.className === 'map-management-day-option');
  const boxes = labels.map(label => [...elements(label)].find(el => el.type === 'input')!);
  assert.deepEqual(boxes.map(el => el.props.checked), [true, false]);
  assert.equal(boxes[1].props.disabled, false);
  assert.match(words(labels[1]), /一并关联此展厅/);
  await act(async () => boxes[1].props.onChange({ currentTarget: { checked: true } }));
  await ui.click(ui.find(el => el.type === 'button' && /确认同步/.test(words(el))));
  assert.deepEqual(ui.selected, [[days[1].date, days[2].date]]);
});

test('shared hall removal defaults to the displayed date and requires explicit selection for all dates', async t => {
  const ui = await mount(t);
  const open = async () => { const menu = ui.find(el => el.props.ariaLabel === '展厅 东4 的更多操作');
    await act(async () => menu.props.items.find((item: { id: string; hidden?: boolean }) => item.id === 'remove' && !item.hidden).onSelect()); };
  await open();
  const option = (pattern: RegExp) => ui.find(el => el.type === 'label' && pattern.test(words(el)));
  const radio = (label: El) => [...elements(label)].find(el => el.props.type === 'radio')!;
  assert.equal(radio(option(/仅从第1天移出/)).props.checked, true);
  await ui.click(ui.find(el => el.type === 'button' && /确认.*移除/.test(words(el))));
  assert.equal(ui.actions[0][2], days[0].date);
  await open();
  await act(async () => radio(option(/从全部举办日移出/)).props.onChange());
  await ui.click(ui.find(el => el.type === 'button' && /确认.*移除/.test(words(el))));
  assert.equal(ui.actions[1][2], null);
});

test('attach picker defaults to current day and supports atomic all-day attachment', async t => {
  const ui = await mount(t);
  await ui.click(ui.find(el => el.props['aria-label'] === '添加会场的展厅到活动'));
  const options = ui.nodes().filter(el => el.type === 'label' && /添加到/.test(words(el)));
  const boxes = options.map(el => [...elements(el)].find(node => node.props.type === 'radio')!);
  assert.deepEqual(boxes.map(el => el.props.checked), [true, false]);
  await act(async () => boxes[1].props.onChange());
  const item = ui.find(el => el.props.name === '西1' && typeof el.props.onSelect === 'function');
  assert.equal(item.props.disabled, false, 'day one already contains West but day two still needs it');
  await act(async () => item.props.onSelect());
  assert.equal(ui.actions[0][1], 'all');
});

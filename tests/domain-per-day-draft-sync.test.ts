import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { MAP_TEMPLATE_FILE_FORMAT } from '../src/domain/map-template-file.ts';

type El = ReactElement<Record<string, any>>;
function* walk(value: ReactNode): Generator<El> {
  if (Array.isArray(value)) { for (const child of value) yield* walk(child); }
  else if (isValidElement<Record<string, any>>(value)) { yield value; yield* walk(value.props.children); }
}

test('a saved nonempty current-day draft can copy to another date before its source day is published', async t => {
  const server = await createServer({ appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { default: Management } = await server.ssrLoadModule('/src/components/MapManagement.tsx');
  const venue = { id: 'v', name: '会场' }, hall = { id: 'h', name: '东馆', venue_id: 'v' };
  const days = [{ date: '2026-12-29', number: 1 }, { date: '2026-12-30', number: 2 }];
  const cell = { id: 'a', prefix: 'A', number: 1, split: 'single', geometry: { x: 0, y: 0, width: 1, height: 1 } };
  const file = { name: '东馆草稿', format: MAP_TEMPLATE_FILE_FORMAT, numbering: { format: 'compact', numberWidth: 2 }, cells: [cell] };
  const draft = { id: 'draft', eventId: 'event', hallId: hall.id, revision: 2, file };
  const buildProps = (source = draft, activeDate = days[0].date, canEditActivity = true) => {
    const onDay = activeDate === days[0].date;
    const config = { venue, hall, draft: source, eventDay: days[0].date, configurationRevision: 1 };
    return {
      activityOnly: true, teamName: '团队', venues: [venue], halls: [hall], templates: [], canEditActivity,
      onEditTemplate() {}, onApplyTemplate() {}, onSyncActivityMapDays() {}, appliedActivityTemplates: [{
        eventDay: days[0].date, template: source, published: false }],
      activity: { id: 'event', name: 'C109', day: activeDate, dayNumber: onDay ? 1 : 2, days, venues: [venue],
        attachedHalls: [hall], halls: [onDay ? config : { venue, hall }], publishedMaps: [], allConfigurations: [config],
        removalDirectory: { venueIds: new Set([venue.id]), hallVenues: new Map([[hall.id, venue.id]]) } },
    };
  };
  const doc = new EventTarget();
  const globals = { document: doc, window: Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: class {} }), IS_REACT_ACT_ENVIRONMENT: true };
  const prev = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: doc }) as unknown as DocumentFragment);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const k of Object.keys(globals)) {
      if (prev[k]) Object.defineProperty(globalThis, k, prev[k]); else Reflect.deleteProperty(globalThis, k);
    }
  });
  const hasSyncDaysAction = async (source = draft, activeDate = days[0].date, canEditActivity = true) => {
    let view: ReactNode;
    function Probe() { view = Management(buildProps(source, activeDate, canEditActivity)); return null; }
    await act(async () => root.render(createElement(Probe)));
    const tabs = [...walk(view)].find(el => typeof el.props.renderTemplate === 'function');
    const card = tabs?.props.renderTemplate(source, [{ eventDay: days[0].date, template: source, published: false }], { tab: 'applied' });
    const items = (card?.props.moreItems ?? []) as { id: string; hidden?: boolean }[];
    return items.some(item => item.id === 'sync-days' && !item.hidden);
  };
  assert.match(renderToStaticMarkup(createElement(Management, buildProps())), /套用到活动/);
  assert.equal(await hasSyncDaysAction(), true);
  assert.equal(await hasSyncDaysAction({ ...draft, file: { ...file, cells: [] } }), false);
  assert.equal(await hasSyncDaysAction({ ...draft, revision: 0 }), false);
  assert.equal(await hasSyncDaysAction(draft, days[1].date), false);
  assert.equal(await hasSyncDaysAction(draft, days[0].date, false), false);
});

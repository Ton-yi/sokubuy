import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { MAP_TEMPLATE_FILE_FORMAT } from '../src/domain/map-template-file.ts';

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
  const render = (source = draft, activeDate = days[0].date, canEditActivity = true) => {
    const onDay = activeDate === days[0].date;
    const config = { venue, hall, draft: source, eventDay: days[0].date, configurationRevision: 1 };
    return renderToStaticMarkup(createElement(Management, {
      activityOnly: true, teamName: '团队', venues: [venue], halls: [hall], templates: [], canEditActivity,
      onEditTemplate() {}, onApplyTemplate() {}, onSyncActivityMapDays() {}, appliedActivityTemplates: [{
        eventDay: days[0].date, template: source, published: false }],
      activity: { id: 'event', name: 'C109', day: activeDate, dayNumber: onDay ? 1 : 2, days, venues: [venue],
        attachedHalls: [hall], halls: [onDay ? config : { venue, hall }], publishedMaps: [], allConfigurations: [config],
        removalDirectory: { venueIds: new Set([venue.id]), hallVenues: new Map([[hall.id, venue.id]]) } },
    }));
  };
  assert.match(render(), /套用到活动/);
  assert.match(render(), /同步／复制到其他日程/);
  assert.doesNotMatch(render({ ...draft, file: { ...file, cells: [] } }), /同步／复制到其他日程/);
  assert.doesNotMatch(render({ ...draft, revision: 0 }), /同步／复制到其他日程/);
  assert.doesNotMatch(render(draft, days[1].date), /同步／复制到其他日程/);
  assert.doesNotMatch(render(draft, days[0].date, false), /同步／复制到其他日程/);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { MAP_TEMPLATE_FILE_FORMAT } from '../src/domain/map-template-file.ts';
import type { AppliedActivityMapTemplate } from '../src/lib/activity-map-template-selection.ts';
import {
  activityApplyActionLabel, activityDraftLabel, appliedUseOnDay, confirmApplyLabel, eventDayLabel, liveMapLabel, newerTeamTemplate,
  preferredActivityTemplateTab, replacementCheckKey, replacementConfirmState, resolveActivityTemplateTab, teamTemplateLabel,
} from '../src/lib/activity-map-template-ux.ts';
import type { CloudMapDraft } from '../src/lib/cloud-map-drafts.ts';

const venueId = '10000000-0000-4000-8000-000000000004';
const hall = '10000000-0000-4000-8000-000000000005';
const otherHall = '10000000-0000-4000-8000-000000000015';
const templateId = '10000000-0000-4000-8000-000000000006';
const otherId = '10000000-0000-4000-8000-000000000007';
const eventId = '10000000-0000-4000-8000-000000000003';
const mapId = '10000000-0000-4000-8000-000000000009';

function draft(id: string, revision: number, extra: Partial<CloudMapDraft> & { localOnly?: true } = {}): CloudMapDraft & { localOnly?: true } {
  return {
    id, revision, scope: 'team:templates', hallId: hall,
    file: { format: MAP_TEMPLATE_FILE_FORMAT, name: `模板 ${id.slice(-1)}`, numbering: { format: 'hyphenated', numberWidth: 2 }, cells: [] },
    ...extra,
  } as CloudMapDraft & { localOnly?: true };
}

test('smart default tab opens all templates only when nothing is applied and team templates exist', () => {
  assert.equal(preferredActivityTemplateTab(0, 2), 'all');
  assert.equal(preferredActivityTemplateTab(0, 0), 'applied');
  assert.equal(preferredActivityTemplateTab(1, 3), 'applied');
  assert.equal(preferredActivityTemplateTab(0, 2, true), undefined, 'loading keeps the previous tab');
});

test('manual tab choice stays active across day switches on the same hall and resets on hall change', () => {
  const manual = { tab: 'applied' as const, hallId: hall };
  assert.equal(resolveActivityTemplateTab(manual, hall, 'all', 'all'), 'applied', 'manual click is not overridden on the same hall');
  assert.equal(resolveActivityTemplateTab(manual, hall, undefined, 'all'), 'applied', 'manual click survives loading flickers');
  assert.equal(resolveActivityTemplateTab(manual, otherHall, 'all', 'applied'), 'all', 'switching halls uses smart default');
  assert.equal(resolveActivityTemplateTab(undefined, hall, undefined, 'all'), 'all', 'while loading the settled tab is kept');
  assert.equal(resolveActivityTemplateTab({ tab: 'all', hallId: hall }, hall, 'applied', 'applied'), 'all');
});

test('newer revision is detected only against synced team templates', () => {
  const applied = draft(templateId, 3);
  assert.equal(newerTeamTemplate(applied, [draft(templateId, 5)])?.revision, 5);
  assert.equal(newerTeamTemplate(applied, [draft(templateId, 3)]), undefined);
  assert.equal(newerTeamTemplate(applied, [draft(templateId, 2)]), undefined);
  assert.equal(newerTeamTemplate(applied, [draft(templateId, 6, { localOnly: true })]), undefined, 'local-only drafts cannot be synced');
  assert.equal(newerTeamTemplate(applied, [draft(otherId, 9)]), undefined);
});

test('applied use lookup picks the current event day', () => {
  const uses: AppliedActivityMapTemplate[] = [
    { eventDay: '2026-11-13', template: draft(templateId, 2), published: true },
    { eventDay: '2026-11-14', template: draft(templateId, 4), published: true },
  ];
  assert.equal(appliedUseOnDay(uses, '2026-11-14')?.template.revision, 4);
  assert.equal(appliedUseOnDay(uses, '2026-11-15'), undefined);
});

test('semantic labels separate the team template from the live event-day map', () => {
  assert.equal(teamTemplateLabel(5), '团队共享模板（修订 5）');
  assert.equal(liveMapLabel(eventDayLabel(2, '2026-11-14'), 4), '第2天现场生效中（修订 4）');
  assert.equal(liveMapLabel('第1天', 1, '東１'), '第1天现场生效中：「東１」（修订 1）');
  assert.equal(activityDraftLabel('第1天', 3), '第1天活动草稿（修订 3）');
  assert.equal(eventDayLabel(undefined, null), '日期待定');
  assert.equal(eventDayLabel(undefined, '2026-11-13'), '2026-11-13');
});

test('editor apply action labels reflect save and update state', () => {
  assert.equal(activityApplyActionLabel(false, true), '保存并套用到本活动');
  assert.equal(activityApplyActionLabel(false, false), '套用到本活动');
  assert.equal(activityApplyActionLabel(true, true), '保存并更新本活动地图');
  assert.equal(activityApplyActionLabel(true, false), '更新本活动地图');
  assert.equal(confirmApplyLabel(true), '确认更新活动地图');
  assert.equal(confirmApplyLabel(false), '确认套用');
});

test('replacement confirmation requires a clean preview and lists every conflict', () => {
  const clear = { template_version_id: 'v', blocked: [], matched_count: 12, booth_count: 40 };
  const conflicted = { ...clear, blocked: ['A-01', 'B-12'] };
  assert.deepEqual(replacementConfirmState(false, undefined), { allowed: true, conflicts: [] });
  assert.deepEqual(replacementConfirmState(true, undefined), { allowed: false, conflicts: [] }, 'no preview yet blocks replacement');
  assert.deepEqual(replacementConfirmState(true, clear), { allowed: true, conflicts: [] });
  assert.deepEqual(replacementConfirmState(true, conflicted), { allowed: false, conflicts: ['A-01', 'B-12'] });
});

test('replacement check keys change with template revision and live map', () => {
  const key = replacementCheckKey({ id: templateId, revision: 3 }, 'map-1');
  assert.notEqual(key, replacementCheckKey({ id: templateId, revision: 4 }, 'map-1'));
  assert.notEqual(key, replacementCheckKey({ id: templateId, revision: 3 }, 'map-2'));
  assert.equal(key, replacementCheckKey({ id: templateId, revision: 3 }, 'map-1'));
});

test('Stage 8H template UX components render smart tabs, update banner, and distinct live/team labels', async () => {
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { default: ActivityMapTemplateTabs } = await server.ssrLoadModule('/src/components/ActivityMapTemplateTabs.tsx') as typeof import('../src/components/ActivityMapTemplateTabs.tsx');
    const { default: MapManagement } = await server.ssrLoadModule('/src/components/MapManagement.tsx') as typeof import('../src/components/MapManagement.tsx');
    const { default: MapWorkspaceShell } = await server.ssrLoadModule('/src/components/MapWorkspaceShell.tsx') as typeof import('../src/components/MapWorkspaceShell.tsx');

    const t1Rev1 = draft(templateId, 1);
    const t1Rev3 = draft(templateId, 3);
    const t2Rev1 = draft(otherId, 1);

    // 1. Smart default tab opens 全部模板 with count badges when applied=0 and all=2.
    const emptyAppliedMarkup = renderToStaticMarkup(createElement(ActivityMapTemplateTabs, {
      hallId: hall,
      currentDay: '2026-11-13',
      templates: [t1Rev3, t2Rev1],
      appliedTemplates: [],
      renderTemplate: (template, _uses, ctx) => createElement('div', { key: template.id, 'data-tab': ctx.tab }, template.file.name),
    }));
    assert.match(emptyAppliedMarkup, /本活动已套用<\/span><span[^>]*class="activity-map-template-tab-count"[^>]*data-empty="true"[^>]*>0<\/span>/);
    assert.match(emptyAppliedMarkup, /全部模板<\/span><span[^>]*class="activity-map-template-tab-count"[^>]*>2<\/span>/);
    assert.match(emptyAppliedMarkup, /aria-selected="true"[^>]*><span>全部模板/);
    assert.match(emptyAppliedMarkup, /data-tab="all"/);

    // 2. MapManagement renders prominent revision diff banner + sync CTA on applied card when team template is newer.
    const venueObj = { id: venueId, name: '東京ビッグサイト', address: null, description: null, created_at: '2026-11-10T01:00:00.000Z' };
    const hallObj = { id: hall, venue_id: venueId, name: '東１２３' };
    const liveMap = {
      id: mapId, team_id: 'team', event_id: eventId, name: '東１２３', event_day: '2026-11-13', hall: { id: hall, name: '東１２３', venue: { id: venueId, name: '東京ビッグサイト' } },
      background_path: null, background_width: 1600, background_height: 1000, background_opacity: 1, numbering: { format: 'hyphenated', numberWidth: 2 },
    } as never;
    const staleCardMarkup = renderToStaticMarkup(createElement(MapManagement, {
      teamName: '测试团',
      venues: [venueObj],
      halls: [hallObj],
      templates: [t1Rev3],
      appliedActivityTemplates: [{ eventDay: '2026-11-13', template: t1Rev1, published: true }],
      activity: {
        id: eventId, name: 'C107', dayNumber: 1, day: '2026-11-13',
        days: [{ date: '2026-11-13', number: 1 }],
        venues: [{ id: venueId, name: '東京ビッグサイト' }],
        attachedHalls: [hallObj],
        halls: [{ hall: hallObj, venue: { id: venueId, name: '東京ビッグサイト' }, published: liveMap }],
      },
      activityOnly: true,
      initialTab: 'activity',
      canEdit: true,
      canEditActivity: true,
      onEditTemplate() {},
      onApplyTemplate: async () => {},
      onPreviewReplacement: async () => ({ template_version_id: 'v', blocked: [], matched_count: 0, booth_count: 0 }),
    }));
    assert.match(staleCardMarkup, /模板已有新修订（修订 1 → 3）/);
    assert.match(staleCardMarkup, /同步更新到本活动/);
    assert.match(staleCardMarkup, /团队共享模板（修订 3）/);
    assert.match(staleCardMarkup, /第1天现场生效中（修订 1）/);

    // 3. No update banner when team template is localOnly or matches applied revision.
    const syncedCardMarkup = renderToStaticMarkup(createElement(MapManagement, {
      teamName: '测试团',
      venues: [venueObj],
      halls: [hallObj],
      templates: [draft(templateId, 3, { localOnly: true })],
      appliedActivityTemplates: [{ eventDay: '2026-11-13', template: t1Rev1, published: true }],
      activity: {
        id: eventId, name: 'C107', dayNumber: 1, day: '2026-11-13',
        days: [{ date: '2026-11-13', number: 1 }],
        venues: [{ id: venueId, name: '東京ビッグサイト' }],
        attachedHalls: [hallObj],
        halls: [{ hall: hallObj, venue: { id: venueId, name: '東京ビッグサイト' }, published: liveMap }],
      },
      activityOnly: true,
      initialTab: 'activity',
      canEdit: true,
      canEditActivity: true,
      onEditTemplate() {},
      onApplyTemplate: async () => {},
      onPreviewReplacement: async () => ({ template_version_id: 'v', blocked: [], matched_count: 0, booth_count: 0 }),
    }));
    assert.doesNotMatch(syncedCardMarkup, /模板已有新修订/);
    assert.doesNotMatch(syncedCardMarkup, /同步更新到本活动/);

    // 4. MapWorkspaceShell renders team template subtitle separately from live event-day status badge and save-and-update CTA.
    const shellMarkup = renderToStaticMarkup(createElement(MapWorkspaceShell, {
      title: '東１２３模板',
      subtitle: '团队共享模板（修订 3） · 東京ビッグサイト · 東１２３',
      liveStatus: { label: '第1天现场生效中（修订 1）', tone: 'stale', hint: '保存团队模板不会自动改动现场地图。' },
      templates: [],
      onSwitchTemplate() {},
      onRenameTemplate() {},
      onUploadBackground() {},
      onCreateBlank() {},
      onClose() {},
      onSave() {},
      applyAction: { label: '保存并更新本活动地图', enabled: true, onClick() {} },
      children: createElement('div', null, 'canvas'),
    }));
    assert.match(shellMarkup, /团队共享模板（修订 3）/);
    assert.match(shellMarkup, /class="map-ws-live-status"[^>]*data-tone="stale"[^>]*>.*第1天现场生效中（修订 1）/);
    assert.match(shellMarkup, /保存并更新本活动地图/);
  } finally {
    await server.close();
  }
});

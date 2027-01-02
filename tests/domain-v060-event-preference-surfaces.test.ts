import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { createRehearsalSupabaseClient } from '../src/lib/rehearsal-field-client.ts';
import { loadFieldOperations } from '../src/lib/field-operations.ts';
import { workspaceFromAccessSpaces } from '../src/lib/workspace-selection.ts';

const defaults = { assignmentEnabled: true, aiBoothNoteEnabled: false, dualDeferralEnabled: false, requireTaskProducts: true };
// Wave 2 rehearsal seed keeps [general, signing] active for seeded dual-deferral demo booths.
const rehearsalDefaults = { ...defaults, dualDeferralEnabled: true };
const changed = { assignmentEnabled: false, aiBoothNoteEnabled: true, dualDeferralEnabled: true, requireTaskProducts: false };
const rehearsalChanged = { ...changed, dualDeferralEnabled: false };
const flags = (row: object) => Object.fromEntries(Object.keys(defaults).map(key => [key, Reflect.get(row, key)]));

test('workspace selection retains all four event preferences, including explicit false values', () => {
  const spaces = { teams: [], events: [{ id: 'e', teamId: 't', name: 'Test', ...changed }] };
  assert.deepEqual(flags(workspaceFromAccessSpaces(spaces as unknown as Parameters<typeof workspaceFromAccessSpaces>[0]).events[0]), changed);
});

test('rehearsal preference defaults and partial writes reach field_snapshot without changing assignees', async () => {
  const { client, teamId, eventId } = createRehearsalSupabaseClient();
  const snapshot = () => loadFieldOperations(client, teamId, eventId, new AbortController().signal);
  const before = await snapshot();
  assert.deepEqual(flags(before), rehearsalDefaults);
  for (const [key, value] of Object.entries(rehearsalChanged)) {
    const result = await client.rpc('update_event_preferences', { p_team_id: teamId, p_event_id: eventId, p_preferences: { [key]: value } });
    assert.equal(result.error, null);
  }
  const after = await snapshot();
  assert.deepEqual(flags(after), rehearsalChanged);
  assert.deepEqual(after.tasks.map(t => t.assigneeIds), before.tasks.map(t => t.assigneeIds));
});

test('assignment controls follow activity settings in task filters and desktop/mobile summaries', async t => {
  const server = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { useTaskListFilters } = await server.ssrLoadModule('/src/components/task-management/useTaskListFilters.tsx');
  const { TaskReviewSummary } = await server.ssrLoadModule('/src/components/task-management/TaskManagementViews.tsx');
  const { client, teamId, userId, eventId } = createRehearsalSupabaseClient();
  for (const assignmentEnabled of [true, false]) {
    for (const isMobile of [false, true]) {
      function TaskView() {
        const { filterControls, summary } = useTaskListFilters({
          data: { tasks: [], snapshot: { assignmentEnabled } }, callbacks: { current: {} }, scope: { client, teamId, userId, eventId },
          metadataAttempt: 0, authorized: true, page: 'tasks', review: null, viewport: { scene: 'crisp' }, isMobile,
        });
        return createElement('div', null, filterControls, createElement(TaskReviewSummary, {
          assignmentEnabled, summary, taskCount: 0, isMobile, progressPercent: 0, review: null, viewport: { scene: 'crisp' },
        }));
      }
      const html = renderToStaticMarkup(createElement(TaskView));
      if (!isMobile) assert.equal(html.includes('指派成员'), assignmentEnabled);
      assert.equal(html.includes('未指派'), assignmentEnabled);
    }
  }
});

test('desktop and mobile reconciliation expose the assignee filter only for enabled events', async t => {
  const server = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { default: Ledger } = await server.ssrLoadModule('/src/components/DesktopReconciliation.tsx');
  for (const isMobile of [false, true]) for (const assignmentEnabled of [true, false]) {
    const html = renderToStaticMarkup(createElement(Ledger, {
      scope: createRehearsalSupabaseClient(), tasks: [], days: [], day: 'all', halls: [], selectedTaskId: null, isMobile, assignmentEnabled,
      onDayChange() {}, onHallsChange() {}, onSelectTask() {}, onOpenTask() {},
    }));
    assert.equal(html.includes('指派成员'), assignmentEnabled);
  }
});

test('field detail and todo navigation guard assignment actions at their mounting sites', async () => {
  const [detail, filterData, tasks] = await Promise.all(['LiveFieldPage.tsx', 'live-field/fieldBoothFilterData.ts', 'TaskManagementPage.tsx'].map(name =>
    readFile(new URL('../src/components/' + name, import.meta.url), 'utf8')));
  assert.match(detail, /if\s*\([^)]*assignmentEnabled[^)]*\)\s*actions\.push\(\{ label: (?:t\('detailActionAssign'\)|'指派')/);
  assert.match(filterData, /const assigneeOptions\s*=\s*assignmentEnabled\b/);
  assert.match(tasks, /assignmentEnabled\s*&&\s*<AssignmentEditor/);
});

test('activity settings show four named preference switches with saved values and manager permissions', async t => {
  const server = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { ActivitySettingsPanel } = await server.ssrLoadModule('/src/components/ActivityManagementPanel.tsx');
  for (const canManage of [true, false]) {
    const html = renderToStaticMarkup(createElement(ActivitySettingsPanel, {
      ...createRehearsalSupabaseClient(), event: { id: 'e', name: 'Test', status: 'draft', startsAt: null, canManage, ...changed, mapBoothHyphenated: true }, onUpdated() {},
    }));
    assert.equal(html.includes('双滞后模式'), false);
    for (const [label, checked] of [['开启指派', false], ['AI 识别后填入摊位备注', true], ['地图摊位添加分隔符', true], ['添加任务必填购买商品', false]] as const) {
      const tag = [...html.matchAll(/<button\b[^>]*>/g)].map(match => match[0]).find(button => button.includes('aria-label="' + label + '"'));
      assert.ok(tag, label);
      assert.ok(tag.includes('role="switch"'));
      assert.ok(tag.includes('aria-checked="' + checked + '"'));
      assert.equal(/\bdisabled/.test(tag), !canManage);
    }
  }
});

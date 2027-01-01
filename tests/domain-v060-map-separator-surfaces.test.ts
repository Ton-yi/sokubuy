import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { formatBoothCodeForDisplay } from '../src/domain/booths.ts';
import { readEventPreferences } from '../src/lib/event-preferences.ts';
import { createRehearsalSupabaseClient } from '../src/lib/rehearsal-field-client.ts';
import { loadFieldOperations } from '../src/lib/field-operations.ts';
import type { MapTemplateFile } from '../src/domain/map-template-file.ts';

test('a new event defaults to compact and a stored separator choice survives preference decoding', () => {
  assert.equal(Reflect.get(readEventPreferences({}), 'mapBoothHyphenated'), false);
  assert.equal(Reflect.get(readEventPreferences({ mapBoothHyphenated: true }), 'mapBoothHyphenated'), true);
});

test('creating an activity draft starts with its event format and leaves new team templates independent', async t => {
  const server = await createServer({ appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { createMapFileActions } = await server.ssrLoadModule('/src/components/map-workbench/mapEditorTools.ts');
  const noop = () => {};
  for (const mapBoothHyphenated of [false, true]) {
    let format: string | undefined;
    const actions = createMapFileActions({ mapBoothHyphenated, operations: { setError: noop },
      canvas: { setTool: noop, setMainMenuOpen: noop, fitCanvas: noop }, workspaceOpen: true,
      creationFromManager: { current: false }, setEdit: (edit: { file: MapTemplateFile }) => { format = edit.file.numbering.format; },
      setMode: noop, setLocation: noop, setDialog: noop, notify: noop });
    actions.newMap('activity', null);
    assert.equal(format, mapBoothHyphenated ? 'hyphenated' : 'compact');
    actions.newMap('template', null);
    assert.equal(format, 'hyphenated');
  }
});

test('activity separator switch reflects the saved choice and the manager permission', async t => {
  const server = await createServer({ configFile: false, appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { ActivitySettingsPanel } = await server.ssrLoadModule('/src/components/ActivityManagementPanel.tsx');
  for (const canManage of [true, false]) for (const checked of [true, false]) {
    const html = renderToStaticMarkup(createElement(ActivitySettingsPanel, {
      ...createRehearsalSupabaseClient(), event: { id: 'event', name: 'C109', status: 'draft',
        startsAt: null, canManage, mapBoothHyphenated: checked }, onUpdated() {},
    }));
    const tag = [...html.matchAll(/<button\b[^>]*>/g)].find(([button]) => button.includes('aria-label="地图摊位添加分隔符"'))?.[0];
    assert.ok(tag);
    assert.ok(tag.includes('role="switch"') && tag.includes('aria-checked="' + checked + '"'));
    assert.equal(/\bdisabled/.test(tag), !canManage);
  }
});

test('rehearsal separator updates the O(1) display preference across reloads without rewriting template versions or booths', async () => {
  const entries = new Map<string, string>();
  const storage: Storage = { get length() { return entries.size; }, key: index => [...entries.keys()][index] ?? null, clear: () => entries.clear(),
    getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); } };
  const sandbox = createRehearsalSupabaseClient({ storage });
  const { client, teamId, eventId, location } = sandbox;
  const map = sandbox.getActivity(location.mapId)!.map;
  const unit = map.units.find(item => item.code === 'A-03a')!;
  assert.ok(unit);
  const initialVersion = map.templateVersionId;
  const initialFormat = map.numbering.format;
  for (const enabled of [false, true]) {
    const expectedDisplay = enabled ? 'A-03a' : 'A03a';
    const write = await client.rpc('update_event_preferences', { p_team_id: teamId, p_event_id: eventId, p_preferences: { mapBoothHyphenated: enabled } });
    assert.equal(write.error, null);
    assert.equal(write.data.mapBoothHyphenated, enabled);
    const field = await loadFieldOperations(client, teamId, eventId, new AbortController().signal);
    assert.equal(Reflect.get(field, 'mapBoothHyphenated'), enabled);
    const current = sandbox.getActivity(location.mapId)!.map;
    assert.equal(current.numbering.format, initialFormat);
    assert.equal(current.units.find(item => item.id === unit.id)?.code, unit.code);
    assert.equal(current.templateVersionId, initialVersion);
    assert.equal(formatBoothCodeForDisplay(current.units.find(item => item.id === unit.id)!.code, enabled), expectedDisplay);
    const dict = await client.rpc('get_event_map_booth_dictionary', { p_team_id: teamId, p_event_id: eventId, p_map_ids: [location.mapId] });
    assert.equal(dict.data[0].templateVersionId, initialVersion);
    assert.equal(dict.data[0].booths.find((tuple: string[]) => tuple[0] === unit.id)?.[1], unit.code);
    const tasks = await client.rpc('list_demand_tasks', { p_team_id: teamId, p_event_id: eventId });
    const bound = tasks.data.filter((task: { eventBoothId: string }) => task.eventBoothId === unit.id);
    assert.ok(bound.length > 0 && bound.every((task: { boothCode: string }) => formatBoothCodeForDisplay(task.boothCode, enabled) === expectedDisplay));
    const reloaded = createRehearsalSupabaseClient({ storage });
    assert.deepEqual(reloaded.getActivity(location.mapId)!.map, current);
    const reloadedField = await loadFieldOperations(reloaded.client, teamId, eventId, new AbortController().signal);
    assert.equal(Reflect.get(reloadedField, 'mapBoothHyphenated'), enabled);
  }
});

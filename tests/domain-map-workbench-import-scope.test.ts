import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ChangeEvent } from 'react';
import { createServer, type ViteDevServer } from 'vite';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import type { InspectedTemplateImport } from '../src/lib/map-template-package.ts';
import type { Edit, Target } from '../src/components/map-workbench/useMapDraftDirectory.ts';
import type * as EditorTools from '../src/components/map-workbench/mapEditorTools.ts';

let server: ViteDevServer;
let actions: typeof EditorTools.createMapFileActions;
before(async () => {
  server = await createServer({
    appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  ({ createMapFileActions: actions } = await server.ssrLoadModule('/src/components/map-workbench/mapEditorTools.ts'));
});
after(async () => { await server?.close(); });

const template: MapTemplateFile = {
  format: MAP_TEMPLATE_FILE_FORMAT, name: 'Imported booths', numbering: { format: 'hyphenated', numberWidth: 2 }, cells: [],
};
const fileEvent = () => ({
  currentTarget: { files: [new File([JSON.stringify(template)], 'booths.json')], value: 'booths.json' },
} as unknown as ChangeEvent<HTMLInputElement>);

function setup(mode: Target, workspaceOpen: boolean, canEditTemplates: boolean, canEditActivity: boolean) {
  const location = { venueId: 'venue', venueName: 'Venue', hallId: 'hall', hallName: 'Hall' };
  const existing: Edit = { id: 'day-2-draft', revision: 3, dirty: false, eventId: 'event', hallId: location.hallId,
    venueId: location.venueId, location, file: { ...template, name: 'Saved booths' },
    image: { blob: new Blob(['old image']), name: 'old.png', width: 10, height: 20 }, imageHash: 'old-hash', imagePath: 'old-path' };
  const state = { mode, edit: existing, inspected: undefined as InspectedTemplateImport | undefined, workspaceOpen };
  const autosaveBlockedFor = { current: null as string | null };
  const noop = () => {};
  const handlers = actions({
    mode, workspaceOpen, edit: existing, eventId: 'event', capabilities: { canEditTemplates, canEditActivity },
    setMode: (target: Target) => { state.mode = target; },
    setEdit: (draft: Edit) => { state.edit = draft; },
    setLocation: noop, notify: noop, setNotice: noop,
    onImportInspected: (inspected: InspectedTemplateImport) => { state.inspected = inspected; },
    onWorkspaceChange: (open: boolean) => { state.workspaceOpen = open; },
    operations: { setError: noop, setBusy: noop }, canvas: { setTool: noop, fitCanvas: noop },
    includeImage: { current: true }, autosaveBlockedFor, resetImportedActivityEditor: noop,
  } as unknown as Parameters<typeof actions>[0]);
  return { state, handlers, existing, autosaveBlockedFor };
}

test('activity-only import edits the saved day-two draft in memory until explicitly saved', async () => {
  const { state, handlers, existing, autosaveBlockedFor } = setup('activity', true, false, true);
  await handlers.importFile(fileEvent());
  assert.deepEqual(state.inspected?.template, template);
  assert.equal(state.edit, existing);
  handlers.openImportedInEditor(state.inspected!, { ...existing.location!, hallId: 'another-hall' });
  assert.equal(state.mode, 'activity');
  assert.equal(state.edit.id, 'day-2-draft');
  assert.equal(state.edit.revision, existing.revision);
  assert.equal(state.edit.eventId, existing.eventId);
  assert.deepEqual(state.edit.location, existing.location);
  assert.equal(state.edit.hallId, existing.hallId);
  assert.equal(state.edit.venueId, existing.venueId);
  assert.equal(state.edit.image, undefined);
  assert.equal(state.edit.imageHash, undefined);
  assert.equal(state.edit.imagePath, undefined);
  assert.equal(autosaveBlockedFor.current, 'day-2-draft:3');
  assert.equal(state.edit.dirty, true);
  assert.equal(existing.dirty, false);
  assert.equal(state.edit.file.name, template.name);
});

test('activity handoff uses the imported attachment and retains the current hall with an unassigned library target', () => {
  const { state, handlers, existing } = setup('activity', true, true, true);
  const image = { blob: new Blob(['new image']), name: 'new.png', width: 12, height: 34 };
  handlers.openImportedInEditor({ template, image }, null);
  assert.equal(state.edit.image, image);
  assert.equal(state.edit.location, existing.location);
  assert.equal(state.edit.imageHash, undefined);
  assert.equal(state.edit.imagePath, undefined);
});

test('team library import targets a new team draft after the activity editor has closed', async () => {
  const { state, handlers, existing } = setup('activity', false, true, false);
  await handlers.importFile(fileEvent());
  assert.deepEqual(state.inspected?.template, template);
  handlers.openImportedInEditor(state.inspected!, null);
  assert.equal(state.mode, 'template');
  assert.equal(state.workspaceOpen, true);
  assert.notEqual(state.edit.id, existing.id);
  assert.equal(state.edit.revision, 0);
});

test('read and dialog handoff both honor permission for the destination draft', async () => {
  for (const scenario of [
    ['activity', true, true, false], ['template', true, false, true], ['activity', false, false, true],
  ] as const) {
    const { state, handlers, existing } = setup(scenario[0], scenario[1], scenario[2], scenario[3]);
    await handlers.importFile(fileEvent());
    assert.equal(state.inspected, undefined);
    handlers.openImportedInEditor({ template }, null);
    assert.equal(state.edit, existing);
    assert.equal(state.mode, scenario[0]);
    assert.equal(state.workspaceOpen, scenario[1]);
  }
});

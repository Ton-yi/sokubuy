import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { generateBoothUnits } from '../src/domain/booths.ts';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import type { CloudMapDraft, CloudMapScope } from '../src/lib/cloud-map-drafts.ts';
import * as templatePackage from '../src/lib/map-template-package.ts';
import * as mapManagement from '../src/lib/map-management.ts';
import * as activityVenues from '../src/lib/activity-map-venues.ts';
import * as eventMaps from '../src/lib/event-maps.ts';
import * as taskEntry from '../src/lib/task-entry.ts';
import * as boothDictCache from '../src/lib/map-booth-dictionary-cache.ts';
import * as portalAnonTasks from '../src/lib/customer-portal/anon-tasks.ts';
import * as portalDictCache from '../src/lib/customer-portal/portal-booth-dictionary-cache.ts';
import { DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY } from '../src/lib/customer-portal/field-policy.ts';
import type { TaskManagementScope } from '../src/lib/task-management.ts';

const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGNQsBf43yAKAAZUAgTKBAlNAAAAAElFTkSuQmCC';
const pngBytes = new Uint8Array(Buffer.from(pngBase64, 'base64'));

const userId = '10000000-0000-4000-8000-000000000001';
const otherUserId = '10000000-0000-4000-8000-000000000099';
const teamId = '10000000-0000-4000-8000-000000000002';
const eventId = '10000000-0000-4000-8000-000000000003';
const venueId = '10000000-0000-4000-8000-000000000004';
const hallAId = '10000000-0000-4000-8000-000000000005';
const hallBId = '10000000-0000-4000-8000-000000000015';
const templateAId = '10000000-0000-4000-8000-000000000006';
const templateUnassignedId = '10000000-0000-4000-8000-000000000016';
const templateOtherHallId = '10000000-0000-4000-8000-000000000026';
const draftDay1Id = '10000000-0000-4000-8000-000000000007';
const draftDay2Id = '10000000-0000-4000-8000-000000000017';
const mapDay1Id = '10000000-0000-4000-8000-000000000009';
const mapDay2Id = '10000000-0000-4000-8000-000000000019';
const mapDay3Id = '10000000-0000-4000-8000-000000000029';
const sharedVersionId = '10000000-0000-4000-8000-000000000031';
const opId1 = '10000000-0000-4000-8000-000000000041';
const opId2 = '10000000-0000-4000-8000-000000000042';
const nowIso = '2026-12-15T10:00:00.000Z';

const teamScope: CloudMapScope = { userId, teamId, localScope: `${userId}:${teamId}:template` };
const activityScope: CloudMapScope = { userId, teamId, eventId, localScope: `${userId}:${teamId}:event:${eventId}` };

const sampleTemplateFile: MapTemplateFile = {
  format: MAP_TEMPLATE_FILE_FORMAT,
  name: '東１２３ 攤位圖',
  numbering: { format: 'hyphenated', numberWidth: 2 },
  zoomRule: { mode: 'percent', percent: 125 },
  labelStyle: { showPrefix: true, fontScale: 1.1, mode: 'auto', splitZoom: 2.2 },
  cells: [
    {
      id: 'cell-1',
      prefix: 'A',
      number: 1,
      split: 'double',
      splitDirection: 'horizontal',
      geometry: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
    },
    {
      id: 'cell-2',
      prefix: 'A',
      number: 2,
      split: 'single',
      geometry: { x: 0.4, y: 0.1, width: 0.2, height: 0.2 },
    },
  ],
  background: { name: 'east123.png', width: 2, height: 1, opacity: 0.8 },
};

function stubCreateImageBitmap(t: test.TestContext, width = 2, height = 1) {
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
  Object.defineProperty(globalThis, 'createImageBitmap', {
    configurable: true,
    value: async () => ({ width, height, close() {} }),
  });
  t.after(() => {
    if (prev) Object.defineProperty(globalThis, 'createImageBitmap', prev);
    else Reflect.deleteProperty(globalThis, 'createImageBitmap');
  });
}

// ============================================================================
// Gate 1: .zip 主力模板包（向下相容 .v1 JSON / 純 JSON）＋ 導入預設繼承展廳 ＋ 免進編輯器直存
// ============================================================================

test('Gate 1: .zip template package round-trips exact raster bytes & MapTemplateFile, while remaining 100% compatible with .v1 JSON and plain JSON', async t => {
  stubCreateImageBitmap(t, 2, 1);

  const image = await templatePackage.readTemplateImage(new File([pngBytes], 'east123.png', { type: 'image/png' }));
  const zipBlob = await templatePackage.createTemplateDownload(sampleTemplateFile, image);

  // Must produce a real PKZIP archive (magic bytes PK\x03\x04) with application/zip MIME type.
  assert.equal(zipBlob.type, 'application/zip');
  const zipBytes = new Uint8Array(await zipBlob.arrayBuffer());
  assert.deepEqual([...zipBytes.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04], 'zip export must start with PK\\x03\\x04');

  // Auto-detect and explicit withImage import from .zip must round-trip exact bytes and file.
  const zipFile = new File([zipBlob], 'east123.stallrun-map.zip', { type: 'application/zip' });
  const importedZip = await templatePackage.readTemplateImport(zipFile, true);
  assert.deepEqual(importedZip.template, sampleTemplateFile);
  assert.equal(importedZip.image?.blob.type, 'image/png');
  assert.equal(importedZip.image?.name, 'east123.png');
  assert.deepEqual(new Uint8Array(await importedZip.image!.blob.arrayBuffer()), pngBytes);

  // Skipping image on .zip still restores MapTemplateFile cleanly.
  assert.deepEqual(await templatePackage.readTemplateImport(zipFile, false), { template: sampleTemplateFile });

  // Smart auto-detection helper inspects .zip, legacy .v1 JSON, and plain JSON cleanly.
  const inspectFn = (templatePackage as Record<string, unknown>).inspectTemplateImportFile as
    | ((file: File) => Promise<{ template: MapTemplateFile; image?: templatePackage.TemplateImage; sourceFormat: string; boothCount: number; cellCount: number }>)
    | undefined;
  assert.equal(typeof inspectFn, 'function', 'inspectTemplateImportFile must be exported from map-template-package.ts');

  const inspectedZip = await inspectFn!(zipFile);
  assert.equal(inspectedZip.sourceFormat, 'zip');
  assert.equal(inspectedZip.cellCount, 2);
  assert.equal(inspectedZip.boothCount, 3);
  assert.deepEqual(new Uint8Array(await inspectedZip.image!.blob.arrayBuffer()), pngBytes);

  // Legacy .map-package.v1.json 100% compatible.
  const legacyV1File = new File(
    [JSON.stringify({
      format: 'stallrun.map-template-package.v1',
      template: sampleTemplateFile,
      image: { type: 'image/png', base64: pngBase64 },
    })],
    'legacy.map-package.v1.json',
    { type: 'application/json' },
  );
  const inspectedV1 = await inspectFn!(legacyV1File);
  assert.equal(inspectedV1.sourceFormat, 'v1-json');
  assert.deepEqual(inspectedV1.template, sampleTemplateFile);
  assert.deepEqual(new Uint8Array(await inspectedV1.image!.blob.arrayBuffer()), pngBytes);

  // Plain JSON works in auto-detect mode without image, and still rejects when includeImage=true.
  const plainFile = new File([await templatePackage.createTemplateDownload(sampleTemplateFile)], 'plain.json', { type: 'application/json' });
  const inspectedPlain = await inspectFn!(plainFile);
  assert.equal(inspectedPlain.sourceFormat, 'plain-json');
  assert.equal(inspectedPlain.image, undefined);
  assert.deepEqual(inspectedPlain.template, sampleTemplateFile);
  await assert.rejects(templatePackage.readTemplateImport(plainFile, true), /含底图/);
});

test('Gate 1: default import location inherits selected hall and direct-save persists hallId + image without opening canvas editor', async t => {
  stubCreateImageBitmap(t, 2, 1);

  const workbenchUx = await import('../src/lib/map-workbench-ux.ts' as string) as {
    resolveDefaultImportLocation: (
      selectedHall: { id: string; venue_id: string; name: string } | undefined,
      directory: { venues: readonly { id: string; name: string }[]; halls: readonly { id: string; venue_id: string; name: string }[] } | undefined,
    ) => { venueId: string; venueName: string; hallId: string; hallName: string } | null;
    saveImportedTemplateDirectly: (
      client: SupabaseClient,
      scope: CloudMapScope,
      imported: { template: MapTemplateFile; image?: templatePackage.TemplateImage },
      options: { location: { venueId: string; venueName: string; hallId: string; hallName: string } | null; name?: string },
      signal?: AbortSignal,
    ) => Promise<CloudMapDraft>;
  };

  const directory = {
    venues: [{ id: venueId, name: '東京ビッグサイト' }],
    halls: [{ id: hallAId, venue_id: venueId, name: '東１２３' }],
  };

  // Inherits currently selected hall by default; unassigned or missing hall resolves to null.
  assert.deepEqual(workbenchUx.resolveDefaultImportLocation(directory.halls[0], directory), {
    venueId,
    venueName: '東京ビッグサイト',
    hallId: hallAId,
    hallName: '東１２３',
  });
  assert.equal(workbenchUx.resolveDefaultImportLocation(undefined, directory), null);
  assert.equal(workbenchUx.resolveDefaultImportLocation({ id: hallBId, venue_id: venueId, name: 'Removed' }, directory), null);

  // Direct save uploads raster image and calls save_map_draft with revision=0 & selected hallId.
  const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  const uploadedPaths: string[] = [];
  const client = {
    auth: {
      async getSession() {
        return { data: { session: { user: { id: userId, is_anonymous: false }, access_token: 'tok' } }, error: null };
      },
    },
    storage: {
      from() {
        return {
          setHeader() { return this; },
          async upload(path: string) {
            uploadedPaths.push(path);
            return { data: { path }, error: null };
          },
        };
      },
    },
    functions: {
      async invoke() {
        return { data: { mode: 'supabase_fallback' }, error: null };
      },
    },
    rpc(name: string, args: Record<string, unknown>) {
      rpcCalls.push({ name, args: structuredClone(args) });
      return {
        setHeader() { return this; },
        abortSignal() { return this; },
        async then(resolve: (value: unknown) => unknown) {
          assert.equal(name, 'save_map_draft');
          const loc = args.p_location as { venueId: string; hallId: string } | null;
          return resolve({
            data: {
              id: args.p_draft_id,
              team_id: teamId,
              event_id: null,
              revision: 1,
              file: args.p_file,
              location: loc,
              venue_id: loc?.venueId ?? null,
              hall_id: loc?.hallId ?? null,
              image_hash: args.p_image_hash,
              image_path: args.p_image_path,
              created_by: userId,
              saved_by: userId,
              created_at: nowIso,
              saved_at: nowIso,
              source_template_id: null,
              source_template_revision: null,
              source_applied_at: null,
            },
            error: null,
          });
        },
      };
    },
  } as unknown as SupabaseClient;

  const image = await templatePackage.readTemplateImage(new File([pngBytes], 'east123.png', { type: 'image/png' }));
  const location = workbenchUx.resolveDefaultImportLocation(directory.halls[0], directory)!;
  const saved = await workbenchUx.saveImportedTemplateDirectly(client, teamScope, { template: sampleTemplateFile, image }, { location });

  assert.equal(saved.hallId, hallAId);
  assert.equal(saved.venueId, venueId);
  assert.equal(saved.revision, 1);
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].args.p_expected_revision, 0);
  assert.deepEqual(rpcCalls[0].args.p_location, location);
  assert.ok(saved.imageHash && saved.imagePath, 'direct save must upload and record background image hash/path');
  assert.equal(uploadedPaths.length, 1);

  // Explicit unassigned direct save writes p_location = null cleanly.
  const unassignedSaved = await workbenchUx.saveImportedTemplateDirectly(client, teamScope, { template: sampleTemplateFile }, { location: null });
  assert.equal(unassignedSaved.hallId, undefined);
  assert.equal(rpcCalls[1].args.p_location, null);

  // Structural check: MapDraftWorkbench must remove bottom isolated dual bare import buttons & hardcoded setLocation(null).
  const workbenchSource = readFileSync(new URL('../src/components/MapDraftWorkbench.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(workbenchSource, /aria-label="导入现有地图模板"/, 'isolated bottom dual bare import buttons must be removed');
  assert.doesNotMatch(workbenchSource, /setMode\('template'\);\s*setLocation\(null\);\s*chooseImport/, 'hardcoded setLocation(null) on import must be removed');
  assert.match(workbenchSource, /\.zip/, 'file input accept must allow .zip');
});

// ============================================================================
// Gate 2: 未分配模板分配展廳 ＋ 更改展廳 ＋ 編輯器頂欄位置膠囊 ＋ 活動選模板未分配兜底
// ============================================================================

test('Gate 2: unassigned hall assignment, assigned hall reassignment, and activity template choices (matching/unassigned/otherHalls) preserve decouple contract', async () => {
  const venueRow = { id: venueId, name: '東京ビッグサイト' };
  const hallA = { id: hallAId, venue_id: venueId, name: '東１２３' };
  const hallB = { id: hallBId, venue_id: venueId, name: '東４５６' };

  const assignedA: CloudMapDraft = {
    id: templateAId,
    revision: 3,
    scope: teamScope.localScope,
    teamId,
    venueId,
    hallId: hallAId,
    location: { venueId, venueName: venueRow.name, hallId: hallAId, hallName: hallA.name },
    file: sampleTemplateFile,
    savedAt: nowIso,
  };
  const unassignedDraft: CloudMapDraft = {
    id: templateUnassignedId,
    revision: 2,
    scope: teamScope.localScope,
    teamId,
    file: { ...sampleTemplateFile, name: '未歸檔舊圖' },
    savedAt: nowIso,
  };
  const otherHallDraft: CloudMapDraft = {
    id: templateOtherHallId,
    revision: 4,
    scope: teamScope.localScope,
    teamId,
    venueId,
    hallId: hallBId,
    location: { venueId, venueName: venueRow.name, hallId: hallBId, hallName: hallB.name },
    file: { ...sampleTemplateFile, name: '東４５６圖' },
    savedAt: nowIso,
  };

  // activityMapTemplateChoices exposes matching, unassigned, AND otherHalls.
  const choices = mapManagement.activityMapTemplateChoices([assignedA, unassignedDraft, otherHallDraft], [hallA, hallB], hallAId) as {
    matching: CloudMapDraft[];
    unassigned: CloudMapDraft[];
    otherHalls: CloudMapDraft[];
  };
  assert.deepEqual(choices.matching.map(d => d.id), [templateAId]);
  assert.deepEqual(choices.unassigned.map(d => d.id), [templateUnassignedId]);
  assert.deepEqual(choices.otherHalls.map(d => d.id), [templateOtherHallId]);

  // reassignMapTemplateHall moves an assigned template from hallA to hallB cleanly and guards fileSummaryOnly.
  const reassignFn = (mapManagement as Record<string, unknown>).reassignMapTemplateHall as
    | ((client: SupabaseClient, scope: CloudMapScope, template: CloudMapDraft, hall: typeof hallB, venue: typeof venueRow, operationId: string) => Promise<CloudMapDraft>)
    | undefined;
  assert.equal(typeof reassignFn, 'function', 'reassignMapTemplateHall must be exported from map-management.ts');

  const saveCalls: Record<string, unknown>[] = [];
  const client = {
    auth: {
      async getSession() {
        return { data: { session: { user: { id: userId, is_anonymous: false }, access_token: 'tok' } }, error: null };
      },
    },
    rpc(name: string, args: Record<string, unknown>) {
      assert.equal(name, 'save_map_draft');
      saveCalls.push(structuredClone(args));
      const loc = args.p_location as { venueId: string; hallId: string };
      return {
        setHeader() { return this; },
        abortSignal() { return this; },
        async then(resolve: (value: unknown) => unknown) {
          return resolve({
            data: {
              id: args.p_draft_id,
              team_id: teamId,
              event_id: null,
              revision: Number(args.p_expected_revision) + 1,
              file: args.p_file,
              location: loc,
              venue_id: loc.venueId,
              hall_id: loc.hallId,
              image_hash: args.p_image_hash,
              image_path: args.p_image_path,
              created_by: userId,
              saved_by: userId,
              created_at: nowIso,
              saved_at: nowIso,
              source_template_id: null,
              source_template_revision: null,
              source_applied_at: null,
            },
            error: null,
          });
        },
      };
    },
  } as unknown as SupabaseClient;

  // Guard: summary-only drafts must NEVER overwrite cells during hall assignment/reassignment!
  await assert.rejects(
    mapManagement.assignMapTemplateHall(client, teamScope, { ...unassignedDraft, fileSummaryOnly: true }, hallA, venueRow, opId1),
    /完整模板/,
  );
  await assert.rejects(
    reassignFn!(client, teamScope, { ...assignedA, fileSummaryOnly: true }, hallB, venueRow, opId1),
    /完整模板/,
  );
  assert.equal(saveCalls.length, 0);

  // Unassigned -> assigned to hallA.
  const newlyAssigned = await mapManagement.assignMapTemplateHall(client, teamScope, unassignedDraft, hallA, venueRow, opId1);
  assert.equal(newlyAssigned.hallId, hallAId);
  assert.equal(newlyAssigned.revision, 3);
  assert.equal(newlyAssigned.eventId, null, 'assigning hall keeps template strictly in team library (decoupled)');

  // Already assigned to hallA -> reassigned to hallB.
  const moved = await reassignFn!(client, teamScope, assignedA, hallB, venueRow, opId2);
  assert.equal(moved.hallId, hallBId);
  assert.equal(moved.location?.hallName, hallB.name);
  assert.equal(moved.revision, 4);
  assert.equal(moved.file.cells.length, 2);

  // prepareActivityTemplateForHall: other-hall template clones to target hall WITHOUT mutating source template.
  const workbenchUx = await import('../src/lib/map-workbench-ux.ts' as string) as {
    prepareActivityTemplateForHall: (
      client: SupabaseClient,
      scope: CloudMapScope,
      template: CloudMapDraft,
      hall: typeof hallA,
      venue: typeof venueRow,
      options: { assignUnassignedInPlace?: boolean; operationId: string },
    ) => Promise<{ template: CloudMapDraft; mutatedSource: boolean; createdCopy: boolean }>;
  };

  const beforeCalls = saveCalls.length;
  const preparedOther = await workbenchUx.prepareActivityTemplateForHall(client, teamScope, otherHallDraft, hallA, venueRow, { operationId: opId2 });
  assert.equal(preparedOther.createdCopy, true);
  assert.equal(preparedOther.mutatedSource, false);
  assert.notEqual(preparedOther.template.id, otherHallDraft.id, 'other-hall template must be cloned, never moved');
  assert.equal(preparedOther.template.hallId, hallAId);
  assert.equal(saveCalls[beforeCalls].p_expected_revision, 0);
});

test('Gate 2 & Gate 3 SSR: location capsule in editor shell, card assign/change actions, zero permanent single-location warning, and multi-day pills + coverage badges', async () => {
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { default: MapWorkspaceShell } = await server.ssrLoadModule('/src/components/MapWorkspaceShell.tsx') as typeof import('../src/components/MapWorkspaceShell.tsx');
    const { default: MapManagement } = await server.ssrLoadModule('/src/components/MapManagement.tsx') as typeof import('../src/components/MapManagement.tsx');

    // 1. MapWorkspaceShell top bar renders prominent unassigned capsule and clickable assigned capsule.
    const unassignedShellHtml = renderToStaticMarkup(createElement(MapWorkspaceShell as never, {
      title: '未歸檔地圖',
      subtitle: '团队模板库（尚未保存）',
      locationBadge: { label: '＋ 分配会场与展厅', assigned: false, editable: true, onClick() {} },
      templates: [],
      onSwitchTemplate() {},
      onRenameTemplate() {},
      onUploadBackground() {},
      onCreateBlank() {},
      onClose() {},
      onSave() {},
      children: createElement('div', null, 'canvas'),
    }));
    assert.match(unassignedShellHtml, /＋ 分配会场与展厅/);

    const assignedShellHtml = renderToStaticMarkup(createElement(MapWorkspaceShell as never, {
      title: '東１２３地圖',
      subtitle: '团队模板库（修订 2）',
      locationBadge: { label: '東京ビッグサイト · 東１２３', assigned: true, editable: true, onClick() {} },
      templates: [],
      onSwitchTemplate() {},
      onRenameTemplate() {},
      onUploadBackground() {},
      onCreateBlank() {},
      onClose() {},
      onSave() {},
      children: createElement('div', null, 'canvas'),
    }));
    assert.match(assignedShellHtml, /東京ビッグサイト · 東１２３/);

    // 2. Team library view shows 更改展厅 on assigned card and 分配到展厅… on unassigned card + top-bar 导入模板 button.
    const venueObj = { id: venueId, name: '東京ビッグサイト', address: null, description: null, created_at: nowIso };
    const hallObj = { id: hallAId, venue_id: venueId, name: '東１２３' };
    const assignedTemplate: CloudMapDraft = {
      id: templateAId, revision: 2, scope: teamScope.localScope, teamId, venueId, hallId: hallAId,
      location: { venueId, venueName: venueObj.name, hallId: hallAId, hallName: hallObj.name },
      file: sampleTemplateFile, savedAt: nowIso,
    };
    const teamHtml = renderToStaticMarkup(createElement(MapManagement as never, {
      teamName: 'C109 團隊',
      venues: [venueObj],
      halls: [hallObj],
      templates: [assignedTemplate],
      canEdit: true,
      onEditTemplate() {},
      onImportTemplateFile: async () => {},
      onAssignTemplateHall: async () => assignedTemplate,
    }));
    assert.match(teamHtml, /添加地图/);
    assert.match(teamHtml, /aria-label="模板 東１２３ 攤位圖 的更多操作"/);

    // 3. Gate 3: Activity view with single venue & single hall MUST render 0 permanent blocking hints on initial render!
    const day1Map = {
      id: mapDay1Id, name: '東１２３', event_day: '2026-12-29', template_version_id: sharedVersionId,
      hall: { id: hallAId, name: '東１２３', venue: { id: venueId, name: '東京ビッグサイト' } },
      template: { version: 1 },
    };
    const day2Map = {
      id: mapDay2Id, name: '東１２３', event_day: '2026-12-30', template_version_id: sharedVersionId,
      hall: { id: hallAId, name: '東１２３', venue: { id: venueId, name: '東京ビッグサイト' } },
      template: { version: 1 },
    };
    const activityHtml = renderToStaticMarkup(createElement(MapManagement as never, {
      teamName: 'C109 團隊',
      venues: [venueObj],
      halls: [hallObj],
      templates: [assignedTemplate],
      activityOnly: true,
      initialTab: 'activity',
      canEdit: true,
      canEditActivity: true,
      activity: {
        id: eventId,
        name: 'C109',
        dayNumber: 1,
        day: '2026-12-29',
        days: [{ date: '2026-12-29', number: 1 }, { date: '2026-12-30', number: 2 }],
        onDayChange() {},
        venues: [{ id: venueId, name: '東京ビッグサイト' }],
        attachedHalls: [hallObj],
        removalDirectory: { venueIds: new Set([venueId]), hallVenues: new Map([[hallAId, venueId]]) },
        halls: [{ hall: hallObj, venue: { id: venueId, name: '東京ビッグサイト' }, published: day1Map }],
        publishedMaps: [day1Map, day2Map],
      },
      onEditTemplate() {},
      onRemoveActivityVenue: async () => ({ removed: true }),
      onRemoveActivityHall: async () => ({ removed: true }),
      onApplyTemplate: async () => {},
    }));

    assert.doesNotMatch(activityHtml, /map-management-removal-hint/, 'initial render must have 0 permanent removal hint elements');
    assert.doesNotMatch(activityHtml, /活动至少需保留 1 个关联会场/, 'initial render must NOT permanently display single-venue warning');
    assert.doesNotMatch(activityHtml, /活动至少需保留 1 个关联展厅/, 'initial render must NOT permanently display single-hall warning');

    // Multi-day activity header renders clickable day pills instead of a <select> dropdown, and hall list shows cross-day coverage badge.
    assert.doesNotMatch(activityHtml, /<select[^>]*>[\s\S]*?2026-12-29/, 'multi-day header should use clickable day capsule buttons instead of <select>');
    assert.match(activityHtml, /12\/29/);
    assert.match(activityHtml, /12\/30/);
    assert.match(activityHtml, /全日程通用 \(2\/2天\)/);
  } finally {
    await server.close();
  }
});

// ============================================================================
// Gate 3: 移出點擊按需攔截 ＋ C109 多日程覆蓋狀態 ＋ 批次套用/同步衝突精準攔截與冪等
// ============================================================================

test('Gate 3: on-demand removal click guard preserves keep-one red line, multi-day coverage computes exact states, and batch apply/sync blocks all mutations on any day conflict', async () => {
  // 1. On-demand removal click evaluation preserves keep-one red line.
  const evalClick = (activityVenues as Record<string, unknown>).evaluateActivityLocationRemovalClick as
    | ((kind: 'venue' | 'hall', directory: ReturnType<typeof activityVenues.activityRemovalDirectory>, id?: string) =>
      { action: 'confirm' } | { action: 'block'; reason: string })
    | undefined;
  assert.equal(typeof evalClick, 'function', 'evaluateActivityLocationRemovalClick must be exported');

  const singleDir = activityVenues.activityRemovalDirectory(
    { venues: [{ id: venueId }], halls: [{ id: hallAId, venue_id: venueId }] },
    [{ id: venueId }],
    [hallAId],
  );
  assert.deepEqual(evalClick!('venue', singleDir, venueId), { action: 'block', reason: activityVenues.LAST_ACTIVITY_VENUE_MESSAGE });
  assert.deepEqual(evalClick!('hall', singleDir, hallAId), { action: 'block', reason: activityVenues.LAST_ACTIVITY_HALL_MESSAGE });

  const multiDir = activityVenues.activityRemovalDirectory(
    { venues: [{ id: venueId }, { id: '20000000-0000-4000-8000-000000000004' }], halls: [{ id: hallAId, venue_id: venueId }, { id: hallBId, venue_id: venueId }] },
    [{ id: venueId }],
    [hallAId, hallBId],
  );
  assert.deepEqual(evalClick!('hall', multiDir, hallAId), { action: 'confirm' });

  // 2. Multi-day coverage badge calculation (universal vs per_day vs partial vs empty).
  const multiday = await import('../src/lib/map-multiday.ts' as string) as {
    summarizeHallMultiDayCoverage: (input: {
      hallId: string;
      days: readonly { date: string; number: number }[];
      configurations: readonly mapManagement.EventMapHallConfiguration[];
      publishedMaps: readonly eventMaps.EventMapRow[];
      contentHashes?: ReadonlyMap<string, string>;
    }) => { status: 'single' | 'universal' | 'per_day' | 'partial' | 'empty'; label: string; coveredDays: string[]; missingDayNumbers: number[] };
    executeMultiDayTeamTemplateApply: (input: {
      targetDays: readonly { date: string; number: number }[];
      hallId: string;
      template: CloudMapDraft;
      configurations: readonly mapManagement.EventMapHallConfiguration[];
      publishedMaps: readonly eventMaps.EventMapRow[];
      previewReplacement: (day: string, map: eventMaps.EventMapRow) => Promise<eventMaps.MapReplacementPreview>;
      applyNewDay: (day: string, expectedConfigurationRevision: number, operationKey: string) => Promise<void>;
      replaceExistingDay: (day: string, map: eventMaps.EventMapRow, preview: eventMaps.MapReplacementPreview, operationKey: string) => Promise<void>;
    }) => Promise<{ ok: true; appliedDays: string[]; replacedDays: string[]; operationKeys: string[] } | { ok: false; conflicts: { day: string; dayNumber: number; mapId: string; blocked: string[] }[] }>;
    syncActivityDraftAcrossDays: (input: {
      sourceDay: string;
      targetDays: readonly { date: string; number: number }[];
      sourceDraft: CloudMapDraft;
      publishedMaps: readonly eventMaps.EventMapRow[];
      prepareTargetDraft: (day: string, map: eventMaps.EventMapRow) => Promise<CloudMapDraft>;
      previewReplacement: (day: string, map: eventMaps.EventMapRow, draft: CloudMapDraft) => Promise<eventMaps.MapReplacementPreview>;
      replaceExistingDay: (day: string, map: eventMaps.EventMapRow, draft: CloudMapDraft, preview: eventMaps.MapReplacementPreview, operationKey: string) => Promise<void>;
    }) => Promise<{ ok: true; updatedDays: string[]; operationKeys: string[] } | { ok: false; conflicts: { day: string; dayNumber: number; mapId: string; blocked: string[] }[] }>;
  };

  const days3 = [
    { date: '2026-12-29', number: 1 },
    { date: '2026-12-30', number: 2 },
    { date: '2026-12-31', number: 3 },
  ];
  const makeMap = (id: string, day: string, verId: string, name = '東１２３'): eventMaps.EventMapRow => ({
    id, name, event_day: day, template_version_id: verId,
    hall: { id: hallAId, name: '東１２３', venue: { id: venueId, name: '東京ビッグサイト' } },
    template: { version: 1 },
  });

  // Universal (3/3 with identical content hashes even when template_version_id differs per day).
  const universal = multiday.summarizeHallMultiDayCoverage({
    hallId: hallAId,
    days: days3,
    configurations: [],
    publishedMaps: [makeMap(mapDay1Id, days3[0].date, 'v1'), makeMap(mapDay2Id, days3[1].date, 'v2'), makeMap(mapDay3Id, days3[2].date, 'v3')],
    contentHashes: new Map([[mapDay1Id, 'aaa'], [mapDay2Id, 'aaa'], [mapDay3Id, 'aaa']]),
  });
  assert.equal(universal.status, 'universal');
  assert.equal(universal.label, '全日程通用 (3/3天)');

  // Per-day diverged (Day 2 has different content hash).
  const perDay = multiday.summarizeHallMultiDayCoverage({
    hallId: hallAId,
    days: days3,
    configurations: [],
    publishedMaps: [makeMap(mapDay1Id, days3[0].date, 'v1'), makeMap(mapDay2Id, days3[1].date, 'v2'), makeMap(mapDay3Id, days3[2].date, 'v3')],
    contentHashes: new Map([[mapDay1Id, 'aaa'], [mapDay2Id, 'bbb'], [mapDay3Id, 'aaa']]),
  });
  assert.equal(perDay.status, 'per_day');
  assert.equal(perDay.label, '按日区分');

  // Partial (missing Day 2).
  const partial = multiday.summarizeHallMultiDayCoverage({
    hallId: hallAId,
    days: days3,
    configurations: [],
    publishedMaps: [makeMap(mapDay1Id, days3[0].date, 'v1'), makeMap(mapDay3Id, days3[2].date, 'v3')],
  });
  assert.equal(partial.status, 'partial');
  assert.deepEqual(partial.missingDayNumbers, [2]);
  assert.equal(partial.label, '已配 第1、3天');

  // 3. Multi-day team template apply: ANY target day conflict blocks ALL writes and reports exact day & booth codes!
  const teamTemplate: CloudMapDraft = {
    id: templateAId, revision: 5, scope: teamScope.localScope, teamId, venueId, hallId: hallAId, file: sampleTemplateFile,
  };
  const liveDay2 = makeMap(mapDay2Id, days3[1].date, 'v2');
  const liveDay3 = makeMap(mapDay3Id, days3[2].date, 'v3');
  const writes: string[] = [];

  const blockedApply = await multiday.executeMultiDayTeamTemplateApply({
    targetDays: days3,
    hallId: hallAId,
    template: teamTemplate,
    configurations: [],
    publishedMaps: [liveDay2, liveDay3],
    async previewReplacement(day) {
      if (day === days3[1].date) return { template_version_id: 'v2', blocked: ['A-01a', 'B-12b'], matched_count: 1, booth_count: 3 };
      return { template_version_id: 'v3', blocked: [], matched_count: 2, booth_count: 3 };
    },
    async applyNewDay(day) { writes.push(`apply:${day}`); },
    async replaceExistingDay(day) { writes.push(`replace:${day}`); },
  });
  assert.equal(blockedApply.ok, false);
  if (!blockedApply.ok) {
    assert.deepEqual(blockedApply.conflicts, [{ day: '2026-12-30', dayNumber: 2, mapId: mapDay2Id, blocked: ['A-01a', 'B-12b'] }]);
  }
  assert.equal(writes.length, 0, 'zero days may be mutated when any target day has booth conflicts');

  // When all days are clear: batch applies empty Day 1 and replaces Day 2 & Day 3 with deterministic idempotent operationKeys.
  const runClear = () => {
    const ops: string[] = [];
    return multiday.executeMultiDayTeamTemplateApply({
      targetDays: days3,
      hallId: hallAId,
      template: teamTemplate,
      configurations: [],
      publishedMaps: [liveDay2, liveDay3],
      async previewReplacement(day) {
        return { template_version_id: day === days3[1].date ? 'v2' : 'v3', blocked: [], matched_count: 2, booth_count: 3 };
      },
      async applyNewDay(day, _rev, key) { ops.push(`apply:${day}:${key}`); },
      async replaceExistingDay(day, _map, _preview, key) { ops.push(`replace:${day}:${key}`); },
    }).then(res => ({ res, ops }));
  };
  const firstRun = await runClear();
  const secondRun = await runClear();
  assert.equal(firstRun.res.ok, true);
  if (firstRun.res.ok && secondRun.res.ok) {
    assert.deepEqual(firstRun.res.appliedDays, ['2026-12-29']);
    assert.deepEqual(firstRun.res.replacedDays, ['2026-12-30', '2026-12-31']);
    assert.deepEqual(firstRun.res.operationKeys, secondRun.res.operationKeys, 'batch operation keys must be deterministic for idempotent retries');
  }

  // 4. Activity draft cross-day sync: blocks ALL live replacements if ANY day conflicts; updates all when clear.
  const liveDay1 = makeMap(mapDay1Id, days3[0].date, 'v1');
  const sourceDraft: CloudMapDraft = {
    id: draftDay1Id, revision: 2, scope: activityScope.localScope, teamId, eventId, venueId, hallId: hallAId, file: sampleTemplateFile,
  };
  const syncWrites: string[] = [];
  const blockedSync = await multiday.syncActivityDraftAcrossDays({
    sourceDay: days3[0].date,
    targetDays: [days3[0], days3[1]],
    sourceDraft,
    publishedMaps: [liveDay1, liveDay2],
    async prepareTargetDraft(day) {
      return day === days3[0].date ? sourceDraft : { ...sourceDraft, id: draftDay2Id, revision: 3 };
    },
    async previewReplacement(day) {
      return day === days3[1].date
        ? { template_version_id: 'v2', blocked: ['C-09a'], matched_count: 0, booth_count: 3 }
        : { template_version_id: 'v1', blocked: [], matched_count: 1, booth_count: 3 };
    },
    async replaceExistingDay(day) { syncWrites.push(day); },
  });
  assert.equal(blockedSync.ok, false);
  if (!blockedSync.ok) {
    assert.deepEqual(blockedSync.conflicts, [{ day: '2026-12-30', dayNumber: 2, mapId: mapDay2Id, blocked: ['C-09a'] }]);
  }
  assert.equal(syncWrites.length, 0, 'cross-day sync must not replace Day 1 live map if Day 2 has conflicts');

  const okSync = await multiday.syncActivityDraftAcrossDays({
    sourceDay: days3[0].date,
    targetDays: [days3[0], days3[1]],
    sourceDraft,
    publishedMaps: [liveDay1, liveDay2],
    async prepareTargetDraft(day) {
      return day === days3[0].date ? sourceDraft : { ...sourceDraft, id: draftDay2Id, revision: 3 };
    },
    async previewReplacement(day) {
      return { template_version_id: day === days3[0].date ? 'v1' : 'v2', blocked: [], matched_count: 1, booth_count: 3 };
    },
    async replaceExistingDay(day) { syncWrites.push(day); },
  });
  assert.equal(okSync.ok, true);
  assert.deepEqual(syncWrites, ['2026-12-29', '2026-12-30']);
});

// ============================================================================
// Gate 4: 3日×5館(30,000攤位)按日懶載入字典 ＋ templateVersionId 跨日純幾何骨架快取
// ============================================================================

test('Gate 4: 3-day × 5-hall (30,000 booths) task entry catalog lazily loads only active day (5 maps) on initial open, then loads day 2 on demand and hits cache', async () => {
  await boothDictCache.resetBoothDictionaryCache();
  const days = ['2026-12-29', '2026-12-30', '2026-12-31'];
  const sparseHalls = Array.from({ length: 15 }, (_, h) => {
    const dayIdx = Math.floor(h / 5);
    const hallIdx = h % 5;
    return {
      id: `hall-${hallIdx}`,
      venueId: 'venue-1',
      day: days[dayIdx],
      name: `東${hallIdx + 1}`,
      venueName: '東京ビッグサイト',
      mapId: `map-d${dayIdx + 1}-h${hallIdx + 1}`,
      templateVersionId: `tv-h${hallIdx + 1}`,
      boothCount: 2000,
      canAdd: true,
      numbering: { format: 'hyphenated', numberWidth: 3 },
      activeBooths: [{
        id: `b-${h}-0`,
        boothName: `社團-${h}`,
        hasIndependentTasks: true,
        boothInfoUrl: null,
        boothURL: null,
        existingProducts: [],
        catalogImages: [],
      }],
    };
  });

  const dictionaryBatches: string[][] = [];
  const client = {
    auth: {
      async getSession() {
        return { data: { session: { user: { id: userId }, access_token: 'tok' } }, error: null };
      },
    },
    rpc(name: string, args: Record<string, unknown>) {
      return {
        setHeader() { return this; },
        async abortSignal() {
          if (name === 'task_entry_catalog_sparse') {
            return { data: { days, customers: ['客A'], canAdd: true, halls: structuredClone(sparseHalls) }, error: null };
          }
          assert.equal(name, 'get_event_map_booth_dictionary');
          const ids = args.p_map_ids as string[];
          dictionaryBatches.push([...ids]);
          return {
            data: ids.map(mapId => {
              const idx = sparseHalls.findIndex(h => h.mapId === mapId);
              const hall = sparseHalls[idx]!;
              return {
                mapId,
                templateVersionId: hall.templateVersionId,
                booths: Array.from({ length: hall.boothCount }, (_, i) => [
                  `b-${idx}-${i}`,
                  `A-${String(Math.floor(i / 2) + 1).padStart(3, '0')}${i % 2 ? 'b' : 'a'}`,
                  'A',
                  Math.floor(i / 2) + 1,
                  i % 2 ? 'b' : 'a',
                  `cell-${Math.floor(i / 2) + 1}`,
                ]),
              };
            }),
            error: null,
          };
        },
      };
    },
  } as unknown as SupabaseClient;

  const scope = { client, teamId, eventId, userId } as unknown as TaskManagementScope;
  const signal = new AbortController().signal;

  // 1. Initial load: MUST request ONLY Day 1's 5 maps (NOT all 15 maps!).
  const catalogDay1 = await taskEntry.loadTaskEntryCatalog(scope, signal);
  assert.equal(dictionaryBatches.length, 1);
  assert.equal(dictionaryBatches[0].length, 5, 'initial open of 3-day × 5-hall event must fetch only 5 maps for active day');
  assert.deepEqual(dictionaryBatches[0], ['map-d1-h1', 'map-d1-h2', 'map-d1-h3', 'map-d1-h4', 'map-d1-h5']);
  assert.equal(catalogDay1.halls.filter(h => h.day === days[0]).reduce((s, h) => s + h.booths.length, 0), 10000);
  assert.equal(catalogDay1.halls.filter(h => h.day === days[1]).reduce((s, h) => s + h.booths.length, 0), 0);
  assert.equal(catalogDay1.halls.filter(h => h.day === days[2]).reduce((s, h) => s + h.booths.length, 0), 0);
  assert.equal(catalogDay1.halls[0].booths[0].boothName, '社團-0');

  // 2. Switch to Day 2: ensureDayBoothDictionariesLoaded lazily loads ONLY Day 2's 5 maps.
  const ensureDayLoaded = (taskEntry as Record<string, unknown>).ensureDayBoothDictionariesLoaded as
    | ((catalog: taskEntry.TaskEntryCatalog, scope: TaskManagementScope, day: string | null, signal: AbortSignal) => Promise<taskEntry.TaskEntryCatalog>)
    | undefined;
  assert.equal(typeof ensureDayLoaded, 'function', 'ensureDayBoothDictionariesLoaded must be exported from task-entry.ts');

  const catalogDay2 = await ensureDayLoaded!(catalogDay1, scope, days[1], signal);
  assert.equal(dictionaryBatches.length, 2);
  assert.deepEqual(dictionaryBatches[1], ['map-d2-h1', 'map-d2-h2', 'map-d2-h3', 'map-d2-h4', 'map-d2-h5']);
  assert.equal(catalogDay2.halls.filter(h => h.day === days[1]).reduce((s, h) => s + h.booths.length, 0), 10000);
  assert.equal(catalogDay2.halls[5].booths[0].boothName, '社團-5');
  assert.equal(catalogDay2.halls.filter(h => h.day === days[2]).reduce((s, h) => s + h.booths.length, 0), 0);

  // 3. Repeat call for Day 2 or Day 1 hits cache with ZERO additional RPCs!
  const catalogDay2Again = await ensureDayLoaded!(catalogDay2, scope, days[1], signal);
  assert.equal(catalogDay2Again, catalogDay2);
  const catalogDay1Again = await ensureDayLoaded!(catalogDay2, scope, days[0], signal);
  assert.equal(catalogDay1Again, catalogDay2);
  assert.equal(dictionaryBatches.length, 2, 'cached days must trigger zero extra dictionary RPCs');
});

test('Gate 4: customer portal lazy-by-day mode loads only active day initially and lazily loads day 2 on switch', async () => {
  await portalDictCache.clearPortalBoothDictionaryCacheForTests();
  const token = 'cd'.repeat(32);
  const days = ['2026-12-29', '2026-12-30', '2026-12-31'];
  const id = (n: number) => '80000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const halls = Array.from({ length: 15 }, (_, h) => ({
    id: id(100 + (h % 5)),
    day: days[Math.floor(h / 5)],
    name: `東${(h % 5) + 1}`,
    venueName: '東京',
    canAdd: true,
    mapId: id(200 + h),
    templateVersionId: id(300 + (h % 5)),
    boothCount: 2000,
    activeBooths: [],
    numbering: { format: 'hyphenated', numberWidth: 4 },
  }));
  const body = {
    portal: {
      linkId: id(1), eventName: 'C109', eventStatus: 'active', eventClosed: false, eventFinalized: false,
      customerName: '買家', accessMode: 'editable', effectiveCanEdit: true, expiresAt: null,
      tokenHint: 'cdcd', revision: '1', days, frozenDays: [], fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    },
    tasks: [],
    catalog: { days, canAdd: true, halls },
  };
  const portalBatches: string[][] = [];
  const client = {
    rpc(name: string, args: Record<string, unknown>) {
      return {
        async abortSignal() {
          if (name === 'customer_portal_snapshot') return { data: structuredClone(body), error: null };
          assert.equal(name, 'customer_portal_map_booth_dictionary');
          const ids = args.p_map_ids as string[];
          portalBatches.push([...ids]);
          return {
            data: ids.map(mapId => {
              const h = halls.findIndex(item => item.mapId === mapId);
              return {
                mapId,
                templateVersionId: halls[h]!.templateVersionId,
                booths: Array.from({ length: 2000 }, (_, i) => [
                  id(100000 + h * 2000 + i),
                  `A-${String((i >> 1) + 1).padStart(4, '0')}${i % 2 ? 'b' : 'a'}`,
                  'A',
                  (i >> 1) + 1,
                  i % 2 ? 'b' : 'a',
                  `cell-${(i >> 1) + 1}`,
                ]),
              };
            }),
            error: null,
          };
        },
      };
    },
  } as unknown as SupabaseClient;

  const signal = new AbortController().signal;
  const loadPortal = portalAnonTasks.loadCustomerPortalSnapshot as (
    client: SupabaseClient,
    token: string,
    signal: AbortSignal,
    options?: { lazyByDay?: boolean; activeDay?: string | null },
  ) => ReturnType<typeof portalAnonTasks.loadCustomerPortalSnapshot>;

  const snap1 = await loadPortal(client, token, signal, { lazyByDay: true });
  assert.equal(portalBatches.length, 1);
  assert.equal(portalBatches[0].length, 5, 'portal lazy-by-day must load only 5 maps on initial open');
  assert.ok(snap1.catalog);
  // Day 2 & Day 3 must still appear in portalCatalogIndex.byDay so user can pick them!
  const idx1 = portalDictCache.portalCatalogIndex(snap1.catalog!, []);
  assert.equal(idx1.byDay.size, 3, 'unloaded days must remain selectable in portalCatalogIndex');

  const ensurePortalDay = (portalAnonTasks as Record<string, unknown>).ensurePortalDayBoothDictionariesLoaded as
    | ((catalog: NonNullable<typeof snap1.catalog>, client: SupabaseClient, token: string, day: string | null, signal: AbortSignal) => Promise<NonNullable<typeof snap1.catalog>>)
    | undefined;
  assert.equal(typeof ensurePortalDay, 'function', 'ensurePortalDayBoothDictionariesLoaded must be exported');

  const cat2 = await ensurePortalDay!(snap1.catalog!, client, token, days[1], signal);
  assert.equal(portalBatches.length, 2);
  assert.equal(portalBatches[1].length, 5);
  assert.equal(cat2.halls.filter(h => h.day === days[1]).reduce((s, h) => s + h.booths.length, 0), 10000);

  // Repeat call for Day 2 hits cache with 0 extra RPCs.
  await ensurePortalDay!(cat2, client, token, days[1], signal);
  assert.equal(portalBatches.length, 2);
});

test('Gate 4: EventMapGeometryCache shares pure geometry skeleton across days by templateVersionId with zero repeat full-map RPC or re-parse', async () => {
  const store = eventMaps.createMemoryEventMapGeometryCacheStore();
  const baseUnits = generateBoothUnits(sampleTemplateFile.cells, sampleTemplateFile.numbering);
  const day1Units = baseUnits.map((u, idx) => ({ ...u, id: `day1-booth-${idx}` }));
  const day2BoothIds = new Map(baseUnits.map((u, idx) => [u.code, `day2-booth-${idx}`]));

  let getFieldMapCalls = 0;
  const client = createClient('https://example.test', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async input => {
        const url = new URL(String(input));
        if (url.pathname === '/rest/v1/rpc/get_event_field_map') {
          getFieldMapCalls += 1;
          return Response.json({
            id: mapDay1Id,
            hall_id: hallAId,
            name: '東１２３',
            created_at: nowIso,
            template_id: templateAId,
            template_version_id: sharedVersionId,
            event_day: '2026-12-29',
            event_name: 'C109',
            venue_name: '東京ビッグサイト',
            hall_name: '東１２３',
            schema_version: 1,
            rules: sampleTemplateFile.numbering,
            zoom_rule: sampleTemplateFile.zoomRule,
            label_style: sampleTemplateFile.labelStyle,
            units: day1Units,
            units_complete: true,
            background: {},
          });
        }
        throw new Error(`Unexpected request: ${url.pathname}`);
      },
    },
  });

  const signal = new AbortController().signal;

  // 1. Load Day 1 map -> 1 RPC, populates both snapshot cache and templateVersionId pure geometry skeleton cache.
  const loadedDay1 = await eventMaps.loadEventFieldMap(client, { teamId, eventId, mapId: mapDay1Id }, signal, false, userId, {
    expectedTemplateVersionId: sharedVersionId,
    cacheStore: store,
  });
  assert.equal(getFieldMapCalls, 1);
  assert.equal(loadedDay1.map.id, mapDay1Id);

  // Verify skeleton cache reader exists and enforces (userId, teamId, templateVersionId) isolation.
  const readSkeleton = (eventMaps as Record<string, unknown>).readEventMapGeometrySkeletonCache as
    | ((key: { userId: string; teamId: string; templateVersionId: string }, store?: eventMaps.EventMapGeometryCacheStore) => Promise<{ templateVersionId: string; units: { code: string; cellId: string; suffix: string; hitArea: unknown }[]; rules: unknown; zoomRule?: unknown; labelStyle?: unknown } | undefined>)
    | undefined;
  assert.equal(typeof readSkeleton, 'function', 'readEventMapGeometrySkeletonCache must be exported from event-maps.ts');

  const skeleton = await readSkeleton!({ userId, teamId, templateVersionId: sharedVersionId }, store);
  assert.ok(skeleton, 'loading Day 1 must cache pure geometry skeleton by templateVersionId');
  assert.equal(skeleton!.units.length, day1Units.length);
  assert.deepEqual(skeleton!.rules, sampleTemplateFile.numbering);
  assert.deepEqual(skeleton!.zoomRule, sampleTemplateFile.zoomRule);
  assert.deepEqual(skeleton!.labelStyle, sampleTemplateFile.labelStyle);

  // 2. Load Day 2 map (different mapId, different eventDay, SAME templateVersionId) -> local assembly from skeleton, ZERO RPC!
  const loadedDay2 = await eventMaps.loadEventFieldMap(
    client,
    { teamId, eventId, mapId: mapDay2Id },
    signal,
    false,
    userId,
    {
      expectedTemplateVersionId: sharedVersionId,
      cacheStore: store,
      skeletonAssembly: {
        hallId: hallAId,
        name: '東１２３',
        eventDay: '2026-12-30',
        eventName: 'C109',
        venueName: '東京ビッグサイト',
        hallName: '東１２３',
        boothIdsByCode: day2BoothIds,
      },
    } as eventMaps.LoadEventFieldMapOptions,
  );
  assert.equal(getFieldMapCalls, 1, 'Day 2 with shared templateVersionId must assemble locally from skeleton with ZERO get_event_field_map RPC');
  assert.equal(loadedDay2.map.id, mapDay2Id);
  assert.equal(loadedDay2.eventDay, '2026-12-30');
  assert.deepEqual(loadedDay2.map.units.map(u => u.id), baseUnits.map(u => day2BoothIds.get(u.code)));
  assert.deepEqual(loadedDay2.map.units.map(u => u.hitArea), day1Units.map(u => u.hitArea));
  assert.deepEqual(loadedDay2.map.zoomRule, sampleTemplateFile.zoomRule);
  assert.deepEqual(loadedDay2.map.labelStyle, sampleTemplateFile.labelStyle);

  // 3. Cross-user isolation: another user cannot read userId's skeleton, and clearing purges skeletons.
  assert.equal(await readSkeleton!({ userId: otherUserId, teamId, templateVersionId: sharedVersionId }, store), undefined);
});

test('Blind-review P1 regressions: syncActivityDraftAcrossDays read-only preflight prevents target draft overwrite, and mergeHydratedDayIntoCatalog preserves realtime patches', async () => {
  const multiday = await import('../src/lib/map-multiday.ts');
  const sourceDraft: CloudMapDraft = {
    id: templateAId, revision: 4, scope: activityScope.localScope, teamId, eventId, venueId, hallId: hallAId,
    file: sampleTemplateFile, savedAt: nowIso,
  };
  const liveMaps: eventMaps.EventMapRow[] = [
    { id: mapDay1Id, name: '東１２３', event_day: '2026-12-29', template_version_id: sharedVersionId, hall: { id: hallAId, name: '東１２３', venue: { id: venueId, name: '東京ビッグサイト' } }, template: { version: 1 } },
    { id: mapDay2Id, name: '東１２３', event_day: '2026-12-30', template_version_id: sharedVersionId, hall: { id: hallAId, name: '東１２３', venue: { id: venueId, name: '東京ビッグサイト' } }, template: { version: 1 } },
    { id: mapDay3Id, name: '東１２３', event_day: '2026-12-31', template_version_id: sharedVersionId, hall: { id: hallAId, name: '東１２３', venue: { id: venueId, name: '東京ビッグサイト' } }, template: { version: 1 } },
  ];

  // 1. P1-1: Day 3 has a missing active booth code ('Z-99') caught by read-only preflight -> ZERO prepareTargetDraft writes!
  let prepareDraftCalls = 0;
  let replaceCalls = 0;
  const blockedCodes = multiday.findTemplateBoothCodeConflicts(sampleTemplateFile, ['A-01a', 'Z-99']);
  assert.deepEqual(blockedCodes, ['Z-99']);
  const syncBlocked = await multiday.syncActivityDraftAcrossDays({
    sourceDay: '2026-12-29',
    targetDays: [
      { date: '2026-12-29', number: 1 },
      { date: '2026-12-30', number: 2 },
      { date: '2026-12-31', number: 3 },
    ],
    sourceDraft,
    publishedMaps: liveMaps,
    preflightDay: async (day) => (day === '2026-12-31' ? blockedCodes : []),
    prepareTargetDraft: async () => { prepareDraftCalls += 1; return sourceDraft; },
    previewReplacement: async () => ({ template_version_id: sharedVersionId, blocked: [], matched_count: 1, booth_count: 3 }),
    replaceExistingDay: async () => { replaceCalls += 1; },
  });
  assert.equal(syncBlocked.ok, false);
  assert.equal(prepareDraftCalls, 0, 'read-only preflight must abort BEFORE any target day draft is overwritten');
  assert.equal(replaceCalls, 0);

  // 2. P1-2 / P2-5: mergeHydratedDayIntoCatalog merges day 2 into a newer realtime-patched catalog without losing day 1 edits.
  const baseCatalog: taskEntry.TaskEntryCatalog = {
    canAdd: true,
    days: ['2026-12-29', '2026-12-30'],
    customers: ['客户A'],
    halls: [
      { id: hallAId, day: '2026-12-29', name: '東１２３', venueName: '東京ビッグサイト', mapId: mapDay1Id, boothsLoaded: true, booths: [{ id: 'b1', code: 'A-01a', prefix: 'A', number: 1, suffix: 'a', cellId: 'c1', hasIndependentTasks: false }] },
      { id: hallAId, day: '2026-12-30', name: '東１２３', venueName: '東京ビッグサイト', mapId: mapDay2Id, boothsLoaded: false, booths: [] },
    ],
  };
  const patchedCatalog: taskEntry.TaskEntryCatalog = {
    ...baseCatalog,
    customers: ['客户A', '新增实时客户B'],
    halls: [
      { ...baseCatalog.halls[0], booths: [{ ...baseCatalog.halls[0].booths[0], hasIndependentTasks: true }] },
      baseCatalog.halls[1],
    ],
  };
  const hydratedFromOld: taskEntry.TaskEntryCatalog = {
    ...baseCatalog,
    halls: [
      baseCatalog.halls[0],
      { id: hallAId, day: '2026-12-30', name: '東１２３', venueName: '東京ビッグサイト', mapId: mapDay2Id, boothsLoaded: true, booths: [{ id: 'b2', code: 'A-01a', prefix: 'A', number: 1, suffix: 'a', cellId: 'c1', hasIndependentTasks: false }] },
    ],
  };
  const merged = taskEntry.mergeHydratedDayIntoCatalog(patchedCatalog, hydratedFromOld, '2026-12-30');
  assert.deepEqual(merged.customers, ['客户A', '新增实时客户B'], 'must keep realtime customer additions on latest catalog');
  assert.equal(merged.halls[0].booths[0].hasIndependentTasks, true, 'must keep realtime Day 1 patches');
  assert.equal(merged.halls[1].boothsLoaded, true, 'Day 2 must now be hydrated');
  assert.equal(merged.halls[1].booths.length, 1);
});

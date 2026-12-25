import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MAP_TEMPLATE_FILE_FORMAT } from '../src/domain/map-template-file.ts';
import { isTeamTemplateImagePath, type CloudMapDraft, type CloudMapScope } from '../src/lib/cloud-map-drafts.ts';
import {
  ActivityMapSourceChangedError,
  defaultSaveToLibraryName,
  ensureActivityMapTemplate,
  isIndependentActivityTemplate,
  resolveActivityMapSyncState,
  sameHallTeamLibraryTemplates,
  saveActivityMapToTeamLibrary,
  TeamLibraryOverwriteConflictError,
  validateSaveToTeamLibraryRequest,
} from '../src/lib/map-library-decouple.ts';
import type { EventMapHallConfiguration } from '../src/lib/map-management.ts';

const user = '10000000-0000-4000-8000-000000000001';
const team = '10000000-0000-4000-8000-000000000002';
const event = '10000000-0000-4000-8000-000000000003';
const venue = '10000000-0000-4000-8000-000000000004';
const hall = '10000000-0000-4000-8000-000000000005';
const otherHall = '10000000-0000-4000-8000-000000000015';
const teamTemplateId = '10000000-0000-4000-8000-000000000006';
const activityDraftId = '10000000-0000-4000-8000-000000000007';
const operation = '10000000-0000-4000-8000-000000000008';
const eventMapId = '10000000-0000-4000-8000-000000000009';
const newTemplateId = '10000000-0000-4000-8000-000000000010';
const otherUser = '20000000-0000-4000-8000-000000000001';
const now = '2026-12-02T03:00:00.000Z';
const eventDay = '2026-12-30';
const hash = 'a'.repeat(64);
const teamImagePath = `${team}/${team}/template/${hash}`;
const eventImagePath = `${team}/${team}/${event}/${hash}`;

const activityScope: CloudMapScope = { userId: user, teamId: team, eventId: event, localScope: `${team}:event:${event}` };
const sampleFile = {
  format: MAP_TEMPLATE_FILE_FORMAT as typeof MAP_TEMPLATE_FILE_FORMAT,
  name: '东123 活动独立版',
  numbering: { format: 'hyphenated' as const, numberWidth: 2 },
  cells: [{ id: 'c1', prefix: 'A', number: 1, split: 'single' as const, geometry: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 } }],
};
const sampleLocation = { venueId: venue, venueName: '東京ビッグサイト', hallId: hall, hallName: '東１２３' };

function makeDraft(overrides: Partial<CloudMapDraft> & { localOnly?: true } = {}): CloudMapDraft & { localOnly?: true } {
  return {
    scope: `${team}:template`,
    id: teamTemplateId,
    revision: 2,
    file: sampleFile,
    location: sampleLocation,
    teamId: team,
    eventId: null,
    venueId: venue,
    hallId: hall,
    savedAt: now,
    ...overrides,
  };
}

function makeRpcFixture(handler: (name: string, args: Record<string, unknown>) => { data: unknown; error: { code?: string } | null }) {
  const calls: { name: string; args: Record<string, unknown>; headers: Record<string, string> }[] = [];
  const uploads: { bucket: string; path: string }[] = [];
  const downloads: { bucket: string; path: string }[] = [];
  const state = { userId: user, token: 'test-jwt', blob: new Blob(['fake-png-bytes'], { type: 'image/png' }) };
  const client = {
    auth: {
      async getSession() {
        return { data: { session: { user: { id: state.userId, is_anonymous: false }, access_token: state.token } }, error: null };
      },
    },
    rpc(name: string, args: Record<string, unknown>) {
      const call = { name, args: structuredClone(args), headers: {} as Record<string, string> };
      calls.push(call);
      const builder = {
        setHeader(key: string, value: string) { call.headers[key.toLowerCase()] = value; return builder; },
        abortSignal: () => builder,
        async then(resolve: (value: unknown) => unknown, reject: (err: unknown) => unknown) {
          try { return resolve(handler(name, call.args)); }
          catch (err) { return reject(err); }
        },
      };
      return builder;
    },
    storage: {
      from(bucket: string) {
        return {
          setHeader() { return this; },
          async upload(path: string) { uploads.push({ bucket, path }); return { data: { path }, error: null }; },
          async download(path: string) { downloads.push({ bucket, path }); return { data: state.blob, error: null }; },
        };
      },
    },
  } as unknown as SupabaseClient;
  return { client, calls, uploads, downloads, state };
}

test('pure decoupling helpers distinguish independent activity templates, sync state, and same-hall targets', () => {
  const teamDraft = makeDraft({ eventId: null });
  const independentActivityDraft = makeDraft({ id: activityDraftId, eventId: event, revision: 3 });
  const legacyLinkedDraft = makeDraft({
    id: activityDraftId,
    eventId: event,
    source: { templateId: teamTemplateId, templateRevision: 1, appliedAt: now },
  });

  assert.equal(isIndependentActivityTemplate(teamDraft, event), false);
  assert.equal(isIndependentActivityTemplate(independentActivityDraft, event), true);
  assert.equal(isIndependentActivityTemplate(independentActivityDraft, otherUser), false);
  assert.equal(isIndependentActivityTemplate(legacyLinkedDraft, event), false);

  assert.deepEqual(
    resolveActivityMapSyncState({
      draft: independentActivityDraft,
      publishedMapId: eventMapId,
      publishedDraftRevision: 3,
    } as EventMapHallConfiguration),
    { status: 'synced', draftRevision: 3, publishedDraftRevision: 3, hasUnsyncedEdits: false, isIndependent: true },
  );
  assert.deepEqual(
    resolveActivityMapSyncState({
      draft: independentActivityDraft,
      publishedMapId: eventMapId,
      publishedDraftRevision: 2,
    } as EventMapHallConfiguration),
    { status: 'unsynced_edits', draftRevision: 3, publishedDraftRevision: 2, hasUnsyncedEdits: true, isIndependent: true },
  );
  assert.deepEqual(
    resolveActivityMapSyncState({
      draft: independentActivityDraft,
      publishedMapId: undefined,
    } as EventMapHallConfiguration),
    { status: 'draft_only', draftRevision: 3, hasUnsyncedEdits: true, isIndependent: true },
  );
  assert.deepEqual(
    resolveActivityMapSyncState({ publishedMapId: eventMapId } as EventMapHallConfiguration),
    { status: 'legacy_live', hasUnsyncedEdits: false, isIndependent: false },
  );

  assert.equal(isTeamTemplateImagePath(team, hash, teamImagePath), true);
  assert.equal(isTeamTemplateImagePath(team, hash, eventImagePath), false);

  const older = makeDraft({ id: newTemplateId, savedAt: '2026-11-01T00:00:00.000Z' });
  const newer = makeDraft({ id: teamTemplateId, savedAt: '2026-12-01T00:00:00.000Z' });
  const local = makeDraft({ id: operation, localOnly: true });
  const wrongHall = makeDraft({ id: otherHall, hallId: otherHall });
  const filtered = sameHallTeamLibraryTemplates([older, newer, local, wrongHall, independentActivityDraft], hall);
  assert.deepEqual(filtered.map(item => item.id), [teamTemplateId, newTemplateId]);
});

test('reverse-save validation enforces template naming, same-hall target, and explicit overwrite confirmation', () => {
  assert.equal(defaultSaveToLibraryName('活动版', 'create_new', '原团队模板'), '活动版');
  assert.equal(defaultSaveToLibraryName('活动版', 'overwrite_existing', '原团队模板', false), '原团队模板');
  assert.equal(defaultSaveToLibraryName('活动版', 'overwrite_existing', '原团队模板', true), '活动版');

  assert.equal(validateSaveToTeamLibraryRequest({
    mode: 'create_new', targetName: '   ', sourceHallId: hall, overwriteConfirmed: false,
  }).valid, false);
  assert.equal(validateSaveToTeamLibraryRequest({
    mode: 'create_new', targetName: '新团队模板', sourceHallId: hall, overwriteConfirmed: false,
  }).valid, true);

  const target = makeDraft({ id: teamTemplateId, revision: 4, hallId: hall });
  assert.equal(validateSaveToTeamLibraryRequest({
    mode: 'overwrite_existing', targetName: '原模板', targetTemplate: target, sourceHallId: hall, overwriteConfirmed: false,
  }).valid, false);
  assert.equal(validateSaveToTeamLibraryRequest({
    mode: 'overwrite_existing', targetName: '原模板', targetTemplate: target, sourceHallId: otherHall, overwriteConfirmed: true,
  }).valid, false);
  assert.equal(validateSaveToTeamLibraryRequest({
    mode: 'overwrite_existing', targetName: '原模板', targetTemplate: target, sourceHallId: hall, overwriteConfirmed: true,
  }).valid, true);
});

test('ensureActivityMapTemplate detaches historical maps and verifies decoupled independent draft response', async () => {
  const { client, calls } = makeRpcFixture(() => ({
    data: {
      team_id: team,
      event_id: event,
      venue_id: venue,
      venue_name: '東京ビッグサイト',
      hall_id: hall,
      hall_name: '東１２３',
      event_day: eventDay,
      configuration_revision: 3,
      draft_id: activityDraftId,
      draft_revision: 1,
      draft_name: sampleFile.name,
      source_template_id: null,
      source_template_revision: null,
      source_template_name: null,
      source_applied_at: null,
      published_map_id: eventMapId,
      published_draft_revision: 1,
      updated_at: now,
      updated_by: user,
      draft: {
        id: activityDraftId,
        team_id: team,
        event_id: event,
        revision: 1,
        file: sampleFile,
        location: sampleLocation,
        venue_id: venue,
        hall_id: hall,
        image_hash: null,
        image_path: null,
        created_by: user,
        saved_by: user,
        created_at: now,
        saved_at: now,
        source_template_id: null,
        source_template_revision: null,
        source_applied_at: null,
      },
    },
    error: null,
  }));

  const result = await ensureActivityMapTemplate(client, activityScope, {
    hallId: hall,
    eventDay,
    operationId: operation,
  });
  assert.equal(calls[0].name, 'ensure_activity_map_template');
  assert.equal(result.draft?.id, activityDraftId);
  assert.equal(result.draft?.eventId, event);
  assert.equal(result.draft?.source, undefined);
  assert.equal(result.source, undefined);
  assert.equal(result.publishedDraftRevision, 1);
});

test('saveActivityMapToTeamLibrary supports create_new, overwrite_existing, image bridging, and optimistic lock conflict', async () => {
  const stages: string[] = [];
  const { client, calls, uploads, downloads } = makeRpcFixture((_name, args) => ({
    data: {
      id: args.p_target_template_id ?? newTemplateId,
      team_id: team,
      event_id: null,
      revision: Number(args.p_expected_target_revision) + 1,
      file: { ...sampleFile, name: args.p_target_name, background: { name: 'bg.png', width: 1000, height: 800, opacity: 1 } },
      location: sampleLocation,
      venue_id: venue,
      hall_id: hall,
      image_hash: args.p_team_image_hash,
      image_path: args.p_team_image_path,
      created_by: user,
      saved_by: user,
      created_at: now,
      saved_at: now,
      source_template_id: null,
      source_template_revision: null,
      source_applied_at: null,
    },
    error: null,
  }));

  // 1. Already team-scoped image path is reused without downloading or re-uploading.
  const created = await saveActivityMapToTeamLibrary(
    client,
    activityScope,
    {
      sourceKind: 'activity_draft',
      sourceId: activityDraftId,
      sourceRevision: 2,
      mode: 'create_new',
      targetTemplateId: newTemplateId,
      expectedTargetRevision: 0,
      targetName: '东123 通用新版',
      operationId: operation,
      sourceImage: { bucket: 'stallrun-map-drafts', path: teamImagePath, imageHash: hash },
    },
    undefined,
    stage => stages.push(stage),
  );
  assert.equal(created.id, newTemplateId);
  assert.equal(created.revision, 1);
  assert.equal(created.eventId, null);
  assert.equal(created.imagePath, teamImagePath);
  assert.equal(uploads.length, 0);
  assert.equal(downloads.length, 0);
  assert.deepEqual(stages, ['bridging_image', 'saving']);

  // 2. Event-scoped image blob is uploaded to team namespace before RPC overwrite.
  const blob = new Blob(['png-data'], { type: 'image/png' });
  const overwritten = await saveActivityMapToTeamLibrary(
    client,
    activityScope,
    {
      sourceKind: 'activity_draft',
      sourceId: activityDraftId,
      sourceRevision: 2,
      mode: 'overwrite_existing',
      targetTemplateId: teamTemplateId,
      expectedTargetRevision: 4,
      targetName: '东123 标准模板',
      operationId: operation,
      sourceImage: { bucket: 'stallrun-map-drafts', path: eventImagePath, blob },
    },
  );
  assert.equal(overwritten.id, teamTemplateId);
  assert.equal(overwritten.revision, 5);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].bucket, 'stallrun-map-drafts');
  assert.match(uploads[0].path, new RegExp(`^${team}/${team}/template/[0-9a-f]{64}$`));
  assert.equal(calls[1].args.p_mode, 'overwrite_existing');
  assert.equal(calls[1].args.p_expected_target_revision, 4);

  // 3. Optimistic lock conflict surfaces TeamLibraryOverwriteConflictError; pinned event_map version drift surfaces ActivityMapSourceChangedError.
  const sourceVersionId = '10000000-0000-4000-8000-000000000099';
  const conflict = makeRpcFixture(() => ({ data: null, error: { code: 'PT409' } }));
  await assert.rejects(
    saveActivityMapToTeamLibrary(conflict.client, activityScope, {
      sourceKind: 'event_map',
      sourceId: eventMapId,
      expectedSourceVersionId: sourceVersionId,
      mode: 'overwrite_existing',
      targetTemplateId: teamTemplateId,
      expectedTargetRevision: 4,
      targetName: '东123 标准模板',
      operationId: operation,
    }),
    TeamLibraryOverwriteConflictError,
  );
  assert.equal(conflict.calls[0].args.p_expected_source_version_id, sourceVersionId);

  await assert.rejects(
    saveActivityMapToTeamLibrary(conflict.client, activityScope, {
      sourceKind: 'event_map',
      sourceId: eventMapId,
      expectedSourceVersionId: sourceVersionId,
      mode: 'create_new',
      expectedTargetRevision: 0,
      targetName: '东123 新版模板',
      operationId: operation,
    }),
    ActivityMapSourceChangedError,
  );

  // Missing expectedSourceVersionId for event_map is rejected client-side before RPC.
  await assert.rejects(
    saveActivityMapToTeamLibrary(conflict.client, activityScope, {
      sourceKind: 'event_map',
      sourceId: eventMapId,
      mode: 'create_new',
      expectedTargetRevision: 0,
      targetName: '东123 缺版本',
      operationId: operation,
    }),
    /来源活动地图版本无效/,
  );
});

test('TeamLibrarySaveModePanel and EventMaps SSR render wide save mode, background pill, and overwrite guard states', async () => {
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { default: TeamLibrarySaveModePanel } = await server.ssrLoadModule('/src/components/TeamLibrarySaveModePanel.tsx') as typeof import('../src/components/TeamLibrarySaveModePanel.tsx');
    const { default: EventMaps } = await server.ssrLoadModule('/src/components/EventMaps.tsx') as typeof import('../src/components/EventMaps.tsx');

    const activityDraftWithBg = makeDraft({
      id: activityDraftId,
      eventId: event,
      revision: 3,
      imageHash: hash,
      imagePath: eventImagePath,
    });
    const sameHallTeamTemplate = makeDraft({ id: teamTemplateId, revision: 4, hallId: hall });
    const hallObj = { id: hall, venue_id: venue, name: '東１２３' };

    // 1. Inline save mode with background image and existing same-hall team templates.
    const withCandidates = renderToStaticMarkup(createElement(TeamLibrarySaveModePanel, {
      variant: 'inline',
      source: {
        kind: 'activity_draft',
        draft: activityDraftWithBg,
        hall: hallObj,
        venueName: '東京ビッグサイト',
        eventDay,
        dayLabel: '第1天',
      },
      teamTemplates: [sameHallTeamTemplate],
      onSubmit: async () => sameHallTeamTemplate,
      onClose() {},
    }));
    assert.match(withCandidates, /class="save-library-panel is-inline"[^>]*data-map-workspace-shortcuts-paused=""/);
    assert.match(withCandidates, /团队模板库/);
    assert.match(withCandidates, /保存模式/);
    assert.match(withCandidates, /退出保存模式/);
    assert.match(withCandidates, /aria-label="新建模板（另存为新模板）"/);
    assert.match(withCandidates, /正在回存/);
    assert.match(withCandidates, /活动独立模板 · 修订 3/);
    assert.match(withCandidates, /含底图 · 底图将同步归档至该展厅底图库/);
    assert.match(withCandidates, /点选下方既有模板卡片可覆盖更新/);
    assert.match(withCandidates, /<ul class="save-library-grid">/);
    assert.match(withCandidates, /<li class="save-library-grid-item"><button type="button" class="save-library-card"/);
    assert.doesNotMatch(withCandidates, /<button[^>]*role="listitem"/);
    assert.match(withCandidates, /class="map-management-geometry"/);
    assert.match(withCandidates, /修订 4/);
    assert.match(withCandidates, /选择以覆盖更新/);
    assert.doesNotMatch(withCandidates, /该展厅在团队模板库中暂无既有模板/);
    assert.doesNotMatch(withCandidates, /搜索本展厅团队模板/);

    // 2. Wide modal save mode (used inside MapDraftWorkbench editor) with empty hall candidates.
    const withoutCandidates = renderToStaticMarkup(createElement(TeamLibrarySaveModePanel, {
      variant: 'modal',
      source: {
        kind: 'event_map',
        map: {
          id: eventMapId,
          team_id: team,
          event_id: event,
          name: '東１２３',
          event_day: eventDay,
        } as never,
        hall: hallObj,
        venueName: '東京ビッグサイト',
        boothCount: 18,
        hasBackgroundImage: false,
        dayLabel: '第1天',
      },
      teamTemplates: [makeDraft({ id: otherHall, hallId: otherHall })],
      onSubmit: async () => sameHallTeamTemplate,
      onClose() {},
    }));
    assert.match(withoutCandidates, /<dialog class="save-library-workspace-dialog"/);
    assert.match(withoutCandidates, /class="save-library-panel is-modal"/);
    assert.match(withoutCandidates, /现场生效地图/);
    assert.match(withoutCandidates, /空白底图/);
    assert.match(withoutCandidates, /18 个摊位/);
    assert.match(withoutCandidates, /该展厅在团队模板库中暂无既有模板/);
    assert.match(withoutCandidates, /新建模板（另存为新模板）/);

    // 2b. Search bar appears when 6 or more same-hall templates exist.
    const sixTemplates = Array.from({ length: 6 }, (_, index) => makeDraft({
      id: `10000000-0000-4000-8000-00000000010${index}`,
      revision: index + 1,
      hallId: hall,
      file: { ...sampleFile, name: `东123 模板 ${index + 1}` },
    }));
    const withSearch = renderToStaticMarkup(createElement(TeamLibrarySaveModePanel, {
      variant: 'inline',
      source: {
        kind: 'activity_draft',
        draft: activityDraftWithBg,
        hall: hallObj,
        venueName: '東京ビッグサイト',
        eventDay,
        dayLabel: '第1天',
      },
      teamTemplates: sixTemplates,
      onSubmit: async () => sameHallTeamTemplate,
      onClose() {},
    }));
    assert.match(withSearch, /搜索本展厅团队模板/);

    // 3. EventMaps component mounts cleanly in SSR and uses decoupled empty/loading structure.
    const { client } = makeRpcFixture(() => ({ data: [], error: null }));
    const eventMapsMarkup = renderToStaticMarkup(createElement(EventMaps, {
      client,
      teamId: team,
      eventId: event,
      day: eventDay,
      dayNumber: 1,
      disabled: false,
      canManage: true,
      onEventField() {},
    }));
    assert.match(eventMapsMarkup, /第1天地图/);
    assert.match(eventMapsMarkup, /刷新地图/);

    // 4. MapWorkspaceShell renders the editor reverse-save button when saveToLibraryAction is passed, and MapDraftWorkbench wires both modules cleanly.
    const { default: MapWorkspaceShell } = await server.ssrLoadModule('/src/components/MapWorkspaceShell.tsx') as typeof import('../src/components/MapWorkspaceShell.tsx');
    const editorShellMarkup = renderToStaticMarkup(createElement(MapWorkspaceShell, {
      title: '东123 活动独立版',
      subtitle: '第1天活动独立模板（修订 2） · 東京ビッグサイト · 東１２３',
      templates: [],
      onSwitchTemplate() {},
      onRenameTemplate() {},
      onUploadBackground() {},
      onCreateBlank() {},
      onClose() {},
      onSave() {},
      saveToLibraryAction: { label: '回存至模板库', enabled: true, onClick() {} },
      applyAction: { label: '更新本活动地图', enabled: true, onClick() {} },
      children: createElement('div', null, 'canvas'),
    }));
    assert.match(editorShellMarkup, /aria-label="编辑器更多操作"/);
    assert.match(editorShellMarkup, /class="[^"]*\bmap-ws-exit\b"/);
    const wsShellSource = readFileSync(new URL('../src/components/MapWorkspaceShell.tsx', import.meta.url), 'utf8');
    assert.match(wsShellSource, /id:\s*'save-to-library'[\s\S]*?saveToLibraryAction\.onClick/);

    const workbenchSource = readFileSync(new URL('../src/components/MapDraftWorkbench.tsx', import.meta.url), 'utf8');
    assert.match(workbenchSource, /onEditActivityMap=\{capabilities\?\.canEditActivity \? editActivityMap : undefined\}/);
    assert.match(workbenchSource, /onSaveActivityMapToLibrary=\{capabilities\?\.canEditTemplates && capabilities\?\.canEditActivity \? handleSaveActivityMapToLibrary : undefined\}/);
    assert.match(workbenchSource, /<TeamLibrarySaveModePanel[\s\S]*?variant="modal"/);
    assert.doesNotMatch(workbenchSource, /SaveActivityMapToLibraryDialog/);
    assert.match(workbenchSource, /reuseDraftBackground:\s*true/);
    assert.match(workbenchSource, /MapReplacementSourceMissingError/);
    assert.match(workbenchSource, /onPinLegacyReplacement=\{canApplyActivity \? pinTemplateForLegacyReplacement : undefined\}/);
    assert.match(workbenchSource, /publishedMaps:\s*activityMaps/);
    assert.match(workbenchSource, /reloadConflictedDraft\(mode,\s*edit\.id\)/);
    assert.match(workbenchSource, /onRefreshTemplates=\{refreshTeamTemplates\}/);
    assert.match(workbenchSource, /onClose=\{requestWorkspaceExit\}/);

    const tabsSource = readFileSync(new URL('../src/components/ActivityMapTemplateTabs.tsx', import.meta.url), 'utf8');
    assert.match(tabsSource, /displayedUse\?:\s*AppliedActivityMapTemplate/);

    const managementSource = readFileSync(new URL('../src/components/MapManagement.tsx', import.meta.url), 'utf8');
    assert.match(managementSource, /context\?\.displayedUse/);
    assert.match(managementSource, /use\.template\.eventId \? `\$\{useDayLabel\}线上生效中`/);
    assert.match(managementSource, /onPinLegacyReplacement/);
    assert.match(managementSource, /<TeamLibrarySaveModePanel[\s\S]*?variant="inline"/);
    assert.match(managementSource, /saveToLibrarySession\.eventDay === \(activity\?\.day \?\? null\)/);
    assert.match(managementSource, /<div hidden=\{Boolean\(activeSaveToLibrarySource\)\}>/);
    assert.doesNotMatch(managementSource, /SaveActivityMapToLibraryDialog/);

    const panelSource = readFileSync(new URL('../src/components/TeamLibrarySaveModePanel.tsx', import.meta.url), 'utf8');
    assert.match(panelSource, /\[selectedTargetId,\s*selectedTarget\?\.revision,\s*subPanel\]/);
    assert.match(panelSource, /defaultSaveToLibraryName\(sourceName,\s*'overwrite_existing',\s*selectedTargetName,\s*true\)/);
    assert.doesNotMatch(panelSource, /useSourceName/);
    assert.match(panelSource, /save-library-target-name-btn/);
    assert.match(panelSource, /event\.stopPropagation\(\)/);
    assert.match(panelSource, /document\.querySelector\('dialog\[open\]'\)/);
    assert.match(panelSource, /TeamLibraryOverwriteConflictError/);
    assert.match(panelSource, /validateSaveToTeamLibraryRequest/);
    assert.match(panelSource, /bridging_image/);

    const panelCss = readFileSync(new URL('../src/components/team-library-save-mode.css', import.meta.url), 'utf8');
    assert.match(panelCss, /\.save-library-panel,\s*\.save-library-workspace-dialog,\s*\.save-library-subdialog\s*\{[\s\S]*?--sl-accent:/);
    assert.match(panelCss, /\.save-library-confirm\s*\{[\s\S]*?flex-direction:\s*row;/);
    assert.match(panelCss, /\.save-library-confirm input\[type="checkbox"\]\s*\{[\s\S]*?padding:\s*0;/);

    const shellSource = readFileSync(new URL('../src/components/MapWorkspaceShell.tsx', import.meta.url), 'utf8');
    assert.match(shellSource, /function handleClose\(\)\s*\{\s*window\.clearTimeout\(saveTimer\.current\)/);
    assert.match(shellSource, /runPopupAction\(handleClose\)/);
  } finally {
    await server.close();
  }
});

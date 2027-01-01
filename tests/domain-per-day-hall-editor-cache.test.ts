import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { MAP_TEMPLATE_FILE_FORMAT } from '../src/domain/map-template-file.ts';
import { decodeCloudMapDraftRow } from '../src/lib/cloud-map-drafts.ts';

test('saving an activity separator exposes the new revision of another hall in the editor and map cards', async t => {
  const server = await createServer({ appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { useMapDraftPersistence } = await server.ssrLoadModule('/src/components/map-workbench/mapDraftPersistence.ts');
  const id = (n: number) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const scope = { userId: id(1), teamId: id(2), eventId: id(3), localScope: 'activity' };
  const now = '2026-12-16T00:00:00Z';
  function row(n: number, revision: number, format: 'compact' | 'hyphenated') {
    return { id: id(n), team_id: scope.teamId, event_id: scope.eventId, revision, created_by: scope.userId, saved_by: scope.userId,
      created_at: now, saved_at: now, image_hash: null, image_path: null, source_template_id: null, source_template_revision: null,
      source_applied_at: null, venue_id: id(5), hall_id: id(10 + n),
      file: { format: MAP_TEMPLATE_FILE_FORMAT, name: '馆' + n, numbering: { format, numberWidth: 2 }, cells: [] },
      location: { hallId: id(10 + n), hallName: '馆' + n, venueId: id(5), venueName: '会场' } };
  }
  const fresh = [row(6, 2, 'hyphenated'), row(7, 4, 'hyphenated')];
  const previous = [row(6, 1, 'compact'), row(7, 3, 'compact')].map(r => decodeCloudMapDraftRow(r, scope));
  const configurations = fresh.map(r => ({
    team_id: scope.teamId, event_id: scope.eventId, venue_id: id(5), venue_name: '会场', hall_id: r.hall_id,
    hall_name: r.location.hallName, event_day: '2026-12-29', configuration_revision: 2,
    draft_id: r.id, draft_revision: r.revision, draft_name: r.file.name, draft: { ...r, booth_count: 0, cell_count: 0 },
    source_template_id: null, source_template_revision: null, source_template_name: null, source_applied_at: null,
    published_map_id: id(100 + r.revision), published_draft_revision: r.revision,
    updated_at: now, updated_by: scope.userId,
  }));
  const client = { auth: { getSession: async () => ({ data: { session: { user: { id: scope.userId }, access_token: 'test' } } }) },
    rpc(name: string) {
      const data = name === 'save_map_draft' ? fresh[0] : name === 'list_event_map_configuration_summaries' ? configurations : null;
      assert.ok(data, name);
      const reply = { setHeader: () => reply, order: () => reply, range: () => reply, abortSignal: () => reply,
        then: (resolve: (response: unknown) => unknown) => resolve({ data, error: null, count: Array.isArray(data) ? data.length : null }) };
      return reply;
    } };
  const nothing = () => {};
  let drafts = { activity: previous, template: [] };
  let cards = previous.map(template => ({ template, published: true, eventDay: '2026-12-29' }));
  let reload = 0;
  let persist!: () => Promise<unknown>;
  function Probe() {
    const edit = { ...previous[0], dirty: true, file: { ...previous[0].file, numbering: fresh[0].file.numbering } };
    ({ persist } = useMapDraftPersistence({
      directory: { capabilities: { canEditActivity: true }, drafts, setConfigurations: nothing,
        setAppliedActivityTemplates: (update: (v: typeof cards) => typeof cards) => { cards = update(cards); },
        setDrafts: (update: (v: typeof drafts) => typeof drafts) => { drafts = update(drafts); },
        setLoadAttempt: (update: (n: number) => number) => { reload = update(reload); } },
      operations: { cloudScopes: { activity: scope }, activityCloudScope: scope, saveInFlight: { current: false },
        operationScope: 'edit', latestOperationScope: { current: 'edit' }, mutationRequest: { current: null },
        setSyncing: nothing, setBusy: nothing, setError: (err: string) => { if (err) assert.fail(err); } },
      mode: 'activity', edit, failedLiveFile: { current: undefined }, setEdit: nothing, notify: nothing, client,
    }));
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  assert.ok(await persist());
  assert.deepEqual(drafts.activity.map(d => [d.revision, d.file.numbering.format]), [[2, 'hyphenated'], [4, 'hyphenated']]);
  assert.deepEqual(cards.map(c => [c.template.revision, c.template.file.numbering.format]), [[2, 'hyphenated'], [4, 'hyphenated']]);
  assert.equal(reload, 0, 'O(1) separator decoupling no longer forces a full map-version reload on draft format edits');
});

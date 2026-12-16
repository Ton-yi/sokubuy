import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
// @ts-expect-error -- shared JavaScript PGlite fixture
import { openFullMigratedDatabase } from '../scripts/pglite-snapshot.mjs';

const url = new URL('../database/verify-v060-c109-cross-day-booths.sql', import.meta.url);
const [setup, ...cases] = (await readFile(url, 'utf8')).split(/^-- case: /m);
assert.ok(cases.length > 0);
assert.match(setup, /^begin;/m);
assert.match(cases.at(-1)!, /\brollback;\s*$/i);
let db: PGlite;
before(async () => {
  db = await openFullMigratedDatabase();
  await db.exec(setup);
});
after(async () => {
  if (db) {
    try { await db.exec('rollback'); } finally { await db.close(); }
  }
});
for (const section of cases) {
  const line = section.indexOf('\n');
  test(section.slice(0, line).trim(), async () => {
    await db.exec('savepoint acceptance_case');
    try {
      await db.exec(section.slice(line + 1).replace(/\brollback;\s*$/i, ''));
    } finally {
      await db.exec('rollback to acceptance_case; release savepoint acceptance_case');
    }
  });
}

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { createRehearsalSupabaseClient } from '../src/lib/rehearsal-field-client.ts';
import { PRIVATE_REHEARSAL_FORMAT, readPrivateRehearsal } from '../src/lib/private-rehearsal.ts';
import { createTaskEntryWriter, loadTaskEntryBoothMeta, type TaskEntryCatalog } from '../src/lib/task-entry.ts';
import { createBoothManagementWriter } from '../src/lib/booth-management.ts';

test('rehearsal preserves path references, sync-only edits and independent products across days', async () => {
  const scope = createRehearsalSupabaseClient();
  const { client, teamId, eventId } = scope;
  const args = { p_team_id: teamId, p_event_id: eventId };
  const catalog: TaskEntryCatalog = (await client.rpc('task_entry_catalog', args)).data;
  const [first, second] = catalog.days;
  const a = catalog.halls.find(h => h.day === first)!;
  const b = catalog.halls.find(h => h.id === a.id && h.day === second);
  assert.ok(b && b.day && a.day);
  const left = a.booths.find(item => !item.hasIndependentTasks && !item.joinedBooth)!;
  const right = b.booths.find(item => item.code === left.code)!;
  assert.notEqual(left.id, right.id);
  assert.equal(a.templateVersionId, b.templateVersionId);
  const demo = a.booths.find(item => item.catalogImages?.length && !item.joinedBooth)!;
  const other = b.booths.find(item => item.code === demo.code)!;
  const seed = await loadTaskEntryBoothMeta(scope, other.id, new AbortController().signal);
  const demoPath = seed?.crossDayBooths?.[0].catalogImages?.[0].path;
  assert.ok(demoPath?.includes('/note/'));
  const download = await client.storage.from('stallrun-demand-images').download(demoPath!);
  assert.ok(download.data && download.data.size > 0);
  const copy = await client.rpc('task_booth_edit', { ...args, p_operation_id: crypto.randomUUID(),
    p_command: { boothId: demo.id, syncBoothToEventDays: [b.day] } });
  assert.deepEqual(copy.data.syncedDays, [b.day]);
  const copied = await loadTaskEntryBoothMeta(scope, other.id, new AbortController().signal);
  assert.equal(copied?.booth.catalogImages?.[0].path, demoPath);
  assert.equal(copied?.booth.catalogImages?.[0].url, '');
  const path = [teamId, eventId, left.id, 'note', scope.userId + '-' + crypto.randomUUID() + '.webp'].join('/');
  const command = { boothId: left.id, boothName: 'Studio', boothInfoUrl: 'https://example.org/info',
    boothNote: { text: 'Shared', images: [path], version: null }, syncBoothToEventDays: [b.day],
    items: [{ taskId: crypto.randomUUID(), name: 'C109 book', quantity: 1 }] };
  const add = { ...args, p_operation_id: crypto.randomUUID(), p_command: command };
  const result = await client.rpc('task_entry_add', add);
  assert.deepEqual(result.data.syncedDays, [b.day]);
  assert.deepEqual((await client.rpc('task_entry_add', add)).data, result.data);
  const signal = new AbortController().signal;
  const meta = await loadTaskEntryBoothMeta(scope, right.id, signal);
  assert.equal(meta?.crossDayBooths?.[0].boothName, 'Studio');
  assert.equal(meta?.crossDayBooths?.[0].existingProducts?.[0].name, 'C109 book');
  assert.equal(meta?.booth.catalogImages?.[0].path, path);
  assert.equal(meta?.booth.note?.text, 'Shared');
  assert.deepEqual(meta?.booth.existingProducts, []);
  const edit = await client.rpc('task_booth_edit', { ...args, p_operation_id: crypto.randomUUID(),
    p_command: { boothId: left.id, boothName: 'Updated', syncBoothToEventDays: [b.day] } });
  assert.deepEqual(edit.data.syncedDays, [b.day]);
  assert.equal((await loadTaskEntryBoothMeta(scope, right.id, signal))?.booth.boothName, 'Updated');
});

test('#fixture reopens a shared catalog path without persisting the temporary blob or uploading it', async t => {
  const pack = new Blob([JSON.stringify({
    format: PRIVATE_REHEARSAL_FORMAT, title: 'C109',
    demand: {
      format: 'stallrun.demand-import.v2', sourceSystem: 'fixture-test', currency: 'JPY',
      customers: [{ customerRef: 'c', displayName: 'Reader' }],
      booths: [{ boothRef: 'b', day: 1, venueName: 'Tokyo', hallName: 'East', boothCode: 'A-10a', boothImage: [], boothURL: null }],
      requests: [{ externalRequestId: 'req', boothRef: 'b', customerRef: 'c', itemName: 'Book', quantityRequested: 1,
        unitLabel: '本', maxUnitPriceMinor: 100, priority: 'normal', requestImage: [], note: '' }],
    },
    images: [{ id: 'img', mimeType: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=' }],
    requestImages: [{ externalRequestId: 'req', imageIds: ['img'] }],
  })]);
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k) } as unknown as Storage;
  const open = async () => {
    const privateRehearsal = await readPrivateRehearsal(pack);
    t.after(privateRehearsal.release);
    return createRehearsalSupabaseClient({ storage, privateRehearsal });
  };
  const first = await open();
  const args = { p_team_id: first.teamId, p_event_id: first.eventId };
  const catalog: TaskEntryCatalog = (await first.client.rpc('task_entry_catalog', args)).data;
  const [a, b] = catalog.halls;
  const src = a.booths.find(item => item.hasIndependentTasks)!;
  const dest = b.booths.find(item => item.code === src.code)!;
  const signal = new AbortController().signal;
  const path = (await loadTaskEntryBoothMeta(first, dest.id, signal))?.crossDayBooths?.[0].catalogImages?.[0].path;
  assert.ok(path?.includes('/note/'));
  const result = await first.client.rpc('task_booth_edit', { ...args, p_operation_id: crypto.randomUUID(),
    p_command: { boothId: src.id, syncBoothToEventDays: [b.day] } });
  assert.deepEqual(result.data.syncedDays, [b.day]);
  const reopened = await open();
  const meta = await loadTaskEntryBoothMeta(reopened, dest.id, signal);
  assert.equal(meta?.booth.catalogImages?.[0].path, path);
  assert.equal(meta?.booth.catalogImages?.[0].url, '');
  const download = await reopened.client.storage.from('stallrun-demand-images').download(path!);
  assert.equal(download.data?.type, 'image/png');
});

test('both writers send existing paths without uploading or leaking client-only draft fields', async () => {
  const scope = createRehearsalSupabaseClient();
  const commands: Record<string, unknown>[] = [];
  const client = { auth: scope.client.auth, rpc(_name: string, args: { p_command: Record<string, unknown> }) {
    commands.push(args.p_command);
    return { setHeader: () => ({ abortSignal: async () => ({ data: { revision: '2', taskIds: ['a'] } }) }) };
  } } as unknown as typeof scope.client;
  const signal = new AbortController().signal;
  const boothId = crypto.randomUUID(), syncBoothToEventDays = ['2099-12-30'];
  await createTaskEntryWriter({ ...scope, client })({ boothId, syncBoothToEventDays,
    customerName: 'Reader', priority: 'normal', boothNote: { text: 'Hello', version: null },
    existingCatalogImagePaths: ['path', 'path'],
    items: [{ name: 'Book', quantity: 1, referenceUnitPriceMinor: null, maxUnitPriceMinor: null, productImages: [] }] }, signal);
  await createBoothManagementWriter({ ...scope, client })({ boothId, expectedEventRevision: '1',
    catalogImages: ['path'], syncBoothToEventDays }, boothId, signal);
  assert.deepEqual(commands[0].boothNote, { text: 'Hello', images: ['path'], version: null });
  assert.ok(!('existingCatalogImagePaths' in commands[0]));
  assert.deepEqual(commands[1].catalogImages, ['path']);
  for (const cmd of commands) assert.deepEqual(cmd.syncBoothToEventDays, syncBoothToEventDays);
});

test('entry, management and both AI confirmations share the opt-in control and candidate action', async t => {
  const server = await createServer({ configFile: false, appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { CrossDayBoothSyncControls, reusablePaths } = await server.ssrLoadModule('/src/components/CrossDayBoothSyncControls.tsx');
  const { useAiCrossDayBooth } = await server.ssrLoadModule('/src/components/tweet-ai/useAiCrossDayBooth.ts');
  const session = {}, target = { matched: true, boothId: 'one' };
  const source = { boothName: 'Other circle', boothInfoUrl: 'https://example.org', note: { text: 'Other note' },
    existingProducts: [{ name: 'Other product' }], catalogImages: [{ path: 't/e/b/note/p' }, { path: 't/e/b/note/p' },
      { path: 't/e/b/task/p' }, { url: 'https://example.org/a.jpg' }] };
  const received: unknown[] = [];
  const record = (value: unknown) => received.push(value);
  function Confirmation() {
    const ai = useAiCrossDayBooth({ halls: [
      { id: 'h', day: '2099-12-30' }, { id: 'h', day: '2099-12-31' }, { id: 'x', day: '2099-12-28' },
      { id: 'h', day: '2099-12-27', canAdd: false }], lockedDays: ['2099-12-31'] }, session, target, '2099-12-29', 'h',
    { setDraftCircleName: record, setDraftBoothInfoUrl: record, setDraftBoothNotice: record, setIncludeBoothNotice: record, setCatalogUploadPref: record });
    assert.deepEqual(ai.controls.days, ['2099-12-30']);
    if (!ai.source) ai.controls.onUse(source);
    else if (!ai.controls.selected.length) ai.controls.onChange(ai.controls.days);
    else {
      assert.deepEqual(ai.controls.selected, ['2099-12-30']);
      assert.deepEqual(ai.products, source.existingProducts);
      assert.deepEqual(reusablePaths(ai.source), ['t/e/b/note/p']);
    }
    return null;
  }
  renderToStaticMarkup(createElement(Confirmation));
  assert.deepEqual(received, ['Other circle', 'https://example.org', 'Other note', true, false]);
  const html = renderToStaticMarkup(createElement(CrossDayBoothSyncControls, {
    days: ['2099-12-30'], selected: ['2099-12-30'], onChange() {}, onUse() {},
    candidates: [{ day: '2099-12-30', boothId: 'id', boothName: 'Studio', existingProducts: [{ name: 'Book' }], catalogImages: [{ path: 'path' }] }],
  }));
  assert.match(html, /一键引用/);
  assert.match(html, /Studio/);
  assert.match(html, /同步摊位信息与品书图至其他举办日/);
  assert.match(html, /type="checkbox"[^>]*checked/);
  for (const file of ['TaskEntryPanel', 'BoothManagementEditor', 'TweetAiConfirmModal', 'tweet-ai/TweetAiInlineConfirmation']) {
    const source = await readFile(new URL('../src/components/' + file + '.tsx', import.meta.url), 'utf8');
    assert.match(source, /<CrossDayBoothSyncControls\b/);
  }
  for (const file of ['TaskEntryPanel.tsx', 'BoothManagementEditor.tsx', 'TweetAiConfirmModal.tsx', 'tweet-ai/useTweetAiConfirmation.ts']) {
    const source = await readFile(new URL('../src/components/' + file, import.meta.url), 'utf8');
    assert.match(source, /syncBoothToEventDays/);
  }
});

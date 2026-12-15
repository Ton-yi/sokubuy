import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createServer } from 'vite';
import { mergeHydratedDayIntoCatalog, type TaskEntryCatalog } from '../src/lib/task-entry.ts';

const day = '2026-12-30';
function sparse(version: string, canAdd: boolean): TaskEntryCatalog {
  return { canAdd, days: [day], customers: [], halls: [{ id: 'east', day, name: 'East', venueName: 'C109',
    mapId: 'event-map', templateVersionId: version, booths: [], boothsLoaded: false, canAdd }] };
}
function hydrate(base: TaskEntryCatalog): TaskEntryCatalog {
  return { ...base, halls: base.halls.map(hall => ({ ...hall, boothsLoaded: true,
    booths: [{ id: 'original', code: 'A1', prefix: 'A', number: 1, suffix: '' }] })) };
}

test('late dictionary response cannot unlock a republished hall or restore its stale active booths', () => {
  const base = sparse('v1', true);
  const response = hydrate(base);
  for (const revision of ['v1', 'v2']) {
    const refreshed = sparse(revision, false);
    assert.equal(mergeHydratedDayIntoCatalog(refreshed, response, day, base), refreshed);
  }
});

test('a full resnapshot after dictionary mismatch installs changed map IDs and current permissions together', () => {
  const base = sparse('v1', true);
  const replacement = hydrate(sparse('v2', false));
  replacement.halls[0].mapId = 'new-map';
  assert.equal(mergeHydratedDayIntoCatalog(base, replacement, day, base), replacement);
});

test('portal lazy dictionary reads recover a republished map and immediately close a revoked session', async t => {
  const server = await createServer({ configFile: false, appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [{ name: 'portal-session-rpc-fixture', enforce: 'pre', transform(source, id) {
      if (!id.endsWith('/customer-portal/PortalSession.tsx')) return;
      return source.replace('from \'../../lib/customer-portal.ts\';', 'from \'virtual:portal-api\';');
    }, resolveId(id) { if (id === 'virtual:portal-api') return '\0portal-api'; },
    load(id) { if (id === '\0portal-api') return `
      export * from '/src/lib/customer-portal.ts';
      export const getCustomerPortalAnonClient = () => ({});
      export const loadCustomerPortalSnapshot = (...args) => globalThis.portalDictionaryTest.load(...args);
      export const ensurePortalDayBoothDictionariesLoaded = (...args) => globalThis.portalDictionaryTest.hydrate(...args);
    `; } }] });
  t.after(() => server.close());
  const { usePortalSessionData } = await server.ssrLoadModule('/src/components/customer-portal/PortalSession.tsx') as typeof import('../src/components/customer-portal/PortalSession.tsx');
  const { CustomerPortalAccessError } = await server.ssrLoadModule('/src/lib/customer-portal.ts');
  const { PortalDictionaryMismatch } = await server.ssrLoadModule('/src/lib/customer-portal/portal-booth-dictionary-cache.ts');
  const doc = new EventTarget();
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  let revoked = false;
  const loads: (string | null | undefined)[] = [];
  const globals = { document: doc, window: Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: class {}, setInterval, clearInterval }),
    IS_REACT_ACT_ENVIRONMENT: true, portalDictionaryTest: {
      load: async (_client: unknown, _token: string, _signal: AbortSignal, options: { activeDay?: string | null }) => {
        loads.push(options.activeDay);
        return { portal: {}, tasks: [], catalog: { halls: [
          { day, boothsLoaded: options.activeDay === day }, { day: null, boothsLoaded: false },
        ] } };
      },
      hydrate: async () => { if (revoked) throw new CustomerPortalAccessError('revoked'); throw new PortalDictionaryMismatch(); },
    } };
  Object.assign(globalThis, globals);
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: doc }) as unknown as DocumentFragment);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  let state!: ReturnType<typeof usePortalSessionData>;
  const ignore = () => {};
  const dirty = { current: true };
  function Probe() { state = usePortalSessionData('aa'.repeat(32), ignore, dirty, ignore); return null; }
  await act(async () => root.render(createElement(Probe)));
  assert.equal(state.phase, 'ready');
  await act(async () => state.ensureDayLoaded(day));
  assert.deepEqual(loads, [undefined, day]);
  assert.equal(state.snapshot?.catalog?.halls[0].boothsLoaded, true);
  revoked = true;
  await act(async () => state.ensureDayLoaded(null));
  assert.equal(state.phase, 'invalid');
  assert.equal(state.snapshot, undefined);
  assert.equal(dirty.current, false);
});

test('opening a deferred booth editor keeps its requested booth across hydration and same-day catalog refresh', async t => {
  const server = await createServer({ configFile: false, appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { default: TaskEntryPanel } = await server.ssrLoadModule('/src/components/TaskEntryPanel.tsx') as typeof import('../src/components/TaskEntryPanel.tsx');
  const doc = new EventTarget();
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  const globals = { document: doc, window: Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: class {} }),
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {}, IS_REACT_ACT_ENVIRONMENT: true };
  Object.assign(globalThis, globals);
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: doc }) as unknown as DocumentFragment);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  let picked: string | undefined;
  const loads: (string | null)[] = [];
  const ensure = (day: string | null) => { loads.push(day); };
  function Probe({ catalog }: { catalog: TaskEntryCatalog }) {
    TaskEntryPanel({ catalog, initialDay: day, initialHallId: 'east', initialBoothId: 'original', onSave: async () => {},
      onClose() {}, onTargetChange: target => { picked = target.boothId; }, onEnsureDayLoaded: ensure });
    return null;
  }
  const base = sparse('v1', true);
  await act(async () => root.render(createElement(Probe, { catalog: base })));
  assert.deepEqual(loads, [day]);
  assert.equal(picked, undefined);
  await act(async () => root.render(createElement(Probe, { catalog: hydrate(base) })));
  assert.equal(picked, 'original');
  const beforeRefresh = loads.length;
  await act(async () => root.render(createElement(Probe, { catalog: sparse('v2', true) })));
  assert.deepEqual(loads.slice(beforeRefresh), [day]);
});

test('AI handoff for a deferred day never selects the same hall and booth code on another day', async () => {
  const { resolveEntryTargetLocationFromAi } = await import('../src/lib/tweet-ai-entry-adapters.ts');
  const nextDay = '2026-12-31';
  const original = hydrate(sparse('v1', true)).halls[0];
  const deferred = { ...sparse('v2', true).halls[0], day: nextDay };
  const boothMatch = { matched: true, boothId: 'original', joinedBoothId: null, hallId: 'east', hallName: 'East', eventDay: day,
    boothCode: 'A1', existingBoothName: null, existingBoothInfoUrl: null, hasCatalogImages: false };
  const payload = { eventDay: nextDay, hallId: 'east', hallName: 'East', boothCode: 'A1', boothMatch, circleName: null,
    boothInfoUrl: null, boothNotice: null, uploadCatalogImages: false, hasPersonalPurchaseNote: false, products: [], catalogImageFiles: [] };
  for (const requireCanAdd of [true, false]) {
    const result = resolveEntryTargetLocationFromAi([original, deferred], payload, { requireCanAdd });
    assert.equal(result.day, nextDay);
    assert.equal(result.hallId, 'east');
    assert.equal(result.matched, false);
    assert.equal(result.boothId, null);
    assert.equal(result.boothCode, 'A1');
  }
});

test('catalog capability and map changes during portal dictionary reads reload permissions without rejecting a valid link', async () => {
  const { loadCustomerPortalSnapshot, ensurePortalDayBoothDictionariesLoaded } = await import('../src/lib/customer-portal/anon-tasks.ts');
  const { clearPortalBoothDictionaryCacheForTests, PortalDictionaryMismatch } = await import('../src/lib/customer-portal/portal-booth-dictionary-cache.ts');
  const { CustomerPortalAccessError } = await import('../src/lib/customer-portal/errors.ts');
  const token = 'bc'.repeat(32);
  const signal = new AbortController().signal;
  const id = (n: number) => '80000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const days = [day, '2026-12-31'];
  const halls = days.map((date, i) => ({
    id: id(10), day: date, name: 'East', venueName: 'Tokyo', canAdd: true, mapId: id(20 + i),
    templateVersionId: id(30), boothCount: 1, activeBooths: [], numbering: { format: 'hyphenated', numberWidth: 2 },
  }));
  const portal = { linkId: id(1), eventName: 'C109', eventStatus: 'active', eventClosed: false, eventFinalized: false,
    customerName: 'Buyer', accessMode: 'editable', effectiveCanEdit: true, expiresAt: null, tokenHint: 'bcbc', revision: '1', days, frozenDays: [] };
  for (const message of ['Catalog is unavailable.', 'Map is unavailable.', 'This share link is invalid, expired, or has been revoked.']) {
    for (const isDeferred of [true, false]) {
      await clearPortalBoothDictionaryCacheForTests();
      let rejectDictionary = !isDeferred;
      let accessChanged = false;
      let reads = 0;
      const client = { rpc(name: string, args: { p_map_ids: string[] }) { return { async abortSignal() {
        if (name === 'customer_portal_snapshot') {
          reads++;
          const data = accessChanged ? { portal: { ...portal, accessMode: 'read_only', effectiveCanEdit: false }, tasks: [], catalog: null }
            : { portal, tasks: [], catalog: { days, canAdd: true, halls } };
          return { data, error: null };
        }
        assert.equal(name, 'customer_portal_map_booth_dictionary');
        if (rejectDictionary) { accessChanged = true; return { data: null, error: { code: '42501', message } }; }
        return { data: args.p_map_ids.map(mapId => ({ mapId, templateVersionId: id(30), booths: [[id(40), 'A1', 'A', 1, '', 'c1']] })), error: null };
      } }; } } as unknown as import('@supabase/supabase-js').SupabaseClient;
      const load = () => loadCustomerPortalSnapshot(client, token, signal, { lazyByDay: true });
      const revoked = message.startsWith('This share link');
      if (isDeferred) {
        const initial = await load();
        assert.equal(initial.catalog!.halls[1].boothsLoaded, false);
        rejectDictionary = true;
        const hydrate = ensurePortalDayBoothDictionariesLoaded(initial.catalog!, client, token, days[1], signal);
        await assert.rejects(hydrate, revoked ? CustomerPortalAccessError : PortalDictionaryMismatch);
      } else if (revoked) {
        await assert.rejects(load(), CustomerPortalAccessError);
        assert.equal(reads, 1);
      } else {
        const refreshed = await load();
        assert.equal(reads, 2);
        assert.equal(refreshed.portal.effectiveCanEdit, false);
        assert.equal(refreshed.catalog, null);
      }
    }
  }
});

test('a portal waiting on another link’s denied dictionary request rechecks its own snapshot', async () => {
  const { clearPortalBoothDictionaryCacheForTests, loadPortalBoothDictionaries, PortalDictionaryMismatch } =
    await import('../src/lib/customer-portal/portal-booth-dictionary-cache.ts');
  const { CustomerPortalAccessError } = await import('../src/lib/customer-portal/errors.ts');
  await clearPortalBoothDictionaryCacheForTests();
  const hall = { id: 'h', name: 'East', venueName: 'Tokyo', day, canAdd: true, mapId: 'pending-map',
    templateVersionId: 'v1', activeBooths: [], boothCount: 1 };
  const dictionary = [{ mapId: 'pending-map', templateVersionId: 'v1', booths: [['b', 'A1', 'A', 1, '', 'c']] }];
  const denied = loadPortalBoothDictionaries([hall], async () => { throw new CustomerPortalAccessError(); });
  const waiting = loadPortalBoothDictionaries([hall], async () => dictionary);
  await Promise.all([assert.rejects(denied, CustomerPortalAccessError), assert.rejects(waiting, PortalDictionaryMismatch)]);
  const retried = await loadPortalBoothDictionaries([hall], async () => dictionary);
  assert.equal(retried.get('pending-map')?.booths[0][0], 'b');
});

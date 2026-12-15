import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createServer } from 'vite';
import type { SupabaseClient } from '@supabase/supabase-js';

const noop = () => {};
const staleDirectory = ['first', 'second'].map(id => ({ id, template_version_id: 'v1' }));
const background = { bucket: 'maps', path: 'map.png' };

async function mountFieldPage(t: TestContext, backgroundChanged: boolean) {
  const calls: Array<{ mapId: string; expected?: string }> = [];
  let currentVersion: string | undefined;
  let backgroundChecks = 0;
  const channel = { on() { return this; }, subscribe() { return this; } };
  const client = {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: noop } } }),
      getUser: async () => ({ data: { user: { id: 'user' } } }),
    },
    channel: () => channel, removeChannel: noop,
    async readMap(mapId: string, expected?: string) {
      calls.push({ mapId, expected });
      // With a version hint, an old skeleton and its warm booth dictionary still form a valid local hit.
      const templateVersionId = expected ?? 'v2';
      return { map: { templateVersionId }, ...(backgroundChanged && mapId === 'second' ? { backgroundRef: background } : {}) };
    },
    async readBackground() { return ++backgroundChecks === 1; },
    directory: staleDirectory,
  };
  const server = await createServer({
    configFile: false, appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [{
      name: 'field-page-fixture', enforce: 'pre',
      resolveId(id, importer) {
        if (importer?.endsWith('/EventFieldPage.tsx') && ['../lib/event-maps.ts', '../lib/supabase.ts'].includes(id)) return '\0' + id;
      },
      load(id) {
        if (id === '\0../lib/supabase.ts') return "export const cloudConfig = {status:'configured', projectRef:'test'}; export const getSupabaseClient = () => null;";
        if (id === '\0../lib/event-maps.ts') return `
          export const clearEventMapGeometryCache = async () => {}, deleteEventMapGeometryCache = async () => {};
          export const loadEventMaps = async client => client.directory;
          export const loadEventFieldMap = (client, {mapId}, signal, image, userId, options) => client.readMap(mapId, options.expectedTemplateVersionId);
          export const loadEventMapVersionId = async () => 'v2';
          export class FieldMapVersionChangedError extends Error {}
          export async function loadEventFieldMapBackground(client) {
            if (await client.readBackground()) throw new FieldMapVersionChangedError();
            return new Blob();
          }
        `;
      },
    }],
  });
  t.after(() => server.close());
  const { default: Page } = await server.ssrLoadModule('/src/components/EventFieldPage.tsx') as typeof import('../src/components/EventFieldPage.tsx');
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const win = Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: class {}, setInterval: () => 1, clearInterval: noop });
  const globals = { window: win, document: doc, navigator: { onLine: true }, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: doc }) as unknown as DocumentFragment);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  function Probe({ mapId }: { mapId: string }) {
    const page = Page({ client: client as unknown as SupabaseClient, location: { teamId: 'team', eventId: 'event', mapId }, onMapChange: noop, onBack: noop });
    currentVersion = page.props.activity?.map.templateVersionId;
    return null;
  }
  const render = (mapId: string) => act(async () => root.render(createElement(Probe, { mapId })));
  return { calls, render, current: () => currentVersion };
}

test('an older directory cannot replace an authoritative field map on load or revisit', async t => {
  const field = await mountFieldPage(t, false);
  await field.render('first');
  assert.equal(field.current(), 'v2');
  assert.deepEqual(field.calls, [{ mapId: 'first', expected: undefined }]);
  await field.render('second');
  assert.equal(field.current(), 'v1');
  await field.render('first');
  assert.equal(field.current(), 'v2');
});

test('a background version mismatch retries without the stale directory hint', async t => {
  const field = await mountFieldPage(t, true);
  await field.render('first');
  await field.render('second');
  assert.deepEqual(field.calls.filter(call => call.mapId === 'second').map(call => call.expected), ['v1', undefined]);
  assert.equal(field.current(), 'v2');
});

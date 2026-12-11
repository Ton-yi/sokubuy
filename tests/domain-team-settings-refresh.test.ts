import assert from 'node:assert/strict';
import test from 'node:test';
import { act, Children, createElement, isValidElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createServer } from 'vite';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { SettingsEditorProps } from '../src/components/AccessSettingsEditor.tsx';

test('refreshing team passphrases removes a disabled invitation and preserves an unfinished replacement', async t => {
  const server = await createServer({ configFile: false, appType: 'custom', server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { TeamEventAccessPanel } = await server.ssrLoadModule('/src/components/AccessPassphrases.tsx') as typeof import('../src/components/AccessPassphrases.tsx');
  const { AccessSettingsEditor } = await server.ssrLoadModule('/src/components/AccessSettingsEditor.tsx') as typeof import('../src/components/AccessSettingsEditor.tsx');
  const doc = new EventTarget();
  const win = { document: doc, HTMLIFrameElement: class {}, location: new URL('https://example.org'), setTimeout, clearTimeout };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  const globals = { document: doc, window: win, IS_REACT_ACT_ENVIRONMENT: true };
  Object.assign(globalThis, globals);
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: doc }) as unknown as DocumentFragment);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const prop of Object.keys(globals)) {
      if (previous[prop]) Object.defineProperty(globalThis, prop, previous[prop]); else Reflect.deleteProperty(globalThis, prop);
    }
  });
  const userId = '10000000-0000-4000-8000-000000000001', teamId = '10000000-0000-4000-8000-000000000002';
  let enabled = true;
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: userId }, access_token: 'fixture' } } }) },
    rpc(name: string) {
      const data = name === 'list_my_access_spaces'
        ? { teams: [{ id: teamId, name: 'Team', role: 'owner', isMine: true, canManage: true, membershipKind: 'member' }], events: [] }
        : { teamId, eventId: null, passphrase: enabled ? 'active-secret' : null, enabled, revision: enabled ? 1 : 2, joinRole: 'member' };
      assert.ok(['list_my_access_spaces', 'get_access_settings'].includes(name));
      return Object.assign(Promise.resolve({ data, error: null }), { setHeader() { return this; }, abortSignal() { return this; } });
    },
  } as unknown as SupabaseClient;
  type ViewProps = { children?: ReactNode; onClick?(): void; onChange?(e: { currentTarget: { value: string } }): void; value?: string; type?: string };
  function visit(node: ReactNode, callback: (el: ReactNode, p: ViewProps) => void) {
    Children.forEach(node, el => {
      if (!isValidElement<ViewProps>(el)) return;
      callback(el, el.props);
      visit(el.props.children, callback);
    });
  }
  let refresh!: () => void, edit!: NonNullable<ViewProps['onChange']>, currentCode: string | undefined, draft: string | undefined;
  function EditorProbe(props: SettingsEditorProps) {
    currentCode = undefined;
    draft = undefined;
    visit(AccessSettingsEditor(props), (el, p) => {
      if (!isValidElement(el)) return;
      if (el.type === 'code') currentCode = String(p.children);
      if (el.type === 'input' && p.type === 'text') { edit = p.onChange!; draft = p.value; }
    });
    return null;
  }
  function Probe() {
    let editor: ReactNode = null;
    visit(TeamEventAccessPanel({ client, userId, teamId, mode: 'settings', onJoined() {} }), (el, p) => {
      if (!isValidElement(el)) return;
      if (p.onClick && Children.toArray(p.children).includes('刷新')) refresh = p.onClick;
      if (el.type === AccessSettingsEditor) editor = createElement(EditorProbe, { ...el.props as SettingsEditorProps, key: el.key });
    });
    return editor;
  }
  await act(async () => root.render(createElement(Probe)));
  assert.equal(currentCode, 'active-secret');
  await act(async () => edit({ currentTarget: { value: 'unfinished' } }));
  enabled = false;
  await act(async () => refresh());
  assert.equal(currentCode, undefined, 'a code disabled by another manager must disappear after refresh');
  assert.equal(draft, 'unfinished');
});

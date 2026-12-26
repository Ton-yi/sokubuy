import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { act, Children, createElement, isValidElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { PlatformAiSettings } from '../src/lib/platform-super-admin.ts';

const userId = '10000000-0000-4000-8000-000000000001';
const teamId = '10000000-0000-4000-8000-000000000002';
const eventId = '10000000-0000-4000-8000-000000000003';
const noop = () => {};

function rpcClient(read: (name: string) => unknown): SupabaseClient {
  const user = { id: userId, user_metadata: {}, app_metadata: {} };
  return {
    auth: {
      getUser: async () => ({ data: { user } }),
      getSession: async () => ({ data: { session: { user, access_token: 'fixture' } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: noop } } }),
    },
    rpc(name: string) {
      const result = Promise.resolve(read(name)).then(data => ({ data, error: null }));
      return Object.assign(result, { setHeader() { return this; }, abortSignal() { return this; } });
    },
  } as unknown as SupabaseClient;
}

async function mountProbe(t: TestContext) {
  const server = await createServer({ configFile: false, appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const doc = Object.assign(new EventTarget(), { documentElement: { dataset: {}, style: {} } });
  const win = Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: class {}, location: new URL('https://example.org/'),
    setInterval, clearInterval, setTimeout, clearTimeout });
  const globals = { window: win, document: doc, IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: () => 1, cancelAnimationFrame: noop };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: doc }) as unknown as DocumentFragment);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const name of Object.keys(globals)) {
      if (previous[name]) Object.defineProperty(globalThis, name, previous[name]);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  return { server, render: (probe: () => null) => act(async () => root.render(createElement(probe))) };
}

test('opening platform administration from the task workspace waits for the dirty editor to allow leaving', async t => {
  const { server, render } = await mountProbe(t);
  const { default: EnvironmentPage } = await server.ssrLoadModule('/src/components/EnvironmentPage.tsx') as typeof import('../src/components/EnvironmentPage.tsx');
  const team = { id: teamId, name: 'Team', role: 'owner', isMine: true, canManage: true, membershipKind: 'member' };
  const event = { ...team, id: eventId, teamId, teamName: team.name, teamRole: 'owner', name: 'Event', status: 'draft',
    startsAt: null, isGuest: false, privacy: 'low', canViewMemberProfiles: true };
  const client = rpcClient(name => name === 'list_my_access_spaces' ? { teams: [team], events: [event] } : name === 'is_platform_super_admin');
  let nav: { active: boolean; onSelect(): void } | undefined;
  let confirmExit: (() => void) | undefined;
  function Probe() {
    const shell = EnvironmentPage({ client, taskManagement: { teamId, eventId }, lastFieldMap: null, mapWorkspace: false,
      onDemo: noop, onNavigateOverview: noop, onMapDraftLockChange: noop, onEventField: noop, onMapWorkspaceChange: noop,
      onTaskManagement: noop, onCloseTaskManagement: noop, onOpenWorkspace: noop, onOpenTeamMaps: noop, onProfile: noop });
    nav = shell.props.bottomNavItem;
    // Unwrap RouteErrorBoundary + Suspense to reach the TaskManagementPage element holding leaveGuard.
    let editor = shell.props.children;
    while (editor?.props && !editor.props.leaveGuard && editor.props.children && !Array.isArray(editor.props.children)) {
      editor = editor.props.children;
    }
    // Stand in for the task editor's discard dialog; exercise the actual sidebar action and panel selection.
    const guard = editor?.props?.leaveGuard;
    if (guard) guard.current = (_label: string, proceed: () => void) => { confirmExit = proceed; };
    return null;
  }
  await render(Probe);
  assert.ok(nav);
  assert.equal(nav.active, false);
  await act(async () => nav!.onSelect());
  assert.equal(nav.active, false, 'the unsaved task must stay mounted');
  assert.ok(confirmExit);
  confirmExit = undefined; // cancel the first request
  await act(async () => nav!.onSelect());
  assert.ok(confirmExit);
  await act(async () => confirmExit!());
  assert.equal(nav.active, true);
  const editor = readFileSync(new URL('../src/components/TaskManagementPage.tsx', import.meta.url), 'utf8');
  assert.match(editor, /useImperativeHandle\(leaveGuard,[^;]*guardSwitch\(label, false, proceed\)/);
});

test('a delayed routing refresh never restores v1 after a successful v2 save', async t => {
  const { server, render } = await mountProbe(t);
  const { default: Panel } = await server.ssrLoadModule('/src/components/PlatformSuperAdminPanel.tsx') as typeof import('../src/components/PlatformSuperAdminPanel.tsx');
  const models = ['agnes', 'gemini', 'openai', 'kimi'] as const;
  const v1: PlatformAiSettings = { version: 1, modelOrder: [...models], enabledModels: [...models],
    defaultChannelOrder: ['direct', 'tokenrouter'], channelOrderByModel: {}, modelOverrides: {}, featureOverrides: {}, updatedAt: null, updatedBy: null };
  const v2 = { ...v1, version: 2, enabledModels: models.slice(1) };
  let readCount = 0;
  let finishRead!: (settings: PlatformAiSettings) => void;
  const client = rpcClient(name => {
    if (name === 'platform_admin_update_ai_settings') return v2;
    assert.equal(name, 'platform_admin_get_ai_settings');
    if (++readCount === 1) return v1;
    return new Promise<PlatformAiSettings>(resolve => { finishRead = resolve; });
  });
  Object.assign(client, { functionsUrl: 'https://example.org/functions/v1' });
  const ready = { supported: true, keyConfigured: true, routeValid: true };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ status: 'ok', tokenRouterKeyConfigured: true,
    slots: [{ id: 'openai', label: 'OpenAI', supportsVision: true, enabled: true, activeChannel: 'tokenrouter',
      effectiveChannelOrder: ['tokenrouter', 'direct'], tokenrouter: ready, direct: ready }] }));
  type Routing = { base: PlatformAiSettings; remote: PlatformAiSettings; draft: PlatformAiSettings; loadState: string;
    toggleEnabled(id: string): void; refresh(): void; save(): Promise<void> };
  let routing!: Routing;
  let workbench: ReactNode;
  function inspect(node: ReactNode) {
    Children.forEach(node, child => {
      if (!isValidElement<{ routing?: Routing; children?: ReactNode; onRefresh?: () => void }>(child)) return;
      if (child.props.routing && !child.props.onRefresh) {
        routing = child.props.routing;
        workbench = child;
      }
      inspect(child.props.children);
    });
  }
  function saveButton(markup: string) {
    const button = [...markup.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].find(([, , label]) => label.includes('保存全局路由配置'));
    assert.ok(button);
    return button[1];
  }
  function Probe() {
    inspect(Panel({ client, userId }));
    return null;
  }
  await render(Probe);
  assert.equal(routing.base.version, 1);
  const before = renderToStaticMarkup(workbench);
  assert.match(before, /部署顺序 <span[^>]*>TokenRouter -&gt; 直连/);
  assert.match(before, /首次保存前沿用部署环境的通道顺序/);
  assert.doesNotMatch(saveButton(before), /\sdisabled=/, 'an administrator can explicitly adopt the database defaults on v1');
  await act(async () => routing.toggleEnabled('agnes'));
  await act(async () => routing.refresh());
  assert.equal(readCount, 2);
  await act(async () => routing.save());
  assert.equal(routing.base.version, 2);
  await act(async () => finishRead(v1));
  assert.equal(routing.base.version, 2);
  assert.equal(routing.remote.version, 2);
  assert.deepEqual(routing.draft.enabledModels, v2.enabledModels);
  assert.equal(routing.loadState, 'ready');
  const after = renderToStaticMarkup(workbench);
  assert.doesNotMatch(after, /首次保存前沿用部署环境的通道顺序/);
  assert.match(saveButton(after), /\sdisabled=/);
});

test('a quota list refresh started before a save cannot put the old quota back in the editor', async t => {
  const { server, render } = await mountProbe(t);
  const { useQuotaWorkbench } = await server.ssrLoadModule('/src/components/platform-super-admin/use-quota-workbench.ts') as
    typeof import('../src/components/platform-super-admin/use-quota-workbench.ts');
  const v1 = { teamId, teamName: 'Alpha', createdAt: null, memberCount: 1, eventCount: 1, hasCustomQuota: true,
    version: 1, aiEnabled: true, allowedModels: ['gemini'], allowVision: true, monthlyCallLimit: 500, usageYm: '2026-12',
    usedCalls: 0, remainingCalls: 500, updatedAt: null };
  const v2 = { ...v1, version: 2, monthlyCallLimit: 250, remainingCalls: 250 };
  const page = (item: typeof v1) => ({ items: [item], total: 1, limit: 20, offset: 0, usageYm: item.usageYm });
  let reads = 0, finishRead!: (result: ReturnType<typeof page>) => void;
  const client = rpcClient(name => {
    if (name === 'platform_admin_update_team_ai_quota') return v2;
    assert.equal(name, 'platform_admin_list_team_ai_quotas');
    if (++reads === 2) return new Promise<ReturnType<typeof page>>(r => { finishRead = r; });
    return page(reads === 1 ? v1 : v2);
  });
  let view!: ReturnType<typeof useQuotaWorkbench>;
  await render(function Probe() { view = useQuotaWorkbench(client, userId, true); return null; });
  await act(async () => view.reload());
  assert.equal(reads, 2);
  await act(async () => view.openEditor(view.page!.items[0]));
  await act(async () => view.updateDraft({ limitText: '250' }));
  await act(async () => view.saveEditor());
  assert.equal(view.page!.items[0].version, 2);
  await act(async () => finishRead(page(v1)));
  await act(async () => view.openEditor(view.page!.items[0]));
  assert.equal(view.editor!.item.version, 2);
  assert.equal(view.editor!.draft.limitText, '250');
});

test('a booth webpage offers recognition on task entry, can be dismissed, and can be revived by pasting it again', async t => {
  const { server, render } = await mountProbe(t);
  const { default: Entry } = await server.ssrLoadModule('/src/components/TaskEntryPanel.tsx') as typeof import('../src/components/TaskEntryPanel.tsx');
  const booth = { id: 'booth', code: 'A01', prefix: 'A', number: 1, suffix: '', boothInfoUrl: 'https://booth.pm/ja/items/42' };
  const hall = { id: 'hall', day: null, name: 'Hall', venueName: 'Venue', booths: [booth] };
  const props = { catalog: { canAdd: true, customers: [], days: [null], halls: [hall] },
    scope: { teamId, eventId, userId, client: rpcClient(noop) }, initialHallId: hall.id, initialBoothId: booth.id,
    onSave: async () => {}, onClose: noop };
  type Field = { children?: ReactNode; onPasteUrlExtracted(url: string): void;
    afterUrlSlot: React.ReactElement<{ onDismiss(): void }> | null };
  let field!: Field;
  function inspect(node: ReactNode) {
    Children.forEach(node, child => {
      if (!isValidElement<Field>(child)) return;
      if ('onPasteUrlExtracted' in child.props) field = child.props;
      inspect(child.props.children);
    });
  }
  await render(function Probe() { inspect(Entry(props)); return null; });
  assert.ok(field.afterUrlSlot);
  assert.match(renderToStaticMarkup(field.afterUrlSlot), /解析网页品书填单/);
  await act(async () => field.afterUrlSlot!.props.onDismiss());
  assert.equal(field.afterUrlSlot, null);
  await act(async () => field.onPasteUrlExtracted(booth.boothInfoUrl));
  assert.ok(field.afterUrlSlot);
  assert.match(renderToStaticMarkup(field.afterUrlSlot), /解析网页品书填单/);
  for (const name of ['TaskEntryPanel', 'BoothManagementEditor', 'CustomerPortalPage']) {
    const source = readFileSync(new URL(`../src/components/${name}.tsx`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\bdetectTweetUrlFromInput\b/, name);
    assert.match(source, /detectPublicAutofillUrlFromInput/, name);
  }
});

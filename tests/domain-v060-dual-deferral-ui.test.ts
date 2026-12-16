import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { createRehearsalSupabaseClient } from '../src/lib/rehearsal-field-client.ts';
import { fieldBoothDeferralIndex, requestSnapshot } from '../src/lib/field-deferrals.ts';
import { defaultFieldPreferences, parseFieldPreferences } from '../src/lib/field-preferences.ts';

const capture = globalThis as typeof globalThis & { captureGesture?: (gesture: any) => void };
let server: ViteDevServer;
before(async () => {
  server = await createServer({
    configFile: false, appType: 'custom', server: { middlewareMode: true, hmr: false },
    plugins: [{
      name: 'render-open-filter-dialog',
      enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/FieldPurchaseFilterMenu.tsx')) return code.replace('const [open, setOpen] = useState(false)', 'const [open, setOpen] = useState(true)');
        if (id.endsWith('/FieldNavDialog.tsx')) return 'export default function Dialog({children}) { return children }';
        if (id.endsWith('/useFieldGesture.ts')) return 'export function useFieldGesture(options) { globalThis.captureGesture?.(options); return {} }';
      },
    }],
  });
});
after(async () => server.close());

test('sandbox preserves the other booth slot on save and cancel and returns isolated outcomes', async () => {
  const { client, teamId, eventId, userId } = createRehearsalSupabaseClient();
  const scope = { teamId, eventId, userId };
  const signal = new AbortController().signal;
  const initial = await requestSnapshot(client, scope, signal);
  const general = initial.rows[0];
  const target = { taskId: general.taskId, boothId: general.boothId!, eventDay: general.eventDay ?? null };
  const save = { kind: 'save' as const, ...target, leadMinutes: 5, dueAt: general.dueAt, audience: { kind: 'all' as const }, messageTemplate: 'sign', signingNote: 'sign', deferralKind: 'signing' as const, revision: null };
  const write = (command: NonNullable<Parameters<typeof requestSnapshot>[3]>['command']) => requestSnapshot(client, scope, signal, { id: crypto.randomUUID(), command });
  const both = await write(save);
  assert.equal(both.rows.filter(r => r.boothId === general.boothId).length, 2);
  assert.deepEqual(both.rows.find(r => r.deferralKind === 'general'), general);
  const signing = both.rows.find(r => r.boothId === general.boothId && r.deferralKind === 'signing')!;
  assert.notEqual(signing.deferralId, general.deferralId);
  const updated = await write({ ...save, revision: signing.revision, signingNote: 'later' });
  assert.deepEqual(updated.rows.find(r => r.deferralKind === 'general'), general);
  const result = await write({ kind: 'resolve', ...target, resolution: 'cancelled', deferralKind: 'signing', revision: updated.rows.find(r => r.deferralKind === 'signing')!.revision });
  assert.deepEqual(result.rows, initial.rows);
  assert.equal(result.outcomes.find(r => r.boothId === general.boothId)?.deferralKind, 'signing');
  const reread = await requestSnapshot(client, scope, signal);
  assert.deepEqual(reread.rows, result.rows);
  assert.deepEqual(reread.outcomes, result.outcomes);
});

test('same booth index distinguishes legacy/general and signing rows for every member task', () => {
  const tasks = ['a','b'].map(taskId => ({ taskId, eventDay: '2026-12-30', eventBoothId: 'booth' }));
  const rows = [{ taskId: 'a', legacy: true }, { taskId: 'b', deferralKind: 'signing' as const }];
  assert.deepEqual([...fieldBoothDeferralIndex(rows, tasks, 'general').values()], [rows[0], rows[0]]);
  assert.deepEqual([...fieldBoothDeferralIndex(rows, tasks, 'signing').values()], [rows[1], rows[1]]);
});

test('filter dialog header shows one or two compact slot buttons before close with active, due, icon and count', async () => {
  const { default: Menu } = await server.ssrLoadModule('/src/components/FieldPurchaseFilterMenu.tsx');
  const general = { kind: 'general', active: false, count: 7, dueCount: 3, icon: 'pen', onToggle() {} };
  const signing = { kind: 'signing', active: true, count: 4, dueCount: 0, icon: 'clock', onToggle() {} };
  for (const entries of [[general], [general, signing]]) {
    const html = renderToStaticMarkup(createElement(Menu, { deferred: entries, label: '筛选与排序', children: () => null, onToggleStatus() {}, onClearStatus() {} }));
    const head = html.slice(html.indexOf('class="field-filter-dialog__head"'), html.indexOf('aria-label="关闭"'));
    const buttons = head.match(/<button\b[^>]*data-deferral-kind[^>]*>[\s\S]*?<\/button>/g) ?? [];
    assert.equal(buttons.length, entries.length);
    assert.equal((html.match(/data-deferral-kind=/g) ?? []).length, entries.length);
    assert.match(buttons[0]!, /data-due="true"/);
    assert.match(buttons[0]!, /lucide-pen-tool/);
    assert.match(buttons[0]!, />7</);
    if (entries.length === 2) {
      assert.match(buttons[1]!, /aria-pressed="true"/);
      assert.match(buttons[1]!, /lucide-clock/);
      assert.match(buttons[1]!, />4</);
    }
  }
});

test('wheel shows vertically stacked independent slot buttons and self/all gestures carry their kind', async () => {
  const { default: Picker } = await server.ssrLoadModule('/src/components/FieldDeferral.tsx');
  const props = { draftScope: 'test', startsAt: null, endsAt: null, defaultTime: '12:00', step: 5, leadMinutes: 5, messageTemplate: 'test',
    icons: { general: 'pen', signing: 'clock' }, eventDay: '2026-12-30' };
  const css = readFileSync(new URL('../src/components/field-deferral.css', import.meta.url), 'utf8');
  for (const dual of [false, true]) {
    for (const gesture of ['onSingle', 'onDouble']) {
      const captures: any[] = [], writes: any[] = [];
      capture.captureGesture = (g: any) => captures.push(g);
      try {
        const html = renderToStaticMarkup(createElement(Picker, { ...props, dualDeferralEnabled: dual, onSave: (input: any) => { writes.push(input) } }));
        const buttons = html.match(/<button\b[^>]*class="field-deferral-confirm"[^>]*>[\s\S]*?<\/button>/g) ?? [];
        assert.equal(buttons.length, dual ? 2 : 1);
        assert.match(buttons[0]!, /lucide-pen-tool/);
        if (dual) {
          assert.match(buttons[1]!, /lucide-clock/);
          assert.match(html, /field-deferral-confirm-stack/);
          assert.match(css, /\.field-deferral-confirm-stack\s*\{[^}]*flex-direction:\s*column/);
        }
        // Invoke just one gesture per render, as a write disables all buttons until settled.
        const index = dual ? 1 : 0;
        const g = captures.filter(g => g.onDouble && g.onSingle && g.onHold)[index];
        g[gesture]();
        assert.deepEqual(writes.map(w => [w.deferralKind, w.audience.kind]), [[dual ? 'signing' : 'general', gesture === 'onSingle' ? 'self' : 'all']]);
      } finally { delete capture.captureGesture }
    }
  }
});

test('local slot icons and long-press target survive preference parsing; target control appears only in dual mode', async () => {
  const base = defaultFieldPreferences();
  assert.deepEqual(base.deferral.icons, { general: 'clock', signing: 'pen' });
  assert.equal(base.deferral.longPressKind, 'general');
  const overrides = { ...base, deferral: { ...base.deferral, icons: { general: 'pen', signing: 'clock' }, longPressKind: 'signing' } };
  const parsed = parseFieldPreferences(overrides);
  assert.deepEqual(parsed.deferral.icons, overrides.deferral.icons);
  assert.equal(parsed.deferral.longPressKind, 'signing');
  const { NavDeviceSubpage } = await server.ssrLoadModule('/src/components/FieldSettingsExtraSubpages.tsx');
  for (const dual of [false, true]) {
    const html = renderToStaticMarkup(createElement(NavDeviceSubpage, {
      preferences: { ...parsed, deferral: { ...parsed.deferral, dualEnabled: dual } },
      onChange() {},
    }));
    assert.equal(html.includes('签名滞后'), dual);
    assert.equal(html.includes('一般滞后'), dual);
  }
});

test('per-kind summaries count each booth once, and include reminders with no current task', async () => {
  const module = await import('../src/lib/field-deferrals.ts');
  const rows = [
    { taskId: 'a', boothId: 'booth', eventDay: null, dueAt: '2026-12-30T05:00Z' },
    { taskId: 'b', boothId: 'booth', eventDay: null, dueAt: '2026-12-30T07:00Z', deferralKind: 'signing' },
    { taskId: 'c', boothId: 'other-booth', eventDay: null, dueAt: '2026-12-30T04:00Z', deferralKind: 'signing' },
  ] as const;
  const tasks = ['a','b'].map(taskId => ({ taskId, eventBoothId: 'booth', eventDay: null }));
  const summaries = module.fieldDeferralSummaries(rows, tasks, Date.parse('2026-12-30T06:00Z'));
  assert.deepEqual(summaries.general, { count: 1, dueCount: 1 });
  assert.deepEqual(summaries.signing, { count: 2, dueCount: 1 });
});

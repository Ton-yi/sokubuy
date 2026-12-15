import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { FieldTaskState } from '../src/lib/field-operations.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

let server: ViteDevServer;
before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
});
after(async () => {
  await server.close();
});

// Minimal EventTarget-backed element double for exercising real DOM swipe wiring in Node.
class MockDomElement extends EventTarget {
  scrollTop = 0;
  scrollHeight = 400;
  clientHeight = 400;
  scrollWidth = 340;
  clientWidth = 340;
  offsetHeight = 360;
  isConnected = true;
  parentElement: MockDomElement | null = null;
  children: MockDomElement[] = [];
  dataset: Record<string, string> = {};
  tagName: string;
  attributes = new Map<string, string>();
  styles = new Map<string, string>();
  capturedPointers = new Set<number>();

  style = {
    setProperty: (k: string, v: string) => { this.styles.set(k, v); },
    removeProperty: (k: string) => { this.styles.delete(k); },
    getPropertyValue: (k: string) => this.styles.get(k) ?? '',
    opacity: '',
    pointerEvents: '',
  };

  constructor(tagName = 'DIV', parent?: MockDomElement) {
    super();
    this.tagName = tagName;
    if (parent) {
      this.parentElement = parent;
      parent.children.push(this);
    }
  }

  setAttribute(k: string, v: string) { this.attributes.set(k, v); }
  getAttribute(k: string) { return this.attributes.get(k) ?? null; }
  hasAttribute(k: string) { return this.attributes.has(k); }
  contains(node: unknown): boolean {
    let cur = node as MockDomElement | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  matches(selector: string): boolean {
    const parts = selector.split(',').map(s => s.trim().toLowerCase());
    return parts.some(part => {
      if (part === this.tagName.toLowerCase()) return true;
      if (part.startsWith('[') && part.endsWith(']')) {
        const attr = part.slice(1, -1).split('=')[0];
        return this.attributes.has(attr);
      }
      return false;
    });
  }
  closest(selector: string): MockDomElement | null {
    let cur: MockDomElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  setPointerCapture(id: number) { this.capturedPointers.add(id); }
  releasePointerCapture(id: number) { this.capturedPointers.delete(id); }
}

function makePointerEvent(
  type: string,
  opts: {
    pointerId?: number;
    pointerType?: string;
    button?: number;
    isPrimary?: boolean;
    clientX: number;
    clientY: number;
    timeStamp: number;
    target: MockDomElement;
    cancelable?: boolean;
  },
): Event {
  const ev = new Event(type, { cancelable: opts.cancelable ?? true });
  Object.defineProperties(ev, {
    pointerId: { value: opts.pointerId ?? 1 },
    pointerType: { value: opts.pointerType ?? 'mouse' },
    button: { value: opts.button ?? 0 },
    isPrimary: { value: opts.isPrimary ?? true },
    clientX: { value: opts.clientX },
    clientY: { value: opts.clientY },
    timeStamp: { value: opts.timeStamp },
    target: { value: opts.target },
  });
  return ev;
}

// ---------------------------------------------------------------------------
// 1. FieldNavDialog swipe-down-to-dismiss state machine & DOM binding
// ---------------------------------------------------------------------------
test('FieldNavDialog swipe state machine dismisses past threshold, snaps back under threshold, and yields when scrollTop > 1', async () => {
  const mod = await import('../src/lib/field-nav-dialog-swipe.ts');

  // Case A: scrollTop === 0, drag down past threshold -> dismisses & lowers scrim opacity
  let s = mod.beginNavDialogSwipe({ pointerId: 1, x: 180, y: 200, at: 100, scrollTop: 0, interactive: false });
  assert.equal(s.phase, 'pending');
  const m1 = mod.moveNavDialogSwipe(s, { x: 181, y: 215, at: 116, scrollTop: 0, panelHeight: 360, cancelable: true });
  assert.equal(m1.state.phase, 'dragging');
  assert.equal(m1.preventDefault, true);
  assert.ok(m1.state.offset > 0);
  assert.ok(m1.backdropOpacity < 1);

  const m2 = mod.moveNavDialogSwipe(m1.state, { x: 182, y: 330, at: 220, scrollTop: 0, panelHeight: 360, cancelable: true });
  assert.equal(m2.state.phase, 'dragging');
  assert.ok(m2.state.offset >= 115);
  assert.ok(m2.backdropOpacity < m1.backdropOpacity);

  const endDismiss = mod.finishNavDialogSwipe(m2.state, { y: 330, at: 225, panelHeight: 360 });
  assert.equal(endDismiss.dismiss, true);
  assert.ok(endDismiss.durationMs > 0);

  // Case B: scrollTop === 0, quick downward flick (>= 24px & high downward velocity) -> dismisses
  let sf = mod.beginNavDialogSwipe({ pointerId: 2, x: 180, y: 200, at: 100, scrollTop: 0, interactive: false });
  sf = mod.moveNavDialogSwipe(sf, { x: 180, y: 212, at: 110, scrollTop: 0, panelHeight: 360, cancelable: true }).state;
  sf = mod.moveNavDialogSwipe(sf, { x: 180, y: 256, at: 145, scrollTop: 0, panelHeight: 360, cancelable: true }).state;
  const endFlick = mod.finishNavDialogSwipe(sf, { y: 256, at: 150, panelHeight: 360 });
  assert.equal(endFlick.dismiss, true);

  // Case C: scrollTop === 0, small slow pull under threshold -> snaps back (no dismiss)
  let sb = mod.beginNavDialogSwipe({ pointerId: 3, x: 180, y: 200, at: 100, scrollTop: 0, interactive: false });
  sb = mod.moveNavDialogSwipe(sb, { x: 180, y: 212, at: 150, scrollTop: 0, panelHeight: 360, cancelable: true }).state;
  sb = mod.moveNavDialogSwipe(sb, { x: 180, y: 238, at: 450, scrollTop: 0, panelHeight: 360, cancelable: true }).state;
  const endSnapBack = mod.finishNavDialogSwipe(sb, { y: 238, at: 460, panelHeight: 360 });
  assert.equal(endSnapBack.dismiss, false);
  assert.ok(endSnapBack.durationMs > 0);

  // Case D: scrollTop > 1 -> yields immediately so internal list scrolling is never hijacked
  const scrolled = mod.beginNavDialogSwipe({ pointerId: 4, x: 180, y: 200, at: 100, scrollTop: 12, interactive: false });
  assert.equal(scrolled.phase, 'yielded');
  const scrolledMove = mod.moveNavDialogSwipe(scrolled, { x: 180, y: 340, at: 200, scrollTop: 12, panelHeight: 360, cancelable: true });
  assert.equal(scrolledMove.state.phase, 'yielded');
  assert.equal(scrolledMove.preventDefault, false);
  assert.equal(scrolledMove.backdropOpacity, 1);
  assert.equal(mod.finishNavDialogSwipe(scrolledMove.state, { y: 340, at: 210, panelHeight: 360 }).dismiss, false);

  // Case E: upward scroll from scrollTop === 0 -> yields to native list scrolling
  let up = mod.beginNavDialogSwipe({ pointerId: 5, x: 180, y: 200, at: 100, scrollTop: 0, interactive: false });
  const upMove = mod.moveNavDialogSwipe(up, { x: 180, y: 180, at: 130, scrollTop: 0, panelHeight: 360, cancelable: true });
  assert.equal(upMove.state.phase, 'yielded');
  assert.equal(upMove.preventDefault, false);

  // Case F: horizontal swipe -> yields without disturbing horizontal surfaces
  let hz = mod.beginNavDialogSwipe({ pointerId: 6, x: 180, y: 200, at: 100, scrollTop: 0, horizontalSurface: true });
  const hzMove = mod.moveNavDialogSwipe(hz, { x: 204, y: 204, at: 130, scrollTop: 0, panelHeight: 360, cancelable: true });
  assert.equal(hzMove.state.phase, 'yielded');
  assert.equal(hzMove.preventDefault, false);

  // Case G: short tap on button -> remains pending, never enters dragging, does not dismiss
  const tapStart = mod.beginNavDialogSwipe({ pointerId: 7, x: 180, y: 200, at: 100, scrollTop: 0, interactive: true });
  const tapMove = mod.moveNavDialogSwipe(tapStart, { x: 181, y: 205, at: 130, scrollTop: 0, panelHeight: 360, cancelable: true });
  assert.equal(tapMove.state.phase, 'pending');
  assert.equal(mod.finishNavDialogSwipe(tapMove.state, { y: 205, at: 140, panelHeight: 360 }).dismiss, false);
});

test('attachFieldNavDialogSwipe DOM binder triggers onDismiss on threshold drag, snaps back on short drag, yields when scrolled, and preserves taps', async () => {
  const mod = await import('../src/lib/field-nav-dialog-swipe.ts');

  const layer = new MockDomElement('DIV');
  const dialog = new MockDomElement('DIALOG', layer);
  dialog.offsetHeight = 360;
  const scroller = new MockDomElement('DIV', dialog);
  scroller.scrollHeight = 800;
  scroller.clientHeight = 360;
  const btn = new MockDomElement('BUTTON', scroller);

  let dismissed = 0;
  const detach = mod.attachFieldNavDialogSwipe(
    dialog as unknown as HTMLElement,
    layer as unknown as HTMLElement,
    {
      onDismiss: () => { dismissed += 1; },
      reducedMotion: () => true, // instant settle for deterministic assertion
      getOverflow: (el: Element) => el === (scroller as unknown as Element)
        ? { overflowY: 'auto', overflowX: 'visible' }
        : { overflowY: 'visible', overflowX: 'visible' },
    },
  );

  // 1) Scrolled down (scrollTop = 24): pulling down must NOT move panel or dismiss
  scroller.scrollTop = 24;
  dialog.dispatchEvent(makePointerEvent('pointerdown', { clientX: 150, clientY: 120, timeStamp: 10, target: btn }) as unknown as Event);
  dialog.dispatchEvent(makePointerEvent('pointermove', { clientX: 150, clientY: 280, timeStamp: 80, target: btn }) as unknown as Event);
  assert.equal(dialog.dataset.navDialogMotion, undefined);
  dialog.dispatchEvent(makePointerEvent('pointerup', { clientX: 150, clientY: 280, timeStamp: 90, target: btn }) as unknown as Event);
  assert.equal(dismissed, 0);

  // 2) At top (scrollTop = 0), short tap on button: must NOT suppress click or dismiss
  scroller.scrollTop = 0;
  dialog.dispatchEvent(makePointerEvent('pointerdown', { clientX: 150, clientY: 120, timeStamp: 200, target: btn }) as unknown as Event);
  dialog.dispatchEvent(makePointerEvent('pointerup', { clientX: 151, clientY: 123, timeStamp: 240, target: btn }) as unknown as Event);
  const tapClick = new Event('click', { cancelable: true });
  Object.defineProperties(tapClick, { detail: { value: 1 }, timeStamp: { value: 245 }, target: { value: btn } });
  dialog.dispatchEvent(tapClick);
  assert.equal(tapClick.defaultPrevented, false);
  assert.equal(dismissed, 0);

  // 3) At top (scrollTop = 0), short pull under threshold -> drags & dims scrim, then snaps back without dismissing
  dialog.dispatchEvent(makePointerEvent('pointerdown', { clientX: 150, clientY: 120, timeStamp: 500, target: scroller }) as unknown as Event);
  dialog.dispatchEvent(makePointerEvent('pointermove', { clientX: 150, clientY: 162, timeStamp: 700, target: scroller }) as unknown as Event);
  assert.equal(dialog.dataset.navDialogMotion, 'dragging');
  assert.ok(parseFloat(dialog.styles.get('--field-nav-dialog-offset') || '0') > 0);
  assert.ok(parseFloat(layer.styles.get('--field-nav-dialog-backdrop-opacity') || '1') < 1);
  dialog.dispatchEvent(makePointerEvent('pointerup', { clientX: 150, clientY: 162, timeStamp: 720, target: scroller }) as unknown as Event);
  assert.equal(dismissed, 0);
  assert.equal(dialog.styles.get('--field-nav-dialog-offset'), undefined);
  // Must stay at 'rest' after snap-back so enter animation never replays
  assert.equal(dialog.dataset.navDialogMotion, 'rest');

  // 4) At top (scrollTop = 0), long pull over threshold -> triggers onDismiss
  dialog.dispatchEvent(makePointerEvent('pointerdown', { clientX: 150, clientY: 120, timeStamp: 1000, target: scroller }) as unknown as Event);
  dialog.dispatchEvent(makePointerEvent('pointermove', { clientX: 150, clientY: 140, timeStamp: 1020, target: scroller }) as unknown as Event);
  dialog.dispatchEvent(makePointerEvent('pointermove', { clientX: 150, clientY: 270, timeStamp: 1120, target: scroller }) as unknown as Event);
  dialog.dispatchEvent(makePointerEvent('pointerup', { clientX: 150, clientY: 270, timeStamp: 1130, target: scroller }) as unknown as Event);
  assert.equal(dismissed, 1);

  detach();

  // Verify FieldNavDialog wires attachFieldNavDialogSwipe and CSS preserves transform composition
  const navDialogTsx = read('src/components/FieldNavDialog.tsx');
  const navDialogCss = read('src/components/field-nav-dialog.css');
  assert.match(navDialogTsx, /attachFieldNavDialogSwipe/);
  assert.match(navDialogCss, /--field-nav-dialog-offset/);
  assert.match(navDialogCss, /--field-nav-dialog-backdrop-opacity/);
  assert.match(navDialogCss, /translate:\s*0\s+var\(--field-nav-dialog-offset/);
});

// ---------------------------------------------------------------------------
// 2. FieldTaskAssignment flat redesign (no <details>, avatars, quick actions)
// ---------------------------------------------------------------------------
test('FieldTaskAssignment renders flat member list without <details>, with avatars/initials, count summary, quick actions, and primary save', async () => {
  const { FieldTaskAssignment } = await server.ssrLoadModule('/src/components/FieldPurchaseEditor.tsx') as
    typeof import('../src/components/FieldPurchaseEditor.tsx');
  const { assigneeSelectionChoicesForReplace, selectedAssignees } = await server.ssrLoadModule('/src/components/useAssigneeSelection.ts') as
    typeof import('../src/components/useAssigneeSelection.ts');

  const state: FieldTaskState = {
    taskId: 'task-1',
    version: '3',
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    provisional: null,
    purchase: null,
    assigneeIds: ['u-2'],
  };
  const members = [
    { id: 'u-1', name: '山田太郎' },
    { id: 'u-2', name: '佐藤花子' },
    { id: 'u-3', name: '铃木一郎' },
  ];
  const avatarUrls = new Map([['u-2', 'https://example.com/hanako.png']]);

  const html = renderToStaticMarkup(createElement(FieldTaskAssignment, {
    state,
    members,
    currentUserId: 'u-1',
    avatarUrls,
    busy: false,
    onSave: () => {},
  }));

  // Must completely eliminate <details> and <summary>
  assert.doesNotMatch(html, /<details\b/i);
  assert.doesNotMatch(html, /<summary\b/i);

  // Must directly render every member option with checkbox and name
  for (const m of members) {
    assert.ok(html.includes(m.name), `missing member ${m.name}`);
  }
  assert.equal((html.match(/type="checkbox"/g) ?? []).length, 3);

  // Must render avatar <img> for u-2 and initial badge for u-1 ('山') / u-3 ('铃')
  assert.match(html, /<img[^>]*src="https:\/\/example\.com\/hanako\.png"/);
  assert.ok(html.includes('>山<') || html.includes('>山</'), 'missing initial badge for 山田太郎');

  // Must show assigned count hint & quick actions ("指派给自己" and "清空指派")
  assert.match(html, /已指派\s*1\s*人|已选\s*1\s*人/);
  assert.ok(html.includes('指派给自己'), 'missing quick action 指派给自己');
  assert.ok(html.includes('清空指派'), 'missing quick action 清空指派');

  // Save CTA must be primary and disabled when unchanged
  assert.match(html, /<button[^>]*field-primary[^>]*disabled=""[^>]*>[\s\S]*?保存指派/);

  // Pure quick-action helper tests: assign self & clear all
  const toSelf = assigneeSelectionChoicesForReplace(['u-2'], ['u-1']);
  assert.deepEqual([...selectedAssignees(['u-2'], toSelf)], ['u-1']);

  const cleared = assigneeSelectionChoicesForReplace(['u-1', 'u-2'], []);
  assert.deepEqual([...selectedAssignees(['u-1', 'u-2'], cleared)], []);

  const roundTrip = assigneeSelectionChoicesForReplace(['u-2'], ['u-2']);
  assert.equal(roundTrip.size, 0);

  // Off-roster assignees remain clearable even when day roster `members` is empty
  const offRosterHtml = renderToStaticMarkup(createElement(FieldTaskAssignment, {
    state,
    members: [],
    currentUserId: 'u-1',
    busy: false,
    onSave: () => {},
  }));
  assert.ok(offRosterHtml.includes('清空指派'), '清空指派 must remain visible for off-roster assignees when members is empty');
  assert.doesNotMatch(offRosterHtml, /<button[^>]*data-variant="clear"[^>]*disabled/);
});

// ---------------------------------------------------------------------------
// 3. Inline single-button two-stage delete confirmation across all 3 places
// ---------------------------------------------------------------------------
test('inline delete confirmation machine requires 2 clicks, blocks 1st click, and resets on timeout or cancel', async () => {
  const mod = await import('../src/lib/inline-confirm.ts');

  assert.equal(mod.INLINE_DELETE_CONFIRM_TIMEOUT_MS, 4000);

  // First click arms without executing
  const first = mod.stepInlineConfirm(false, false);
  assert.deepEqual(first, { nextArmed: true, execute: false });

  // Second click executes and disarms
  const second = mod.stepInlineConfirm(first.nextArmed, false);
  assert.deepEqual(second, { nextArmed: false, execute: true });

  // Disabled click never arms or executes
  assert.deepEqual(mod.stepInlineConfirm(false, true), { nextArmed: false, execute: false });
  assert.deepEqual(mod.stepInlineConfirm(true, true), { nextArmed: false, execute: false });

  // Controller handles auto-reset after timeout and manual disarm (blur/outside/close)
  let executed = 0;
  const states: boolean[] = [];
  const ctrl = mod.createInlineConfirmController({
    timeoutMs: 30,
    onChange: armed => states.push(armed),
    onConfirm: () => { executed += 1; },
  });

  // 1st click -> armed, not executed
  ctrl.press();
  assert.equal(ctrl.isArmed(), true);
  assert.equal(executed, 0);

  // Wait past timeout -> automatically disarmed
  await new Promise(resolve => setTimeout(resolve, 55));
  assert.equal(ctrl.isArmed(), false);
  assert.equal(executed, 0);

  // 1st click then external cancel (blur / outside click / menu close) -> disarmed, not executed
  ctrl.press();
  assert.equal(ctrl.isArmed(), true);
  ctrl.reset();
  assert.equal(ctrl.isArmed(), false);
  assert.equal(executed, 0);

  // 1st click then 2nd click within timeout -> executes once and disarms
  ctrl.press();
  assert.equal(ctrl.isArmed(), true);
  ctrl.press();
  assert.equal(ctrl.isArmed(), false);
  assert.equal(executed, 1);

  ctrl.dispose();
});

test('Location 1: FieldDetailHeader and LiveFieldPage support inline two-stage red confirm for 删除该摊位', () => {
  const headerTsx = read('src/components/FieldDetailHeader.tsx');
  const sheetCss = read('src/components/field-detail-sheet.css');
  const liveFieldTsx = read('src/components/LiveFieldPage.tsx');

  // FieldDetailHeader supports confirmLabel/tone danger, keeps menu open on first click, resets on close/4s timeout
  // and keeps timeout deps independent of unstable `actions` array identity
  assert.match(headerTsx, /confirmLabel\?:\s*string/);
  assert.match(headerTsx, /INLINE_DELETE_CONFIRM_TIMEOUT_MS/);
  assert.match(headerTsx, /data-confirm-armed/);
  assert.match(headerTsx, /\[open,\s*armedAction,\s*armedValid\]/);
  assert.match(sheetCss, /data-confirm-armed='true'|data-confirm-armed="true"/);

  // LiveFieldPage wires confirmLabel: '确认删除' and tone: 'danger' onto the 删除该摊位 action
  assert.match(liveFieldTsx, /删除该摊位[\s\S]{0,260}confirmLabel:\s*'确认删除'/);
});

test('Location 2: FieldTaskLocationEditor removes .field-task-location-remove block and uses inline red confirm on delete button', async () => {
  const editorTsx = read('src/components/FieldTaskLocationEditor.tsx');
  const editorCss = read('src/components/field-task-location.css');

  // Replacement confirmation block must be gone
  assert.doesNotMatch(editorTsx, /field-task-location-remove/);
  assert.doesNotMatch(editorCss, /\.field-task-location-remove\b/);

  // Must use 4s auto-reset, blur/outside disarm, and inline data-confirm-delete red state
  assert.match(editorTsx, /INLINE_DELETE_CONFIRM_TIMEOUT_MS/);
  assert.match(editorTsx, /data-confirm-delete/);
  assert.match(editorTsx, /确认删除/);
  assert.match(editorCss, /\.field-task-location-delete\[data-confirm-delete/);

  // SSR render verifies resting button stays intact inside .live-field-detail-actions
  const { default: FieldTaskLocationEditor } = await server.ssrLoadModule('/src/components/FieldTaskLocationEditor.tsx') as
    typeof import('../src/components/FieldTaskLocationEditor.tsx');
  const html = renderToStaticMarkup(createElement(FieldTaskLocationEditor, {
    client: {} as SupabaseClient,
    teamId: 'team-1',
    eventId: 'event-1',
    userId: 'user-1',
    items: [{ taskId: 'task-1', version: '1' }],
    sourceDay: '2026-12-30',
    dates: ['2026-12-30'],
    boothCode: 'A-01a',
    allowRemove: true,
    onSaved: () => {},
    onCancel: () => {},
  }));
  assert.match(html, /class="live-field-detail-actions"/);
  assert.match(html, /<button[^>]*field-task-location-delete[^>]*>删除摊位<\/button>/);
  assert.doesNotMatch(html, /field-task-location-remove/);
});

test('Location 3: BoothEditForm keeps action bar in-place and switches delete button inline to red 确认删除', async () => {
  const formTsx = read('src/components/BoothEditForm.tsx');
  const formCss = read('src/components/booth-edit-form.css');

  // Replacement confirmation container must be removed
  assert.doesNotMatch(formTsx, /booth-edit-delete-confirm"/);
  assert.doesNotMatch(formCss, /\.booth-edit-delete-confirm\s*\{/);
  assert.match(formTsx, /INLINE_DELETE_CONFIRM_TIMEOUT_MS/);
  assert.match(formTsx, /data-confirm-delete/);

  const { default: BoothEditForm } = await server.ssrLoadModule('/src/components/BoothEditForm.tsx') as
    typeof import('../src/components/BoothEditForm.tsx');

  const baseProps = {
    draft: {
      id: 'cell-1',
      prefix: 'A',
      number: '01',
      shape: 'single' as const,
      percentages: { x: '10', y: '10', width: '5', height: '5' },
    },
    canCopy: true,
    boothLabel: 'A-01',
    formRef: { current: null },
    prefixRef: { current: null },
    onChange: () => {},
    onCopy: () => {},
    onRotate: () => {},
    onAskDelete: () => {},
    onCancelDelete: () => {},
    onDelete: () => {},
  };

  // Resting state: copy + rotate + delete icon button
  const restingHtml = renderToStaticMarkup(createElement(BoothEditForm, { ...baseProps, confirmDelete: false }));
  assert.match(restingHtml, /就近复制格子/);
  assert.match(restingHtml, /aria-label="删除摊位"/);
  assert.doesNotMatch(restingHtml, /data-confirm-delete="true"/);

  // Armed state: same .booth-edit-actions bar stays intact (no replacement block, no separate 取消 button), delete turns red in-place with 确认删除
  const armedHtml = renderToStaticMarkup(createElement(BoothEditForm, { ...baseProps, confirmDelete: true }));
  assert.match(armedHtml, /就近复制格子/);
  assert.doesNotMatch(armedHtml, /booth-edit-delete-confirm"/);
  assert.doesNotMatch(armedHtml, />取消<\/button>/);
  assert.match(armedHtml, /data-confirm-delete="true"/);
  assert.match(armedHtml, /确认删除/);
});

// ---------------------------------------------------------------------------
// 4. Dual-deferral UI polish checks (PR #121 follow-up)
// ---------------------------------------------------------------------------
test('dual-deferral header pills and stacked confirm buttons use valid design tokens and narrow-screen rules', () => {
  const filterCss = read('src/components/field-todo-filter.css');
  const deferralCss = read('src/components/field-deferral.css');

  // Undefined --ui-outline-soft must be replaced with valid semantic tokens
  assert.doesNotMatch(filterCss, /--ui-outline-soft/);
  assert.match(filterCss, /\.field-filter-deferred-entry\b/);

  // Vertical column stack preserved for dual confirm buttons
  assert.match(deferralCss, /\.field-deferral-confirm-stack\s*\{[^}]*flex-direction:\s*column/);
});

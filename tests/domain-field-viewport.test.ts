import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blockFieldEdgeNavigation, fieldCompactViewport, fieldEditorScrollDelta, fieldKeyboardVisible, fieldNavigationOcclusion, fieldViewportBounds, lockFieldDocument } from '../src/lib/field-viewport.ts';

const normal = { layoutHeight: 812, height: 812, offsetTop: 0, scale: 1, editing: false };

test('bottom navigation stays at its resting edge through keyboard animation and restores when the keyboard closes', () => {
  const screen = { height: 812, top: 0, width: 375, scale: 1 };
  for (const [height, top, offset, covered] of [[812, 0, 0, false], [778, 0, 34, false], [480, 70, 262, true],
    [480, 332, 0, true], [802, 0, 10, false], [812, 0, 0, false]] as const) {
    assert.deepEqual(fieldNavigationOcclusion(screen, { ...screen, height, top }), { offset, covered });
  }
  assert.equal(fieldNavigationOcclusion(screen, { ...screen, width: 812, height: 375 }), undefined);
  assert.equal(fieldNavigationOcclusion(screen, { ...screen, scale: 2, height: 406 }), undefined);
});

test('the drawer reveals the clipped input edge and keeps visible editors stationary on focus switches', () => {
  const viewportTop = 96, keyboardTop = 400;
  assert.equal(fieldEditorScrollDelta({ top: 190, bottom: 234 }, viewportTop, keyboardTop), 0);
  assert.equal(fieldEditorScrollDelta({ top: 220, bottom: 264 }, viewportTop, keyboardTop), 0);
  assert.equal(fieldEditorScrollDelta({ top: 381, bottom: 425 }, viewportTop, keyboardTop), 33);
  assert.equal(fieldEditorScrollDelta({ top: 348, bottom: 392 }, viewportTop, keyboardTop), 0);
  assert.equal(fieldEditorScrollDelta({ top: 67, bottom: 111 }, viewportTop, keyboardTop), -37);
  assert.equal(fieldEditorScrollDelta({ top: 60, bottom: 480 }, viewportTop, keyboardTop), 0);
});

test('ordinary viewport scroll and edge overscroll never translate the fixed field shell', () => {
  for (const offsetTop of [-90, 0, 84, 600]) {
    assert.deepEqual(fieldViewportBounds({ ...normal, offsetTop }), { height: 812, top: 0 });
  }
  assert.deepEqual(fieldViewportBounds({ ...normal, height: 770, offsetTop: 42, editing: true }), { height: 770, top: 0 });
  assert.deepEqual(fieldViewportBounds({ ...normal, height: 480, offsetTop: 84 }), { height: 480, top: 0 });
});

test('a focused editor with a reduced keyboard viewport retains visible height and pan', () => {
  assert.deepEqual(fieldViewportBounds({ ...normal, height: 480, offsetTop: 84, editing: true }), { height: 480, top: 84 });
  assert.deepEqual(fieldViewportBounds({ ...normal, height: 480, offsetTop: -40, editing: true }), { height: 480, top: 0 });
  assert.deepEqual(fieldViewportBounds({ ...normal, height: 480, offsetTop: 500, editing: true }), { height: 480, top: 332 });
});

test('browser pinch zoom retains visual viewport pan without requiring an editor', () => {
  assert.deepEqual(fieldViewportBounds({ ...normal, height: 406, offsetTop: 200, scale: 2 }), { height: 406, top: 200 });
  assert.deepEqual(fieldViewportBounds({ ...normal, height: 406, offsetTop: -30, scale: 2 }), { height: 406, top: 0 });
  assert.deepEqual(fieldViewportBounds({ ...normal, height: 406, offsetTop: 800, scale: 2 }), { height: 406, top: 406 });
});

test('keyboard visibility requires an editable focus and a substantial height-only reduction', () => {
  const focused = { ...normal, layoutWidth: 375, width: 375, editing: true };
  assert.equal(fieldKeyboardVisible({ ...focused, height: 480 }), true);
  assert.equal(fieldKeyboardVisible({ ...focused, height: 480, editing: false }), false);
  assert.equal(fieldKeyboardVisible(focused), false);
  assert.equal(fieldKeyboardVisible({ ...focused, height: 770 }), false);
});

test('keyboard visibility ignores plain zoom and rotation but still detects a keyboard while zoomed', () => {
  const focused = { ...normal, layoutWidth: 375, width: 375, editing: true };
  assert.equal(fieldKeyboardVisible({ ...focused, height: 406, width: 187.5, scale: 2 }), false);
  assert.equal(fieldKeyboardVisible({ ...focused, layoutHeight: 375, layoutWidth: 812, height: 375, width: 812 }), false);
  assert.equal(fieldKeyboardVisible({ ...focused, height: 375, width: 812 }), false);
  assert.equal(fieldKeyboardVisible({ ...focused, height: 240, width: 187.5, scale: 2 }), true);
});

test('compact chat viewport uses hysteresis to prevent mid-animation flapping', () => {
  assert.equal(fieldCompactViewport(520, false), false);
  assert.equal(fieldCompactViewport(470, false), false);
  assert.equal(fieldCompactViewport(459, false), true);
  assert.equal(fieldCompactViewport(470, true), true);
  assert.equal(fieldCompactViewport(499, true), true);
  assert.equal(fieldCompactViewport(500, true), false);
  assert.equal(fieldCompactViewport(0, true), false);
});

function lockFixture() {
  const element = (initial: string[] = []) => {
    const classes = new Set(initial);
    return { classList: {
      contains: (value: string) => classes.has(value),
      add: (value: string) => { classes.add(value); },
      toggle: (value: string, present: boolean) => { if (present) classes.add(value); else classes.delete(value); },
    } };
  };
  const values = new Map<string, { value: string; priority: string }>();
  const style = {
    overflow: 'auto',
    getPropertyValue: (name: string) => values.get(name)?.value ?? '',
    getPropertyPriority: (name: string) => values.get(name)?.priority ?? '',
    setProperty: (name: string, value: string, priority = '') => { values.set(name, { value, priority }); },
    removeProperty: (name: string) => { values.delete(name); },
  };
  const document = { documentElement: element(), body: { ...element(), style } };
  const restored: ScrollToOptions[] = [];
  const window = { scrollX: 12, scrollY: 480, scrollTo: (options: ScrollToOptions) => { restored.push(options); } };
  const lock = () => lockFieldDocument(document as unknown as Parameters<typeof lockFieldDocument>[0], window as Parameters<typeof lockFieldDocument>[1]);
  return { document, window, style, restored, lock };
}

test('document lock survives nested sheet overflow changes and restores the workspace on exit', () => {
  const fixture = lockFixture();
  const release = fixture.lock();
  assert.equal(fixture.document.body.classList.contains('field-document-lock'), true);
  assert.equal(fixture.document.documentElement.classList.contains('field-document-lock'), true);
  assert.equal(fixture.style.getPropertyValue('--field-document-top'), '-480px');
  fixture.style.overflow = 'hidden'; // The sheet owns this inline style.
  fixture.style.overflow = 'auto'; // Closing it does not release the page class.
  assert.equal(fixture.document.body.classList.contains('field-document-lock'), true);
  release();
  release();
  assert.equal(fixture.style.overflow, 'auto');
  assert.equal(fixture.document.body.classList.contains('field-document-lock'), false);
  assert.equal(fixture.document.documentElement.classList.contains('field-document-lock'), false);
  assert.equal(fixture.style.getPropertyValue('--field-document-top'), '');
  assert.deepEqual(fixture.restored, [{ left: 12, top: 480, behavior: 'instant' }]);
});

test('document lock restores preexisting flags and custom property priority without touching an open sheet lock', () => {
  const fixture = lockFixture();
  fixture.document.documentElement.classList.add('field-document-lock');
  fixture.style.setProperty('--field-document-left', '7px', 'important');
  const release = fixture.lock();
  fixture.style.overflow = 'hidden';
  release();
  assert.equal(fixture.document.documentElement.classList.contains('field-document-lock'), true);
  assert.equal(fixture.document.body.classList.contains('field-document-lock'), false);
  assert.equal(fixture.style.getPropertyValue('--field-document-left'), '7px');
  assert.equal(fixture.style.getPropertyPriority('--field-document-left'), 'important');
  assert.equal(fixture.style.overflow, 'hidden');
});

test('field edge navigation fallback is limited to single Apple touches at the left edge', () => {
  const { document: fixture } = lockFixture();
  const target = Object.assign(new EventTarget(), { documentElement: fixture.documentElement });
  const document = target as unknown as Parameters<typeof blockFieldEdgeNavigation>[0];
  function touchStart(clientX: number, count = 1) {
    const touches = Array.from({ length: count }, () => ({ clientX }));
    const event = Object.assign(new Event('touchstart', { cancelable: true }), { touches, changedTouches: touches });
    return !target.dispatchEvent(event);
  }
  const desktopExit = blockFieldEdgeNavigation(document, { platform: 'MacIntel', maxTouchPoints: 0 });
  assert.equal(fixture.documentElement.classList.contains('field-edge-navigation-blocked'), true);
  assert.equal(touchStart(1), false);
  desktopExit();

  const exit = blockFieldEdgeNavigation(document, { platform: 'MacIntel', maxTouchPoints: 5 });
  assert.equal(touchStart(1), true);
  assert.equal(touchStart(19), true);
  assert.equal(touchStart(20), false);
  assert.equal(touchStart(1, 2), false);
  exit();
  assert.equal(fixture.documentElement.classList.contains('field-edge-navigation-blocked'), false);
  assert.equal(touchStart(1), false);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type PointerEvent as ReactPointerEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useFieldGesture } from '../src/components/useFieldGesture.ts';
import { triggerCameraInput } from '../src/lib/field-photos.ts';

function surface(retainNativeClick = false) {
  const actions: string[] = [];
  const offsets: number[] = [];
  const doc = Object.assign(new EventTarget(), { hidden: false, defaultView: new EventTarget() });
  const target = { ownerDocument: doc, closest: () => null, isConnected: true };
  let handlers: ReturnType<typeof useFieldGesture>;
  function Button() {
    handlers = useFieldGesture({
      retainNativeClick, onSingle: () => actions.push('single'), onDouble: () => actions.push('double'),
      onHold: () => actions.push('hold'), onSwipe: direction => actions.push(direction), onOffset: value => offsets.push(value),
    });
    return null;
  }
  renderToStaticMarkup(createElement(Button));
  function point(type: 'pointerdown' | 'pointermove' | 'pointerup', id: number, x = 0, primary = true, pointerType = 'touch', y = 0) {
    const nativeEvent = Object.assign(new Event(type), { pointerId: id, pointerType, isPrimary: primary, button: 0 });
    // Document capture runs before React's button handler. Native-click observers
    // must also see the button in the native event's path when it receives an up.
    nativeEvent.composedPath = () => [target as unknown as HTMLElement, doc];
    doc.dispatchEvent(nativeEvent);
    const event = { ...nativeEvent, nativeEvent, currentTarget: target, target, stopPropagation() {},
      timeStamp: Date.now(), clientX: x, clientY: y } as unknown as ReactPointerEvent<HTMLElement>;
    const handler = { pointerdown: handlers.onPointerDown, pointermove: handlers.onPointerMove, pointerup: handlers.onPointerUp }[type];
    handler?.(event);
  }
  return { actions, offsets, doc, target, point };
}

for (const retainNativeClick of [false, true]) {
  test(`a fresh primary touch recovers a lost release (native click ${retainNativeClick})`, t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const { point, actions, offsets } = surface(retainNativeClick);
    point('pointerdown', 1);
    point('pointermove', 1, 60);
    point('pointerdown', 1); // WebKit may recycle the abandoned pointer ID.
    point('pointerup', 1);
    assert.deepEqual(offsets, [60, 0]);
    assert.deepEqual(actions, []);
    t.mock.timers.tick(300);
    assert.deepEqual(actions, ['single']);

    point('pointerdown', 2);
    point('pointerdown', 3);
    point('pointerup', 2); // A late release cannot finish the replacement tap.
    point('pointerup', 3);
    t.mock.timers.tick(80);
    point('pointerdown', 4);
    point('pointerup', 4);
    t.mock.timers.tick(550);
    assert.deepEqual(actions, ['single', 'double']);
  });
}

test('onSwipeRelease reports velocity on horizontal swipe release', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const releases: { x: number; velocityX: number }[] = [];
  const doc = Object.assign(new EventTarget(), { hidden: false, defaultView: new EventTarget() });
  const target = { ownerDocument: doc, closest: () => null, isConnected: true };
  let handlers: ReturnType<typeof useFieldGesture>;
  function Button() {
    handlers = useFieldGesture({
      onSwipe: () => {}, onOffset: () => {},
      onSwipeRelease: info => releases.push(info),
    });
    return null;
  }
  renderToStaticMarkup(createElement(Button));
  function point(type: 'pointerdown' | 'pointermove' | 'pointerup', x = 0) {
    const nativeEvent = Object.assign(new Event(type), { pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0 });
    nativeEvent.composedPath = () => [target as unknown as HTMLElement, doc];
    doc.dispatchEvent(nativeEvent);
    const event = { ...nativeEvent, nativeEvent, currentTarget: target, target, stopPropagation() {},
      timeStamp: Date.now(), clientX: x, clientY: 0 } as unknown as ReactPointerEvent<HTMLElement>;
    const handler = { pointerdown: handlers.onPointerDown, pointermove: handlers.onPointerMove, pointerup: handlers.onPointerUp }[type];
    handler?.(event);
  }
  point('pointerdown', 0);
  t.mock.timers.tick(50);
  point('pointermove', 50); // triggers horizontal swipe phase
  t.mock.timers.tick(30);
  point('pointerup', 50);
  assert.equal(releases.length, 1);
  assert.equal(releases[0].x, 50);
  assert.ok(typeof releases[0].velocityX === 'number');
});

test('system focus loss, a hidden document and a second finger cancel pending holds', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { point, doc, actions } = surface();
  point('pointerdown', 1);
  doc.defaultView.dispatchEvent(new Event('blur'));
  t.mock.timers.tick(550);
  point('pointerdown', 2);
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  doc.hidden = false;
  t.mock.timers.tick(550);
  point('pointerdown', 3);
  point('pointerdown', 4, 0, false);
  point('pointerup', 4, 0, false);
  point('pointerup', 3);
  t.mock.timers.tick(550);
  assert.deepEqual(actions, []);

  point('pointerdown', 5);
  t.mock.timers.tick(550);
  point('pointerup', 5);
  point('pointerdown', 6);
  point('pointermove', 6, -80);
  point('pointerup', 6, -80);
  t.mock.timers.tick(550);
  assert.deepEqual(actions, ['hold', 'left']);
});

test('heavy vertical drift after horizontal lock keeps reporting x and dispatches right on release', () => {
  const { point, actions, offsets } = surface();
  point('pointerdown', 1, 0, true, 'touch', 0);
  // (25, 4): horizontal lock (25 >= 4 * 1.2)
  point('pointermove', 1, 25, true, 'touch', 4);
  // (50, 70): vertical drift — but we are already locked to 'swipe'
  point('pointermove', 1, 50, true, 'touch', 70);
  // (72, 140): even further vertical drift stays reporting x
  point('pointermove', 1, 72, true, 'touch', 140);
  point('pointerup', 1, 72, true, 'touch', 140);
  // onOffset sees 25, 50, 72 from the swipe phase and 0 on release.
  assert.ok(offsets.length >= 4);
  assert.deepEqual([offsets[0], offsets[1], offsets[2], offsets.at(-1)], [25, 50, 72, 0]);
  assert.deepEqual(actions, ['right']);
});

test('once horizontal swipe locks on touch, a cancelable touchmove receives preventDefault', () => {
  const { point, doc } = surface();
  point('pointerdown', 1, 0, true, 'touch', 0);
  // Dispatch a horizontal touchmove directly on the document — this is the same
  // non-passive listener the implementation registers during pointerdown.
  const touchMoveEvent = Object.assign(new Event('touchmove', { cancelable: true }), {
    touches: [{ clientX: 25, clientY: 4 }],
    changedTouches: [{ clientX: 25, clientY: 4 }],
  });
  doc.dispatchEvent(touchMoveEvent);
  assert.equal(touchMoveEvent.defaultPrevented, true);
});

test('onSwipe passes pointerType metadata on touch and mouse swipes', () => {
  const swipes: { direction: string; pointerType?: string }[] = [];
  const doc = Object.assign(new EventTarget(), { hidden: false, defaultView: new EventTarget() });
  const target = { ownerDocument: doc, closest: () => null, isConnected: true };
  let handlers: ReturnType<typeof useFieldGesture>;
  function Button() {
    handlers = useFieldGesture({
      onSwipe: (direction, _target, meta) => swipes.push({ direction, pointerType: meta?.pointerType }),
      onOffset: () => {},
    });
    return null;
  }
  renderToStaticMarkup(createElement(Button));
  function point(type: 'pointerdown' | 'pointermove' | 'pointerup', id: number, x: number, pointerType: string) {
    const nativeEvent = Object.assign(new Event(type), { pointerId: id, pointerType, isPrimary: true, button: 0 });
    nativeEvent.composedPath = () => [target as unknown as HTMLElement, doc];
    doc.dispatchEvent(nativeEvent);
    const event = { ...nativeEvent, nativeEvent, currentTarget: target, target, stopPropagation() {},
      timeStamp: Date.now(), clientX: x, clientY: 0 } as unknown as ReactPointerEvent<HTMLElement>;
    const handler = { pointerdown: handlers.onPointerDown, pointermove: handlers.onPointerMove, pointerup: handlers.onPointerUp }[type];
    handler?.(event);
  }
  point('pointerdown', 1, 0, 'touch');
  point('pointermove', 1, -80, 'touch');
  point('pointerup', 1, -80, 'touch');
  point('pointerdown', 2, 0, 'mouse');
  point('pointermove', 2, 80, 'mouse');
  point('pointerup', 2, 80, 'mouse');
  assert.deepEqual(swipes, [
    { direction: 'left', pointerType: 'touch' },
    { direction: 'right', pointerType: 'mouse' },
  ]);
});

test('triggerCameraInput uses showPicker for directSwipe and reports blocked activation cleanly', () => {
  assert.equal(triggerCameraInput(null, { directSwipe: true }), false);

  let clicked = 0;
  let shown = 0;
  assert.equal(triggerCameraInput({
    click() { clicked += 1; },
    showPicker() { shown += 1; },
  }), true);
  assert.deepEqual({ clicked, shown }, { clicked: 1, shown: 0 });

  clicked = 0;
  shown = 0;
  assert.equal(triggerCameraInput({
    click() { clicked += 1; },
    showPicker() { shown += 1; },
  }, { directSwipe: true }), true);
  assert.deepEqual({ clicked, shown }, { clicked: 0, shown: 1 });

  clicked = 0;
  assert.equal(triggerCameraInput({
    click() { clicked += 1; },
    showPicker() { throw Object.assign(new Error('blocked'), { name: 'NotAllowedError' }); },
  }, { directSwipe: true }), false);
  assert.equal(clicked, 0);

  clicked = 0;
  assert.equal(triggerCameraInput({
    click() { clicked += 1; },
    showPicker() { throw Object.assign(new Error('unsupported'), { name: 'NotSupportedError' }); },
  }, { directSwipe: true, userActivation: { isActive: true } }), true);
  assert.equal(clicked, 1);

  clicked = 0;
  assert.equal(triggerCameraInput({
    click() { clicked += 1; },
  }, { directSwipe: true, userActivation: { isActive: false } }), false);
  assert.equal(clicked, 0);

  clicked = 0;
  assert.equal(triggerCameraInput({
    click() { clicked += 1; },
  }, { directSwipe: true, userActivation: { isActive: true } }), true);
  assert.equal(clicked, 1);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type PointerEvent as ReactPointerEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useFieldGesture } from '../src/components/useFieldGesture.ts';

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
  function point(type: 'pointerdown' | 'pointermove' | 'pointerup', id: number, x = 0, primary = true, pointerType = 'touch') {
    const nativeEvent = Object.assign(new Event(type), { pointerId: id, pointerType, isPrimary: primary, button: 0 });
    // Document capture runs before React's button handler. Native-click observers
    // must also see the button in the native event's path when it receives an up.
    nativeEvent.composedPath = () => [target as unknown as HTMLElement, doc];
    doc.dispatchEvent(nativeEvent);
    const event = { ...nativeEvent, nativeEvent, currentTarget: target, target, stopPropagation() {},
      timeStamp: Date.now(), clientX: x, clientY: 0 } as unknown as ReactPointerEvent<HTMLElement>;
    const handler = { pointerdown: handlers.onPointerDown, pointermove: handlers.onPointerMove, pointerup: handlers.onPointerUp }[type];
    handler?.(event);
  }
  return { actions, offsets, doc, point };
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

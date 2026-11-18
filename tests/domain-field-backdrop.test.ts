import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, type MouseEvent, type PointerEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useFieldBackdropDismiss } from '../src/components/useFieldBackdropDismiss.ts';

test('only a completed tap on the same backdrop dismisses a field panel', () => {
  let dismissals = 0;
  let handlers!: ReturnType<typeof useFieldBackdropDismiss>;
  function Backdrop() {
    handlers = useFieldBackdropDismiss(() => { dismissals++; });
    return null;
  }
  renderToStaticMarkup(createElement(Backdrop));
  const backdrop = {} as HTMLDivElement, field = {} as HTMLInputElement;
  const point = (target: Element, pointerId = 1, y = 260) => ({
    currentTarget: backdrop, target, pointerId, isPrimary: true, button: 0, clientX: 140, clientY: y,
  }) as unknown as PointerEvent<HTMLDivElement>;
  const delayedClick = { currentTarget: backdrop, target: backdrop } as unknown as MouseEvent<HTMLDivElement>;
  handlers.onClick(delayedClick);
  handlers.onPointerDownCapture(point(field));
  handlers.onPointerUpCapture(point(backdrop));
  handlers.onClick(delayedClick);
  handlers.onPointerDownCapture(point(backdrop));
  handlers.onPointerCancelCapture();
  handlers.onClick(delayedClick);
  handlers.onPointerDownCapture(point(backdrop, 2));
  handlers.onPointerUpCapture(point(backdrop, 3));
  handlers.onClick(delayedClick);
  handlers.onPointerDownCapture(point(backdrop));
  handlers.onPointerUpCapture(point(backdrop, 1, 320));
  handlers.onClick(delayedClick);
  assert.equal(dismissals, 0);

  handlers.onPointerDownCapture(point(backdrop));
  handlers.onPointerUpCapture(point(backdrop));
  handlers.onClick(delayedClick);
  handlers.onClick(delayedClick);
  assert.equal(dismissals, 1);
});

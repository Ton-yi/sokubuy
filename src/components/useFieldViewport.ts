import { useLayoutEffect, useState } from 'react';
import { fieldKeyboardVisible, fieldViewportBounds, lockFieldDocument, type FieldViewportBounds } from '../lib/field-viewport.ts';

export type FieldViewportState = FieldViewportBounds & { keyboardVisible: boolean };

function editingField() {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  if (active.isContentEditable) return true;
  if (active instanceof HTMLTextAreaElement) return !active.readOnly && !active.disabled;
  return active instanceof HTMLInputElement && !active.readOnly && !active.disabled &&
    !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(active.type);
}

export function useFieldViewport(active: boolean): FieldViewportState | undefined {
  const [bounds, setBounds] = useState<FieldViewportState>();
  useLayoutEffect(() => {
    if (!active) { setBounds(undefined); return; }
    const unlock = lockFieldDocument(document, window);
    const viewport = window.visualViewport;
    let frame: number | undefined;
    const update = () => {
      frame = undefined;
      const layoutHeight = Math.max(document.documentElement.clientHeight, window.innerHeight);
      const layoutWidth = Math.max(document.documentElement.clientWidth, window.innerWidth);
      const metrics = {
        layoutHeight,
        height: viewport?.height ?? layoutHeight,
        offsetTop: viewport?.offsetTop ?? 0,
        scale: viewport?.scale ?? 1,
        editing: editingField(),
      };
      const next = {
        ...fieldViewportBounds(metrics),
        keyboardVisible: fieldKeyboardVisible({ ...metrics, layoutWidth, width: viewport?.width ?? layoutWidth }),
      };
      setBounds(previous => previous?.height === next.height && previous.top === next.top && previous.keyboardVisible === next.keyboardVisible ? previous : next);
    };
    const schedule = () => { frame ??= window.requestAnimationFrame(update); };
    update();
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);
    return () => {
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      unlock();
    };
  }, [active]);
  return bounds;
}

import { useLayoutEffect, useState, type RefObject } from 'react';
import { fieldEditorScrollDelta, fieldKeyboardVisible, fieldViewportBounds, lockFieldDocument, type FieldViewportBounds } from '../lib/field-viewport.ts';

export type FieldViewportState = FieldViewportBounds & { keyboardVisible: boolean };

function editingField(active: Element | null = document.activeElement): active is HTMLElement {
  if (!(active instanceof HTMLElement)) return false;
  if (active.isContentEditable) return true;
  if (active instanceof HTMLTextAreaElement) return !active.readOnly && !active.disabled;
  return active instanceof HTMLInputElement && !active.readOnly && !active.disabled &&
    !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(active.type);
}

export function useFieldSheetEditorVisibility(panel: RefObject<HTMLElement | null>, enabled: boolean) {
  useLayoutEffect(() => {
    const sheet = panel.current;
    if (!enabled || !sheet) return;
    const viewport = window.visualViewport;
    let frame: number | undefined;
    function reveal() {
      frame = undefined;
      const input = document.activeElement;
      if (!sheet || !editingField(input) || !sheet.contains(input)) return;
      // A purchase dialog has its own scrollable product rows and fixed amount field.
      // Scrolling the drawer behind it would change the return position after closing.
      if (input.closest('dialog[open]')) return;
      const scroller = sheet.hasAttribute('data-field-sheet-subpanel') ? input.closest<HTMLElement>('[data-field-editor-scroll]') : sheet;
      if (!scroller) return;
      const bounds = scroller.getBoundingClientRect();
      const viewportTop = viewport?.offsetTop ?? 0;
      let top = Math.max(bounds.top, viewportTop);
      if (scroller === sheet && sheet.parentElement?.hasAttribute('data-map-preview')) {
        top = Math.max(top, sheet.firstElementChild?.getBoundingClientRect().bottom ?? top);
      }
      const bottom = Math.min(bounds.bottom, viewportTop + (viewport?.height ?? window.innerHeight));
      const field = input.getBoundingClientRect();
      // A visible product cell should keep its row at exactly the same position on tap.
      if (scroller !== sheet && field.top >= top && field.bottom <= bottom) return;
      const delta = fieldEditorScrollDelta(field, top, bottom);
      if (delta) scroller.scrollBy({ top: delta, behavior: 'instant' });
    }
    function schedule() { frame ??= window.requestAnimationFrame(reveal); }
    // The shell and the keyboard resize on different frames on mobile browsers.
    const observer = new ResizeObserver(schedule);
    observer.observe(sheet);
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    sheet.addEventListener('focusin', schedule);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      sheet.removeEventListener('focusin', schedule);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, [panel, enabled]);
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

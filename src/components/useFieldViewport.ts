import { useLayoutEffect, useState, type RefObject } from 'react';
import { fieldEditorScrollDelta, fieldKeyboardVisible, fieldNavigationOcclusion, fieldViewportBounds, lockFieldDocument,
  type FieldNavigationViewport, type FieldViewportBounds } from '../lib/field-viewport.ts';

export type FieldViewportState = FieldViewportBounds & { keyboardVisible: boolean; navigationCovered: boolean; navigationOffset: number };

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
      // Purchase forms own their scrolling. During the lift, input rectangles are still moving.
      // Scrolling the drawer behind it would change the return position after closing.
      if (input.closest('dialog[open], [data-purchase-lift]')) return;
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
      if (sheet.hasAttribute('data-field-sheet-subpanel') && field.top >= top && field.bottom <= bottom) return;
      const group = input.closest('[data-field-editor-group]');
      const delta = fieldEditorScrollDelta(field, top, bottom, group?.getBoundingClientRect().bottom);
      if (delta) scroller.scrollBy({ top: delta, behavior: 'instant' });
    }
    function schedule() { frame ??= window.requestAnimationFrame(reveal); }
    // The shell and the keyboard resize on different frames on mobile browsers.
    const observer = new ResizeObserver(schedule);
    observer.observe(sheet);
    // Opening the booth suggestions can grow the editor inside an already full-height sheet.
    sheet.querySelectorAll('[data-field-editor-group]').forEach(group => observer.observe(group));
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    sheet.addEventListener('focusin', schedule);
    sheet.addEventListener('field-purchase-settled', schedule);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      sheet.removeEventListener('focusin', schedule);
      sheet.removeEventListener('field-purchase-settled', schedule);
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
    let resting: FieldNavigationViewport | undefined;
    let parkNavigation = false;
    let chromeSettled: number | undefined;
    const update = () => {
      frame = undefined;
      window.clearTimeout(chromeSettled);
      const layoutHeight = Math.max(document.documentElement.clientHeight, window.innerHeight);
      const layoutWidth = Math.max(document.documentElement.clientWidth, window.innerWidth);
      const focused = document.activeElement;
      const editing = editingField(focused);
      const metrics = {
        layoutHeight,
        height: viewport?.height ?? layoutHeight,
        offsetTop: viewport?.offsetTop ?? 0,
        scale: viewport?.scale ?? 1,
        editing,
      };
      const size = fieldViewportBounds(metrics);
      const width = viewport?.width ?? layoutWidth;
      const visible = { ...size, width, scale: metrics.scale };
      const keyboardVisible = fieldKeyboardVisible({ ...metrics, layoutWidth, width });
      // Touch webviews may resize both viewports. On desktop, resizing the window
      // with a hardware keyboard must not be mistaken for a shrinking visual viewport.
      resting ??= visible;
      const baseline = navigator.maxTouchPoints ? resting : { ...resting, height: Math.min(resting.height, layoutHeight / metrics.scale) };
      const occlusion = fieldNavigationOcclusion(baseline, visible);
      // Focus can leave the input before the software keyboard starts closing.
      const closing = occlusion && (occlusion.covered || occlusion.offset > 0);
      parkNavigation = editing ? Boolean(focused.closest('[data-field-park-nav]')) : parkNavigation && Boolean(closing);
      if (!occlusion || (!editing && !parkNavigation)) resting = visible;
      // Some browsers finish closing the keyboard with a different toolbar height.
      // Keep the last few animation frames anchored, then accept the new resting edge.
      if (parkNavigation && occlusion && !occlusion.covered && occlusion.offset && Math.abs(layoutHeight - metrics.height * metrics.scale) <= 2) {
        chromeSettled = window.setTimeout(() => { resting = visible; schedule(); }, 200);
      }
      const next = {
        ...size, keyboardVisible,
        navigationCovered: parkNavigation && (keyboardVisible || Boolean(occlusion?.covered)),
        navigationOffset: parkNavigation ? occlusion?.offset ?? 0 : 0,
      };
      setBounds(previous => previous?.height === next.height && previous.top === next.top && previous.keyboardVisible === next.keyboardVisible &&
        previous.navigationCovered === next.navigationCovered && previous.navigationOffset === next.navigationOffset ? previous : next);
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
      window.clearTimeout(chromeSettled);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      unlock();
    };
  }, [active]);
  return bounds;
}

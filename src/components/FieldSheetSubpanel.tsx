import { createContext, useContext, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { useFieldBackdropDismiss } from './useFieldBackdropDismiss.ts';
import { createPortal } from 'react-dom';
import { useFieldSheetEditorVisibility } from './useFieldViewport.ts';

type SheetLayers = { host: RefObject<HTMLDivElement | null>; backdrop: RefObject<HTMLDivElement | null> };
export const FieldSheetLayers = createContext<SheetLayers | null>(null);

export function handleFieldPanelKey(event: KeyboardEvent, panel: HTMLElement, dismiss: () => void) {
  if (event.defaultPrevented || (event.key !== 'Escape' && event.key !== 'Tab') || document.querySelector('dialog[open]')) return;
  if (event.key === 'Escape') { event.preventDefault(); dismiss(); return; }
  const targets = [...panel.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],summary,[tabindex="0"]')]
    .filter(node => node.getClientRects().length && node.tabIndex >= 0 && !node.closest('[inert]'));
  const first = targets[0], last = targets.at(-1);
  if (!first || !last) return;
  const active = document.activeElement;
  if (!panel.contains(active) || (event.shiftKey ? active === first : active === last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus({ preventScroll: true });
  }
}

export default function FieldSheetSubpanel({ children, onDismiss, returnFocus }: {
  children: ReactNode; onDismiss: () => void; returnFocus: HTMLElement | null;
}) {
  const layers = useContext(FieldSheetLayers);
  const layer = useRef<HTMLDivElement>(null);
  const close = useRef(onDismiss);
  close.current = onDismiss;
  const opener = useRef(returnFocus);
  const backdropHandlers = useFieldBackdropDismiss(onDismiss);
  useFieldSheetEditorVisibility(layer, true);
  useLayoutEffect(() => {
    const surface = layer.current;
    if (!surface) return;
    const background = layers?.backdrop.current;
    const wasInert = background?.inert ?? false;
    if (background) background.inert = true;
    function keyDown(event: KeyboardEvent) {
      if (surface) handleFieldPanelKey(event, surface, () => close.current());
    }
    document.addEventListener('keydown', keyDown);
    return () => {
      document.removeEventListener('keydown', keyDown);
      if (background) background.inert = wasInert;
      const target = opener.current;
      queueMicrotask(() => {
        if (target?.isConnected && !target.closest('[inert]') && !document.querySelector('[data-field-sheet-subpanel],dialog[open]') &&
          (!document.activeElement || document.activeElement === document.body)) target.focus({ preventScroll: true });
      });
    };
  }, [layers]);
  return createPortal(<div ref={layer} className="field-sheet-subpanel-layer" data-field-sheet-subpanel=""
    {...backdropHandlers} onClick={event => { event.stopPropagation(); backdropHandlers.onClick(event); }}>
    {children}
  </div>, layers?.host.current ?? document.body);
}

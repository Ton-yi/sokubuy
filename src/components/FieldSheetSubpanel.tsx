import { createContext, useContext, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { useFieldBackdropDismiss } from './useFieldBackdropDismiss.ts';
import { createPortal } from 'react-dom';
import { useFieldSheetEditorVisibility } from './useFieldViewport.ts';

type SheetLayers = { host: RefObject<HTMLDivElement | null>; backdrop: RefObject<HTMLDivElement | null>; navigation?: RefObject<HTMLElement | null>; deferralSpace?: RefObject<(expand: boolean) => void>; onSubpanelChange?: (open: boolean) => void };
export const FieldSheetLayers = createContext<SheetLayers | null>(null);

export function handleFieldPanelKey(event: KeyboardEvent, panel: HTMLElement, dismiss: () => void, navigation?: HTMLElement | null) {
  if (event.defaultPrevented || (event.key !== 'Escape' && event.key !== 'Tab') ||
    document.querySelector('dialog[open]:not([data-field-navigation-dialog])')) return;
  if (event.key === 'Escape') { event.preventDefault(); dismiss(); return; }
  const selector = 'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],summary,[tabindex="0"]';
  const groups = [panel, navigation].flatMap(region => {
    if (!region || !region.getClientRects().length) return [];
    const controls = [...region.querySelectorAll<HTMLElement>(selector)].filter(node =>
      node.getClientRects().length && node.tabIndex >= 0 && !node.closest('[inert]'));
    return controls.length ? [controls] : [];
  });
  if (!groups.length) return;
  const active = document.activeElement;
  const current = groups.findIndex(controls => controls.some(node => node === active));
  const end = (controls: HTMLElement[]) => event.shiftKey ? controls[0] : controls[controls.length - 1];
  if (current >= 0 && end(groups[current]) !== active) return;
  const next = current < 0 ? (event.shiftKey ? groups.length - 1 : 0)
    : (current + (event.shiftKey ? -1 : 1) + groups.length) % groups.length;
  const controls = groups[next];
  event.preventDefault();
  (event.shiftKey ? controls[controls.length - 1] : controls[0]).focus({ preventScroll: true });
}

export default function FieldSheetSubpanel({ children, onDismiss, returnFocus, scrollForm = false }: {
  children: ReactNode; onDismiss: () => void; returnFocus: HTMLElement | null; scrollForm?: boolean;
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
    layers?.onSubpanelChange?.(true);
    function keyDown(event: KeyboardEvent) {
      if (surface) handleFieldPanelKey(event, surface, () => close.current(), layers?.navigation?.current);
    }
    document.addEventListener('keydown', keyDown);
    return () => {
      document.removeEventListener('keydown', keyDown);
      if (background) background.inert = wasInert;
      layers?.onSubpanelChange?.(false);
      const target = opener.current;
      queueMicrotask(() => {
        if (target?.isConnected && !target.closest('[inert]') && !document.querySelector('dialog[open], [data-field-sheet-subpanel], [data-field-sheet-stacked]') &&
          (!document.activeElement || document.activeElement === document.body)) target.focus({ preventScroll: true });
      });
    };
  }, [layers]);
  return createPortal(<div ref={layer} className="field-sheet-subpanel-layer" data-field-sheet-subpanel="" data-field-editor-scroll={scrollForm || undefined}
    {...backdropHandlers} onClick={event => { event.stopPropagation(); backdropHandlers.onClick(event); }}>
    {children}
  </div>, layers?.host.current ?? document.body);
}

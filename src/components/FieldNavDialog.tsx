import { createContext, useContext, useId, useLayoutEffect, useRef, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { attachFieldNavDialogSwipe } from '../lib/field-nav-dialog-swipe.ts';
import { handleFieldPanelKey } from './FieldSheetSubpanel.tsx';
import { useFieldBackdropDismiss } from './useFieldBackdropDismiss.ts';
import './field-nav-dialog.css';

export const FieldNavDialogs = createContext<{
  page: RefObject<HTMLElement | null>;
  setDialogs: Dispatch<SetStateAction<string[]>>;
  active?: string;
} | null>(null);

type Props = {
  title: string;
  className: string;
  children: ReactNode;
  onDismiss: () => void;
};

export default function FieldNavDialog({ title, className, children, onDismiss }: Props) {
  const scope = useContext(FieldNavDialogs);
  const id = useId();
  const setDialogs = scope?.setDialogs;
  const foreground = !scope || scope.active === id;
  const page = scope?.page.current ?? document.body;
  const layer = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const backdrop = useFieldBackdropDismiss(onDismiss);
  useLayoutEffect(() => {
    opener.current = document.activeElement;
    setDialogs?.(dialogs => [...dialogs, id]);
    return () => setDialogs?.(dialogs => dialogs.filter(dialog => dialog !== id));
  }, [id, setDialogs]);
  useLayoutEffect(() => {
    if (!foreground) return;
    const surface = panel.current;
    if (!surface) return;
    const detachSwipe = attachFieldNavDialogSwipe(surface, layer.current, {
      onDismiss: () => dismiss.current(),
    });
    const navigation = page.querySelector<HTMLElement>('.live-field-nav');
    const previous = opener.current;
    let pressedNav = false;
    const press = () => { pressedNav = true; };
    const select = (event: MouseEvent) => {
      // A pointerup on the todo button can open the picker just before its click arrives.
      if (!event.detail || pressedNav) dismiss.current();
    };
    const key = (event: KeyboardEvent) => handleFieldPanelKey(event, surface, () => dismiss.current(), navigation);
    navigation?.addEventListener('pointerdown', press, true);
    navigation?.addEventListener('click', select, true);
    document.addEventListener('keydown', key);
    (surface.querySelector<HTMLElement>('button:not(:disabled), select:not(:disabled)') ?? surface).focus({ preventScroll: true });
    return () => {
      detachSwipe();
      navigation?.removeEventListener('pointerdown', press, true);
      navigation?.removeEventListener('click', select, true);
      document.removeEventListener('keydown', key);
      // Let the remaining sheets/dialogs commit their inert state before restoring focus.
      if (!pressedNav) queueMicrotask(() => {
        if (previous instanceof HTMLElement && previous.isConnected && previous.getClientRects().length && !previous.closest('[inert]') &&
          (surface.contains(document.activeElement) || document.activeElement === document.body)) previous.focus({ preventScroll: true });
      });
    };
  }, [page, foreground]);

  return createPortal(<div ref={layer} className="field-nav-dialog-layer" hidden={!foreground} inert={!foreground} {...backdrop}>
    <dialog open={foreground} data-field-navigation-dialog ref={panel} className={className} aria-label={title}>
      <div className="field-nav-dialog-grabber" data-nav-dialog-grabber="" aria-hidden="true"><span /></div>
      {children}
    </dialog>
  </div>, page);
}

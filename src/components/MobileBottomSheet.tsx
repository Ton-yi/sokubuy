import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import { useFieldBackdropDismiss } from './useFieldBackdropDismiss.ts';
import { useFieldSheetDrag } from './useFieldSheetDrag.ts';
import { useTasksMessages } from '../i18n/tasks.ts';
import './mobile-bottom-sheet.css';

type Props = {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  scene?: AppearanceScene;
  closeLabel?: string;
  /** Return false to veto close/drag-dismiss (e.g. show the unsaved-guard banner). */
  beforeClose?: () => boolean;
  /** Visually hide the native title when the caller supplies its own heading. */
  hideTitle?: boolean;
  headerAction?: ReactNode;
  className?: string;
};

type SheetHost = { inSheet: boolean; actionSlot: HTMLElement | null; scene: AppearanceScene };
const outsideSheet: SheetHost = { inSheet: false, actionSlot: null, scene: 'crisp' };
const hostListeners = new Set<() => void>();
function notifyHostChange() {
  hostListeners.forEach(refresh => refresh());
}

// FieldSheet's drag listeners are native. Stop gesture starts below their listener,
// while preserving the control's click, keyboard activation and default focus.
export function guardSheetHeaderControls(element: HTMLElement | null) {
  if (!element) return;
  function skipControlDrag(event: Event) {
    if (event.target instanceof Element && event.target.closest('[data-no-swipe]')) event.stopPropagation();
  }
  element.addEventListener('pointerdown', skipControlDrag);
  element.addEventListener('touchstart', skipControlDrag, { passive: true });
  return () => {
    element.removeEventListener('pointerdown', skipControlDrag);
    element.removeEventListener('touchstart', skipControlDrag);
  };
}

// The task editor portal keeps its React parent while its DOM host moves between layouts.
export function useMobileSheetHost(ref: RefObject<HTMLElement | null>): SheetHost {
  const [host, setHost] = useState(outsideSheet);
  useLayoutEffect(() => {
    function refresh() {
      const sheet = ref.current?.closest<HTMLElement>('[data-mobile-sheet]');
      const next: SheetHost = sheet?.isConnected ? {
        inSheet: true,
        actionSlot: sheet.querySelector('[data-mobile-sheet-action-slot]'),
        scene: sheet.closest<HTMLElement>('[data-ui-scene]')?.dataset.uiScene === 'expressive' ? 'expressive' : 'crisp',
      } : outsideSheet;
      setHost(prev => prev.inSheet === next.inSheet && prev.actionSlot === next.actionSlot && prev.scene === next.scene ? prev : next);
    }
    hostListeners.add(refresh);
    refresh();
    return () => { hostListeners.delete(refresh); };
  }, [ref]);
  return host;
}

export function MobileBottomSheet(props: Props) {
  if (!props.open) return null;
  // The drag hook attaches listeners in a useLayoutEffect keyed to the panel ref —
  // mount the body only while the sheet is open so re-opening always re-wires physics.
  return <MobileBottomSheetBody {...props} />;
}

function MobileBottomSheetBody({ title, scene = 'expressive', onClose, beforeClose, children,
  closeLabel, hideTitle = false, headerAction, className }: Props) {
  const { t } = useTasksMessages();
  const sheet = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const beforeCloseRef = useRef(beforeClose);
  beforeCloseRef.current = beforeClose;
  const titleId = useId();
  const opener = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    notifyHostChange();
    // Cleanup runs before the surviving editor host is attached to the desktop aside.
    return () => queueMicrotask(notifyHostChange);
  }, [scene]);

  useLayoutEffect(() => {
    const dialog = sheet.current!;
    const active = document.activeElement;
    if (active instanceof HTMLElement && !dialog.contains(active)) {
      opener.current = active;
      dialog.querySelector<HTMLButtonElement>('.mobile-sheet-close')?.focus({ preventScroll: true });
    }
    return () => {
      queueMicrotask(() => {
        if (!dialog.isConnected && opener.current?.isConnected && document.activeElement === document.body) {
          opener.current.focus({ preventScroll: true });
        }
      });
    };
  }, []);

  const snap = useFieldSheetDrag(sheet, () => { closeRef.current(); }, true, false, {
    scrollArea: scroll,
    beforeClose: () => beforeCloseRef.current?.() !== false,
  });

  function requestClose() {
    if (beforeCloseRef.current?.() === false) {
      scroll.current?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    snap('closed');
  }

  const backdropHandlers = useFieldBackdropDismiss(requestClose);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A nested lightbox / withdraw dialog (portaled elsewhere in the DOM) owns Escape first.
      const sheetEl = sheet.current;
      const nested = Array.from(document.querySelectorAll<HTMLElement>(
        'dialog[open], [role=dialog][data-open]'
      )).find(el => el !== sheetEl && (!sheetEl || !sheetEl.contains(el)));
      if (nested) return;
      event.preventDefault();
      requestClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  // requestClose is stable (closure over snap/refs); intentional single-attach for the lifetime of the sheet.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const content = (
    <div className="field-backdrop mobile-sheet-backdrop" data-ui-root="" data-ui-scene={scene} {...backdropHandlers}>
      <section ref={sheet} className={`field-sheet mobile-sheet${className ? ` ${className}` : ''}`}
        role="dialog" aria-modal="true" aria-labelledby={titleId} data-mobile-sheet="" data-open=""
        data-drag-body="" onClick={event => event.stopPropagation()}>
        <div ref={guardSheetHeaderControls} className="field-sheet-grip mobile-sheet-grip" data-field-sheet-grip="">
          <div className="field-sheet-handle mobile-sheet-handle" aria-hidden="true" />
          <header className="mobile-sheet-header">
            <button type="button" className="mobile-sheet-close" aria-label={closeLabel ?? t('sheetCloseTitle', { title })}
              data-no-swipe="" onClick={requestClose}>
              <X size={18} aria-hidden="true" />
            </button>
            <h2 id={titleId} className={hideTitle ? 'sr-only' : 'mobile-sheet-title'}>{title}</h2>
            <div className="mobile-sheet-header-action" data-mobile-sheet-action-slot="" data-no-swipe="">{headerAction}</div>
          </header>
        </div>
        <div className="mobile-sheet-scroll" ref={scroll}>
          <div className="field-sheet-content">{children}</div>
        </div>
      </section>
    </div>
  );

  return createPortal(content, document.body);
}

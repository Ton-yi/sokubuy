import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import { useFieldBackdropDismiss } from './useFieldBackdropDismiss.ts';
import { useFieldSheetDrag } from './useFieldSheetDrag.ts';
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
  /** Visually hide the native title row when the caller renders its own heading. */
  hideTitle?: boolean;
  className?: string;
};

export function MobileBottomSheet(props: Props) {
  if (!props.open) return null;
  // The drag hook attaches listeners in a useLayoutEffect keyed to the panel ref —
  // mount the body only while the sheet is open so re-opening always re-wires physics.
  return <MobileBottomSheetBody {...props} />;
}

function MobileBottomSheetBody({ title, scene = 'expressive', onClose, beforeClose, children,
  closeLabel, hideTitle = false, className }: Props) {
  const sheet = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const beforeCloseRef = useRef(beforeClose);
  beforeCloseRef.current = beforeClose;
  const titleId = useId();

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
        <div className="field-sheet-grip mobile-sheet-grip" data-field-sheet-grip="">
          <div className="field-sheet-handle mobile-sheet-handle" aria-hidden="true" />
          <header className="mobile-sheet-header">
            <button type="button" className="mobile-sheet-close" aria-label={closeLabel ?? `关闭${title}`}
              data-no-swipe="" onClick={requestClose}>
              <X size={18} aria-hidden="true" />
            </button>
            <h2 id={titleId} className={`mobile-sheet-title${hideTitle ? ' sr-only' : ''}`}>{title}</h2>
            <span className="mobile-sheet-header-spacer" aria-hidden="true" />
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

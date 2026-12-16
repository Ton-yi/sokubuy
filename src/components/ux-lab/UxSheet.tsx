import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useUxLabI18n } from './i18n.ts';

export interface UxSheetProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** `dialog`: centered card on >= 640px, bottom sheet on phones. `drawer`: always a bottom sheet. */
  variant?: 'dialog' | 'drawer';
  /** `wide`: full-height sheet on phones, large centered workspace (up to 1080px) on >= 640px. */
  size?: 'default' | 'wide';
}

/** Open sheets in stacking order; keyboard handling only applies to the topmost one. */
const sheetStack: symbol[] = [];
const FOCUSABLE_SELECTOR =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]';

function getVisibleFocusables(panel: HTMLElement): HTMLElement[] {
  return [...panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)]
    .filter(el => el.getClientRects().length > 0);
}

/**
 * Lightweight modal surface rendered inline (no portal) so it inherits the `.ux-lab`
 * token scope. All DOM side effects live in effects, keeping SSR output pure.
 */
export function UxSheet({ open, title, onClose, children, footer, variant = 'dialog', size = 'default' }: UxSheetProps) {
  const { t } = useUxLabI18n();
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);

  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    const token = Symbol('ux-sheet');
    sheetStack.push(token);
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const panel = panelRef.current;
    const focusableOnOpen = panel ? getVisibleFocusables(panel) : [];
    const autoTarget = panel?.querySelector<HTMLElement>('[data-autofocus]');
    const initial = (autoTarget && focusableOnOpen.includes(autoTarget) ? autoTarget : null)
      ?? focusableOnOpen.find(el => !el.hasAttribute('data-sheet-close'))
      ?? focusableOnOpen[0]
      ?? panel;
    initial?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (sheetStack[sheetStack.length - 1] !== token) return;
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab' || !panel) return;
      const focusables = getVisibleFocusables(panel);
      if (focusables.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!panel.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      const index = sheetStack.indexOf(token);
      if (index >= 0) sheetStack.splice(index, 1);
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="ux-sheet-root" data-variant={variant} data-size={size}>
      <div className="ux-sheet-scrim" aria-hidden="true" onClick={() => closeRef.current()} />
      <div ref={panelRef} className="ux-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <header className="ux-sheet-head">
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="ux-btn ux-btn--ghost ux-btn--icon"
            data-sheet-close=""
            aria-label={t('lab.close')}
            onClick={() => closeRef.current()}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="ux-sheet-body">{children}</div>
        {footer ? <footer className="ux-sheet-foot">{footer}</footer> : null}
      </div>
    </div>
  );
}

export default UxSheet;

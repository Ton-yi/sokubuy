import './client-summary-studio.css';
import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { Check, ChevronDown, ImageDown, ReceiptText } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { useReconciliationV2Copy } from './reconciliation-v2-i18n.ts';

export type ReconciliationViewTab = 'ledger' | 'summary';

export interface ReconciliationNavMenuProps {
  /** Whether the user is currently on the Reconciliation page (either ledger or summary). */
  active: boolean;
  /** Which sub-view is currently active: the ledger or the client summary studio. */
  subTab: ReconciliationViewTab;
  /** Optional client count badge shown subtly inside the dropdown. */
  clientCount?: number;
  /** Called when clicking/selecting a specific sub-tab or toggling. */
  onSelect: (subTab: ReconciliationViewTab) => void;
  /** Optional mobile flag for touch ergonomics. */
  isMobile?: boolean;
}

const CLOSE_GRACE_MS = 120;

const VIEWS = [
  { tab: 'ledger', label: 'navLedgerTab', Icon: ReceiptText },
  { tab: 'summary', label: 'navSummaryTab', Icon: ImageDown },
] as const;

/** Touch browsers emulate mouseenter on tap. There a tap should only switch views, not leave a menu open. */
function canHover(): boolean {
  return window.matchMedia?.('(hover: hover)').matches ?? true;
}

/** Click enters or toggles the two sub-views. Hover, or ArrowDown on the keyboard, lists both. */
export function ReconciliationNavMenu({ active, subTab, clientCount, onSelect, isMobile = false }: ReconciliationNavMenuProps) {
  const { t } = useTasksMessages();
  const { r } = useReconciliationV2Copy();
  const menuId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const returningFocus = useRef(false);
  const onSummary = active && subTab === 'summary';

  const open = () => { clearTimeout(closeTimer.current); setMenuOpen(true); };
  const close = () => { clearTimeout(closeTimer.current); setMenuOpen(false); };
  const items = () => Array.from(wrapRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []);

  /** Closes and hands focus back without the focus handler opening the menu again. */
  const closeToTrigger = () => {
    close();
    returningFocus.current = true;
    triggerRef.current?.focus({ preventScroll: true });
    returningFocus.current = false;
  };

  useEffect(() => () => clearTimeout(closeTimer.current), []);

  // Escape also closes a menu opened by hover, when focus is somewhere else.
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      if (wrapRef.current?.contains(document.activeElement)) closeToTrigger();
      else close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    if (!returningFocus.current && event.target.matches(':focus-visible')) open();
  };
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) close();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    // The segmented control around this button has its own arrow-key handling.
    event.preventDefault();
    event.stopPropagation();
    open();
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? list.length - 1
        : event.key === 'ArrowDown' ? (index + 1) % list.length
          : (index <= 0 ? list.length : index) - 1;
    // The menu becomes focusable once the open state is on screen.
    requestAnimationFrame(() => list[next]?.focus());
  };

  return (
    <div className="rss-nav-wrap" ref={wrapRef} data-open={menuOpen || undefined} data-mobile={isMobile || undefined}
      onMouseEnter={() => { if (canHover()) open(); }}
      onMouseLeave={() => { clearTimeout(closeTimer.current); closeTimer.current = setTimeout(() => setMenuOpen(false), CLOSE_GRACE_MS); }}
      onFocus={onFocus} onBlur={onBlur} onKeyDown={onKeyDown}>
      <button type="button" ref={triggerRef} className="rss-nav-trigger" aria-pressed={active} aria-haspopup="menu"
        aria-expanded={menuOpen} aria-controls={menuId}
        title={active ? r(subTab === 'ledger' ? 'navToggleToSummaryTitle' : 'navToggleToLedgerTitle') : undefined}
        onClick={() => onSelect(!active ? subTab : subTab === 'ledger' ? 'summary' : 'ledger')}>
        <span>{t('tmTabReconcile')}</span>
        {onSummary ? (
          <span className="rss-nav-mark">
            <ImageDown size={12} strokeWidth={2.4} aria-hidden="true" />
            <span className="rss-sr">{r('navSummaryTab')}</span>
          </span>
        ) : null}
        <ChevronDown className="rss-nav-chevron" size={12} aria-hidden="true" />
      </button>

      {/* Stays mounted so closing can fade. CSS visibility keeps it out of reach while closed. */}
      <div className="rss-nav-popover" id={menuId} role="menu" aria-label={r('navMenuAria')}>
        {VIEWS.map(({ tab, label, Icon }) => {
          const current = active && subTab === tab;
          return (
            <button key={tab} type="button" role="menuitemradio" aria-checked={current} tabIndex={-1} className="rss-nav-item"
              onClick={() => { onSelect(tab); closeToTrigger(); }}>
              <Icon size={15} aria-hidden="true" />
              <span>{r(label)}</span>
              {tab === 'summary' && clientCount !== undefined && clientCount > 0 ? (
                <small>
                  <span aria-hidden="true">{clientCount}</span>
                  <span className="rss-sr">{r('studioClientCount', { n: clientCount })}</span>
                </small>
              ) : null}
              <Check className="rss-nav-check" size={15} strokeWidth={2.6} aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default ReconciliationNavMenu;

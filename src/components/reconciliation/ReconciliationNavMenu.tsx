import './client-summary-studio.css';
import './runner-settlement.css';
import { useEffect, useId, useRef, useState, useSyncExternalStore, type FocusEvent, type KeyboardEvent } from 'react';
import { Check, ChevronDown, ImageDown, ReceiptText, Wallet } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { useReconciliationV2Copy } from './reconciliation-v2-i18n.ts';

export type ReconciliationViewTab = 'ledger' | 'summary' | 'runners';

export interface ReconciliationNavMenuProps {
  /** Whether the user is currently on the Reconciliation page (any of its sub-views). */
  active: boolean;
  /** Which sub-view is currently active: the ledger, the client summary studio or the runner settlement. */
  subTab: ReconciliationViewTab;
  /** Optional client count badge shown subtly inside the dropdown. */
  clientCount?: number;
  /** Optional count of members with purchases, shown the same way. */
  runnerCount?: number;
  /** Called when clicking/selecting a specific sub-tab or toggling. */
  onSelect: (subTab: ReconciliationViewTab) => void;
  /** Optional mobile flag for touch ergonomics. */
  isMobile?: boolean;
}

const CLOSE_GRACE_MS = 120;
const HOVER_QUERY = '(hover: hover)';

/** In the order the desktop trigger steps through them. */
const VIEWS = [
  { tab: 'ledger', label: 'navLedgerTab', badge: null, Icon: ReceiptText },
  { tab: 'summary', label: 'navSummaryTab', badge: 'studioClientCount', Icon: ImageDown },
  { tab: 'runners', label: 'navRunnersTab', badge: 'runnerCountBadge', Icon: Wallet },
] as const;

/** Touch browsers emulate mouseenter on tap, so hover only counts where the device really has it. */
function canHover(): boolean {
  return window.matchMedia?.(HOVER_QUERY).matches ?? true;
}

function subscribeHover(notify: () => void) {
  const query = window.matchMedia?.(HOVER_QUERY);
  query?.addEventListener('change', notify);
  return () => query?.removeEventListener('change', notify);
}

/**
 * Click enters reconciliation on the current sub-view. Once there, a mouse click steps to the next one while hover
 * (or ArrowDown) lists all three; on phones and touch screens a tap opens that list instead.
 */
export function ReconciliationNavMenu({
  active, subTab, clientCount, runnerCount, onSelect, isMobile = false,
}: ReconciliationNavMenuProps) {
  const { t } = useTasksMessages();
  const { r } = useReconciliationV2Copy();
  const menuId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const returningFocus = useRef(false);
  const hovers = useSyncExternalStore(subscribeHover, canHover, () => true);
  const tapMode = isMobile || !hovers;

  const viewIndex = VIEWS.findIndex(view => view.tab === subTab);
  const nextView = VIEWS[(viewIndex + 1) % VIEWS.length];
  const markedView = active && subTab !== 'ledger' ? VIEWS[viewIndex] : undefined;
  const counts: Partial<Record<ReconciliationViewTab, number>> = { summary: clientCount, runners: runnerCount };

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

  // Escape and a press outside also close a menu that never took focus, as after a hover or a tap.
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      if (wrapRef.current?.contains(document.activeElement)) closeToTrigger();
      else close();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !wrapRef.current?.contains(event.target)) close();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [menuOpen]);

  const onTrigger = () => {
    if (!active) onSelect(subTab);
    else if (tapMode) { clearTimeout(closeTimer.current); setMenuOpen(value => !value); }
    else onSelect(nextView.tab);
  };

  // In tap mode only the tap itself opens the menu. Opening on focus too would make that same tap close it again.
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    if (!tapMode && !returningFocus.current && event.target.matches(':focus-visible')) open();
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
      onMouseEnter={() => { if (!tapMode) open(); }}
      onMouseLeave={() => {
        if (tapMode) return;
        clearTimeout(closeTimer.current);
        closeTimer.current = setTimeout(() => setMenuOpen(false), CLOSE_GRACE_MS);
      }}
      onFocus={onFocus} onBlur={onBlur} onKeyDown={onKeyDown}>
      <button type="button" ref={triggerRef} className="rss-nav-trigger" aria-pressed={active} aria-haspopup="menu"
        aria-expanded={menuOpen} aria-controls={menuId}
        title={!active ? undefined : tapMode ? r('navOpenMenuTitle') : r('navCycleNextTitle', { label: r(nextView.label) })}
        onClick={onTrigger}>
        <span>{t('tmTabReconcile')}</span>
        {markedView ? (
          <span className="rss-nav-mark">
            <markedView.Icon size={12} strokeWidth={2.4} aria-hidden="true" />
            <span className="rss-sr">{r(markedView.label)}</span>
          </span>
        ) : null}
        <ChevronDown className="rss-nav-chevron" size={12} aria-hidden="true" />
      </button>

      {/* Stays mounted so closing can fade. CSS visibility keeps it out of reach while closed.
          A press keeps the current focus: Safari would otherwise blur the trigger and close the menu before the click. */}
      <div className="rss-nav-popover" id={menuId} role="menu" aria-label={r('navMenuAria')} onMouseDown={event => event.preventDefault()}>
        {VIEWS.map(({ tab, label, badge, Icon }) => {
          const current = active && subTab === tab;
          const count = counts[tab];
          return (
            <button key={tab} type="button" role="menuitemradio" aria-checked={current} tabIndex={-1} className="rss-nav-item"
              onClick={() => { onSelect(tab); closeToTrigger(); }}>
              <Icon size={15} aria-hidden="true" />
              <span>{r(label)}</span>
              {badge && count ? (
                <small>
                  <span aria-hidden="true">{count}</span>
                  <span className="rss-sr">{r(badge, { n: count })}</span>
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

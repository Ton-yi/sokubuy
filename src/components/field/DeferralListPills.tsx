import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Bell, Bookmark, Check, Clock3, Flag, Flame, Heart, PenTool, ShoppingBag, Sparkles, Star, Tag, Zap, type LucideIcon,
} from 'lucide-react';
import { formatDeferralListDisplayName, useFieldV090Messages } from '../../i18n/field-v090-wave1.ts';
import './deferral-tokens.css';

export const DEFERRAL_ICON_KEYS = [
  'clock', 'pen', 'star', 'flag', 'bookmark', 'tag', 'flame', 'bell', 'shopping-bag', 'sparkles', 'heart', 'zap',
] as const;
export const DEFERRAL_COLOR_KEYS = [
  'amber', 'violet', 'rose', 'sky', 'emerald', 'indigo', 'orange', 'teal', 'pink', 'slate',
] as const;
export type FieldDeferralIconKey = (typeof DEFERRAL_ICON_KEYS)[number];
export type FieldDeferralColorKey = (typeof DEFERRAL_COLOR_KEYS)[number];

const ICON_GLYPHS: Record<FieldDeferralIconKey, LucideIcon> = {
  clock: Clock3,
  pen: PenTool,
  star: Star,
  flag: Flag,
  bookmark: Bookmark,
  tag: Tag,
  flame: Flame,
  bell: Bell,
  'shopping-bag': ShoppingBag,
  sparkles: Sparkles,
  heart: Heart,
  zap: Zap,
};

/** Decorative list icon. A missing or unknown key falls back to the clock. */
export function DeferralIconGlyph({ icon, size = 14, strokeWidth = 2.2, className }: {
  icon?: string | null;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  const key = icon ?? '';
  const Glyph = Object.hasOwn(ICON_GLYPHS, key) ? ICON_GLYPHS[key as FieldDeferralIconKey] : Clock3;
  return <Glyph size={size} strokeWidth={strokeWidth} className={className} aria-hidden="true" />;
}

export type DeferralPillItem = {
  /** List id: `general`, `signing` or a custom id. */
  key: string;
  /** Final label. Without it, the label comes from `name`, then from the localized built-in default. */
  displayName?: string;
  name?: string | null;
  icon: FieldDeferralIconKey | (string & {});
  color: FieldDeferralColorKey | (string & {});
  count: number;
  dueCount: number;
  /** `false` while a switched-off list still waits to be emptied. */
  accepting?: boolean;
};

/** Empty lists stay out of the title rows; the viewed one keeps its pill, or there would be no way back. */
export function visibleDeferralPills<T extends DeferralPillItem>(items: readonly T[], activeKey: string | null): T[] {
  return items.filter(item => item.count > 0 || item.key === activeKey);
}

/**
 * Splits lists into visible pills and the +N menu. One slot is lost when space is tight, never two.
 * The viewed list is kept first, then lists with booths, then empty ones; kept pills stay in their fixed order.
 */
export function layoutDeferralPills<T extends DeferralPillItem>(
  items: readonly T[],
  { slots, activeKey, narrow = false }: { slots: 3 | 4; activeKey: string | null; narrow?: boolean },
): { direct: T[]; overflow: T[]; overflowDueLists: number } {
  const capacity = slots - (narrow || items.some(item => item.count >= 100) ? 1 : 0);
  if (items.length <= capacity) return { direct: [...items], overflow: [], overflowDueLists: 0 };
  const rank = (item: T) => (item.key === activeKey ? 0 : item.count > 0 ? 1 : 2);
  const kept = new Set([...items].sort((a, b) => rank(a) - rank(b)).slice(0, capacity - 1));
  const overflow = items.filter(item => !kept.has(item));
  return {
    direct: items.filter(item => kept.has(item)),
    overflow,
    overflowDueLists: overflow.filter(item => item.dueCount > 0).length,
  };
}

/** Distance the menu keeps from every edge of its bounds; also the picker's inline padding. */
const MENU_EDGE = 14;
const MENU_GAP = 6;
/** Two 44px rows plus padding and border. */
const MENU_MIN_HEIGHT = 98;
const NARROW_CONTENT_WIDTH = 290;

type Box = { top: number; right: number; bottom: number; left: number };
export type DeferralMenuPlacement = {
  side: 'down' | 'up';
  top: number | 'auto';
  bottom: number | 'auto';
  right: number;
  maxHeight: number;
};

/**
 * Opens downwards when the content fits there, otherwise towards the larger gap.
 * `origin` is the padding box the offsets are measured from, `bounds` the area the menu may cover.
 */
export function placeDeferralMenu({ anchor, origin, bounds, menuWidth, contentHeight }: {
  anchor: Box; origin: Box; bounds: Box; menuWidth: number; contentHeight: number;
}): DeferralMenuPlacement {
  const below = bounds.bottom - MENU_EDGE - anchor.bottom - MENU_GAP;
  const above = anchor.top - MENU_GAP - bounds.top - MENU_EDGE;
  const down = contentHeight <= below || below >= above;
  const rightEdge = Math.min(Math.max(anchor.right, bounds.left + MENU_EDGE + menuWidth), bounds.right - MENU_EDGE);
  return {
    side: down ? 'down' : 'up',
    top: down ? anchor.bottom + MENU_GAP - origin.top : 'auto',
    bottom: down ? 'auto' : origin.bottom - anchor.top + MENU_GAP,
    right: origin.right - rightEdge,
    maxHeight: Math.max(down ? below : above, MENU_MIN_HEIGHT),
  };
}

export function paddingBox(element: HTMLElement): Box {
  const rect = element.getBoundingClientRect();
  const top = rect.top + element.clientTop;
  const left = rect.left + element.clientLeft;
  return { top, left, right: left + element.clientWidth, bottom: top + element.clientHeight };
}

function menuRows(menu: HTMLElement | null): HTMLButtonElement[] {
  return menu ? [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')] : [];
}

export type DeferralListPillsProps = {
  /** Lists in their fixed order. */
  items: readonly DeferralPillItem[];
  activeKey: string | null;
  /** 3 in the panel header, 4 in the filter row. */
  slots: 3 | 4;
  /** Show names next to the counts while there are only one or two lists. On by default for the filter row. */
  showNames?: boolean;
  /** Overrides the width check, which otherwise measures `menuHost`. */
  narrow?: boolean;
  /** Positioned panel that holds the +N menu (`.live-field-task-nav__picker`). Without it the menu renders inline. */
  menuHost?: HTMLElement | null;
  /** Receives `null` when the viewed list is chosen again. */
  onSelect: (key: string | null) => void;
  className?: string;
};

export default function DeferralListPills({
  items,
  activeKey,
  slots,
  showNames = slots === 4,
  narrow,
  menuHost = null,
  onSelect,
  className,
}: DeferralListPillsProps) {
  const { locale, t } = useFieldV090Messages();
  const [open, setOpen] = useState(false);
  const [hostNarrow, setHostNarrow] = useState(false);
  const [placement, setPlacement] = useState<DeferralMenuPlacement | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const { direct, overflow, overflowDueLists } = layoutDeferralPills(items, { slots, activeKey, narrow: narrow ?? hostNarrow });
  const named = showNames && items.length <= 2;
  const hasOverflow = overflow.length > 0;
  const menuOpen = open && hasOverflow;
  const menuPlaced = menuOpen && placement !== null;

  useLayoutEffect(() => {
    if (!menuHost || narrow !== undefined) return;
    const measure = () => setHostNarrow(menuHost.clientWidth - MENU_EDGE * 2 < NARROW_CONTENT_WIDTH);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(menuHost);
    return () => observer.disconnect();
  }, [menuHost, narrow]);

  useEffect(() => {
    if (!hasOverflow) setOpen(false);
  }, [hasOverflow]);

  // Runs before paint, so the menu never flashes in an unplaced position. A changed pill count moves +N.
  useLayoutEffect(() => {
    if (!menuOpen) {
      setPlacement(null);
      return;
    }
    const place = () => {
      const root = rootRef.current;
      const trigger = triggerRef.current;
      const menu = menuRef.current;
      if (!root || !trigger || !menu) return;
      const origin = paddingBox(menuHost ?? root);
      setPlacement(placeDeferralMenu({
        anchor: trigger.getBoundingClientRect(),
        origin,
        bounds: menuHost ? origin : { top: 0, left: 0, right: document.documentElement.clientWidth, bottom: window.innerHeight },
        menuWidth: menu.offsetWidth,
        contentHeight: menu.scrollHeight + menu.offsetHeight - menu.clientHeight,
      }));
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [menuOpen, menuHost, items.length, direct.length]);

  useLayoutEffect(() => {
    if (!menuPlaced) return;
    const rows = menuRows(menuRef.current);
    (rows.find(row => row.getAttribute('aria-checked') === 'true') ?? rows[0])?.focus();
  }, [menuPlaced]);

  if (!items.length) return null;

  const labelOf = (item: DeferralPillItem) => item.displayName?.trim() || formatDeferralListDisplayName(item, locale);
  const ariaOf = (item: DeferralPillItem) =>
    t('filterDeferredSlotAria', { label: labelOf(item), count: item.count, dueCount: item.dueCount });

  function closeMenu() {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  function select(key: string) {
    onSelect(key === activeKey ? null : key);
  }

  function dismissFromScrim(event: MouseEvent<HTMLDivElement>) {
    // React events bubble through the portal; an outside tap must not reach the panel's own click handlers.
    event.stopPropagation();
    closeMenu();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const { key } = event;
    if (!menuOpen) {
      if (event.target !== triggerRef.current || (key !== 'ArrowDown' && key !== 'ArrowUp')) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(true);
      return;
    }
    if (key === 'Escape') {
      // The panel listens on `document` and would close itself as well.
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      return;
    }
    if (key === 'Tab') {
      // Focus is back on +N before the browser moves it, so Tab continues from the pills.
      closeMenu();
      return;
    }
    const rows = menuRows(menuRef.current);
    const current = rows.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (key === 'ArrowDown') next = (current + 1) % rows.length;
    else if (key === 'ArrowUp') next = (current > 0 ? current : rows.length) - 1;
    else if (key === 'Home') next = 0;
    else if (key === 'End') next = rows.length - 1;
    if (next < 0) return;
    event.preventDefault();
    event.stopPropagation();
    rows[next]?.focus();
  }

  const inline = menuHost ? undefined : '';
  const layer = menuOpen ? (
    <>
      <div
        className="field-deferral-overflow-scrim"
        data-inline={inline}
        data-no-nav-swipe=""
        aria-hidden="true"
        onClick={dismissFromScrim}
      />
      <div
        ref={menuRef}
        id={menuId}
        className="field-deferral-overflow-menu"
        role="menu"
        tabIndex={-1}
        aria-label={t('deferralOverflowMenuAria')}
        data-no-nav-swipe=""
        data-inline={inline}
        data-side={placement?.side ?? 'down'}
        style={placement ? {
          top: placement.top,
          bottom: placement.bottom,
          right: placement.right,
          maxHeight: placement.maxHeight,
        } : undefined}
      >
        {items.map(item => {
          const checked = item.key === activeKey;
          const residual = item.accepting === false;
          return (
            <button
              key={item.key}
              type="button"
              role="menuitemradio"
              className="field-deferral-overflow-option"
              data-deferral-color={item.color}
              aria-checked={checked}
              aria-label={ariaOf(item)}
              aria-description={residual ? t('deferralResidualTag') : undefined}
              tabIndex={-1}
              onClick={() => {
                closeMenu();
                select(item.key);
              }}
            >
              <span className="field-deferral-overflow-option__icon">
                <DeferralIconGlyph icon={item.icon} size={15} />
              </span>
              <span className="field-deferral-overflow-option__text">
                <span className="field-deferral-overflow-option__name">{labelOf(item)}</span>
                {(item.dueCount > 0 || residual) && (
                  <span className="field-deferral-overflow-option__meta">
                    {item.dueCount > 0 && <b>{t('deferralDueCount', { count: item.dueCount })}</b>}
                    {residual && <span>{t('deferralResidualTag')}</span>}
                  </span>
                )}
              </span>
              <span className="field-deferral-overflow-option__total">{item.count}</span>
              {checked && <Check size={16} strokeWidth={2.4} aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    </>
  ) : null;

  return (
    <div
      ref={rootRef}
      className={className ? `field-deferral-pills ${className}` : 'field-deferral-pills'}
      role="group"
      aria-label={t('deferralModeTitle')}
      onKeyDown={handleKeyDown}
    >
      {direct.map(item => {
        const active = item.key === activeKey;
        const due = item.dueCount > 0;
        return (
          <button
            key={item.key}
            type="button"
            className="field-deferral-pill"
            data-deferral-color={item.color}
            data-empty={item.count === 0 ? '' : undefined}
            data-due={due ? '' : undefined}
            data-named={named ? '' : undefined}
            aria-pressed={active}
            aria-label={ariaOf(item)}
            title={labelOf(item)}
            onClick={() => select(item.key)}
          >
            <DeferralIconGlyph icon={item.icon} />
            {named && <span className="field-deferral-pill__name">{labelOf(item)}</span>}
            <span className="field-deferral-pill__count">{item.count > 999 ? '999+' : item.count}</span>
            {active && due && <span className="field-deferral-dot" aria-hidden="true" />}
          </button>
        );
      })}
      {hasOverflow && (
        <button
          ref={triggerRef}
          type="button"
          className="field-deferral-overflow-btn"
          data-due={overflowDueLists > 0 ? '' : undefined}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? menuId : undefined}
          aria-label={overflowDueLists > 0
            ? t('deferralOverflowDueAria', { count: overflow.length, dueCount: overflowDueLists })
            : t('deferralOverflowAria', { count: overflow.length })}
          onClick={() => (menuOpen ? closeMenu() : setOpen(true))}
        >
          {`+${overflow.length}`}
          {overflowDueLists > 0 && <span className="field-deferral-dot" aria-hidden="true" />}
        </button>
      )}
      {layer && (menuHost ? createPortal(layer, menuHost) : layer)}
    </div>
  );
}

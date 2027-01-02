import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { useFieldV090Messages } from '../../i18n/field-v090-wave1.ts';
import { useFieldV090Wave2Messages } from '../../i18n/field-v090-wave2.ts';
import { paddingBox, placeDeferralMenu, type DeferralMenuPlacement } from './DeferralListPills.tsx';
import './field-assignee-popover.css';

export type FieldAssigneeOptions = {
  selfId: string;
  members: readonly { id: string; name: string; boothCount: number }[];
};

export type FieldAssigneePopoverProps = FieldAssigneeOptions & {
  /** `null` means "me". */
  selectedId: string | null;
  /** Positioned panel that holds the menu (`.live-field-task-nav__picker`). Without it the menu goes to `<body>`. */
  menuHost?: HTMLElement | null;
  /** Called for every choice, including the current one: picking a member also turns the filter on. */
  onSelect: (userId: string | null) => void;
};

const MENU_MAX_HEIGHT = 260;
/** `transitionend` never fires under reduced motion or in a hidden tab. */
const CLOSE_FALLBACK_MS = 160;

function menuRows(menu: HTMLElement | null): HTMLButtonElement[] {
  return menu ? [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')] : [];
}

export default function FieldAssigneePopover({
  selfId, members, selectedId, menuHost = null, onSelect,
}: FieldAssigneePopoverProps) {
  const { t, locale } = useFieldV090Messages();
  const { t: t2 } = useFieldV090Wave2Messages();
  const [phase, setPhase] = useState<'closed' | 'open' | 'closing'>('closed');
  const [placement, setPlacement] = useState<DeferralMenuPlacement | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const me = t('boothFilterMe');
  const options = useMemo(() => [
    { id: selfId, name: me, boothCount: members.find(member => member.id === selfId)?.boothCount ?? 0 },
    ...members.filter(member => member.id !== selfId).sort((a, b) => a.name.localeCompare(b.name, locale)),
  ], [locale, me, members, selfId]);
  const activeId = selectedId ?? selfId;
  const activeName = options.find(option => option.id === activeId)?.name ?? me;
  const open = phase === 'open';
  const placed = open && placement !== null;

  // Runs before paint, so the menu never flashes in an unplaced position. The last one is kept while it fades out.
  useLayoutEffect(() => {
    if (phase === 'closed') setPlacement(null);
    if (!open) return;
    const place = () => {
      const trigger = triggerRef.current;
      const menu = menuRef.current;
      if (!trigger || !menu) return;
      const area = menuHost ? paddingBox(menuHost)
        : { top: 0, left: 0, right: document.documentElement.clientWidth, bottom: window.innerHeight };
      const next = placeDeferralMenu({
        anchor: trigger.getBoundingClientRect(),
        origin: area,
        bounds: area,
        menuWidth: menu.offsetWidth,
        contentHeight: Math.min(menu.scrollHeight + menu.offsetHeight - menu.clientHeight, MENU_MAX_HEIGHT),
      });
      setPlacement({ ...next, maxHeight: Math.min(next.maxHeight, MENU_MAX_HEIGHT) });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [phase, open, menuHost, options.length]);

  useLayoutEffect(() => {
    if (!placed) return;
    const rows = menuRows(menuRef.current);
    (rows.find(row => row.getAttribute('aria-checked') === 'true') ?? rows[0])?.focus();
  }, [placed]);

  useEffect(() => {
    if (phase !== 'closing') return;
    const timer = window.setTimeout(() => setPhase('closed'), CLOSE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  function close() {
    // Focus goes back first: the closing menu turns inert and would drop it on <body>.
    triggerRef.current?.focus({ preventScroll: true });
    setPhase('closing');
  }

  function dismissFromScrim(event: MouseEvent<HTMLDivElement>) {
    // React events bubble through the portal; an outside tap must not reach the panel's own click handlers.
    event.stopPropagation();
    close();
  }

  function handleTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (open || event.key !== 'ArrowDown') return;
    event.preventDefault();
    event.stopPropagation();
    setPhase('open');
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const { key } = event;
    if (key === 'Escape' || key === 'Tab') {
      // The panel listens for Escape on `document` and would close itself as well.
      event.preventDefault();
      event.stopPropagation();
      close();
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

  const detached = menuHost ? undefined : '';
  const layer = phase === 'closed' ? null : (
    <>
      {open && (
        <div
          className="field-deferral-overflow-scrim"
          data-inline={detached}
          data-no-nav-swipe=""
          aria-hidden="true"
          onClick={dismissFromScrim}
        />
      )}
      <div
        ref={menuRef}
        id={menuId}
        className="field-assignee-menu"
        role="menu"
        tabIndex={-1}
        aria-label={t2('boothFilterAssigneeMenuAria')}
        inert={!open}
        data-state={phase}
        data-side={placement?.side ?? 'down'}
        data-detached={detached}
        data-no-nav-swipe=""
        style={placement ? {
          top: placement.top,
          bottom: placement.bottom,
          right: placement.right,
          maxHeight: placement.maxHeight,
        } : undefined}
        onKeyDown={handleMenuKeyDown}
        onTransitionEnd={event => {
          if (event.target === event.currentTarget && phase === 'closing') setPhase('closed');
        }}
      >
        {options.map(({ id, name, boothCount }) => {
          const checked = id === activeId;
          return (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              className="field-assignee-option whitespace-nowrap"
              aria-checked={checked}
              aria-label={t2('boothFilterAssigneeRowAria', { name, count: boothCount })}
              title={name}
              tabIndex={-1}
              onClick={() => {
                close();
                onSelect(id === selfId ? null : id);
              }}
            >
              {checked && <Check size={16} strokeWidth={2.4} aria-hidden="true" />}
              <span className="field-assignee-option__name">{name}</span>
              <span className="field-assignee-option__count tabular-nums">{boothCount}</span>
            </button>
          );
        })}
      </div>
    </>
  );

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="field-booth-action field-booth-choice whitespace-nowrap"
        data-picker="assignee"
        title={activeName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t('boothFilterAssigneePickAria', { name: activeName })}
        onClick={() => (open ? close() : setPhase('open'))}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="field-booth-ellipsis">{activeName}</span>
        <ChevronDown className="field-booth-choice__caret" size={14} aria-hidden="true" />
      </button>
      {layer && createPortal(layer, menuHost ?? document.body)}
    </>
  );
}

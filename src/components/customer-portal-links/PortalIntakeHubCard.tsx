import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { Check, ChevronDown, Copy, Megaphone, Plus, SlidersHorizontal } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import type { CustomerPortalEventHallOption, CustomerPortalTypedIntakeLinkSummary } from '../../lib/customer-portal.ts';
import { buildCustomerPortalIntakeUrl } from '../../lib/customer-portal-intake.ts';
import { Button } from '../../ui/index.ts';
import { describeIntakeScope, isIntakeStoppedByEventEnd } from '../CustomerPortalIntakeManager.tsx';
import { hasActiveIntakeScope } from './intake-scope.ts';

type IntakeLink = CustomerPortalTypedIntakeLinkSummary;

export type PortalIntakeHubCardProps = {
  intakeLinks: readonly IntakeLink[];
  eventEndsAt?: string | null;
  eventClosed: boolean;
  isCopied: (intakeId: string) => boolean;
  onCopy: (link: IntakeLink, url: string) => void;
  onOpenManage: () => void;
  onCreateIntake: () => void;
  eventDays?: readonly string[];
  eventHalls?: readonly CustomerPortalEventHallOption[];
};

function isCapped(link: IntakeLink): boolean {
  return link.status === 'full' || link.status === 'visit_limit_reached';
}

function resolveIntakeUrl(link: IntakeLink | undefined): string | null {
  if (!link?.token || typeof window === 'undefined') return null;
  try {
    return buildCustomerPortalIntakeUrl(window.location.origin, window.location.pathname, link.token);
  } catch {
    return null;
  }
}

type CopyableLink = { link: IntakeLink; url: string; label: string; detail?: string };

/** Lets the mouse cross from the trigger to the chips without the tray closing on the way. */
const LEAVE_CLOSE_DELAY_MS = 200;

/** `inline` unfolds the chips to the left of the trigger, `stack` on a full row below the hub. */
type TrayLayout = 'inline' | 'stack';

/** Width the hub text keeps beside the open chips; a longer title row asks for more. */
const MAIN_MIN_WIDTH = 220;
/** Room for the link name in front of the usage figures, which never shorten. */
const LINK_NAME_MIN_WIDTH = 72;
/** Capsule outset and margin around the chips, plus sub-pixel rounding. */
const TRAY_ALLOWANCE = 16;

function columnGap(element: Element): number {
  return Number.parseFloat(getComputedStyle(element).columnGap) || 0;
}

/** One-line width of items that never shrink, each followed by its gap. */
function rowWidth(items: ArrayLike<Element>, gap: number): number {
  return Array.from(items).reduce((total, item) => total + (item as HTMLElement).offsetWidth + gap, 0);
}

/** Only reads widths that are the same in both layouts, so the answer cannot flip back and forth. */
function measureTrayLayout(hub: Element, control: Element, tray: Element): TrayLayout {
  const actions = control.parentElement;
  const list = tray.querySelector('.portal-intake-hub__multi-list');
  const titleRow = hub.querySelector('.portal-intake-hub__title-row');
  if (!actions || !list || !titleRow) return 'stack';
  const { paddingLeft, paddingRight } = getComputedStyle(hub);
  const available = hub.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight);
  const hubGap = columnGap(hub);
  const mainWidth = Math.max(
    MAIN_MIN_WIDTH,
    rowWidth(titleRow.children, columnGap(titleRow)),
    rowWidth(hub.querySelectorAll('.portal-intake-hub__summary > span'), 0) + LINK_NAME_MIN_WIDTH,
  );
  const buttons = actions.querySelectorAll(':scope > button, :scope > .portal-intake-hub__multi-copy > button');
  const needed = rowWidth(hub.querySelectorAll('.portal-intake-hub__icon'), hubGap)
    + mainWidth + hubGap
    + rowWidth(list.children, columnGap(list))
    + rowWidth(buttons, columnGap(actions))
    + TRAY_ALLOWANCE;
  return needed <= available ? 'inline' : 'stack';
}

/** `contentKey` changes whenever the trigger or chip texts do, which a resize observer on the hub cannot see. */
function useTrayLayout(
  controlRef: RefObject<HTMLDivElement | null>,
  trayRef: RefObject<HTMLDivElement | null>,
  contentKey: string,
): TrayLayout {
  const [layout, setLayout] = useState<TrayLayout>('inline');
  useLayoutEffect(() => {
    const control = controlRef.current;
    const tray = trayRef.current;
    const hub = control?.closest('.portal-intake-hub');
    if (!control || !tray || !hub) return undefined;
    const measure = () => setLayout(measureTrayLayout(hub, control, tray));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(hub);
    // The trigger's own width changes when a web font finishes loading.
    const trigger = control.querySelector(':scope > button');
    if (trigger) observer.observe(trigger);
    return () => observer.disconnect();
  }, [controlRef, trayRef, contentKey]);
  return layout;
}

/** Copy control for two or more mother links: hover, keyboard focus or a tap reveals one chip per link. */
function MultiCopyControl({ items, isCopied, onCopy }: {
  items: readonly CopyableLink[];
  isCopied: PortalIntakeHubCardProps['isCopied'];
  onCopy: PortalIntakeHubCardProps['onCopy'];
}) {
  const { t } = useTasksMessages();
  const trayId = useId();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const trayRef = useRef<HTMLDivElement>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The first click after a hover-open keeps the tray open instead of toggling it shut. */
  const openedByHover = useRef(false);
  /** Presses inside can blur a chip (Safari, clipboard fallback); only keyboard blur closes the tray. */
  const pressedInside = useRef(false);
  const restoringFocus = useRef(false);

  const clearLeaveTimer = useCallback(() => {
    if (leaveTimer.current) clearTimeout(leaveTimer.current);
    leaveTimer.current = null;
  }, []);

  const focusTrigger = useCallback(() => {
    restoringFocus.current = true;
    containerRef.current?.querySelector<HTMLButtonElement>(':scope > button')?.focus({ preventScroll: true });
    restoringFocus.current = false;
  }, []);

  const closeTray = useCallback(() => {
    clearLeaveTimer();
    openedByHover.current = false;
    // Closed chips are hidden, so a focused chip hands its focus back to the trigger first.
    if (trayRef.current?.contains(document.activeElement)) focusTrigger();
    setOpen(false);
  }, [clearLeaveTimer, focusTrigger]);

  useEffect(() => clearLeaveTimer, [clearLeaveTimer]);

  useEffect(() => {
    if (!open) return undefined;
    pressedInside.current = false;

    function handlePointerDown(event: PointerEvent) {
      const inside = containerRef.current?.contains(event.target as Node | null) ?? false;
      pressedInside.current = inside;
      if (!inside) closeTray();
    }

    function handleKeyDown(event: KeyboardEvent) {
      pressedInside.current = false;
      if (event.key !== 'Escape' || event.isComposing) return;
      // Leave focus alone when the user is working in another field while the tray is merely hovered.
      const active = document.activeElement;
      if (!active || active === document.body || containerRef.current?.contains(active)) focusTrigger();
      closeTray();
    }

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, closeTray, focusTrigger]);

  function handlePointerEnter(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType !== 'mouse') return;
    clearLeaveTimer();
    if (open) return;
    openedByHover.current = true;
    setOpen(true);
  }

  function handlePointerLeave(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType !== 'mouse') return;
    clearLeaveTimer();
    leaveTimer.current = setTimeout(() => {
      leaveTimer.current = null;
      // A keyboard user may still be on a chip while the mouse drifts away.
      if (!trayRef.current?.querySelector(':focus-visible')) closeTray();
    }, LEAVE_CLOSE_DELAY_MS);
  }

  function handleFocus(event: FocusEvent<HTMLDivElement>) {
    // Presses focus the trigger just before their click; opening here would make that click close the tray.
    if (restoringFocus.current || !event.target.matches(':focus-visible')) return;
    clearLeaveTimer();
    openedByHover.current = false;
    setOpen(true);
  }

  function handleBlur(event: FocusEvent<HTMLDivElement>) {
    if (pressedInside.current || containerRef.current?.contains(event.relatedTarget as Node | null)) return;
    clearLeaveTimer();
    openedByHover.current = false;
    setOpen(false);
  }

  function handleTriggerClick() {
    clearLeaveTimer();
    if (!open) {
      setOpen(true);
    } else if (openedByHover.current) {
      openedByHover.current = false;
    } else {
      closeTray();
    }
  }

  const anyCopied = items.some(item => isCopied(item.link.intakeId));
  const triggerLabel = t('cplIntakeHubCopyMulti', { count: items.length });
  const layout = useTrayLayout(containerRef, trayRef, [triggerLabel, ...items.map(item => item.label)].join('\n'));

  return (
    <div
      ref={containerRef}
      className="portal-intake-hub__multi-copy"
      data-open={open ? 'true' : 'false'}
      data-layout={layout}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
    >
      <Button
        variant="tonal"
        size="sm"
        scene="crisp"
        className="portal-page__primary-action"
        aria-expanded={open}
        aria-controls={trayId}
        onClick={handleTriggerClick}
      >
        {anyCopied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        <span className="ui-num">{triggerLabel}</span>
        <ChevronDown size={13} aria-hidden="true" className="portal-intake-hub__multi-chevron" />
      </Button>

      {/* Chips stay mounted so the tray can animate both ways. */}
      <div
        ref={trayRef}
        id={trayId}
        className="portal-intake-hub__multi-tray"
        role="group"
        aria-label={t('cplIntakeHubCopyTrayAria')}
        aria-hidden={!open}
      >
        {/* On phones this layer does the clipping, so the list can carry a border and padding and still fold to nothing. */}
        <div className="portal-intake-hub__multi-clip">
          <div className="portal-intake-hub__multi-list">
            {items.map(({ link, url, label, detail }) => {
              const chipCopied = isCopied(link.intakeId);
              const chipCapped = isCapped(link);
              const accessibleLabel = detail ? `${label} · ${detail}` : label;
              return (
                <button
                  key={link.intakeId}
                  type="button"
                  className="portal-intake-hub__copy-chip"
                  data-copied={chipCopied ? 'true' : undefined}
                  data-capped={chipCapped ? 'true' : undefined}
                  tabIndex={open ? 0 : -1}
                  title={accessibleLabel}
                  aria-label={[
                    t('cplIntakeHubCopyChipAria', { label: accessibleLabel }),
                    chipCapped && t('cplIntakeHubCapped'),
                    chipCopied && t('commonCopied'),
                  ].filter(Boolean).join(' · ')}
                  onClick={() => onCopy(link, url)}
                >
                  {chipCopied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                  <span className="portal-intake-hub__copy-chip-label">{label}</span>
                  {chipCapped && (
                    <span className="portal-intake-hub__copy-chip-dot" title={t('cplIntakeHubCapped')} aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Pinned summary of the public intake mother links; full management lives in the intake drawer. */
export function PortalIntakeHubCard({
  intakeLinks,
  eventEndsAt = null,
  eventClosed,
  isCopied,
  onCopy,
  onOpenManage,
  onCreateIntake,
  eventDays,
  eventHalls,
}: PortalIntakeHubCardProps) {
  const { locale, t } = useTasksMessages();
  const live = intakeLinks.filter(link =>
    (link.status === 'active' || isCapped(link)) && !isIntakeStoppedByEventEnd(link, eventEndsAt));
  const primary = live.find(link => link.status === 'active') ?? live[0];
  const baseCopyable = [
    ...live.filter(link => link.status === 'active'),
    ...live.filter(link => link.status !== 'active'),
  ].flatMap(link => {
    const url = resolveIntakeUrl(link);
    return url ? [{ link, url, baseLabel: link.label.trim() || t('cplIntakeDefaultLabel', { hint: link.tokenHint }) }] : [];
  });
  const labelCounts = new Map<string, number>();
  for (const item of baseCopyable) {
    labelCounts.set(item.baseLabel, (labelCounts.get(item.baseLabel) ?? 0) + 1);
  }
  const copyableLinks: CopyableLink[] = baseCopyable.map(({ link, url, baseLabel }) => {
    if ((labelCounts.get(baseLabel) ?? 0) <= 1) return { link, url, label: baseLabel };
    const scope = describeIntakeScope(link, eventDays, eventHalls, locale);
    const detail = [scope?.days, scope?.halls].filter(Boolean).join(' · ') || undefined;
    return { link, url, label: `${baseLabel} · #${link.tokenHint}`, ...(detail ? { detail } : {}) };
  });
  const single = copyableLinks.length === 1 ? copyableLinks[0] : undefined;
  const copied = Boolean(single && isCopied(single.link.intakeId));
  const multi = copyableLinks.length >= 2;
  const capped = Boolean(primary && isCapped(primary));
  const scopeText = primary ? describeIntakeScope(primary, eventDays, eventHalls, locale) : null;
  const scopeTitle = [
    scopeText?.days && `${t('cpinScopeCardDaysPrefix')}${scopeText.days}`,
    scopeText?.halls && `${t('cpinScopeCardHallsPrefix')}${scopeText.halls}`,
  ].filter(Boolean).join('\n');

  return (
    <section className="portal-intake-hub" data-live={primary ? 'true' : undefined} aria-label={t('cplIntakeHubTitle')}>
      <span className="portal-intake-hub__icon" aria-hidden="true"><Megaphone size={17} /></span>

      <div className="portal-intake-hub__main">
        <div className="portal-intake-hub__title-row">
          <h2>{t('cplIntakeHubTitle')}</h2>
          {!primary ? (
            <span className="portal-intake-badge portal-intake-badge--muted">{t('cplIntakeHubInactive')}</span>
          ) : capped ? (
            <span className="portal-intake-badge portal-intake-badge--warn">{t('cplIntakeHubCapped')}</span>
          ) : (
            <span className="portal-intake-badge portal-intake-badge--ok">{t('cplIntakeHubActive')}</span>
          )}
          {primary && hasActiveIntakeScope(primary) && (
            /* `chip--scope` supplies the accent colours shared with the parent link cards. */
            <span className="portal-intake-badge portal-intake-badge--accent portal-intake-chip--scope" title={scopeTitle}>
              {t('cpinScopeHubBadge')}
            </span>
          )}
          {live.length > 1 && (
            <span className="portal-intake-badge portal-intake-badge--muted ui-num">
              {t('cplIntakeHubMultiBadge', { count: live.length })}
            </span>
          )}
        </div>
        {primary ? (
          <p className="portal-intake-hub__summary ui-num">
            <strong>{primary.label || t('cplIntakeDefaultLabel', { hint: primary.tokenHint })}</strong>
            <span>
              {t('cplIntakeHubSummary', {
                spawned: live.reduce((sum, link) => sum + link.claimCount, 0),
                active: live.reduce((sum, link) => sum + link.activeSpawnedCount, 0),
              })}
            </span>
          </p>
        ) : (
          <p className="portal-intake-hub__summary">{t('plainPortalModePublicDesc')}</p>
        )}
      </div>

      <div className="portal-intake-hub__actions" data-multi={multi ? 'true' : undefined}>
        {multi && <MultiCopyControl items={copyableLinks} isCopied={isCopied} onCopy={onCopy} />}
        {single && (
          <Button
            variant="tonal"
            size="sm"
            scene="crisp"
            className={copied ? 'portal-page__primary-action portal-page__copy-btn--ok' : 'portal-page__primary-action'}
            /* The summary names the primary link, so say which one is copied when it is another. */
            title={single.link === primary ? undefined : single.label}
            onClick={() => onCopy(single.link, single.url)}
          >
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            {copied ? t('commonCopied') : t('cplCopyMotherLink')}
          </Button>
        )}
        {!primary && (
          <Button variant="tonal" size="sm" scene="crisp" className="portal-page__primary-action"
            disabled={eventClosed} onClick={onCreateIntake}>
            <Plus size={14} aria-hidden="true" />
            {t('cplIntakeHubCreateBtn')}
          </Button>
        )}
        {intakeLinks.length > 0 && (
          <Button variant="secondary" size="sm" scene="crisp" onClick={onOpenManage}>
            <SlidersHorizontal size={14} aria-hidden="true" />
            {t('cplIntakeHubManageBtn')}
          </Button>
        )}
      </div>
    </section>
  );
}

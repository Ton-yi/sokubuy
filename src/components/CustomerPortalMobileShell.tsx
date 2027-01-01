import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Check, ChevronDown, Clock, Copy, ExternalLink, KeyRound, Lock, MapPin, Pencil, Plus, SlidersHorizontal, Sparkles, User,
} from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import { openBoothInfoUrl } from '../lib/booth-info-url.ts';
import { groupPortalMobileTasks, type MobileBooth } from '../lib/customer-portal-mobile.ts';
import {
  highestPriority, type DemandPriority, type EventPriorityMode,
} from '../domain/priority.ts';
import type { CustomerPortalInfo, CustomerPortalTaskSummary } from '../lib/customer-portal.ts';
import type { TaskEntryBooth, TaskEntryHall } from '../lib/task-entry.ts';
import type { ManagedTask } from '../lib/task-management.ts';
import { Button, Popover, PopoverContent, PopoverTrigger } from '../ui/index.ts';
import { MobileBottomSheet } from './MobileBottomSheet.tsx';
import { formatPortalExpiryTokyo } from './customer-portal/portal-model.ts';
import { formatPortalScopeSummaryText, hasPortalScopeRestriction } from './customer-portal/portal-scope.ts';
import {
  portalCompactSummary, portalPriorityShortLabel, usePortalMessages, type PortalMessageKey,
} from '../i18n/portal.ts';
import { usePriorityDisplayStyle } from '../lib/priority-display-style.ts';
import './live-field-task-card.css';

/* ----------------------------------------------------------------------------
   Header popovers: who this link belongs to, and what it currently allows.
   The desktop topbar and the phone summary card render the same two pills.
   ---------------------------------------------------------------------------- */

async function copyPortalLink(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard permission denied: fall through to the selection copy.
  }
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = document.createElement('textarea');
  try {
    field.value = text;
    field.setAttribute('readonly', '');
    field.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none';
    // Stay inside an open popover, which closes as soon as focus leaves it.
    (previous?.closest('[role="dialog"]') ?? document.body).appendChild(field);
    field.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    previous?.focus({ preventScroll: true });
  }
}

export function usePortalLinkCopy(portalUrl: string) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  async function copy() {
    if (!portalUrl) return;
    const copied = await copyPortalLink(portalUrl);
    window.clearTimeout(timer.current);
    setState(copied ? 'copied' : 'failed');
    timer.current = window.setTimeout(() => setState('idle'), copied ? 1800 : 5000);
  }
  return { state, copy };
}

export type PortalIdentityInfo = {
  portal: Pick<CustomerPortalInfo, 'identity' | 'recoveryPin'>;
  customerName: string;
  portalUrl: string;
  onOpenDialog: (section: 'identity' | 'pin') => void;
};

/** On a name collision the server already sends "name #suffix"; split it so the suffix shows once, as a tag. */
function splitCustomerName(customerName: string, identity: CustomerPortalInfo['identity']) {
  const suffix = identity?.hasCollision && identity.nameSuffix ? identity.nameSuffix : '';
  const tail = ` #${suffix}`;
  const name = suffix && customerName.endsWith(tail) ? customerName.slice(0, -tail.length) : customerName;
  return { name, suffix, fullName: suffix ? name + tail : name };
}

export function PortalIdentityPopoverBody({ portal, customerName, portalUrl, onOpenDialog }: PortalIdentityInfo) {
  const { t } = usePortalMessages();
  const { state, copy } = usePortalLinkCopy(portalUrl);
  const { identity, recoveryPin } = portal;
  const { name, suffix } = splitCustomerName(customerName, identity);
  const canEditIdentity = identity?.canEditIdentity !== false && Boolean(identity?.hasCollision || identity?.canEditIdentity);
  const pinTone = recoveryPin?.locked ? 'warn' : recoveryPin?.enabled ? 'ok' : 'muted';
  return <div className="customer-portal-popover__body">
    <header className="customer-portal-popover__head">
      <span className="customer-portal-popover__avatar" aria-hidden="true"><User size={17} /></span>
      <div>
        <small>{t('identityPopoverTitle')}</small>
        <strong>{name}{suffix && <span className="customer-portal__suffix-tag ui-mono">#{suffix}</span>}</strong>
      </div>
    </header>
    {suffix && <div className="customer-portal-popover__note">
      <p>{t('identityPopoverCollisionNote', { suffix })}</p>
      {canEditIdentity && <p>{t('identityPopoverCollisionEditHint')}</p>}
    </div>}
    {recoveryPin?.fromPublicIntake && <section className="customer-portal-popover__section">
      <div className="customer-portal-popover__row">
        <span className="customer-portal-popover__label"><KeyRound size={13} aria-hidden="true" />{t('identityPopoverPinLabel')}</span>
        <span className="customer-portal-popover__badge" data-tone={pinTone}>
          {t(recoveryPin.locked ? 'identityPopoverPinLocked' : recoveryPin.enabled ? 'pinStatusSet' : 'pinStatusUnset')}
        </span>
      </div>
      <p className="customer-portal-popover__hint">{t(recoveryPin.locked ? 'identityPopoverPinLockedHint' : 'identityPopoverPinHint')}</p>
      <Button variant={recoveryPin.enabled && !recoveryPin.locked ? 'secondary' : 'tonal'} size="sm" onClick={() => onOpenDialog('pin')}>
        {t(recoveryPin.enabled || recoveryPin.locked ? 'identityPopoverManagePinBtn' : 'identityPopoverSetPinBtn')}
      </Button>
    </section>}
    <div className="customer-portal-popover__actions">
      <Button variant="primary" size="sm" disabled={!portalUrl} onClick={() => void copy()}>
        {state === 'copied' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        {t(state === 'copied' ? 'intakeCopied' : 'identityPopoverCopyBtn')}
      </Button>
      {canEditIdentity && <Button variant="secondary" size="sm" onClick={() => onOpenDialog('identity')}>
        <Pencil size={13} aria-hidden="true" />{t('bannerEditIdentityBtn')}
      </Button>}
      <p role="status" className={state === 'failed' ? 'customer-portal-popover__error' : 'customer-portal__sr'}>
        {state === 'failed' ? t('identityPopoverCopyFailed') : state === 'copied' ? t('intakeCopied') : ''}
      </p>
    </div>
  </div>;
}

export function PortalIdentityPopover({ scene, isMobileTouch, ...info }: PortalIdentityInfo & {
  scene: AppearanceScene; isMobileTouch: boolean;
}) {
  const { t } = usePortalMessages();
  const [open, setOpen] = useState(false);
  const { name, suffix, fullName } = splitCustomerName(info.customerName, info.portal.identity);
  return <Popover open={open} onOpenChange={next => setOpen(next)}>
    <PopoverTrigger openOnHover={!isMobileTouch} delay={120} closeDelay={200} className="customer-portal__identity-pill"
      aria-label={t('identityPopoverTriggerAria', { name: fullName })}>
      <User size={13} aria-hidden="true" />
      <span className="customer-portal__identity-pill-name" title={fullName}>{name}</span>
      {suffix && <span className="customer-portal__suffix-tag ui-mono">#{suffix}</span>}
      <ChevronDown size={12} aria-hidden="true" className="customer-portal__pill-chevron" />
    </PopoverTrigger>
    <PopoverContent scene={scene} side="bottom" align={isMobileTouch ? 'start' : 'end'} aria-label={t('identityPopoverTitle')}
      className="customer-portal-popover" data-kind="identity">
      <PortalIdentityPopoverBody {...info} onOpenDialog={section => {
        setOpen(false);
        info.onOpenDialog(section);
      }} />
    </PopoverContent>
  </Popover>;
}

export type PortalLinkStatusInfo = {
  portal: Pick<CustomerPortalInfo, 'effectiveCanEdit' | 'writeLockReason' | 'eventClosed' | 'eventFinalized' | 'fieldPolicy'
    | 'expiresAt' | 'allowedEventDays' | 'allowedHalls'>;
  /** Event days used for "Day 1" numbering. Pass none when the link only opens some days, or the numbers would be wrong. */
  days: readonly string[];
  isLiveDirectThrough: boolean;
  expiresSoon: boolean;
};

function linkStatusKeys(portal: PortalLinkStatusInfo['portal']): Record<'pill' | 'label' | 'desc', PortalMessageKey> {
  if (portal.effectiveCanEdit) {
    return {
      pill: 'statusPillEditable', label: 'modeEditable',
      desc: portal.fieldPolicy.allowAdd ? 'statusPopoverEditableDesc' : 'statusPopoverEditOnlyDesc',
    };
  }
  if (portal.writeLockReason === 'cutoff_locked') {
    return { pill: 'statusPillCutoff', label: 'modeCutoffLocked', desc: 'statusPopoverCutoffDesc' };
  }
  if (portal.writeLockReason === 'realtime_import_disabled') {
    return { pill: 'statusPillRealtimeOff', label: 'modeRealtimeDisabled', desc: 'statusPopoverRealtimeOffDesc' };
  }
  return {
    pill: 'statusPillReadOnly', label: 'modeReadOnly',
    desc: portal.eventFinalized ? 'bannerFinalized' : portal.eventClosed ? 'statusPopoverClosedDesc' : 'statusPopoverReadOnlyDesc',
  };
}

export function PortalLinkStatusPopoverBody({ portal, days, isLiveDirectThrough, expiresSoon }: PortalLinkStatusInfo) {
  const { locale, t } = usePortalMessages();
  const { label, desc } = linkStatusKeys(portal);
  const formattedExpiry = formatPortalExpiryTokyo(portal.expiresAt);
  const scopeText = formatPortalScopeSummaryText(
    { allowedEventDays: portal.allowedEventDays, allowedHalls: portal.allowedHalls }, days, locale);
  return <div className="customer-portal-popover__body">
    <section className="customer-portal-popover__section">
      <div className="customer-portal-popover__row">
        <strong className="customer-portal-popover__mode" data-mode={portal.effectiveCanEdit ? 'editable' : 'read_only'}>
          {portal.effectiveCanEdit ? <Pencil size={13} aria-hidden="true" /> : <Lock size={13} aria-hidden="true" />}{t(label)}
        </strong>
        {isLiveDirectThrough && <span className="customer-portal-popover__badge" data-tone="ok">
          <i className="customer-portal__live-dot" aria-hidden="true" />{t('liveDirectPill')}
        </span>}
      </div>
      <p className="customer-portal-popover__hint">{t(desc)}</p>
      {isLiveDirectThrough && <p className="customer-portal-popover__hint">{t('statusPopoverLiveDesc')}</p>}
    </section>
    <dl className="customer-portal-popover__facts">
      <div>
        <dt><Clock size={13} aria-hidden="true" />{t('statusPopoverExpiryLabel')}</dt>
        <dd>
          {formattedExpiry && portal.expiresAt ? <>
            <time className="ui-num" dateTime={portal.expiresAt}>{formattedExpiry}</time>
            <small>{t('expiryZone')}</small>
            {expiresSoon && <span className="customer-portal-popover__badge" data-tone="warn">
              <i className="customer-portal__expiry-dot" aria-hidden="true" />{t('statusPopoverExpirySoonBadge')}
            </span>}
          </> : t('statusPopoverNoExpiry')}
        </dd>
      </div>
      <div>
        <dt><MapPin size={13} aria-hidden="true" />{t('statusPopoverScopeLabel')}</dt>
        <dd>{hasPortalScopeRestriction(portal) ? <span className="customer-portal-popover__scope">{scopeText}</span> : scopeText}</dd>
      </div>
    </dl>
  </div>;
}

export function PortalLinkStatusPopover({ scene, isMobileTouch, ...info }: PortalLinkStatusInfo & {
  scene: AppearanceScene; isMobileTouch: boolean;
}) {
  const { t } = usePortalMessages();
  const { portal, isLiveDirectThrough, expiresSoon } = info;
  const label = t(linkStatusKeys(portal).pill);
  const spokenStatus = [
    t('statusPillAria', { status: label }),
    isLiveDirectThrough ? t('liveDirectPill') : '',
    expiresSoon ? t('statusPillExpirySoon') : '',
  ].filter(Boolean).join(' · ');
  return <Popover>
    <PopoverTrigger openOnHover={!isMobileTouch} delay={120} closeDelay={200} className="customer-portal__status-pill"
      data-mode={portal.effectiveCanEdit ? 'editable' : 'read_only'} data-expiring={expiresSoon || undefined}
      data-live={isLiveDirectThrough || undefined} aria-label={spokenStatus}>
      {isLiveDirectThrough && <i className="customer-portal__live-dot" aria-hidden="true" />}
      <span>{label}</span>
      {expiresSoon && <i className="customer-portal__expiry-dot" aria-hidden="true" />}
      <ChevronDown size={12} aria-hidden="true" className="customer-portal__pill-chevron" />
    </PopoverTrigger>
    <PopoverContent scene={scene} side="bottom" align="end" aria-label={t('statusPopoverTitle')}
      className="customer-portal-popover" data-kind="status">
      <PortalLinkStatusPopoverBody {...info} />
    </PopoverContent>
  </Popover>;
}

/* ----------------------------------------------------------------------------
   Phone layout
   ---------------------------------------------------------------------------- */

function representativeBoothPriority(tasks: readonly ManagedTask[]): { priority: DemandPriority; mixed: boolean } | null {
  const priorities = new Set<DemandPriority>();
  for (const task of tasks) priorities.add(task.row.priority);
  if (!priorities.size) return null;
  const top = highestPriority(priorities);
  if (!top || top === 'normal') return null;
  return { priority: top, mixed: priorities.size > 1 };
}

/** Height accordion. The content stays mounted so closing animates too; while closed it is inert. */
function MobileCollapse({ id, open, children }: { id: string; open: boolean; children: ReactNode }) {
  return <div id={id} className="portal-mobile-collapse" data-open={open || undefined} aria-hidden={!open} inert={!open}>
    <div className="portal-mobile-collapse__clip">{children}</div>
  </div>;
}

export function MobilePortalSummary({ customer, badges, summary, identitySlot }: {
  customer: string; badges: ReactNode; summary: CustomerPortalTaskSummary;
  /** Replaces the plain customer name, e.g. with the identity pill. */
  identitySlot?: ReactNode;
}) {
  const { locale, t } = usePortalMessages();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const metrics = portalCompactSummary(summary, locale);
  return <section className="portal-mobile-summary" aria-label={t('summaryAria')}>
    <div className="portal-mobile-summary__head">
      <div className="portal-mobile-summary__identity" data-slotted={identitySlot ? true : undefined}>
        {identitySlot ?? <strong title={customer}>{customer}</strong>}{badges}
      </div>
      <button type="button" className="portal-mobile-summary__toggle" aria-label={t('summaryDetailsAria')} aria-expanded={expanded}
        aria-controls={detailsId} onClick={() => setExpanded(!expanded)}>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
    </div>
    <div className="portal-mobile-summary__metrics ui-mono ui-num">
      <span>{metrics.count}</span><span>{t('mobileSummaryProgress', { percent: metrics.progress })}</span>
      <span>{metrics.planned}</span><span>{metrics.actual}</span>
    </div>
    <div className="customer-portal__kpi-bar" aria-hidden="true"><span style={{ width: `${metrics.progress}%` }} /></div>
    <MobileCollapse id={detailsId} open={expanded}><div className="portal-mobile-summary__details">
      <div className="customer-portal__kpi-chips ui-num">
        <span>{t('kpiChipPending', { count: summary.pending })}</span><span data-tone="ok">{t('kpiChipPurchased', { count: summary.purchased })}</span>
        {summary.pendingAllocation > 0 && <span data-tone="info">{t('kpiChipPendingAllocation', { count: summary.pendingAllocation })}</span>}
        <span data-tone="warn">{t('kpiChipPartial', { count: summary.partial })}</span><span data-tone="danger">{t('kpiChipUnavailable', { count: summary.unavailable })}</span>
        <span>{t('kpiChipCancelled', { count: summary.cancelled })}</span>
      </div>
      {summary.plannedUnknown > 0 && <small className="ui-num">{t('kpiPlannedUnknown', { count: summary.plannedUnknown })}</small>}
      {summary.actualUnknown > 0 && <small className="ui-num">{t('kpiActualUnknown', { count: summary.actualUnknown })}</small>}
    </div></MobileCollapse>
  </section>;
}

export function MobilePortalFilters({ count, fields, reset, scene }: {
  count: number; fields: ReactNode; reset: () => void; scene: AppearanceScene;
}) {
  const { t } = usePortalMessages();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="portal-mobile-filter-trigger"
      aria-label={t('mobileFilterTriggerAria', { count })} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <SlidersHorizontal size={16} />{t('filterTrigger')}{count > 0 && <b className="ui-num">{count}</b>}
    </button>
    <MobileBottomSheet open={open} title={t('filterPopoverTitle')} scene={scene} onClose={() => setOpen(false)}
      className="portal-mobile-filter-sheet">
      <div className="portal-mobile-filter-sheet__fields">{fields}</div>
      <div className="customer-portal-detail__actions">
        <Button scene={scene} variant="secondary" onClick={reset}>{t('resetFilters')}</Button>
        <Button scene={scene} variant="primary" onClick={() => setOpen(false)}>{t('doneBtn')}</Button>
      </div>
    </MobileBottomSheet>
  </>;
}

type StreamProps = {
  tasks: readonly ManagedTask[];
  halls?: readonly TaskEntryHall[];
  frozenDays: readonly (string | null)[];
  dayLabel: (day: string | null) => string;
  priorityMode?: EventPriorityMode;
  activeTaskId?: string;
  onOpenBooth: (representative: ManagedTask) => void;
  onQuickAdd?: (hall: TaskEntryHall, booth: TaskEntryBooth, joinedCode?: string) => void;
  renderProduct: (task: ManagedTask) => ReactNode;
};

function MobileBoothCard({ booth, priorityMode, activeTaskId, onOpenBooth, onAdd, renderProduct }: {
  booth: MobileBooth; onAdd?: () => void;
} & Pick<StreamProps, 'priorityMode' | 'activeTaskId' | 'onOpenBooth' | 'renderProduct'>) {
  const { locale, t } = usePortalMessages();
  const displayCode = useBoothCodeDisplay();
  const priorityDisplay = usePriorityDisplayStyle();
  const [collapsed, setCollapsed] = useState(false);
  const tasksId = useId();
  const expanded = !collapsed || booth.tasks.some(task => task.row.taskId === activeTaskId);
  const label = displayCode(booth.code) || t('unmatchedBooth');
  const infoUrl = booth.infoUrl;
  const pill = priorityMode && priorityMode !== 'off' ? representativeBoothPriority(booth.tasks) : null;
  const pillTier = pill ? priorityDisplay.resolveTier(pill.priority, { mode: priorityMode, locale }) : null;
  const pillLabel = pill
    ? (priorityDisplay.style.preset === 'standard' ? portalPriorityShortLabel(pill.priority, locale) : pillTier!.label)
    : '';
  return <article className="portal-mobile-booth">
    <header className="portal-mobile-booth__head">
      <button type="button" className="portal-mobile-booth__title" onClick={() => onOpenBooth(booth.tasks[0]!)}>
        <span><strong className="ui-mono">{label}</strong>{booth.name && <b>{booth.name}</b>}
          {booth.joined && <small title={booth.joinedBoothCodes?.map(displayCode).join(' ＋ ')}>{t('joinedBoothTag')}</small>}
          {pill && <span className="customer-portal__priority" data-priority={pill.priority} data-tone={pillTier?.tone}
            aria-label={pill.mixed ? t('mobileBoothPriorityMixedAria', { label: pillLabel }) : t('mobileBoothPriorityAria', { label: pillLabel })}>
            {pillLabel}{pill.mixed && <small>{t('mobileBoothPriorityMixed')}</small>}
          </span>}</span>
        <small className="ui-num">{t('mobileBoothStats',{ total: booth.tasks.length, recorded: booth.recorded })}</small>
      </button>
      <div className="portal-mobile-booth__actions" onClick={event => event.stopPropagation()}>
        {infoUrl && <a href={infoUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
          onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            openBoothInfoUrl(infoUrl);
          }}
          aria-label={t('mobileBoothInfoAria', { code: label })}><ExternalLink size={16} /></a>}
        {onAdd && <button type="button" aria-label={t('mobileBoothAddAria', { code: label })} onClick={onAdd}><Plus size={18} /></button>}
        <button type="button" aria-expanded={expanded} aria-label={expanded ? t('mobileBoothCollapseAria', { code: label }) : t('mobileBoothExpandAria', { code: label })}
          aria-controls={tasksId} onClick={() => setCollapsed(expanded)}><ChevronDown size={17} /></button>
      </div>
    </header>
    <MobileCollapse id={tasksId} open={expanded}>
      {booth.tasks.map(task => <Fragment key={task.row.taskId}>{renderProduct(task)}</Fragment>)}
    </MobileCollapse>
  </article>;
}

export function MobilePortalStream({ tasks, halls, dayLabel, frozenDays, onQuickAdd, ...props }: StreamProps) {
  const { t } = usePortalMessages();
  const days = useMemo(() => groupPortalMobileTasks(tasks, halls), [tasks, halls]);
  return <div className="portal-mobile-stream">
    {days.flatMap(({ day, halls: sections }) => sections.map(section => {
      const hall = section.hall;
      return <section key={section.id} className="portal-mobile-stream__section">
        <h2><span>{dayLabel(day)}</span><strong>{[section.venue, section.name].filter(Boolean).join(' · ') || t('unnamedHall')}</strong>
          <small className="ui-num">{t('mobileHallCount',{ count: section.count })}</small></h2>
        {section.booths.map(booth => {
          const location = booth.booth;
          const add = onQuickAdd && hall && hall.canAdd !== false && !frozenDays.includes(hall.day) && location
            ? () => onQuickAdd(hall, location, booth.joined ? booth.code : undefined) : undefined;
          return <MobileBoothCard key={booth.id} booth={booth} {...props} onAdd={add} />;
        })}
      </section>;
    }))}
  </div>;
}

export function MobilePortalThumbBar({ tabs, count, recorded, onAdd, onAiAdd, scene }: {
  tabs?: ReactNode; count: number; recorded: number; onAdd?: () => void; onAiAdd?: () => void; scene: AppearanceScene;
}) {
  const { t } = usePortalMessages();
  if (!tabs && !onAdd && !onAiAdd) return null;
  return <div className="portal-mobile-thumb">
    {tabs || <span className="portal-mobile-thumb__summary ui-num">{t('mobileThumbSummary', { count, recorded })}</span>}
    {(onAiAdd || onAdd) && <div className="portal-mobile-thumb__actions">
      {onAiAdd && <Button scene={scene} variant="tonal" className="portal-mobile-thumb__ai" onClick={onAiAdd}>
        <Sparkles size={15} aria-hidden="true" />{t('aiFillBtn')}
      </Button>}
      {onAdd && <Button scene={scene} variant="primary" onClick={onAdd}><Plus size={17} />{t('addDemandBtn')}</Button>}
    </div>}
  </div>;
}

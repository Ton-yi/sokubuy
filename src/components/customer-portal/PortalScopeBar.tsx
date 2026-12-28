import { useEffect, useMemo, useRef, useState } from 'react';
import { Compass } from 'lucide-react';
import type {
  CustomerPortalCatalogHall,
  CustomerPortalInfo,
  CustomerPortalScopeHallInfo,
  CustomerPortalTaskSummary,
} from '../../lib/customer-portal.ts';
import type { ManagedTask } from '../../lib/task-management.ts';
import { activePortalSecondaryFilters } from '../../lib/customer-portal-mobile.ts';
import { usePortalMessages } from '../../i18n/portal.ts';
import { dayLabel, money, nameOrder } from './portal-model.ts';
import {
  formatScopeHallName, hasPortalScopeRestriction, resolvePortalScopeAutoSelect,
} from './portal-scope.ts';

export function usePortalScopeFilters(input: {
  phase: string;
  portal: CustomerPortalInfo | undefined;
  catalogDays: readonly (string | null)[] | undefined;
  usableHalls: readonly CustomerPortalCatalogHall[] | undefined;
  managed: readonly ManagedTask[];
  unnamedHallLabel: string;
}) {
  const { phase, portal, catalogDays, usableHalls, managed, unnamedHallLabel } = input;
  const [day, setDay] = useState('');
  const [hall, setHall] = useState('');
  const hasScopeRestriction = hasPortalScopeRestriction(portal);
  // When allowedEventDays filters portal.days to a subset, drop ordinal "Day 1" numbering so Day 2 never renders as "Day 1".
  const dayRestricted = Array.isArray(portal?.allowedEventDays) && portal.allowedEventDays.length > 0;
  const portalAutoScope = useMemo(() => resolvePortalScopeAutoSelect({
    catalogDays,
    allowedEventDays: portal?.allowedEventDays,
    usableHalls,
    allowedHalls: portal?.allowedHalls,
    taskDays: managed.map(item => item.row.eventDay ?? null),
    taskHallKeys: managed.map(item => JSON.stringify([item.row.venueName, item.row.hallName])),
  }), [catalogDays, portal?.allowedEventDays, usableHalls, portal?.allowedHalls, managed]);
  const { filterAutoDay, filterAutoHallKey, uniqueOpenHall } = portalAutoScope;
  const hasUndated = managed.some(({ row }) => !row.eventDay);
  const dayOptions = [...new Set([
    ...managed.flatMap(({ row }) => row.eventDay ? [row.eventDay] : []),
    ...(filterAutoDay ? [filterAutoDay] : []),
  ])].sort();
  const hallLabels = new Map(managed.map(({ row }) => [JSON.stringify([row.venueName, row.hallName]),
    [row.venueName, row.hallName].filter(Boolean).join(' · ') || unnamedHallLabel] as const));
  if (filterAutoHallKey && uniqueOpenHall && !hallLabels.has(filterAutoHallKey)) {
    hallLabels.set(filterAutoHallKey, formatScopeHallName(uniqueOpenHall) || unnamedHallLabel);
  }
  const hallOptions = [...hallLabels.entries()].sort((a, b) => nameOrder.compare(a[1], b[1]));

  const autoFilters = useRef<{ linkId: string; day: string; hall: string } | null>(null);
  const portalLinkId = portal?.linkId;
  useEffect(() => {
    if (phase !== 'ready' || !portalLinkId) return;
    const applied = autoFilters.current;
    if (!applied || applied.linkId !== portalLinkId) {
      autoFilters.current = { linkId: portalLinkId, day: filterAutoDay, hall: filterAutoHallKey };
      if (!day && filterAutoDay) setDay(filterAutoDay);
      if (!hall && filterAutoHallKey) setHall(filterAutoHallKey);
      return;
    }
    if (applied.day && applied.day !== filterAutoDay) {
      if (day === applied.day) setDay(filterAutoDay);
      applied.day = filterAutoDay;
    }
    if (applied.hall && applied.hall !== filterAutoHallKey) {
      if (hall === applied.hall) setHall(filterAutoHallKey);
      applied.hall = filterAutoHallKey;
    }
  }, [phase, portalLinkId, filterAutoDay, filterAutoHallKey, day, hall]);

  const secondaryFilterCount = activePortalSecondaryFilters(
    day === filterAutoDay ? '' : day, hall === filterAutoHallKey ? '' : hall,
  );

  function chooseDay(value: string) {
    if (autoFilters.current) autoFilters.current.day = '';
    setDay(value);
  }

  function chooseHall(value: string) {
    if (autoFilters.current) autoFilters.current.hall = '';
    setHall(value);
  }

  function resetSecondaryFilters() {
    if (portalLinkId) autoFilters.current = { linkId: portalLinkId, day: filterAutoDay, hall: filterAutoHallKey };
    setDay(filterAutoDay);
    setHall(filterAutoHallKey);
  }

  return {
    day,
    hall,
    hasScopeRestriction,
    dayRestricted,
    hasUndated,
    dayOptions,
    hallOptions,
    secondaryFilterCount,
    chooseDay,
    chooseHall,
    resetSecondaryFilters,
  };
}

export function PortalScopeBar({
  allowedEventDays,
  allowedHalls,
  days,
  hasOutOfScopeTask,
}: {
  allowedEventDays?: readonly string[] | null;
  allowedHalls?: readonly CustomerPortalScopeHallInfo[] | null;
  days: readonly string[];
  hasOutOfScopeTask: boolean;
}) {
  const { locale, t } = usePortalMessages();
  const scopeDays = [...new Set((allowedEventDays ?? []).filter(Boolean))].sort();
  const hallsRestricted = Array.isArray(allowedHalls);
  const scopeHalls = allowedHalls ?? [];
  const labelDays = scopeDays.length > 0 ? [] : days;
  return <section className="customer-portal__scope-bar" aria-label={t('portalScopeBarAria')}>
    <div className="customer-portal__scope-head">
      <Compass size={15} aria-hidden="true" />
      <strong>{t('portalScopeBarTitle')}</strong>
    </div>
    <div className="customer-portal__scope-pills">
      <div className="customer-portal__scope-group">
        <span className="customer-portal__scope-label">{t('portalScopeDaysLabel')}</span>
        {scopeDays.length > 0
          ? scopeDays.map(value => <span key={value} className="customer-portal__scope-pill ui-num">{dayLabel(value, labelDays, locale)}</span>)
          : <span className="customer-portal__scope-pill customer-portal__scope-pill--muted">{t('portalScopeAllDays')}</span>}
      </div>
      <div className="customer-portal__scope-group">
        <span className="customer-portal__scope-label">{t('portalScopeHallsLabel')}</span>
        {scopeHalls.length > 0
          ? scopeHalls.map(item => <span key={item.id} className="customer-portal__scope-pill">{formatScopeHallName(item) || t('unnamedHall')}</span>)
          : <span className="customer-portal__scope-pill customer-portal__scope-pill--muted">
              {hallsRestricted ? t('portalScopeNoAvailableHalls') : t('portalScopeAllHalls')}
            </span>}
      </div>
    </div>
    {hasOutOfScopeTask && <small className="customer-portal__scope-note">{t('portalScopeReadonlyHint')}</small>}
  </section>;
}

export function PortalDesktopKpi({
  summary,
  progressPercent,
}: {
  summary: CustomerPortalTaskSummary;
  progressPercent: number;
}) {
  const { t } = usePortalMessages();
  return <section className="customer-portal__kpi" aria-label={t('summaryAria')}>
    <article className="customer-portal__kpi-card">
      <h2>{t('kpiTotalHeading')}</h2>
      <p className="customer-portal__kpi-value ui-num"><strong>{summary.total}</strong><span>{t('kpiItemUnit')}</span></p>
      <small className="ui-num">{t('kpiBoothHallMeta', { booths: summary.boothCount, halls: summary.hallCount })}</small>
    </article>
    <article className="customer-portal__kpi-card">
      <h2>{t('kpiProgressHeading')} <span className="ui-num">{progressPercent}%</span></h2>
      <p className="customer-portal__kpi-value ui-num"><strong>{summary.recorded}</strong><span>{t('kpiRecordedMeta', { total: summary.total })}</span></p>
      <div className="customer-portal__kpi-bar" aria-hidden="true"><span style={{ width: `${progressPercent}%` }} /></div>
      <div className="customer-portal__kpi-chips ui-num">
        <span data-tone="ok">{t('kpiChipPurchased', { count: summary.purchased })}</span>
        {summary.pendingAllocation > 0 && <span data-tone="info">{t('kpiChipPendingAllocation', { count: summary.pendingAllocation })}</span>}
        {summary.partial > 0 && <span data-tone="warn">{t('kpiChipPartial', { count: summary.partial })}</span>}
        {summary.unavailable > 0 && <span data-tone="danger">{t('kpiChipUnavailable', { count: summary.unavailable })}</span>}
        <span>{t('kpiChipPending', { count: summary.pending })}</span>
      </div>
    </article>
    <article className="customer-portal__kpi-card">
      <h2>{t('kpiMoneyHeading')}</h2>
      <dl className="customer-portal__kpi-money">
        <div><dt>{t('kpiPlannedLabel')}</dt><dd className="ui-mono">{money(summary.plannedMinor)}</dd></div>
        <div><dt>{t('kpiActualLabel')}</dt><dd className="ui-mono">{money(summary.actualMinor)}</dd></div>
      </dl>
      <small className="ui-num">
        {summary.plannedUnknown > 0 ? t('kpiPlannedUnknown', { count: summary.plannedUnknown }) : t('kpiPlannedFormula')}
        {summary.actualUnknown > 0 ? ` · ${t('kpiActualUnknown', { count: summary.actualUnknown })}` : ''}
      </small>
    </article>
  </section>;
}

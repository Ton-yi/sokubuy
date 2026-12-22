import type { EventPriorityMode, ResolvedPriorityDisplayStyle } from '../domain/priority.ts';
import { PriorityDisplayStyleProvider } from '../lib/priority-display-style.ts';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, Eye, EyeOff, Link2, ListTodo, MoreHorizontal, Plus, ReceiptText, RotateCw, Search, SlidersHorizontal, Tag, Trash2, X } from 'lucide-react';
import { useTasksMessages } from '../i18n/tasks.ts';
import { createCustomerPortalLink, CustomerPortalAccessError, CustomerPortalConflictError, CustomerPortalLockedError, loadCustomerPortalLinks, portalEventKindLabel, revokeCustomerPortalLink, summarizePortalFieldPolicy, type CustomerPortalCustomerRow, type CustomerPortalLinkSummary, type CustomerPortalLinksResponse, summarizePortalChatPermissions, type CustomerPortalProfile, type CustomerPortalTypedIntakeLinkSummary } from '../lib/customer-portal.ts';
import { buildCustomerPortalIntakeUrl } from '../lib/customer-portal-intake.ts';
import type { ProfileChange } from './PortalPolicyPresetBar.tsx';
import { CustomerPortalIntakeManager } from './CustomerPortalIntakeManager.tsx';
import { normalizeCustomerName } from '../lib/customer-selection-memory.ts';
import type { TaskManagementScope } from '../lib/task-management.ts';
import { Button, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, SegmentedControl, SegmentedControlItem, Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/index.ts';
import './customer-portal-links.css';
import { getAccessLabels, errorMessage, DAY_MS, formatTime, readPortalLinkToken, FIELD_TEMPORARY_SOURCE, buildPortalUrlSafe, displayCustomerName, copyTextToClipboard, isTerminalManagerRejection, DEFAULT_EVENT_SETTINGS, buildPortalListRows, isExpiringWithinDays, matchesPortalRow, getEventStatusLabels, eventDetailSummary, type NormalCustomerEntry, type ConfirmTarget, type ConfirmOutcome, type PageTab, type StatusFilter, type FeedbackBanner, type PortalListRow } from './customer-portal-links/model.ts';
import { LinkOverrideBadges } from './customer-portal-links/controls.tsx';
import { accessSummary, realtimeSummary, daysSummary, type LinkEditorProps } from './customer-portal-links/rule-model.tsx';
import { GenerateDialog } from './customer-portal-links/GenerateDialog.tsx';
import { RenameCustomerDialog, ConfirmDialog, SettingsDialog, EditIntakeDialog } from './customer-portal-links/dialogs.tsx';
import { EventSettingsPanel } from './customer-portal-links/EventSettingsPanel.tsx';
export { parseIntakeChildExpiryDays, initialIntakeFormRules, applyProfileToIntakeFormRules, isIntakeFormPureInherit, buildIntakeSubmitPayload } from './customer-portal-links/intake-rules.ts';
export type { IntakeFormRules } from './customer-portal-links/intake-rules.ts';
export { policyForSubmit, FieldPolicyEditor } from './customer-portal-links/FieldPolicyEditor.tsx';
export { LinkOverrideBadges } from './customer-portal-links/controls.tsx';
export { readPortalLinkToken, buildPortalListRows, matchesPortalRow, eventDetailSummary } from './customer-portal-links/model.ts';
export type { PortalListRow } from './customer-portal-links/model.ts';

export type CustomerPortalLinksPageProps = {
  eventPriorityMode?: EventPriorityMode;
  eventPriorityDisplayStyle?: ResolvedPriorityDisplayStyle;
  scope: TaskManagementScope;
  eventName: string;
  eventStatus?: string;
  onOpenTasks?: () => void;
  onOpenReconciliation?: () => void;
};

/** Primary identity status shown next to the customer name (layer 1 of the link card). */
type PortalRowStatus = 'editable' | 'read_only' | 'expired' | 'expiring' | 'none' | 'legacy' | 'orphan' | 'muted';

function PortalStatusBadge({ status, children }: { status: PortalRowStatus; children: ReactNode }) {
  return (
    <span className="portal-page__status-badge" data-status={status}>
      <i className="portal-page__status-dot" aria-hidden="true" />
      {children}
    </span>
  );
}

export default function CustomerPortalLinksPage({
  scope,
  eventName,
  eventStatus,
  eventPriorityMode = 'three_tier',
  eventPriorityDisplayStyle,
  onOpenTasks,
  onOpenReconciliation,
}: CustomerPortalLinksPageProps) {
  const { locale, t } = useTasksMessages();
  const accessLabels = getAccessLabels(locale);
  const eventStatusLabels = getEventStatusLabels(locale);
  const { client, teamId, eventId, userId } = scope;
  const stableScope = useMemo<TaskManagementScope>(
    () => ({ client, teamId, eventId, userId }),
    [client, teamId, eventId, userId],
  );

  const [data, setData] = useState<CustomerPortalLinksResponse>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState<PageTab>('list');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const [issuedTokensByLinkId, setIssuedTokensByLinkId] = useState<Record<string, string>>({});
  const [expandedLinkIds, setExpandedLinkIds] = useState<Set<string>>(() => new Set());
  const [highlightedLinkId, setHighlightedLinkId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyFailedKey, setCopyFailedKey] = useState<string | null>(null);

  const [generateOpen, setGenerateOpen] = useState(false);
  const [generateInitialSource, setGenerateInitialSource] = useState<'existing' | 'new' | 'intake' | undefined>();
  const [preselectCustomerId, setPreselectCustomerId] = useState<string>();
  const [renaming, setRenaming] = useState<CustomerPortalCustomerRow | null>(null);
  const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
  const [editing, setEditing] = useState<CustomerPortalLinkSummary | null>(null);
  const [editingIntake, setEditingIntake] = useState<CustomerPortalTypedIntakeLinkSummary | null>(null);
  const [banner, setBanner] = useState<FeedbackBanner | null>(null);
  const [conflictNotice, setConflictNotice] = useState('');

  // Stage 8E-3 settings & profiles UI state
  const [settingsDirty, setSettingsDirty] = useState(false);
  const listRequest = useRef<AbortController>(undefined);
  const mutation = useRef<AbortController>(undefined);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const codeRefs = useRef<Map<string, HTMLElement>>(new Map());
  const bannerCodeRef = useRef<HTMLElement>(null);

  const refresh = useCallback(async () => {
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setLoading(true);
    try {
      const next = await loadCustomerPortalLinks(stableScope, controller.signal);
      if (controller.signal.aborted) return;
      const unrevokedIds = new Set(
        next.links.filter(link => link.status !== 'revoked').map(link => link.linkId),
      );
      setIssuedTokensByLinkId(previous => {
        const keys = Object.keys(previous);
        if (keys.every(id => unrevokedIds.has(id))) return previous;
        const pruned: Record<string, string> = {};
        for (const id of keys) {
          if (unrevokedIds.has(id)) pruned[id] = previous[id]!;
        }
        return pruned;
      });
      setData(next);
      setLoadError('');
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (cause instanceof CustomerPortalAccessError) {
          setData(undefined);
          setIssuedTokensByLinkId({});
          setExpandedLinkIds(new Set());
          setHighlightedLinkId(null);
          setBanner(null);
        }
        setLoadError(errorMessage(cause, t('cplLoadError')));
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [stableScope, t]);

  useEffect(() => {
    void refresh();
    return () => {
      listRequest.current?.abort();
      mutation.current?.abort();
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, [refresh]);

  useEffect(() => {
    const onFocus = () => {
      if (
        document.visibilityState === 'visible' &&
        !generateOpen &&
        !renaming &&
        !confirm &&
        !editing &&
        !editingIntake &&
        !settingsDirty
      ) {
        void refresh();
      }
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onFocus);
    };
  }, [refresh, generateOpen, renaming, confirm, editing, editingIntake, settingsDirty]);

  const eventSettings = data?.eventSettings ?? DEFAULT_EVENT_SETTINGS;
  const profiles = data?.profiles ?? [];
  const supportsStage8fControls = Boolean(data?.supportsStage8fControls);
  const supportsStage8mControls = Boolean(data?.supportsStage8mControls);
  const supportsPriorityControls = Boolean(data?.supportsPriorityControls);
  const effectiveEventPriorityMode: EventPriorityMode = data?.eventPriorityMode ?? eventPriorityMode;

  const onProfileChange: ProfileChange = (id, saved) => {
    listRequest.current?.abort();
    setLoading(false);
    setData(previous => {
      if (!previous) return previous;
      const order = (a: CustomerPortalProfile, b: CustomerPortalProfile) => Number(b.isDefault) - Number(a.isDefault)
        || b.updatedAt.localeCompare(a.updatedAt) || a.profileId.localeCompare(b.profileId);
      const savedWithSource = saved ? { ...saved, sourceEventId: saved.sourceEventId ?? scope.eventId } : null;
      const next = previous.profiles.filter(profile => profile.profileId !== id);
      if (savedWithSource) next.push(savedWithSource);
      next.sort(order);
      if (!previous.teamProfiles) return { ...previous, profiles: next };
      const nextTeam = previous.teamProfiles.filter(profile => profile.profileId !== id);
      if (savedWithSource) nextTeam.push(savedWithSource);
      nextTeam.sort(order);
      return { ...previous, profiles: next, teamProfiles: nextTeam };
    });
  };

  // Defensively exclude field temporary additions from normal customer rows & GenerateDialog
  const eligibleCustomers = useMemo<CustomerPortalCustomerRow[]>(
    () => (data?.customers ?? []).filter(customer => customer.sourceSystem !== FIELD_TEMPORARY_SOURCE),
    [data],
  );

  const eventCustomerIds = useMemo(() => new Set([
    ...eligibleCustomers.filter(customer => customer.taskCount > 0).map(customer => customer.customerId),
    ...(data?.links ?? []).map(link => link.customerId),
  ]), [data, eligibleCustomers]);
  const renameCandidates = useMemo(() => [...new Set(eligibleCustomers
    .filter(customer => customer.customerId !== renaming?.customerId && eventCustomerIds.has(customer.customerId))
    .map(customer => normalizeCustomerName(customer.customerName)).filter(Boolean))], [eligibleCustomers, eventCustomerIds, renaming]);

  const normalEntries = useMemo<NormalCustomerEntry[]>(
    () =>
      eligibleCustomers.map(customer => ({
        customer,
        link: customer.activeLink && customer.activeLink.status !== 'revoked' ? customer.activeLink : null,
      })),
    [eligibleCustomers],
  );

  const allRows = useMemo<PortalListRow[]>(
    () => buildPortalListRows(data, issuedTokensByLinkId),
    [data, issuedTokensByLinkId],
  );

  const counts = useMemo(() => {
    let activeCount = 0;
    let editableActiveCount = 0;
    let readOnlyActiveCount = 0;
    let expiredCount = 0;
    let expiringSoonCount = 0;
    let unlinkedCount = 0;
    let linkedCustomerCount = 0;
    let legacyCount = 0;
    let orphanCount = 0;

    for (const row of allRows) {
      if (row.variant === 'orphan') {
        orphanCount += 1;
        continue;
      }
      if (row.variant === 'none') {
        unlinkedCount += 1;
        continue;
      }
      linkedCustomerCount += 1;
      if (row.variant === 'legacy') legacyCount += 1;
      if (row.link.status === 'active') {
        activeCount += 1;
        if (row.link.accessMode === 'editable') editableActiveCount += 1;
        else readOnlyActiveCount += 1;
        if (isExpiringWithinDays(row.link.expiresAt)) expiringSoonCount += 1;
      } else if (row.link.status === 'expired') {
        expiredCount += 1;
      }
    }

    const totalCustomerCount = eligibleCustomers.length;
    const coveragePercent = totalCustomerCount > 0 ? Math.round((linkedCustomerCount / totalCustomerCount) * 100) : 0;
    const totalTaskCount = eligibleCustomers.reduce((sum, customer) => sum + customer.taskCount, 0);
    const recordedTaskCount = eligibleCustomers.reduce((sum, customer) => sum + customer.recordedCount, 0);
    const taskPercent = totalTaskCount > 0 ? Math.round((recordedTaskCount / totalTaskCount) * 100) : 0;

    const sevenDaysAgo = Date.now() - 7 * DAY_MS;
    const recentCustomerEvents = (data?.recentEvents ?? []).filter(
      event => event.actorKind === 'customer_portal' && Date.parse(event.occurredAt) >= sevenDaysAgo,
    );
    const recentUniqueCustomers = new Set(recentCustomerEvents.map(event => event.customerId)).size;

    return {
      activeCount,
      editableActiveCount,
      readOnlyActiveCount,
      expiredCount,
      expiringSoonCount,
      unlinkedCount,
      linkedCustomerCount,
      totalCustomerCount,
      coveragePercent,
      legacyCount,
      orphanCount,
      totalTaskCount,
      recordedTaskCount,
      taskPercent,
      recentCustomerEventsCount: recentCustomerEvents.length,
      recentUniqueCustomers,
    };
  }, [allRows, eligibleCustomers, data]);

  // Reset dynamic filter tab if its rows disappear (e.g., after revoking the last orphan link or rotating the last legacy link)
  useEffect(() => {
    if (statusFilter === 'legacy' && counts.legacyCount === 0) setStatusFilter('all');
    if (statusFilter === 'orphan' && counts.orphanCount === 0) setStatusFilter('all');
  }, [statusFilter, counts.legacyCount, counts.orphanCount]);

  const displayedRows = useMemo(() => {
    return allRows.filter(row => {
      if (statusFilter === 'active' && (row.variant === 'none' || row.variant === 'orphan' || row.link.status !== 'active')) {
        return false;
      }
      if (statusFilter === 'none' && row.variant !== 'none') return false;
      if (statusFilter === 'expired' && (row.variant === 'none' || row.variant === 'orphan' || row.link.status !== 'expired')) {
        return false;
      }
      if (statusFilter === 'legacy' && row.variant !== 'legacy') return false;
      if (statusFilter === 'orphan' && row.variant !== 'orphan') return false;
      return matchesPortalRow(row, searchQuery);
    });
  }, [allRows, statusFilter, searchQuery]);

  const revokedLinks = useMemo(
    () =>
      (data?.links ?? [])
        .filter(link => link.status === 'revoked')
        .sort((a, b) => (b.revokedAt ?? '').localeCompare(a.revokedAt ?? '')),
    [data],
  );

  const bannerFullUrl = useMemo(() => {
    if (!banner?.linkId) return null;
    const matchingRow = allRows.find(
      row => row.variant === 'hasToken' && row.link.linkId === banner.linkId,
    );
    if (matchingRow && matchingRow.variant === 'hasToken') return matchingRow.fullUrl;
    if (!data) {
      const cachedToken = issuedTokensByLinkId[banner.linkId];
      return cachedToken ? buildPortalUrlSafe(cachedToken) : null;
    }
    return null;
  }, [banner, allRows, data, issuedTokensByLinkId]);

  const hasActiveFilters = Boolean(searchQuery.trim() || statusFilter !== 'all');
  const resolvedEventStatus = eventStatus ?? data?.eventStatus;

  function toggleExpanded(linkId: string) {
    setExpandedLinkIds(previous => {
      const next = new Set(previous);
      if (next.has(linkId)) next.delete(linkId);
      else next.add(linkId);
      return next;
    });
  }

  async function handleCopyUrl(copyId: string, linkId: string | null, url: string | null) {
    if (!url) return;
    const ok = await copyTextToClipboard(url);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    if (ok) {
      setCopyFailedKey(null);
      setCopiedKey(copyId);
      copyTimer.current = setTimeout(() => {
        setCopiedKey(current => (current === copyId ? null : current));
      }, 2200);
      return;
    }
    setCopiedKey(null);
    setCopyFailedKey(copyId);
    if (!linkId) {
      window.requestAnimationFrame(() => {
        const codeEl = bannerCodeRef.current;
        if (!codeEl) return;
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(codeEl);
        selection?.removeAllRanges();
        selection?.addRange(range);
      });
      return;
    }
    setExpandedLinkIds(previous => new Set(previous).add(linkId));
    window.requestAnimationFrame(() => {
      const codeEl = codeRefs.current.get(linkId);
      if (!codeEl) return;
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(codeEl);
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
  }

  function openGenerateDialog(customerId?: string, initialSource?: 'existing' | 'new' | 'intake') {
    setConflictNotice('');
    setPreselectCustomerId(customerId);
    setGenerateInitialSource(initialSource);
    setGenerateOpen(true);
  }

  function recordIssuedLink(
    token: string | null,
    link: CustomerPortalLinkSummary,
    rotated: boolean,
    revokedOldLinkId?: string,
  ) {
    const resolved = token ?? readPortalLinkToken(link);
    setIssuedTokensByLinkId(previous => {
      const next = { ...previous };
      if (revokedOldLinkId) delete next[revokedOldLinkId];
      if (resolved) next[link.linkId] = resolved;
      return next;
    });
    setData(previous => {
      if (!previous) return previous;
      const hasCustomer = previous.customers.some(c => c.customerId === link.customerId);
      const customers = hasCustomer
        ? previous.customers.map(c =>
            c.customerId === link.customerId ? { ...c, activeLink: link } : c,
          )
        : [
            ...previous.customers,
            {
              customerId: link.customerId,
              customerName: link.customerName,
              sourceSystem: 'stallrun.task-entry',
              taskCount: 0,
              recordedCount: 0,
              activeLink: link,
            },
          ];
      const filteredLinks = previous.links.filter(item => item.linkId !== link.linkId);
      const links = [
        link,
        ...filteredLinks.map(item =>
          revokedOldLinkId && item.linkId === revokedOldLinkId
            ? { ...item, status: 'revoked' as const, revokedAt: item.revokedAt ?? new Date().toISOString() }
            : item,
        ),
      ];
      return { ...previous, customers, links };
    });
    setExpandedLinkIds(previous => {
      const next = new Set(previous);
      if (revokedOldLinkId) next.delete(revokedOldLinkId);
      next.add(link.linkId);
      return next;
    });
    setHighlightedLinkId(link.linkId);
    setConflictNotice('');
    setTab('list');
    setSearchQuery('');
    setStatusFilter('all');
    const customerLabel = displayCustomerName(link.customerName, locale);
    setBanner({
      tone: 'ok',
      message: rotated
        ? t('cplRotatedNotice', { name: customerLabel })
        : t('cplCreatedNotice', { name: customerLabel }),
      linkId: link.linkId,
      customerName: customerLabel,
    });
    void refresh();
  }

  const eventStartsAt: string | null = data?.eventStartsAt ?? null;
  const eventEndsAt: string | null = data?.eventEndsAt ?? null;
  const eventDays: readonly string[] = data?.eventDays ?? [];
  const eventStartDate: string | null = eventDays.length > 0 ? eventDays[0] : eventStartsAt;
  const eventEndDate: string | null = eventDays.length > 0 ? eventDays[eventDays.length - 1] : eventEndsAt;
  const supportsPortalV050Controls = Boolean(data?.supportsPortalV050Controls);
  const teamProfiles: readonly CustomerPortalProfile[] = data?.teamProfiles?.length ? data.teamProfiles : profiles;
  const supportsIntakeUntilEventEnd = Boolean(data?.supportsIntakeUntilEventEnd);
  const supportsPublicIntake = Boolean(data?.supportsPublicIntake);
  const supportsProductQuickPresets = Boolean(data?.supportsProductQuickPresets);
  const eventClosedForIntake = resolvedEventStatus === 'closed' || resolvedEventStatus === 'archived';

  const editorContext: LinkEditorProps = { scope: stableScope, eventSettings, profiles, teamProfiles, chatRooms: data?.chatRooms ?? [],
    supportsStage8fControls, supportsStage8mControls, supportsPriorityControls, supportsProductQuickPresets, eventPriorityMode: effectiveEventPriorityMode,
    supportsPublicIntake, eventStartsAt, eventEndsAt, eventDays, eventStartDate, eventEndDate, supportsPortalV050Controls,
    supportsIntakeUntilEventEnd, eventClosed: eventClosedForIntake,
    onProfileChange, onRefresh: () => void refresh() };

  function openSettings(link: CustomerPortalLinkSummary) {
    setConflictNotice('');
    setEditing(link);
  }

  async function runConfirm(
    target: ConfirmTarget,
    opId: string,
    expiresAt: string | null,
  ): Promise<ConfirmOutcome> {
    mutation.current?.abort();
    const controller = new AbortController();
    mutation.current = controller;
    try {
      if (target.kind === 'rotate') {
        const result = await createCustomerPortalLink(
          stableScope,
          {
            customerId: target.link.customerId,
            accessMode: target.link.accessMode,
            expiresAt,
            rotate: true,
            expectedLinkId: target.link.linkId,
            expectedRevision: target.link.revision,
          },
          opId,
          controller.signal,
        );
        if (controller.signal.aborted) return { ok: false, message: '', terminal: false };
        const resolvedToken = result.token ?? readPortalLinkToken(result.link);
        if (result.duplicate && !resolvedToken) {
          setBanner({
            tone: 'info',
            message: t('cplRotatedAlreadyNotice', { name: displayCustomerName(target.link.customerName, locale) }),
          });
          void refresh();
          return { ok: true };
        }
        recordIssuedLink(resolvedToken, result.link, true, target.link.linkId);
        return { ok: true };
      }

      await revokeCustomerPortalLink(
        stableScope,
        { linkId: target.link.linkId, expectedRevision: target.link.revision },
        opId,
        controller.signal,
      );
      if (controller.signal.aborted) return { ok: false, message: '', terminal: false };
      setIssuedTokensByLinkId(previous => {
        if (!(target.link.linkId in previous)) return previous;
        const next = { ...previous };
        delete next[target.link.linkId];
        return next;
      });
      setExpandedLinkIds(previous => {
        if (!previous.has(target.link.linkId)) return previous;
        const next = new Set(previous);
        next.delete(target.link.linkId);
        return next;
      });
      if (highlightedLinkId === target.link.linkId) setHighlightedLinkId(null);
      setConflictNotice('');
      setBanner({
        tone: 'info',
        message: t('cplRevokedNotice', { name: displayCustomerName(target.link.customerName, locale) }),
      });
      void refresh();
      return { ok: true };
    } catch (cause) {
      if (controller.signal.aborted) return { ok: false, message: '', terminal: false };
      if (cause instanceof CustomerPortalConflictError || cause instanceof CustomerPortalLockedError) {
        setBanner(null);
        setConflictNotice(errorMessage(cause, t('cplStateChangedError')));
        setConfirm(null);
        void refresh();
        return { ok: false, message: '', terminal: true };
      }
      return {
        ok: false,
        message: errorMessage(cause, t('cplOpFailedError')),
        terminal: isTerminalManagerRejection(cause),
      };
    } finally {
      if (mutation.current === controller) mutation.current = undefined;
    }
  }

  return (
    <PriorityDisplayStyleProvider mode={eventPriorityMode} style={data?.priorityDisplayStyle ?? eventPriorityDisplayStyle}>
    <section
      data-ui-root=""
      data-ui-scene="crisp"
      className="portal-page"
      aria-label={t('cplWorkspaceAria')}
    >
      {/* A. Unified Workspace Page Header */}
      <header className="portal-page__header">
        <div className="portal-page__header-lead">
          <div className="portal-page__eyebrow-row">
            <p className="portal-page__eyebrow">{eventName}</p>
            {resolvedEventStatus && (
              <span className="portal-page__event-pill" data-status={resolvedEventStatus}>
                {eventStatusLabels[resolvedEventStatus] ?? resolvedEventStatus}
              </span>
            )}
          </div>
          <h1>{t('cplPageTitle')}</h1>
          <p className="portal-page__subtitle">
            {t('cplPageSubtitle')}
          </p>
        </div>

        <div className="portal-page__header-actions">
          {onOpenTasks && (
            <Button variant="ghost" size="sm" scene="crisp" onClick={onOpenTasks}>
              <ListTodo size={14} aria-hidden="true" />
              {t('cplBtnTaskManage')}
            </Button>
          )}
          {onOpenReconciliation && (
            <Button variant="ghost" size="sm" scene="crisp" onClick={onOpenReconciliation}>
              <ReceiptText size={14} aria-hidden="true" />
              {t('cplBtnReconcile')}
            </Button>
          )}
          <Button variant="secondary" size="sm" scene="crisp" loading={loading} onClick={() => void refresh()}>
            <RotateCw size={14} aria-hidden="true" />
            {t('commonRefresh')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            scene="crisp"
            disabled={!data}
            onClick={() => openGenerateDialog(undefined, tab === 'intake' && supportsPublicIntake ? 'intake' : undefined)}
          >
            <Plus size={15} aria-hidden="true" />
            {t('cplBtnNewLink')}
          </Button>
        </div>
      </header>

      {/* Alerts & Feedback Banners */}
      {loadError && (
        <div className="portal-page__error portal-page__error-row" role="alert">
          <span>{loadError}</span>
          <Button variant="ghost" size="sm" scene="crisp" onClick={() => void refresh()}>
            {t('commonRetry')}
          </Button>
        </div>
      )}

      {conflictNotice && (
        <div className="portal-page__error portal-page__error-row" role="alert">
          <span>{conflictNotice}</span>
          <Button variant="ghost" size="sm" scene="crisp" onClick={() => setConflictNotice('')}>
            {t('cplBtnGotIt')}
          </Button>
        </div>
      )}

      {banner && (
        <div className="portal-page__banner" data-tone={banner.tone} role="status">
          <div className="portal-page__banner-main">
            <span className="portal-page__banner-text">{banner.message}</span>
            {banner.copyUrl && banner.copyKey && copyFailedKey === banner.copyKey && (
              <div className="portal-page__banner-fallback">
                <code ref={bannerCodeRef} className="portal-page__url-code ui-mono" tabIndex={0}>
                  {banner.copyUrl}
                </code>
                <small className="portal-page__hint">
                  {t('cplManualCopyBanner')}
                </small>
              </div>
            )}
          </div>
          <div className="portal-page__banner-actions">
            {banner.copyUrl && banner.copyKey ? (
              <Button
                variant="secondary"
                size="sm"
                scene="crisp"
                className={copiedKey === banner.copyKey ? 'portal-page__copy-btn--ok' : undefined}
                onClick={() => void handleCopyUrl(banner.copyKey!, banner.linkId ?? null, banner.copyUrl!)}
              >
                {copiedKey === banner.copyKey ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Copy size={14} aria-hidden="true" />
                )}
                {copiedKey === banner.copyKey ? t('commonCopied') : (banner.copyLabel ?? t('cplCopyLink'))}
              </Button>
            ) : banner.linkId && bannerFullUrl && (
              <Button
                variant="secondary"
                size="sm"
                scene="crisp"
                className={copiedKey === `banner:${banner.linkId}` ? 'portal-page__copy-btn--ok' : undefined}
                onClick={() => void handleCopyUrl(`banner:${banner.linkId!}`, banner.linkId!, bannerFullUrl)}
              >
                {copiedKey === `banner:${banner.linkId}` ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Copy size={14} aria-hidden="true" />
                )}
                {copiedKey === `banner:${banner.linkId}` ? t('commonCopied') : t('cplCopyLink')}
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              scene="crisp"
              className="size-7"
              aria-label={t('recMobCloseNoticeAria')}
              onClick={() => setBanner(null)}
            >
              <X size={14} aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}

      {/* B. 4-Card KPI Summary Strip */}
      {data && (
        <dl className="portal-page__kpi-grid" aria-label={t('cplOverviewAria')}>
          <div className="portal-page__kpi-card">
            <dt>
              <span>{t('cplActiveLinksHeading')}</span>
              <span className="portal-page__kpi-tag" data-warn={counts.expiringSoonCount > 0 || undefined}>
                <i className="portal-page__kpi-dot" aria-hidden="true" />
                {counts.expiringSoonCount > 0 ? t('cplExpiringSoonCount', { count: counts.expiringSoonCount }) : t('cplCrossDayCommon')}
              </span>
            </dt>
            <dd className="ui-num">
              <strong>{counts.activeCount}</strong>
              <span>{t('cplValidCountUnit')}</span>
            </dd>
            <small className="ui-num">
              {t('cplEditableReadonlyMeta', { editable: counts.editableActiveCount, readonly: counts.readOnlyActiveCount })}
              {counts.expiredCount > 0 ? t('cplExpiredMetaSuffix', { count: counts.expiredCount }) : ''}
            </small>
          </div>

          <div className="portal-page__kpi-card">
            <dt>
              <span>{t('cplCustomerCoverageHeading')}</span>
              <span className="ui-num">{counts.coveragePercent}%</span>
            </dt>
            <dd className="ui-num">
              <strong>{counts.linkedCustomerCount}</strong>
              <span>/ {counts.totalCustomerCount} {t('cplCustomersUnit')}</span>
            </dd>
            <div className="portal-page__kpi-bar" aria-hidden="true">
              <span style={{ width: `${counts.coveragePercent}%` }} />
            </div>
            <small className="ui-num">
              {t('cplPendingGenerateMeta', { count: counts.unlinkedCount })}
              {counts.legacyCount > 0 ? t('cplLegacyRotateSuffix', { count: counts.legacyCount }) : ''}
            </small>
          </div>

          <div className="portal-page__kpi-card">
            <dt>
              <span>{t('cplLinkedDemandsHeading')}</span>
              <span className="ui-num">{t('cplRecordedPercent', { pct: counts.taskPercent })}</span>
            </dt>
            <dd className="ui-num">
              <strong>{counts.totalTaskCount}</strong>
              <span>{t('cplDemandsUnit')}</span>
            </dd>
            <div className="portal-page__kpi-bar" aria-hidden="true">
              <span style={{ width: `${counts.taskPercent}%` }} />
            </div>
            <small className="ui-num">
              {t('cplRecordedPendingMeta', { recorded: counts.recordedTaskCount, pending: Math.max(0, counts.totalTaskCount - counts.recordedTaskCount) })}
            </small>
          </div>

          <div className="portal-page__kpi-card">
            <dt>
              <span>{t('cplRecentActivityHeading')}</span>
              <span>{t('cplRecent7dSubtitle')}</span>
            </dt>
            <dd className="ui-num">
              <strong>{counts.recentCustomerEventsCount}</strong>
              <span>{t('cplRecentEventsUnit')}</span>
            </dd>
            <small className="ui-num">
              {t('cplActiveCustomersAuditMeta', { customers: counts.recentUniqueCustomers, logs: data.recentEvents.length })}
            </small>
          </div>
        </dl>
      )}

      {/* C. Sub-Navigation Tabs + Toolbar + Lists + Default Settings */}
      <Tabs value={tab} onValueChange={value => setTab(value as PageTab)} scene="crisp" className="portal-page__tabs">
        <div className="portal-page__subnav-row">
          <TabsList variant="underline" aria-label={t('cplViewSwitchAria')}>
            <TabsTrigger value="list">
              {t('cplTabLinks')}
              {data && <span className="portal-page__tab-badge ui-num">{allRows.length}</span>}
            </TabsTrigger>
            {data?.supportsPublicIntake && (
              <TabsTrigger value="intake">
                {t('cplTabIntake')}
                <span className="portal-page__tab-badge ui-num">
                  {(data.intakeLinks ?? []).filter(l => l.status !== 'revoked').length}
                </span>
                {(data.intakeLinks ?? []).some(l => l.status === 'full' || l.status === 'visit_limit_reached') && (
                  <span className="portal-page__tab-dot" aria-label={t('cplIntakeCappedTitle')} />
                )}
              </TabsTrigger>
            )}
            <TabsTrigger value="history">
              {t('cplTabAudit')}
              {Boolean(data?.recentEvents.length) && (
                <span className="portal-page__tab-badge ui-num">{data!.recentEvents.length}</span>
              )}
            </TabsTrigger>
            <TabsTrigger value="settings">
              {t('cplTabSettings')}
              {settingsDirty && <span className="portal-page__tab-dot" aria-label={t('cplUnsavedDotTitle')} />}
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="list" className="portal-page__tab-panel">
          {data && <div className="portal-page__event-preset-ribbon" data-tone={eventSettings.configured && !settingsDirty ? 'synced' : 'dirty'}>
            <strong className="portal-page__event-preset-ribbon-title">{t('cplEventDefaultBadge')}</strong>
            <span className="portal-page__event-preset-ribbon-summary">{[
              accessSummary(eventSettings.defaultAccessMode, locale), daysSummary(eventSettings.defaultExpiryDays, locale),
              supportsStage8fControls && realtimeSummary(eventSettings.allowRealtimeImport, eventSettings.cutoffLocked, locale),
              summarizePortalFieldPolicy(eventSettings.fieldPolicy, effectiveEventPriorityMode, { showProductQuickPresets: eventSettings.showProductQuickPresets }), eventSettings.notice.enabled ? t('cplNoticeOnBadge') : t('cplNoticeOffBadge'),
            ].filter(Boolean).join(' · ')}</span>
            {data.chatRooms.length > 0 && <span className="portal-page__event-preset-ribbon-chat">{t('cplChatPrefix')}{summarizePortalChatPermissions(eventSettings.defaultChatPermissions, data.chatRooms)}</span>}
            <button type="button" className="portal-page__event-preset-ribbon-jump" onClick={() => setTab('settings')}>{t('cplEditDefaultRulesLink')}</button>
          </div>}
          {!data && loading ? (
            <div className="portal-page__surface portal-page__empty" role="status">
              {t('cplLoadingLinks')}
            </div>
          ) : !data ? null : allRows.length === 0 ? (
            <div className="portal-page__surface portal-page__empty">
              <p>{t('cplEmptyLinks')}</p>
              <Button variant="primary" size="sm" scene="crisp" onClick={() => openGenerateDialog()}>
                <Plus size={14} aria-hidden="true" />
                {t('cplBtnNewLink')}
              </Button>
            </div>
          ) : (
            <>
              <div className="portal-page__toolbar-card">
                <div className="portal-page__search">
                  <Search size={15} aria-hidden="true" />
                  <input
                    type="search"
                    value={searchQuery}
                    placeholder={t('cplSearchPlaceholder')}
                    aria-label={t('cplSearchAria')}
                    onChange={event => setSearchQuery(event.currentTarget.value)}
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="portal-page__search-clear"
                      aria-label={t('tmFiltClearSearchAria')}
                      onClick={() => setSearchQuery('')}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  )}
                </div>

                <div className="portal-page__filter-controls">
                  <div className="portal-page__segmented-scroll">
                    <SegmentedControl<StatusFilter>
                      aria-label={t('cplFilterStatusAria')}
                      size="sm"
                      scene="crisp"
                      value={statusFilter}
                      onValueChange={setStatusFilter}
                    >
                      <SegmentedControlItem value="all">{t('cplFilterAll', { count: allRows.length })}</SegmentedControlItem>
                      <SegmentedControlItem value="active">{t('cplFilterActive', { count: counts.activeCount })}</SegmentedControlItem>
                      <SegmentedControlItem value="none">{t('cplFilterMissing', { count: counts.unlinkedCount })}</SegmentedControlItem>
                      <SegmentedControlItem value="expired">{t('cplFilterExpired', { count: counts.expiredCount })}</SegmentedControlItem>
                      {counts.legacyCount > 0 && (
                        <SegmentedControlItem value="legacy">{t('cplFilterLegacy', { count: counts.legacyCount })}</SegmentedControlItem>
                      )}
                      {counts.orphanCount > 0 && (
                        <SegmentedControlItem value="orphan">{t('cplFilterRevoked', { count: counts.orphanCount })}</SegmentedControlItem>
                      )}
                    </SegmentedControl>
                  </div>
                </div>
              </div>

              {displayedRows.length === 0 ? (
                <div className="portal-page__surface portal-page__empty">
                  <p>{t('cplNoMatches')}</p>
                  {hasActiveFilters && (
                    <Button
                      variant="tonal"
                      size="sm"
                      scene="crisp"
                      onClick={() => {
                        setSearchQuery('');
                        setStatusFilter('all');
                      }}
                    >
                      {t('cplClearFiltersBtn')}
                    </Button>
                  )}
                </div>
              ) : (
                <ul className="portal-page__list" role="list">
                  {displayedRows.map(row => {
                    if (row.variant === 'orphan') {
                      const { link } = row;
                      return (
                        <li key={row.key} className="portal-page__item" data-variant="orphan" data-state={link.status}>
                          <div className="portal-page__item-head">
                            <div className="portal-page__item-main">
                              <div className="portal-page__item-title">
                                <strong>{displayCustomerName(link.customerName, locale)}</strong>
                                <PortalStatusBadge status="orphan">{t('cplLegacyWalkinHeading')}</PortalStatusBadge>
                                {link.status === 'expired' && (
                                  <PortalStatusBadge status="muted">{t('cplExpiredBadge')}</PortalStatusBadge>
                                )}
                              </div>
                              <div className="portal-page__item-meta ui-num">
                                <span className="ui-mono">#portal=····{link.tokenHint}</span>
                                <span>{link.expiresAt ? t('cplValidUntil', { time: formatTime(link.expiresAt, locale) }) : t('cplNoExpiry')}</span>
                                <span>{link.lastAccessedAt ? t('cplLastAccessed', { time: formatTime(link.lastAccessedAt, locale) }) : t('cplNeverAccessed')}</span>
                              </div>
                              <p className="portal-page__orphan-note">
                                {t('cplWalkinUnsupportedHint')}
                              </p>
                            </div>
                            <div className="portal-page__item-actions">
                              <Button
                                variant="danger"
                                size="sm"
                                scene="crisp"
                                onClick={() => {
                                  setConflictNotice('');
                                  setConfirm({ kind: 'revoke', link, isOrphan: true });
                                }}
                              >
                                <Trash2 size={14} aria-hidden="true" />
                                {t('cplRevokeLinkBtn')}
                              </Button>
                            </div>
                          </div>
                        </li>
                      );
                    }

                    if (row.variant === 'none') {
                      const { customer } = row;
                      return (
                        <li key={row.key} className="portal-page__item" data-variant="none">
                          <div className="portal-page__item-head">
                            <div className="portal-page__item-main">
                              <div className="portal-page__item-title">
                                <strong>{displayCustomerName(customer.customerName, locale)}</strong>
                                <PortalStatusBadge status="none">{t('cplNotGeneratedBadge')}</PortalStatusBadge>
                              </div>
                              <div className="portal-page__item-meta ui-num">
                                <span>
                                  {customer.taskCount === 0
                                    ? t('cplTeamCustomerNoDemand')
                                    : t('cplCustomerDemandProgress', { tasks: customer.taskCount, recorded: customer.recordedCount })}
                                </span>
                              </div>
                            </div>
                            <div className="portal-page__item-actions">
                              <Button
                                variant="secondary"
                                size="sm"
                                scene="crisp"
                                onClick={() => openGenerateDialog(customer.customerId)}
                              >
                                <Plus size={14} aria-hidden="true" />
                                {t('cplGenerateLinkBtn')}
                              </Button>
                              {eventCustomerIds.has(customer.customerId) && <Menu>
                                <MenuTrigger className="portal-page__menu-trigger" aria-label={t('cplMoreCustomerActionsAria')}><MoreHorizontal size={16} aria-hidden="true" /></MenuTrigger>
                                <MenuContent scene="crisp" align="end"><MenuItem onClick={() => setRenaming(customer)}>{t('cplRenameMergeBtn')}</MenuItem></MenuContent>
                              </Menu>}
                            </div>
                          </div>
                        </li>
                      );
                    }

                    const { customer, link } = row;
                    const isHighlighted = highlightedLinkId === link.linkId;
                    const isExpired = link.status === 'expired';
                    const expiringSoon = link.status === 'active' && isExpiringWithinDays(link.expiresAt);

                    const rowCopyKey = `row:${link.linkId}`;
                    const isCopied = copiedKey === rowCopyKey;
                    // Action hierarchy: one primary (copy, or regenerate for legacy links), settings as the
                    // secondary helper, and low-frequency / destructive actions tucked into the overflow menu.
                    const rowActions = <div className="portal-page__item-actions">
                      {row.variant === 'legacy'
                        ? <Button variant="tonal" size="sm" scene="crisp" className="portal-page__primary-action"
                            onClick={() => setConfirm({ kind: 'rotate', link })}>
                            <RotateCw size={14} aria-hidden="true" />{t('cplRegenerateBtn')}
                          </Button>
                        : <Button variant="tonal" size="sm" scene="crisp" disabled={!row.fullUrl}
                            className={isCopied ? 'portal-page__primary-action portal-page__copy-btn--ok' : 'portal-page__primary-action'}
                            onClick={() => void handleCopyUrl(rowCopyKey, link.linkId, row.fullUrl)}>
                            {isCopied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                            {isCopied ? t('commonCopied') : t('cplCopyLink')}
                          </Button>}
                      <Button variant="secondary" size="sm" scene="crisp" onClick={() => openSettings(link)}>
                        <SlidersHorizontal size={14} aria-hidden="true" />{t('cplAdjustSettingsBtn')}
                      </Button>
                      <Menu>
                        <MenuTrigger className="portal-page__menu-trigger" aria-label={t('cplMoreActionsPrefix') + customer.customerName}><MoreHorizontal size={16} aria-hidden="true" /></MenuTrigger>
                        <MenuContent scene="crisp" align="end">
                          {row.variant === 'hasToken' && row.fullUrl && <MenuItem onClick={() => window.open(row.fullUrl!, '_blank', 'noopener,noreferrer')}>
                            <ExternalLink size={14} />{t('cplOpenPreviewBtn')}</MenuItem>}
                          <MenuItem onClick={() => setRenaming(customer)}><Tag size={14} />{t('cplRenameMergeBtn')}</MenuItem>
                          <MenuSeparator />
                          <MenuItem onClick={() => setConfirm({ kind: 'rotate', link })}>{t('cplRegenerateLinkBtn')}</MenuItem>
                          <MenuItem tone="danger" onClick={() => setConfirm({ kind: 'revoke', link })}>{t('cplRevokeLinkBtn')}</MenuItem>
                        </MenuContent>
                      </Menu>
                    </div>;

                    // Layer 1: name + primary status. Layer 2: structured meta. Layer 3: override tags.
                    const rowMain = <div className="portal-page__item-main">
                      <div className="portal-page__item-title">
                        <strong>{displayCustomerName(customer.customerName, locale)}</strong>
                        {isExpired ? (
                          <>
                            <PortalStatusBadge status="expired">{t('cplExpiredBadge')}</PortalStatusBadge>
                            <PortalStatusBadge status="muted">{accessLabels[link.accessMode]}</PortalStatusBadge>
                          </>
                        ) : (
                          <PortalStatusBadge status={link.accessMode === 'editable' ? 'editable' : 'read_only'}>
                            {accessLabels[link.accessMode]}
                          </PortalStatusBadge>
                        )}
                        {expiringSoon && <PortalStatusBadge status="expiring">{t('cplExpiringSoonBadge')}</PortalStatusBadge>}
                        {row.variant === 'legacy' && <PortalStatusBadge status="legacy">{t('cplLegacyUpdateBadge')}</PortalStatusBadge>}
                      </div>
                      <div className="portal-page__item-meta ui-num">
                        <span>
                          {customer.taskCount === 0
                            ? t('cplNoDemandsInEvent')
                            : t('cplCustomerDemandProgress', { tasks: customer.taskCount, recorded: customer.recordedCount })}
                        </span>
                        <span data-warn={expiringSoon || isExpired || undefined}>
                          {link.expiresAt ? t('cplValidUntil', { time: formatTime(link.expiresAt, locale) }) : t('cplNoExpiry')}
                        </span>
                        <span>{link.lastAccessedAt ? t('cplLastAccessed', { time: formatTime(link.lastAccessedAt, locale) }) : t('cplNeverAccessed')}</span>
                        {link.lastEditedAt && <span>{t('cplLastUpdatedPrefix')} {formatTime(link.lastEditedAt, locale)}</span>}
                      </div>
                      <div className="portal-page__item-tags"><LinkOverrideBadges link={link} chatRooms={data.chatRooms} supportsStage8fControls={supportsStage8fControls} eventPriorityMode={effectiveEventPriorityMode} /></div>
                    </div>;

                    if (row.variant === 'legacy') {
                      return (
                        <li
                          key={row.key}
                          className="portal-page__item"
                          data-variant="legacy"
                          data-state={link.status}
                          data-access={link.accessMode}
                          data-expiring={expiringSoon || undefined}
                          data-highlighted={isHighlighted || undefined}
                        >
                          <div className="portal-page__item-head">
                            {rowMain}
                            {rowActions}
                          </div>

                          <div className="portal-page__legacy-strip">
                            <div className="portal-page__legacy-text">
                              <code className="portal-page__tail-pill ui-mono">#portal=····{link.tokenHint}</code>
                              <span>{t('cplLegacyNoCipherHint')}</span>
                            </div>
                          </div>
                        </li>
                      );
                    }

                    // Variant 1: `hasToken` — Anytime View & 1-Click Copy!
                    const isExpanded = expandedLinkIds.has(link.linkId);
                    const isCopyFailed = copyFailedKey === rowCopyKey;

                    return (
                      <li
                        key={row.key}
                        className="portal-page__item"
                        data-variant="hasToken"
                        data-state={link.status}
                        data-access={link.accessMode}
                        data-expiring={expiringSoon || undefined}
                        data-highlighted={isHighlighted || undefined}
                      >
                        <div className="portal-page__item-head">
                          {rowMain}
                          {rowActions}
                        </div>

                        <div className="portal-page__url-bar" data-expanded={isExpanded || undefined}>
                          <Link2 size={13} className="portal-page__url-icon" aria-hidden="true" />
                          <code
                            ref={el => {
                              if (el) codeRefs.current.set(link.linkId, el);
                              else codeRefs.current.delete(link.linkId);
                            }}
                            className="portal-page__url-code ui-mono"
                            tabIndex={isExpanded ? 0 : undefined}
                            aria-label={t('cplShareLinkInputAria', { name: displayCustomerName(customer.customerName, locale) })}
                          >
                            {isExpanded
                              ? (row.fullUrl ?? `#portal=${row.token}`)
                              : `#portal=····${link.tokenHint}`}
                          </code>

                          <div className="portal-page__url-actions">
                            <Button
                              variant="ghost"
                              size="sm"
                              scene="crisp"
                              aria-expanded={isExpanded}
                              onClick={() => toggleExpanded(link.linkId)}
                            >
                              {isExpanded ? (
                                <EyeOff size={14} aria-hidden="true" />
                              ) : (
                                <Eye size={14} aria-hidden="true" />
                              )}
                              {isExpanded ? t('cplHideFullLink') : t('cplShowFullLink')}
                            </Button>
                          </div>
                        </div>

                        {isCopyFailed && (
                          <p className="portal-page__copy-hint" role="status">
                            {t('cplManualCopyRowHint')}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}

          {data && revokedLinks.length > 0 && (
            <details className="portal-page__revoked">
              <summary>
                {t('cplRevokedHistoryTitle', { count: revokedLinks.length })}
              </summary>
              <ul className="portal-page__revoked-list" role="list">
                {revokedLinks.map(link => (
                  <li key={link.linkId} className="portal-page__revoked-item">
                    <div className="portal-page__revoked-main">
                      <strong>{displayCustomerName(link.customerName, locale)}</strong>
                      <span className="portal-page__item-meta ui-num">
                        <code className="ui-mono">#portal=····{link.tokenHint}</code>
                        <span>{t('cplRevokedAtPrefix')} {formatTime(link.revokedAt, locale)}</span>
                      </span>
                    </div>
                    <span className="portal-page__badge" data-tone="danger">
                      {t('cplRevokedBadge')}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </TabsContent>

        {data?.supportsPublicIntake && (
          <TabsContent value="intake" className="portal-page__tab-panel">
            <CustomerPortalIntakeManager
              scope={stableScope}
              eventPriorityMode={effectiveEventPriorityMode}
              eventStatus={data.eventStatus}
              eventEndsAt={eventEndsAt}
              chatRooms={data.chatRooms}
              intakeLinks={data.intakeLinks ?? []}
              onCreateIntake={() => openGenerateDialog(undefined, 'intake')}
              onEditIntake={link => { setConflictNotice(''); setEditingIntake(link); }}
              onChanged={noticeBanner => {
                if (noticeBanner) {
                  setBanner({
                    tone: noticeBanner.tone === 'warn' ? 'info' : 'ok',
                    message: noticeBanner.text,
                  });
                }
                void refresh();
              }}
            />
          </TabsContent>
        )}

        <TabsContent value="history" className="portal-page__tab-panel">
          {!data?.recentEvents.length ? (
            <div className="portal-page__surface portal-page__empty">
              <p>{loading && !data ? t('cplLoadingAudit') : t('cplEmptyAudit')}</p>
            </div>
          ) : (
            <ol className="portal-page__history">
              {data.recentEvents.map(event => {
                const summary = eventDetailSummary(event, locale);
                return (
                  <li key={event.id}>
                    <div className="portal-page__history-line">
                      <strong>{portalEventKindLabel(event.eventKind)}</strong>
                      <span className="portal-page__actor" data-actor={event.actorKind}>
                        {event.actorKind === 'manager' ? t('cplActorHostTeam') : t('cplActorCustomer')}
                      </span>
                      <span className="portal-page__history-customer">{displayCustomerName(event.customerName, locale)}</span>
                    </div>
                    <div className="portal-page__history-meta ui-num">
                      <span>{formatTime(event.occurredAt, locale)}</span>
                      {event.actorName && <span>{event.actorName}</span>}
                      {summary && <span>{summary}</span>}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </TabsContent>

        <TabsContent value="settings" keepMounted className="portal-page__tab-panel">
          {!data && loading ? (
            <div className="portal-page__surface portal-page__empty" role="status">
              {t('cplLoadingSettings')}
            </div>
          ) : !data ? null : (
            <div className="portal-page__settings-stack">
              <EventSettingsPanel
                scope={stableScope}
                eventSettings={eventSettings}
                profiles={teamProfiles}
                supportsPortalV050Controls={supportsPortalV050Controls}
                supportsStage8fControls={supportsStage8fControls} supportsStage8mControls={supportsStage8mControls}
                supportsPriorityControls={supportsPriorityControls}
                supportsProductQuickPresets={supportsProductQuickPresets}
                supportsPublicIntake={Boolean(data.supportsPublicIntake)}
                chatRooms={data.chatRooms}
                eventPriorityMode={effectiveEventPriorityMode}
                eventEndsAt={data.eventEndsAt ?? null}
                onProfileChange={onProfileChange}
                onDirtyChange={setSettingsDirty}
                onRefresh={() => void refresh()}
                onSaved={saved => {
                  setData(previous => (previous ? { ...previous, eventSettings: saved } : previous));
                  setConflictNotice('');
                  setBanner({
                    tone: 'ok',
                    message: t('cplSavedDefaultRulesNotice'),
                  });
                  void refresh();
                }}
              />
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Dialogs */}
      {renaming && <RenameCustomerDialog key={`${teamId}/${eventId}/${renaming.customerId}`} scope={stableScope}
        customer={renaming} candidates={renameCandidates} onClose={() => setRenaming(null)} onSaved={result => {
          setRenaming(null);
          setConflictNotice('');
          setBanner({ tone: 'ok', message: result.mode === 'merge'
            ? t('cplMergedCustomerNotice', { name: result.targetName, count: result.changedTaskCount })
            : t('cplRenamedCustomerNotice', { name: result.targetName, count: result.changedTaskCount }) });
          void refresh();
        }} />}
      {generateOpen && data && <GenerateDialog context={editorContext} entries={normalEntries} issuedTokens={issuedTokensByLinkId}
        preselectCustomerId={preselectCustomerId}
        initialSource={generateInitialSource}
        onClose={() => { setGenerateOpen(false); setGenerateInitialSource(undefined); }}
        onCopied={link => {
          setGenerateOpen(false);
          setGenerateInitialSource(undefined);
          setBanner({ tone: 'ok', linkId: link.linkId, message: t('cplCopiedExistingNotice', { name: link.customerName }) });
          void refresh();
        }}
        onCreated={(token, link, oldId, partial) => {
          setGenerateOpen(false);
          setGenerateInitialSource(undefined);
          recordIssuedLink(token, link, Boolean(oldId), oldId);
          if (partial) setBanner({ tone: 'info', linkId: link.linkId, message: partial });
        }}
        onDuplicateWithoutToken={() => {
          setGenerateOpen(false);
          setGenerateInitialSource(undefined);
          setPreselectCustomerId(undefined);
          setBanner({
            tone: 'info',
            message: t('cplCreatedAlreadyNotice'),
          });
          void refresh();
        }}
        onIntakeCreated={(intakeLink, token) => {
          setGenerateOpen(false);
          setGenerateInitialSource(undefined);
          setPreselectCustomerId(undefined);
          setTab('intake');
          let copyUrl: string | undefined;
          try {
            copyUrl = buildCustomerPortalIntakeUrl(window.location.origin, window.location.pathname, token);
          } catch {
            copyUrl = undefined;
          }
          setBanner({
            tone: 'ok',
            message: t('cplCreatedIntakeNotice', { label: intakeLink.label || t('cplIntakeDefaultLabel', { hint: intakeLink.tokenHint }) }),
            copyUrl,
            copyKey: 'banner:intake:' + intakeLink.intakeId,
            copyLabel: t('cplCopyMotherLink'),
          });
          void refresh();
        }}
      />}

      <ConfirmDialog confirm={confirm} onClose={() => setConfirm(null)} onConfirm={runConfirm} />

      {editing && data && <SettingsDialog key={editing.linkId + '/' + editing.revision} context={editorContext}
        link={editing} latest={data.links.find(item => item.linkId === editing.linkId)}
        onClose={() => setEditing(null)} onReload={setEditing}
        onSaved={(updated, partial) => {
          const maybeToken = readPortalLinkToken(updated);
          if (maybeToken) {
            setIssuedTokensByLinkId(previous => ({ ...previous, [updated.linkId]: maybeToken }));
          }
          setEditing(null);
          setConflictNotice('');
          setBanner({
            tone: 'ok',
            message: partial ?? t('cplUpdatedLinkNotice', { name: displayCustomerName(updated.customerName, locale) }),
            linkId: updated.linkId,
            customerName: displayCustomerName(updated.customerName, locale),
          });
          void refresh();
        }}
      />}

      {editingIntake && data && (
        <EditIntakeDialog
          key={editingIntake.intakeId + '/' + editingIntake.revision}
          context={editorContext}
          link={editingIntake}
          latest={(data.intakeLinks ?? []).find(item => item.intakeId === editingIntake.intakeId)}
          onClose={() => setEditingIntake(null)}
          onReload={setEditingIntake}
          onSaved={updated => {
            setEditingIntake(null);
            setConflictNotice('');
            setBanner({
              tone: 'ok',
              message: t('cplUpdatedIntakeNotice', { label: updated.label || t('cplIntakeDefaultLabel', { hint: updated.tokenHint }) }),
            });
            void refresh();
          }}
        />
      )}

    </section>
    </PriorityDisplayStyleProvider>
  );
}

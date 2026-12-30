import type { EventPriorityMode, ResolvedPriorityDisplayStyle } from '../domain/priority.ts';
import { PriorityDisplayStyleProvider } from '../lib/priority-display-style.ts';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, ExternalLink, Eye, EyeOff, History, ListTodo, Plus, ReceiptText, RotateCw, Search, Settings, SlidersHorizontal, Tag, Trash2, X } from 'lucide-react';
import { useTasksMessages } from '../i18n/tasks.ts';
import { createCustomerPortalLink, CustomerPortalAccessError, CustomerPortalConflictError, CustomerPortalLockedError, loadCustomerPortalLinks, portalEventKindLabel, revokeCustomerPortalLink, type CustomerPortalCustomerRow, type CustomerPortalLinkSummary, type CustomerPortalLinksResponse, type CustomerPortalProfile, type CustomerPortalTypedIntakeLinkSummary } from '../lib/customer-portal.ts';
import { buildCustomerPortalIntakeUrl } from '../lib/customer-portal-intake.ts';
import type { ProfileChange } from './PortalPolicyPresetBar.tsx';
import { CustomerPortalIntakeManager } from './CustomerPortalIntakeManager.tsx';
import { normalizeCustomerName } from '../lib/customer-selection-memory.ts';
import type { TaskManagementScope } from '../lib/task-management.ts';
import { Button, Dialog, DialogCompactHeader, DialogContent, DialogScrollBody, DialogTitle, MoreMenu, SegmentedControl, SegmentedControlItem, type MoreMenuItem } from '../ui/index.ts';
import './customer-portal-links.css';
import { getAccessLabels, errorMessage, formatTime, readPortalLinkToken, FIELD_TEMPORARY_SOURCE, buildPortalUrlSafe, displayCustomerName, copyTextToClipboard, isTerminalManagerRejection, DEFAULT_EVENT_SETTINGS, buildPortalListRows, isExpiringWithinDays, matchesPortalRow, getEventStatusLabels, eventDetailSummary, type NormalCustomerEntry, type ConfirmTarget, type ConfirmOutcome, type StatusFilter, type FeedbackBanner, type PortalListRow } from './customer-portal-links/model.ts';
import { LinkOverrideBadges } from './customer-portal-links/controls.tsx';
import type { LinkEditorProps } from './customer-portal-links/rule-model.tsx';
import { GenerateDialog } from './customer-portal-links/GenerateDialog.tsx';
import { RenameCustomerDialog, ConfirmDialog, SettingsDialog, EditIntakeDialog } from './customer-portal-links/dialogs.tsx';
import { EventSettingsPanel } from './customer-portal-links/EventSettingsPanel.tsx';
import { PortalIntakeHubCard } from './customer-portal-links/PortalIntakeHubCard.tsx';
import { PortalQuickCreateBar } from './customer-portal-links/PortalQuickCreateBar.tsx';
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

type PortalRowStatus = 'editable' | 'read_only' | 'expired' | 'expiring' | 'none' | 'legacy' | 'orphan' | 'muted';
type PortalDrawerId = 'settings' | 'intake' | 'audit';

const intakeCopyKey = (intakeId: string) => `banner:intake:${intakeId}`;

function countLinkOverrides(link: CustomerPortalLinkSummary): number {
  return [
    link.fieldPolicyOverride != null,
    link.noticeOverride != null,
    link.allowRealtimeImportOverride != null,
    link.cutoffLocked,
    link.chatPermissionsOverride,
  ].filter(Boolean).length;
}

function PortalStatusBadge({ status, title, children }: { status: PortalRowStatus; title?: string; children: ReactNode }) {
  return (
    <span className="portal-page__status-badge" data-status={status} title={title}>
      <i className="portal-page__status-dot" aria-hidden="true" />
      {children}
    </span>
  );
}

/** Right-hand drawer on desktop, near-fullscreen sheet on phones. */
function PortalDrawer({ open, title, feedback, onClose, children }: {
  open: boolean;
  title: string;
  feedback: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTasksMessages();
  // The closing sheet keeps the feedback it last showed, so its content does not jump while it slides away.
  const [heldFeedback, setHeldFeedback] = useState(feedback);
  if (open && heldFeedback !== feedback) setHeldFeedback(feedback);
  const shownFeedback = open ? feedback : heldFeedback;
  return (
    <Dialog open={open} onOpenChange={next => { if (!next) onClose(); }}>
      <DialogContent size="lg" scene="crisp" scrollable showClose closeLabel={t('cplCloseDrawerBtn')}
        className="portal-page__drawer-content"
        viewportClassName="portal-page__drawer-viewport"
        backdropClassName="portal-page__drawer-backdrop">
        <DialogCompactHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogCompactHeader>
        {shownFeedback && <div className="portal-page__drawer-feedback">{shownFeedback}</div>}
        <DialogScrollBody>{children}</DialogScrollBody>
      </DialogContent>
    </Dialog>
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
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const [issuedTokensByLinkId, setIssuedTokensByLinkId] = useState<Record<string, string>>({});
  const [expandedLinkIds, setExpandedLinkIds] = useState<Set<string>>(() => new Set());
  const [highlightedLinkId, setHighlightedLinkId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyFailure, setCopyFailure] = useState<{ key: string; linkId: string | null } | null>(null);

  const [generateOpen, setGenerateOpen] = useState(false);
  const [generateInitialSource, setGenerateInitialSource] = useState<'existing' | 'new' | 'intake' | undefined>();
  const [preselectCustomerId, setPreselectCustomerId] = useState<string>();
  const [generateInitialName, setGenerateInitialName] = useState<string>();
  const [generateCustomizeOpen, setGenerateCustomizeOpen] = useState(false);
  const [generateCheckDuplicate, setGenerateCheckDuplicate] = useState(false);
  const [renaming, setRenaming] = useState<CustomerPortalCustomerRow | null>(null);
  const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
  const [editing, setEditing] = useState<CustomerPortalLinkSummary | null>(null);
  const [editingIntake, setEditingIntake] = useState<CustomerPortalTypedIntakeLinkSummary | null>(null);
  const [banner, setBanner] = useState<FeedbackBanner | null>(null);
  const [conflictNotice, setConflictNotice] = useState('');

  const [drawer, setDrawer] = useState<PortalDrawerId | null>(null);
  const settingsDrawerOpen = drawer === 'settings';
  const intakeDrawerOpen = drawer === 'intake';
  const auditDrawerOpen = drawer === 'audit';
  const [settingsDirty, setSettingsDirty] = useState(false);
  // Dialogs unmount on close, which would drop unsaved rules and delete freshly uploaded notice images.
  // The settings panel therefore lives in its own host node that moves into the drawer while it is open.
  const [settingsHost] = useState(() => (typeof document === 'undefined' ? null : document.createElement('div')));
  const attachSettingsHost = useCallback((slot: HTMLDivElement | null) => {
    if (slot && settingsHost) slot.appendChild(settingsHost);
  }, [settingsHost]);

  const listRequest = useRef<AbortController>(undefined);
  const mutation = useRef<AbortController>(undefined);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const codeRefs = useRef<Map<string, HTMLElement>>(new Map());
  const bannerCodeRef = useRef<HTMLElement>(null);
  // A closing drawer briefly shows a second copy of the banner; its unmount must not clear the page's node.
  const attachBannerCode = useCallback((node: HTMLElement | null) => {
    if (!node) return undefined;
    bannerCodeRef.current = node;
    return () => {
      if (bannerCodeRef.current === node) bannerCodeRef.current = null;
    };
  }, []);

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
          setDrawer(null);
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
        !drawer &&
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
  }, [refresh, generateOpen, renaming, confirm, editing, editingIntake, drawer, settingsDirty]);

  // The fallback URL only mounts once copying has failed, so select it after that render commits.
  useEffect(() => {
    if (!copyFailure) return;
    const codeEl = copyFailure.linkId ? codeRefs.current.get(copyFailure.linkId) : bannerCodeRef.current;
    if (!codeEl) return;
    const range = document.createRange();
    range.selectNodeContents(codeEl);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, [copyFailure]);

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
    let expiredCount = 0;
    let unlinkedCount = 0;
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
      if (row.variant === 'legacy') legacyCount += 1;
      if (row.link.status === 'active') activeCount += 1;
      else if (row.link.status === 'expired') expiredCount += 1;
    }
    return { activeCount, expiredCount, unlinkedCount, legacyCount, orphanCount };
  }, [allRows]);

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

  function setUrlRevealed(linkId: string, revealed: boolean) {
    setExpandedLinkIds(previous => {
      const next = new Set(previous);
      if (revealed) next.add(linkId);
      else next.delete(linkId);
      return next;
    });
    if (!revealed) setCopyFailure(current => (current?.linkId === linkId ? null : current));
  }

  async function handleCopyUrl(copyId: string, linkId: string | null, url: string | null, fallbackBanner?: FeedbackBanner) {
    if (!url) return;
    const ok = await copyTextToClipboard(url);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    if (ok) {
      setCopyFailure(null);
      setCopiedKey(copyId);
      copyTimer.current = setTimeout(() => {
        setCopiedKey(current => (current === copyId ? null : current));
      }, 2200);
      return;
    }
    setCopiedKey(null);
    if (fallbackBanner) setBanner(fallbackBanner);
    setCopyFailure({ key: copyId, linkId });
  }

  function intakeLabel(link: CustomerPortalTypedIntakeLinkSummary) {
    return link.label || t('cplIntakeDefaultLabel', { hint: link.tokenHint });
  }

  function copyIntakeUrl(link: CustomerPortalTypedIntakeLinkSummary, url: string) {
    const copyKey = intakeCopyKey(link.intakeId);
    void handleCopyUrl(copyKey, null, url, {
      tone: 'info',
      message: intakeLabel(link),
      copyUrl: url,
      copyKey,
      copyLabel: t('cplCopyMotherLink'),
    });
  }

  function openGenerateDialog(
    customerId?: string,
    initialSource?: 'existing' | 'new' | 'intake',
    opts?: { initialNewName?: string; initialCustomizeOpen?: boolean; checkDuplicate?: boolean },
  ) {
    setConflictNotice('');
    setPreselectCustomerId(customerId);
    setGenerateInitialSource(initialSource);
    setGenerateInitialName(opts?.initialNewName);
    setGenerateCustomizeOpen(Boolean(opts?.initialCustomizeOpen));
    setGenerateCheckDuplicate(Boolean(opts?.checkDuplicate));
    setDrawer(null);
    setGenerateOpen(true);
  }

  function closeGenerateDialog() {
    setGenerateOpen(false);
    setGenerateInitialSource(undefined);
    setPreselectCustomerId(undefined);
    setGenerateInitialName(undefined);
    setGenerateCustomizeOpen(false);
    setGenerateCheckDuplicate(false);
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
    if (revokedOldLinkId) setUrlRevealed(revokedOldLinkId, false);
    setHighlightedLinkId(link.linkId);
    setConflictNotice('');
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

  function handleQuickCreated(token: string | null, link: CustomerPortalLinkSummary, copied: boolean, partial?: string) {
    recordIssuedLink(token, link, false);
    if (partial) {
      setBanner({ tone: 'info', linkId: link.linkId, message: partial });
      return;
    }
    // Without a token there is no copy button to point at, so the generic notice from recordIssuedLink stays.
    if (!token) return;
    const customerName = displayCustomerName(link.customerName, locale);
    setBanner({
      tone: 'ok',
      linkId: link.linkId,
      customerName,
      message: t(copied ? 'cplQuickCreateCopiedToast' : 'cplQuickCreateCreatedToast', { name: customerName }),
    });
  }

  const eventStartsAt: string | null = data?.eventStartsAt ?? null;
  const eventEndsAt: string | null = data?.eventEndsAt ?? null;
  const eventDays: readonly string[] = data?.eventDays ?? [];
  const eventHalls = data?.eventHalls ?? [];
  const supportsIntakeScope = Boolean(data?.supportsIntakeScope);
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
    supportsIntakeUntilEventEnd, eventClosed: eventClosedForIntake, eventHalls, supportsIntakeScope,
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
      setUrlRevealed(target.link.linkId, false);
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

  // Alerts and banners show in exactly one place: inside the open drawer, otherwise on the page.
  const feedback = (loadError || conflictNotice || banner) ? (
    <>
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
            {banner.copyUrl && banner.copyKey && copyFailure?.key === banner.copyKey && (
              <div className="portal-page__banner-fallback">
                <code ref={attachBannerCode} className="portal-page__url-code ui-mono" tabIndex={0}>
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
    </>
  ) : null;

  function renderRowMenu(ariaLabel: string, items: readonly MoreMenuItem[]) {
    // `portal-page__menu-trigger` sets the visible size; size="md" is only here because it drops the
    // button padding, which would push the icon off centre.
    return (
      <MoreMenu ariaLabel={ariaLabel} items={items} sectionLabels={{ organize: t('cplRowGroupSettings') }}
        scene="crisp" align="end" size="md" triggerClassName="portal-page__menu-trigger" />
    );
  }

  // Action hierarchy: one highlighted primary per row, everything else in the menu.
  function renderRowActions(row: PortalListRow, urlRevealed: boolean) {
    if (row.variant === 'orphan') {
      return (
        <Button variant="danger" size="sm" scene="crisp"
          onClick={() => {
            setConflictNotice('');
            setConfirm({ kind: 'revoke', link: row.link, isOrphan: true });
          }}>
          <Trash2 size={14} aria-hidden="true" />{t('cplRevokeLinkBtn')}
        </Button>
      );
    }

    const { customer } = row;
    const renameItem: MoreMenuItem = {
      id: 'rename',
      group: 'organize',
      label: t('cplRenameMergeBtn'),
      icon: <Tag size={14} aria-hidden="true" />,
      onSelect: () => setRenaming(customer),
    };
    if (row.variant === 'none') {
      return (
        <>
          <Button variant="tonal" size="sm" scene="crisp" className="portal-page__primary-action"
            onClick={() => openGenerateDialog(customer.customerId)}>
            <Plus size={14} aria-hidden="true" />{t('cplGenerateLinkBtn')}
          </Button>
          {eventCustomerIds.has(customer.customerId) && renderRowMenu(t('cplMoreCustomerActionsAria'), [renameItem])}
        </>
      );
    }

    const { link } = row;
    const fullUrl = row.variant === 'hasToken' ? row.fullUrl : null;
    const copyKey = `row:${link.linkId}`;
    const copied = copiedKey === copyKey;
    return (
      <>
        {row.variant === 'legacy' ? (
          <Button variant="tonal" size="sm" scene="crisp" className="portal-page__primary-action"
            onClick={() => setConfirm({ kind: 'rotate', link })}>
            <RotateCw size={14} aria-hidden="true" />{t('cplRegenerateBtn')}
          </Button>
        ) : (
          <Button variant="tonal" size="sm" scene="crisp" disabled={!fullUrl}
            className={copied ? 'portal-page__primary-action portal-page__copy-btn--ok' : 'portal-page__primary-action'}
            onClick={() => void handleCopyUrl(copyKey, link.linkId, fullUrl)}>
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            {copied ? t('commonCopied') : t('cplCopyLink')}
          </Button>
        )}
        {renderRowMenu(t('cplMoreActionsPrefix') + customer.customerName, [
          {
            id: 'preview',
            group: 'common',
            label: t('cplOpenPreviewBtn'),
            icon: <ExternalLink size={14} aria-hidden="true" />,
            hidden: !fullUrl,
            onSelect: () => { if (fullUrl) window.open(fullUrl, '_blank', 'noopener,noreferrer'); },
          },
          {
            id: 'toggle-url',
            group: 'common',
            label: t(urlRevealed ? 'cplHideFullUrlMenu' : 'cplViewFullUrlMenu'),
            icon: urlRevealed ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />,
            hidden: row.variant !== 'hasToken',
            onSelect: () => setUrlRevealed(link.linkId, !urlRevealed),
          },
          {
            id: 'rules',
            group: 'organize',
            label: t('cplEditLinkMenu'),
            icon: <SlidersHorizontal size={14} aria-hidden="true" />,
            onSelect: () => openSettings(link),
          },
          renameItem,
          // Rotating kills the link the customer already holds, so it sits next to revoke.
          {
            id: 'rotate',
            group: 'danger',
            tone: 'danger',
            label: t('cplRegenerateLinkBtn'),
            icon: <RotateCw size={14} aria-hidden="true" />,
            hidden: row.variant !== 'hasToken',
            onSelect: () => setConfirm({ kind: 'rotate', link }),
          },
          {
            id: 'revoke',
            group: 'danger',
            tone: 'danger',
            label: t('cplRevokeLinkBtn'),
            icon: <Trash2 size={14} aria-hidden="true" />,
            onSelect: () => setConfirm({ kind: 'revoke', link }),
          },
        ])}
      </>
    );
  }

  function renderRowBadges(row: PortalListRow, expiringSoon: boolean, linkMeta: string) {
    if (row.variant === 'none') return <PortalStatusBadge status="none">{t('cplNotGeneratedBadge')}</PortalStatusBadge>;
    const { link } = row;
    const expiredBadge = <PortalStatusBadge status="expired" title={linkMeta}>{t('cplExpiredBadge')}</PortalStatusBadge>;
    if (row.variant === 'orphan') {
      return (
        <>
          <PortalStatusBadge status="orphan" title={t('cplWalkinUnsupportedHint')}>{t('cplLegacyWalkinHeading')}</PortalStatusBadge>
          {link.status === 'expired' && expiredBadge}
        </>
      );
    }
    const overrideCount = countLinkOverrides(link);
    return (
      <>
        {link.status === 'expired' ? expiredBadge : (
          <PortalStatusBadge status={link.accessMode === 'editable' ? 'editable' : 'read_only'} title={linkMeta}>
            {accessLabels[link.accessMode]}
          </PortalStatusBadge>
        )}
        {expiringSoon && <PortalStatusBadge status="expiring" title={linkMeta}>{t('cplExpiringSoonBadge')}</PortalStatusBadge>}
        {row.variant === 'legacy' && (
          <PortalStatusBadge status="legacy" title={t('cplLegacyNoCipherHint')}>{t('cplLegacyUpdateBadge')}</PortalStatusBadge>
        )}
        {/* Rare, but they need attention at a glance: same-named customers and locked recovery PINs. */}
        {link.customerIdentity?.hasCollision && (
          <span className="portal-page__badge" data-tone="warn"
            title={t('cprDuplicateSuffixTitle', { suffix: link.customerIdentity.nameSuffix ?? '' })}>
            {t('cprDuplicateSuffixBadge', { suffix: link.customerIdentity.nameSuffix ?? '' })}
          </span>
        )}
        {link.recoveryPinLocked && (
          <span className="portal-page__badge" data-tone="warn" title={t('cprPinLockedTitle')}>{t('cprPinLockedBadge')}</span>
        )}
        {overrideCount > 0 && (
          <span className="portal-page__badge ui-num" data-tone="override">{t('cprCustomizedCountBadge', { count: overrideCount })}</span>
        )}
      </>
    );
  }

  function renderRow(row: PortalListRow) {
    const { link } = row;
    const customer = row.variant === 'orphan' ? null : row.customer;
    const name = displayCustomerName(customer?.customerName ?? link?.customerName, locale);
    const expiringSoon = link?.status === 'active' && isExpiringWithinDays(link.expiresAt);
    const expiryText = link?.expiresAt ? t('cplValidUntil', { time: formatTime(link.expiresAt, locale) }) : t('cplNoExpiry');
    const accessText = link?.lastAccessedAt ? t('cplLastAccessed', { time: formatTime(link.lastAccessedAt, locale) }) : t('cplNeverAccessed');
    const copyFailed = Boolean(link && copyFailure?.linkId === link.linkId);
    const urlRevealed = Boolean(link && (copyFailed || expandedLinkIds.has(link.linkId)));
    return (
      <li
        key={row.key}
        className="portal-page__item portal-page__row-compact"
        data-compact="true"
        data-variant={row.variant}
        data-state={link?.status}
        data-access={link?.accessMode}
        data-expiring={expiringSoon || undefined}
        data-highlighted={(link && highlightedLinkId === link.linkId) || undefined}
      >
        <div className="portal-page__item-head">
          <div className="portal-page__item-main">
            <strong>{name}</strong>
            {customer && (
              <span className="portal-page__demand-pill ui-num">
                {customer.taskCount === 0
                  ? t('cplNoDemandsInEvent')
                  : t('cplCustomerDemandProgress', { tasks: customer.taskCount, recorded: customer.recordedCount })}
              </span>
            )}
            {renderRowBadges(row, expiringSoon, `${expiryText} · ${accessText}`)}
          </div>
          <div className="portal-page__item-actions">{renderRowActions(row, urlRevealed)}</div>
        </div>

        {(row.variant === 'orphan' || row.variant === 'legacy') && (
          <p className="portal-page__orphan-note">
            {row.variant === 'orphan' ? t('cplWalkinUnsupportedHint') : t('cplLegacyNoCipherHint')}
          </p>
        )}

        {row.variant === 'hasToken' && urlRevealed && (
          <div className="portal-page__url-reveal">
            <div className="portal-page__url-reveal-row">
              <code
                ref={el => {
                  if (el) codeRefs.current.set(row.link.linkId, el);
                  else codeRefs.current.delete(row.link.linkId);
                }}
                className="portal-page__url-code ui-mono"
                tabIndex={0}
                aria-label={t('cplShareLinkInputAria', { name })}
              >
                {row.fullUrl ?? `#portal=${row.token}`}
              </code>
              <Button variant="ghost" size="sm" scene="crisp" onClick={() => setUrlRevealed(row.link.linkId, false)}>
                <EyeOff size={14} aria-hidden="true" />{t('cplHideFullUrlMenu')}
              </Button>
            </div>
            {copyFailed && <p className="portal-page__copy-hint" role="status">{t('cplManualCopyRowHint')}</p>}
            <div className="portal-page__item-meta ui-num">
              <span>{expiryText}</span>
              <span>{accessText}</span>
              {row.link.lastEditedAt && <span>{t('cplLastUpdatedPrefix')} {formatTime(row.link.lastEditedAt, locale)}</span>}
            </div>
            <div className="portal-page__item-tags">
              <LinkOverrideBadges link={row.link} chatRooms={data?.chatRooms ?? []}
                supportsStage8fControls={supportsStage8fControls} eventPriorityMode={effectiveEventPriorityMode} />
            </div>
          </div>
        )}
      </li>
    );
  }

  return (
    <PriorityDisplayStyleProvider mode={eventPriorityMode} style={data?.priorityDisplayStyle ?? eventPriorityDisplayStyle}>
    <section
      data-ui-root=""
      data-ui-scene="crisp"
      className="portal-page"
      aria-label={t('cplWorkspaceAria')}
    >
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
        </div>

        <div className="portal-page__header-actions">
          <Button variant="primary" size="sm" scene="crisp" disabled={!data} onClick={() => openGenerateDialog()}>
            <Plus size={15} aria-hidden="true" />
            {t('cplBtnNewLink')}
          </Button>
          <MoreMenu
            ariaLabel={t('cplHeaderMoreAria')}
            variant="secondary"
            size="sm"
            scene="crisp"
            align="end"
            items={[
              {
                id: 'refresh',
                group: 'common',
                label: t(loading ? 'commonRefreshing' : 'commonRefresh'),
                icon: <RotateCw size={14} aria-hidden="true" />,
                disabled: loading,
                onSelect: () => void refresh(),
              },
              {
                id: 'tasks',
                group: 'common',
                label: t('cplBtnTaskManage'),
                icon: <ListTodo size={14} aria-hidden="true" />,
                hidden: !onOpenTasks,
                onSelect: () => onOpenTasks?.(),
              },
              {
                id: 'reconciliation',
                group: 'common',
                label: t('cplBtnReconcile'),
                icon: <ReceiptText size={14} aria-hidden="true" />,
                hidden: !onOpenReconciliation,
                onSelect: () => onOpenReconciliation?.(),
              },
            ]}
          />
        </div>
      </header>

      {!drawer && feedback}

      <div className="portal-page__status-bar" role="group" aria-label={t('cplStatusBarAria')}>
        <div className="portal-page__status-pills ui-num">
          {data ? (
            <>
              <span className="portal-page__status-pill">{t('cplStatusActiveLinks', { count: counts.activeCount })}</span>
              <span className="portal-page__status-pill">{t('cplStatusPendingCustomers', { count: counts.unlinkedCount })}</span>
              {supportsStage8fControls && (
                <span className="portal-page__status-pill" data-tone={eventSettings.cutoffLocked ? 'warn' : 'ok'}>
                  {eventSettings.cutoffLocked ? t('cplStatusCutoffLocked') : t('cplStatusCutoffOpen')}
                </span>
              )}
            </>
          ) : (
            <span className="portal-page__status-pill">{t('cplTabLinks')}</span>
          )}
        </div>
        <div className="portal-page__status-actions">
          <Button variant="ghost" size="sm" scene="crisp" disabled={!data} title={t('cplTabAudit')} aria-haspopup="dialog" onClick={() => setDrawer('audit')}>
            <History size={14} aria-hidden="true" />
            {t('cplOpenAuditBtn')}
            {Boolean(data?.recentEvents.length) && (
              <span className="portal-page__tab-badge ui-num">{data!.recentEvents.length}</span>
            )}
          </Button>
          <Button variant="ghost" size="sm" scene="crisp" disabled={!data} aria-haspopup="dialog" onClick={() => setDrawer('settings')}>
            <Settings size={14} aria-hidden="true" />
            {t('cplOpenSettingsBtn')}
            {settingsDirty && <span className="portal-page__tab-dot" role="img" aria-label={t('cplUnsavedDotTitle')} />}
          </Button>
        </div>
      </div>

      {!data && loading && (
        <div className="portal-page__surface portal-page__empty" role="status" aria-label={t('cplTabLinks')}>
          {t('cplLoadingLinks')}
        </div>
      )}

      {data && (
        <div className="portal-page__list-region" aria-label={t('cplTabLinks')}>

          {data.supportsPublicIntake && (
            <PortalIntakeHubCard
              intakeLinks={data.intakeLinks ?? []}
              eventEndsAt={eventEndsAt}
              eventClosed={eventClosedForIntake}
              eventDays={eventDays}
              eventHalls={eventHalls}
              isCopied={intakeId => copiedKey === intakeCopyKey(intakeId)}
              onCopy={copyIntakeUrl}
              onOpenManage={() => setDrawer('intake')}
              onCreateIntake={() => openGenerateDialog(undefined, 'intake')}
            />
          )}

          <PortalQuickCreateBar
            context={editorContext}
            entries={normalEntries}
            onOpenCustomDialog={name => openGenerateDialog(undefined, 'new', { initialNewName: name, initialCustomizeOpen: true })}
            onDuplicateName={name => openGenerateDialog(undefined, 'new', { initialNewName: name, checkDuplicate: true })}
            onCreated={handleQuickCreated}
          />

          {allRows.length === 0 ? (
            <div className="portal-page__surface portal-page__empty">
              <p>{t('emptyPortalValue')}</p>
              <Button variant="primary" size="sm" scene="crisp" onClick={() => openGenerateDialog(undefined, 'new')}>
                <Plus size={14} aria-hidden="true" />
                {t('emptyPortalPrimaryCustomer')}
              </Button>
              {data.supportsPublicIntake && !eventClosedForIntake ? (
                <Button variant="ghost" size="sm" scene="crisp" onClick={() => openGenerateDialog(undefined, 'intake')}>
                  {t('emptyPortalAltPublic')}
                </Button>
              ) : onOpenTasks ? (
                <Button variant="ghost" size="sm" scene="crisp" onClick={() => onOpenTasks()}>
                  {t('emptyPortalAltTasks')}
                </Button>
              ) : null}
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
                <ul className="portal-page__list" role="list">{displayedRows.map(renderRow)}</ul>
              )}
            </>
          )}

          {revokedLinks.length > 0 && (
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
        </div>
      )}

      {/* Drawers */}
      <PortalDrawer open={settingsDrawerOpen} title={t('cplSettingsDrawerTitle')} feedback={feedback} onClose={() => setDrawer(null)}>
        <div ref={attachSettingsHost} className="portal-page__drawer-settings" />
      </PortalDrawer>
      {data && settingsHost && createPortal(
        <EventSettingsPanel
          scope={stableScope}
          eventSettings={eventSettings}
          profiles={teamProfiles}
          supportsPortalV050Controls={supportsPortalV050Controls}
          supportsStage8fControls={supportsStage8fControls} supportsStage8mControls={supportsStage8mControls}
          supportsPriorityControls={supportsPriorityControls}
          supportsProductQuickPresets={supportsProductQuickPresets}
          supportsPublicIntake={supportsPublicIntake}
          chatRooms={data.chatRooms}
          eventPriorityMode={effectiveEventPriorityMode}
          eventEndsAt={eventEndsAt}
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
        />,
        settingsHost,
      )}

      <PortalDrawer open={intakeDrawerOpen} title={t('cplIntakeDrawerTitle')} feedback={feedback} onClose={() => setDrawer(null)}>
        {data && (
          <CustomerPortalIntakeManager
            scope={stableScope}
            eventPriorityMode={effectiveEventPriorityMode}
            eventStatus={data.eventStatus}
            eventEndsAt={eventEndsAt}
            eventDays={eventDays}
            eventHalls={eventHalls}
            chatRooms={data.chatRooms}
            intakeLinks={data.intakeLinks ?? []}
            onCreateIntake={() => openGenerateDialog(undefined, 'intake')}
            onEditIntake={link => {
              setConflictNotice('');
              setDrawer(null);
              setEditingIntake(link);
            }}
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
        )}
      </PortalDrawer>

      <PortalDrawer open={auditDrawerOpen} title={t('cplAuditDrawerTitle')} feedback={feedback} onClose={() => setDrawer(null)}>
        {!data?.recentEvents.length ? (
          <div className="portal-page__empty">
            <p>{t('cplEmptyAudit')}</p>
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
      </PortalDrawer>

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
        initialNewName={generateInitialName}
        initialCustomizeOpen={generateCustomizeOpen}
        autoSubmitDuplicateCheck={generateCheckDuplicate}
        onClose={closeGenerateDialog}
        onCopied={link => {
          closeGenerateDialog();
          setBanner({ tone: 'ok', linkId: link.linkId, message: t('cplCopiedExistingNotice', { name: link.customerName }) });
          void refresh();
        }}
        onCreated={(token, link, oldId, partial) => {
          closeGenerateDialog();
          recordIssuedLink(token, link, Boolean(oldId), oldId);
          if (partial) setBanner({ tone: 'info', linkId: link.linkId, message: partial });
        }}
        onDuplicateWithoutToken={() => {
          closeGenerateDialog();
          setBanner({
            tone: 'info',
            message: t('cplCreatedAlreadyNotice'),
          });
          void refresh();
        }}
        onIntakeCreated={(intakeLink, token) => {
          closeGenerateDialog();
          let copyUrl: string | undefined;
          try {
            copyUrl = buildCustomerPortalIntakeUrl(window.location.origin, window.location.pathname, token);
          } catch {
            copyUrl = undefined;
          }
          setBanner({
            tone: 'ok',
            message: t('cplCreatedIntakeNotice', { label: intakeLabel(intakeLink) }),
            copyUrl,
            copyKey: intakeCopyKey(intakeLink.intakeId),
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

      {/* Only reachable from the intake drawer, so closing or saving returns there. */}
      {editingIntake && data && (
        <EditIntakeDialog
          key={editingIntake.intakeId + '/' + editingIntake.revision}
          context={editorContext}
          link={editingIntake}
          latest={(data.intakeLinks ?? []).find(item => item.intakeId === editingIntake.intakeId)}
          onClose={() => {
            setEditingIntake(null);
            setDrawer('intake');
          }}
          onReload={setEditingIntake}
          onSaved={updated => {
            setEditingIntake(null);
            setDrawer('intake');
            setConflictNotice('');
            setBanner({
              tone: 'ok',
              message: t('cplUpdatedIntakeNotice', { label: intakeLabel(updated) }),
            });
            void refresh();
          }}
        />
      )}

    </section>
    </PriorityDisplayStyleProvider>
  );
}

import { DEFAULT_PRIORITY_DISPLAY_STYLE, normalizeResolvedPriorityDisplayStyle, resolvePriorityDisplayTier, type DemandPriority, type EventPriorityMode } from '../domain/priority.ts';
import { PriorityDisplayStyleProvider } from '../lib/priority-display-style.ts';
import './live-field-task-card.css';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  AlertTriangle, Check, ChevronRight, ClipboardList, Clock, Compass, Info, KeyRound, Lock, MessageSquare, Pencil,
  Plus, ReceiptText, RotateCw, Search, SlidersHorizontal, Undo2, X,
} from 'lucide-react';
import {
  addCustomerPortalDemand, buildCustomerPortalUrl, CustomerPortalAccessError, CustomerPortalConflictError,
  CustomerPortalLockedError, CustomerPortalOverlapError, CustomerPortalPolicyError,
  CustomerPortalQuotaError, CustomerPortalReadOnlyError, resolveEffectivePortalAiPolicy,
  updateCustomerPortalBoothPriority, uploadCustomerPortalDemandImage, DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  editCustomerPortalTask, getCustomerPortalAnonClient, parseCustomerPortalHash, portalTaskToManagedTask,
  removeCustomerPortalTask, shouldShowPortalNotice, summarizePortalTasks, writePortalNoticeAck,
  type CustomerPortalActiveNotice, type CustomerPortalFieldPolicy, type CustomerPortalTask,
} from '../lib/customer-portal.ts';
import { operationId } from '../lib/id.ts';
import type { TaskEntryBooth, TaskEntryHall } from '../lib/task-entry.ts';
import { portalCatalogIndex } from '../lib/customer-portal/portal-booth-dictionary-cache.ts';
import { sortManagedTasks, taskBoothGroup, type ManagedTask } from '../lib/task-management.ts';
import { isInteractiveRowTarget, shouldGuardEditorSwitch } from '../lib/task-management-ux.ts';
import { detectPublicAutofillUrlFromInput } from '../lib/tweet-ai-entry-adapters.ts';
import {
  Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Popover, PopoverContent, PopoverTitle, PopoverTrigger, SegmentedControl, SegmentedControlItem,
} from '../ui/index.ts';
import { PortalImageLightbox, PortalRowImageStrip, type PortalImagePreviewItem } from './PortalDemandImages.tsx';
import { PortalNoticeImages } from './PortalNoticeImages.tsx';
import { SafeMarkdown } from './SafeMarkdown.tsx';
import { mergeBoothExistingProducts, resolveBoothCatalogProducts } from '../lib/booth-product-catalog.ts';
import CustomerPortalChatPanel, { PortalChatRoomTabs } from './CustomerPortalChatPanel.tsx';
import TaskManagementGroups, { type TaskRenderMeta } from './TaskManagementGroups.tsx';
import type { AppearanceScene } from '../lib/appearance.ts';
import {
  activePortalSecondaryFilters, isPortalSheetOpen, MOBILE_PORTAL_MEDIA_QUERY, resolvePortalScene,
} from '../lib/customer-portal-mobile.ts';
import {
  MobilePortalFilters, MobilePortalStream, MobilePortalSummary, MobilePortalThumbBar,
} from './CustomerPortalMobileShell.tsx';
import { MobileBottomSheet } from './MobileBottomSheet.tsx';
import { PortalIdentityPinDialog, PortalIntakeWelcomeBanner } from './PortalIdentityPinSheet.tsx';
import {
  type StatusFilter, type AddTarget, type Panel, type PendingSwitch, type Notice, type PortalActions,
  EMPTY_QUICK_PRESETS, noDay, nameOrder, money, dayLabel, formatPortalExpiryTokyo, taskStatus,
  useMediaQuery, noticeKeyOf, demandPreviewItems, clearAddSessionsWithRevoke, discardPathsFor,
} from './customer-portal/portal-model.ts';
import {
  formatScopeHallName, hasPortalScopeRestriction, resolvePortalScopeAutoSelect,
} from './customer-portal/portal-scope.ts';
import {
  portalExecutionLabels, portalPriorityLabel, portalStatusFilters, portalStatusLabels,
  stripPortalLangQuery, usePortalMessages,
} from '../i18n/portal.ts';
import LanguageSwitcher from './LanguageSwitcher.tsx';
import {
  LockReasonPopover, WithdrawDialog, TaskDetail, BoothDetail,
} from './customer-portal/PortalTaskDetails.tsx';
import {
  PortalTopbar, PortalSkeleton, PortalStateCard, usePortalSessionData,
} from './customer-portal/PortalSession.tsx';
import { AddDemandForm } from './customer-portal/AddDemandForm.tsx';
import './customer-portal.css';
import './customer-portal-mobile.css';

export function PortalNoticeExpiryBar({ expiresAt }: { expiresAt: string | null | undefined }) {
  const { t } = usePortalMessages();
  const formattedExpiry = formatPortalExpiryTokyo(expiresAt);
  if (!formattedExpiry || !expiresAt) return null;
  return <p className="customer-portal-notice-dialog__expiry">
    <Clock size={13} aria-hidden="true" />
    <span className="customer-portal-notice-dialog__expiry-label">{t('expiryLabel')}</span>
    <time className="ui-num" dateTime={expiresAt}>{formattedExpiry}</time>
    <span className="customer-portal-notice-dialog__expiry-zone">{t('expiryZone')}</span>
  </p>;
}

export function PortalTopbarNoticeSlot({ scene: portalScene, isMobileTouch, hasNotice, expiresAt, onOpenNotice }: {
  scene: AppearanceScene;
  isMobileTouch: boolean;
  hasNotice: boolean;
  expiresAt: string | null | undefined;
  onOpenNotice: () => void;
}) {
  const { t } = usePortalMessages();
  if (hasNotice) {
    return <Button variant="ghost" size="sm" scene={portalScene} className="customer-portal__notice-trigger"
      aria-label={t('noticeButtonAria')} title={t('noticeButtonAria')} onClick={onOpenNotice}>
      <ReceiptText size={14} aria-hidden="true" />{!isMobileTouch && t('noticeButton')}
    </Button>;
  }
  const formattedExpiry = formatPortalExpiryTokyo(expiresAt);
  if (!formattedExpiry || !expiresAt) return null;
  return <span
    className="customer-portal__expiry-pill ui-num"
    title={t('expiryPillTitle', { expiry: formattedExpiry })}
    aria-label={t('expiryPillAria', { expiry: formattedExpiry })}
  >
    <Clock size={13} aria-hidden="true" />
    <time dateTime={expiresAt}>{formattedExpiry}</time>
  </span>;
}

export function PortalNoticeDialog({ scene: portalScene, client, token, notice, expiresAt, open, mustRead, updated, onConfirm, onClose }: {
  scene: AppearanceScene;
  client: ReturnType<typeof getCustomerPortalAnonClient>;
  notice: CustomerPortalActiveNotice;
  token: string | null;
  expiresAt?: string | null;
  open: boolean;
  mustRead: boolean;
  updated: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = usePortalMessages();
  return <Dialog open={open} onOpenChange={next => {
    if (next) return;
    if (mustRead) return;
    onClose();
  }}>
    <DialogContent size="md" scene={portalScene} showClose={!mustRead} closeLabel={t('noticeCloseAria')}
      className="customer-portal-notice-dialog">
      <DialogHeader className="customer-portal-notice-dialog__head" data-must-read={mustRead || undefined}>
        <span className="customer-portal-notice-dialog__icon" data-tone={updated ? 'warn' : 'accent'} aria-hidden="true">
          {updated ? <AlertTriangle size={18} /> : <ReceiptText size={18} />}
        </span>
        <div className="customer-portal-notice-dialog__title-wrap">
          <DialogTitle className="customer-portal-notice-dialog__title">{notice.title || t('noticeDefaultTitle')}</DialogTitle>
          <div className="customer-portal-notice-dialog__meta">
            <span className="customer-portal-notice-dialog__subtitle">{t('noticeSubtitle')}</span>
            <span className={updated ? 'customer-portal-notice-dialog__badge' : 'customer-portal-notice-dialog__version'}
              data-tone={updated ? 'warn' : undefined}>
              {updated && t('noticeUpdatedPrefix')}{t('noticeVersionPrefix')}<span className="ui-num">v{notice.version}</span>{t('noticeVersionSuffix')}
            </span>
          </div>
          <DialogDescription className="customer-portal-notice-dialog__desc">
            {mustRead ? t('noticeDescMustRead') : t('noticeDescOptional')}
          </DialogDescription>
        </div>
      </DialogHeader>
      <PortalNoticeExpiryBar expiresAt={expiresAt} />
      <DialogBody className="customer-portal-notice-dialog__body">
        {notice.body && <SafeMarkdown content={notice.body} compact headingOffset={2}
          className="customer-portal-notice-dialog__content" />}
        <PortalNoticeImages client={client} kind="portal" token={token} images={notice.images} />
      </DialogBody>
      <DialogFooter>
        {mustRead
          ? <Button variant="primary" size="md" scene={portalScene} onClick={onConfirm}>
            <Check size={14} aria-hidden="true" />{t('noticeConfirmMustRead')}
          </Button>
          : <Button variant="primary" size="md" scene={portalScene} onClick={onClose}>{t('noticeConfirmOk')}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
export default function CustomerPortalPage({ hash }: { hash: string }) {
  const token = useMemo(() => parseCustomerPortalHash(stripPortalLangQuery(hash)), [hash]);
  // Each link owns its snapshot, drafts and signed URLs, including during the first render after a switch.
  return <CustomerPortalSession key={token ?? ''} token={token} />;
}

function CustomerPortalSession({ token }: { token: ReturnType<typeof parseCustomerPortalHash> }) {
  const { locale, t } = usePortalMessages();
  const statusLabels = useMemo(() => portalStatusLabels(locale), [locale]);
  const executionLabels = useMemo(() => portalExecutionLabels(locale), [locale]);
  const [notice, setNotice] = useState<Notice>();
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [day, setDay] = useState('');
  const [hall, setHall] = useState('');
  const [panel, setPanel] = useState<Panel>({ kind: 'none' });
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch>();
  const [dirty, setDirty] = useState(false);
  const [highlight, setHighlight] = useState<ReadonlySet<string>>(() => new Set());
  const [rowWithdrawId, setRowWithdrawId] = useState<string>();
  const [addingSessionKey, setAddingSessionKey] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [noticeManualOpen, setNoticeManualOpen] = useState(false);
  const [identityDialog, setIdentityDialog] = useState<{ open: boolean; section: 'identity' | 'pin' }>({
    open: false,
    section: 'identity',
  });
  const [ackedNotices, setAckedNotices] = useState<ReadonlySet<string>>(() => new Set());
  const [noticeUpdated, setNoticeUpdated] = useState(false);
  const [activeTab, setActiveTab] = useState<'demands' | 'chat'>('demands');
  const [selectedChatRoomId, setSelectedChatRoomId] = useState('');
  const [chatSendingRoomId, setChatSendingRoomId] = useState<string | null>(null);
  const seenNoticeRef = useRef<{ linkId: string; version: number; contentHash: string } | null>(null);
  const dirtyRef = useRef(false);
  const removeAttempt = useRef<{ key: string; id: string }>(undefined);
  const returnFocus = useRef<HTMLElement | null>(null);
  const guardRef = useRef<HTMLDivElement>(null);
  const highlightTimer = useRef<number>(undefined);
  const addKey = useRef(0);
  const guardTitleId = useId();
  const guardDescriptionId = useId();
  const isMobileTouch = useMediaQuery(MOBILE_PORTAL_MEDIA_QUERY);
  const portalScene = resolvePortalScene(isMobileTouch);
  const compact = useMediaQuery('(max-width: 959px)');

  const {
    client, phase, snapshot, refreshError, refreshing, editSessions, addSessions, editDrafts, addDrafts,
    signedUrls, failedImagePaths, lightbox, setLightbox, getEditDraft, getAddDraft, discardAllDrafts,
    seedSignedUrl, load, ensureDayLoaded, handleSignedImageError, handleRetrySignedImage, openPreview, portal,
    isLiveDirectThrough,
  } = usePortalSessionData(token, setPanel, dirtyRef, setDirty);
  useEffect(() => {
    const previous = document.title;
    return () => {
      document.title = previous;
      if (highlightTimer.current !== undefined) window.clearTimeout(highlightTimer.current);
    };
  }, []);

  useEffect(() => {
    document.title = phase === 'ready' && portal
      ? (portal.showEventName === false || !portal.eventName.trim()
        ? (t('pageTitleUnnamed') || '我的需求清单 · 即売会オーダーメイド')
        : t('pageTitleEvent', { eventName: portal.eventName }))
      : phase === 'invalid' ? t('pageTitleInvalid') : t('pageTitleLoading');
  }, [phase, portal, t]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  useEffect(() => {
    if (!dirty) setPendingSwitch(undefined);
  }, [dirty]);

  useEffect(() => {
    if (!pendingSwitch) return;
    guardRef.current?.scrollIntoView({ block: 'nearest' });
    guardRef.current?.focus({ preventScroll: true });
  }, [pendingSwitch]);

  const portalTasks = snapshot?.tasks;
  const taskMap = useMemo(() => new Map((portalTasks ?? []).map(task => [task.taskId, task] as const)), [portalTasks]);
  useEffect(() => {
    if (panel.kind === 'booth' && !taskMap.has(panel.taskId)) setPanel({ kind: 'none' });
  }, [panel, taskMap]);
  const managed = useMemo(() => (portalTasks ?? []).map(task => portalTaskToManagedTask(task, portal?.customerName ?? ''))
    .sort(sortManagedTasks), [portalTasks, portal?.customerName]);
  const managedMap = useMemo(() => new Map(managed.map(task => [task.row.taskId, task] as const)), [managed]);
  const catalog = useMemo(() => snapshot?.catalog && portalCatalogIndex(snapshot.catalog, snapshot.portal.frozenDays),
    [snapshot?.catalog, snapshot?.portal.frozenDays]);
  const groupCatalog = useMemo(() => catalog?.forTasks((portalTasks ?? []).map(task =>
    task.joinedBoothIds?.[0] ?? task.eventBoothId)), [catalog, portalTasks]);
  const summary = useMemo(() => summarizePortalTasks(portalTasks ?? []), [portalTasks]);
  const days = portal?.days ?? [];
  const canEdit = Boolean(portal?.effectiveCanEdit);
  const fieldPolicy: CustomerPortalFieldPolicy = portal?.fieldPolicy ?? DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY;
  const effectiveAi = useMemo(() => resolveEffectivePortalAiPolicy(fieldPolicy), [fieldPolicy]);
  const priorityMode: EventPriorityMode = portal?.priorityMode ?? 'three_tier';
  const priorityDisplayStyle = useMemo(() => normalizeResolvedPriorityDisplayStyle(portal?.priorityDisplayStyle ?? DEFAULT_PRIORITY_DISPLAY_STYLE), [portal?.priorityDisplayStyle]);
  const allowedPriorities: readonly DemandPriority[] = portal?.allowedPriorities ?? [];
  const priorityOff = priorityMode === 'off';
  const priorityFieldVisible = !priorityOff && fieldPolicy.priority !== 'hidden' && allowedPriorities.length > 0;
  const canAdd = canEdit && fieldPolicy.allowAdd && Boolean(snapshot?.catalog?.canAdd && catalog?.usable.length);
  const canUseAi = canAdd && effectiveAi.aiAutofillEnabled && Boolean(client && token);
  const canRemove = canEdit && fieldPolicy.allowRemove;
  const panelHasEditor = canEdit && (
    (panel.kind === 'add' && fieldPolicy.allowAdd && Boolean(catalog))
    || (panel.kind === 'task' && Boolean(taskMap.get(panel.taskId)) && !taskMap.get(panel.taskId)!.locked)
  );
  useEffect(() => {
    if (panelHasEditor) return;
    discardAllDrafts();
    editSessions.current.clear();
    clearAddSessionsWithRevoke(addSessions.current);
    if (dirtyRef.current) {
      dirtyRef.current = false;
      setDirty(false);
    }
  }, [panelHasEditor, discardAllDrafts]);
  const statusFilters = portalStatusFilters(locale, summary.pendingAllocation > 0 || status === 'pending_allocation');
  const hasScopeRestriction = hasPortalScopeRestriction(portal);
  const portalAutoScope = useMemo(() => resolvePortalScopeAutoSelect({
    catalogDays: snapshot?.catalog?.days,
    allowedEventDays: portal?.allowedEventDays,
    usableHalls: catalog?.usable,
    allowedHalls: portal?.allowedHalls,
    taskDays: managed.map(item => item.row.eventDay ?? null),
    taskHallKeys: managed.map(item => JSON.stringify([item.row.venueName, item.row.hallName])),
  }), [snapshot?.catalog?.days, portal?.allowedEventDays, catalog?.usable, portal?.allowedHalls, managed]);
  const { filterAutoDay, filterAutoHallKey, uniqueOpenHall } = portalAutoScope;
  const hasUndated = managed.some(({ row }) => !row.eventDay);
  const dayOptions = [...new Set([
    ...managed.flatMap(({ row }) => row.eventDay ? [row.eventDay] : []),
    ...(filterAutoDay ? [filterAutoDay] : []),
  ])].sort();
  const hallLabels = new Map(managed.map(({ row }) => [JSON.stringify([row.venueName, row.hallName]),
    [row.venueName, row.hallName].filter(Boolean).join(' · ') || t('unnamedHall')] as const));
  if (filterAutoHallKey && uniqueOpenHall && !hallLabels.has(filterAutoHallKey)) {
    hallLabels.set(filterAutoHallKey, formatScopeHallName(uniqueOpenHall) || t('unnamedHall'));
  }
  const hallOptions = [...hallLabels.entries()].sort((a, b) => nameOrder.compare(a[1], b[1]));

  // Preselect the only open day / hall once per link. A preselected value is released when a refresh brings
  // tasks it would hide; a value the customer picked is never changed.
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
  const terms = query.normalize('NFKC').toLowerCase().split(/\s+/u).filter(Boolean);
  const filtered = managed.filter(task => {
    const { row } = task;
    if (day && day !== (row.eventDay ?? noDay)) return false;
    if (hall && hall !== JSON.stringify([row.venueName, row.hallName])) return false;
    if (status !== 'all' && taskStatus(task, taskMap.get(row.taskId)) !== status) return false;
    if (terms.length) {
      const haystack = [row.itemName, row.boothCode, row.boothName ?? '', row.note ?? '', row.hallName, row.venueName]
        .join(' ').normalize('NFKC').toLowerCase();
      if (!terms.every(term => haystack.includes(term))) return false;
    }
    return true;
  });
  // The preselected day / hall hides nothing, so it is not counted as an active filter.
  const secondaryFilterCount = activePortalSecondaryFilters(
    day === filterAutoDay ? '' : day, hall === filterAutoHallKey ? '' : hall,
  );
  const activeFilterCount = secondaryFilterCount + Number(status !== 'all');
  const hasFilters = Boolean(activeFilterCount || terms.length);
  const progressPercent = summary.total ? Math.round((summary.recorded / summary.total) * 100) : 0;

  const detailRow = panel.kind === 'task' || panel.kind === 'booth' ? managedMap.get(panel.taskId)?.row : undefined;
  const filterDay = day === noDay ? null : day || undefined;
  const dictionaryDay = detailRow ? detailRow.eventDay ?? null : filterDay;
  useEffect(() => {
    if (panel.kind !== 'add' && dictionaryDay !== undefined) ensureDayLoaded(dictionaryDay);
  }, [catalog, dictionaryDay, ensureDayLoaded, panel.kind]);

  const activeTaskId = panel.kind === 'task' ? panel.taskId : undefined;
  const boothAnchor = panel.kind === 'booth' ? managedMap.get(panel.taskId) : undefined;
  const activeBoothId = boothAnchor ? taskBoothGroup(boothAnchor.row) : undefined;

  useEffect(() => {
    setNoticeManualOpen(false);
    setNoticeUpdated(false);
    setAckedNotices(new Set());
    setActiveTab('demands');
    setSelectedChatRoomId('');
    setChatSendingRoomId(null);
    seenNoticeRef.current = null;
  }, [token]);

  const hasChatRooms = (portal?.chatRooms.length ?? 0) > 0;
  useEffect(() => {
    if (!hasChatRooms) setChatSendingRoomId(null);
    if (!hasChatRooms && activeTab === 'chat') setActiveTab('demands');
  }, [hasChatRooms, activeTab]);
  const chatRooms = portal?.chatRooms ?? [];
  const activeChatRoomId = chatRooms.some(room => room.roomId === selectedChatRoomId)
    ? selectedChatRoomId : (chatRooms[0]?.roomId ?? '');

  // Chat tab locks the viewport; reset any document scroll left over from the demands list.
  const isChatTabActive = phase === 'ready' && hasChatRooms && activeTab === 'chat';
  useEffect(() => {
    if (isChatTabActive && typeof window !== 'undefined') {
      window.scrollTo(0, 0);
    }
  }, [isChatTabActive]);

  const activeNotice = portal?.notice ?? null;
  const activeLinkId = portal?.linkId;
  useEffect(() => {
    if (phase !== 'ready' || !activeNotice || !activeLinkId) return;
    const seen = seenNoticeRef.current;
    if (seen && seen.linkId === activeLinkId
      && (seen.version !== activeNotice.version || seen.contentHash !== activeNotice.contentHash)) {
      setNoticeUpdated(true);
    }
    seenNoticeRef.current = { linkId: activeLinkId, version: activeNotice.version, contentHash: activeNotice.contentHash };
  }, [phase, activeLinkId, activeNotice]);

  useEffect(() => {
    if (activeNotice) return;
    seenNoticeRef.current = null;
    if (noticeUpdated) setNoticeUpdated(false);
    if (noticeManualOpen) setNoticeManualOpen(false);
  }, [activeNotice, noticeManualOpen, noticeUpdated]);

  useEffect(() => {
    if (phase !== 'ready') return;
    if (canEdit && fieldPolicy.allowAdd) return;
    if (panel.kind !== 'add') {
      for (const draft of addDrafts.current.values()) draft.retain();
      addDrafts.current.clear();
      return;
    }
    if (addingSessionKey === panel.key) return;
    for (const draft of addDrafts.current.values()) draft.retain();
    addDrafts.current.clear();
    clearAddSessionsWithRevoke(addSessions.current);
    dirtyRef.current = false;
    setDirty(false);
    setPendingSwitch(undefined);
    setPanel({ kind: 'none' });
    setNotice({ tone: 'warn', text: t('addDisabledAutoClose') });
  }, [phase, canEdit, fieldPolicy.allowAdd, panel, addingSessionKey, t]);

  useEffect(() => {
    if (!canRemove && rowWithdrawId) setRowWithdrawId(undefined);
  }, [canRemove, rowWithdrawId]);

  const reportDirty = useCallback((value: boolean) => {
    if (dirtyRef.current === value) return;
    dirtyRef.current = value;
    setDirty(value);
  }, []);

  function commitSwitch(run: () => void) {
    discardAllDrafts();
    editSessions.current.clear();
    clearAddSessionsWithRevoke(addSessions.current);
    dirtyRef.current = false;
    setDirty(false);
    setPendingSwitch(undefined);
    run();
  }

  function guardSwitch(label: string, same: boolean, run: () => void) {
    if (same) { setPendingSwitch(undefined); return; }
    if (shouldGuardEditorSwitch(dirtyRef.current, same)) {
      setPendingSwitch({ label, run });
      return;
    }
    commitSwitch(run);
  }

  function rememberFocus() {
    if (panel.kind === 'none' && document.activeElement instanceof HTMLElement) returnFocus.current = document.activeElement;
  }

  function restoreFocus() {
    const target = returnFocus.current;
    returnFocus.current = null;
    if (compact) return;
    window.requestAnimationFrame(() => { if (target?.isConnected) target.focus({ preventScroll: true }); });
  }

  function requestOpenTask(taskId: string) {
    const task = taskMap.get(taskId);
    rememberFocus();
    guardSwitch(task ? [task.boothCode, task.itemName].filter(Boolean).join(' · ') : t('detailTitle'),
      panel.kind === 'task' && panel.taskId === taskId, () => setPanel({ kind: 'task', taskId }));
  }

  function requestOpenBooth(task: ManagedTask) {
    rememberFocus();
    guardSwitch(t('detailBoothTitle', { code: task.row.boothCode || t('unmatchedBooth') }),
      panel.kind === 'booth' && boothAnchor !== undefined && taskBoothGroup(boothAnchor.row) === taskBoothGroup(task.row),
      () => setPanel({ kind: 'booth', taskId: task.row.taskId }));
  }

  function requestAdd(target: AddTarget = {}) {
    if (!canAdd) return;
    rememberFocus();
    const label = target.boothId ? t('switchTargetAddBooth', { code: target.joinedBoothCode ?? t('addBoothLegend') }) : t('addDemandBtn');
    guardSwitch(label, false, () => setPanel({ kind: 'add', key: ++addKey.current, ...target }));
  }

  function requestQuickAdd(location: TaskEntryHall, booth: TaskEntryBooth, joinedBoothCode?: string) {
    if (!canAdd) return;
    requestAdd({ day: location.day, hallId: location.id, boothId: booth.id, joinedBoothCode: joinedBoothCode ?? booth.code });
  }

  function requestClose() {
    if (panel.kind === 'add' && (addingSessionKey === panel.key || addSessions.current.get(panel.key)?.submitting)) return;
    guardSwitch(t('switchTargetList'), panel.kind === 'none', () => {
      setPanel({ kind: 'none' });
      restoreFocus();
    });
  }

  function flash(ids: readonly string[]) {
    setHighlight(new Set(ids));
    if (highlightTimer.current !== undefined) window.clearTimeout(highlightTimer.current);
    highlightTimer.current = window.setTimeout(() => setHighlight(new Set()), 1400);
    window.requestAnimationFrame(() => {
      const first = ids[0];
      if (first) document.querySelector(`[data-task-trigger="${first}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  function reportError(cause: unknown): string {
    if (cause instanceof DOMException && cause.name === 'AbortError') return '';
    if (cause instanceof CustomerPortalAccessError) {
      void load();
      return t('errorActionReloaded');
    }
    if (cause instanceof CustomerPortalReadOnlyError) {
      void load();
      setNotice({ tone: 'warn', text: cause.message });
      return cause.message;
    }
    if (cause instanceof CustomerPortalPolicyError) {
      void load();
      setNotice({ tone: 'warn', text: cause.message });
      return cause.message;
    }
    if (cause instanceof CustomerPortalLockedError || cause instanceof CustomerPortalConflictError) {
      void load();
      return cause.message;
    }
    if (cause instanceof CustomerPortalQuotaError || cause instanceof CustomerPortalOverlapError) return cause.message;
    return cause instanceof Error ? cause.message : t('errorSubmitFallback');
  }

  const actions: PortalActions = {
    edit: (patch, opId, signal) => {
      if (!client || !token) throw new CustomerPortalAccessError(t('invalidMessage'));
      return editCustomerPortalTask(client, token, patch, opId, signal);
    },
    add: (draft, opId, signal) => {
      if (!client || !token) throw new CustomerPortalAccessError(t('invalidMessage'));
      return addCustomerPortalDemand(client, token, draft, opId, signal);
    },
    updateBoothPriority: (input, signal) => {
      if (!client || !token) throw new CustomerPortalAccessError(t('invalidMessage'));
      return updateCustomerPortalBoothPriority(client, token, input, signal);
    },
    uploadDemandImage: async (file, scope, signal, options) => {
      if (!client || !token) throw new CustomerPortalAccessError(t('invalidMessage'));
      const result = await uploadCustomerPortalDemandImage(client, token, file, scope, signal, options);
      seedSignedUrl(result.path, result.url, result.expiresAt);
      return result;
    },
    discardDemandImages: paths => discardPathsFor(client, token, paths),
    getEditDraft,
    signedUrls,
    failedImagePaths,
    onImageError: handleSignedImageError,
    onRetryImage: handleRetrySignedImage,
    onOpenPreview: openPreview,
    reportError,
    reload: () => { void load(); },
    ensureDayLoaded,
  };

  async function withdraw(task: CustomerPortalTask): Promise<string | null> {
    if (!canRemove) return t('withdrawDisabled');
    if (!client || !token) return t('invalidMessage');
    const key = `${task.taskId}:${task.taskVersion}`;
    const id = removeAttempt.current?.key === key ? removeAttempt.current.id : operationId();
    removeAttempt.current = { key, id };
    try {
      await removeCustomerPortalTask(client, token, { taskId: task.taskId, expectedVersion: task.taskVersion }, id,
        new AbortController().signal);
      removeAttempt.current = undefined;
      editDrafts.current.get(task.taskId)?.retain();
      editDrafts.current.delete(task.taskId);
      editSessions.current.delete(task.taskId);
      if (panel.kind !== 'none' && (panel.kind === 'task' || panel.kind === 'booth') && panel.taskId === task.taskId) {
        commitSwitch(() => setPanel({ kind: 'none' }));
      }
      setNotice({ tone: 'ok', text: t('withdrawDoneNotice', { item: task.itemName }) });
      setAnnouncement(t('withdrawDoneSr', { item: task.itemName }));
      void load();
      return null;
    } catch (cause) {
      if (
        cause instanceof CustomerPortalConflictError ||
        cause instanceof CustomerPortalLockedError ||
        cause instanceof CustomerPortalPolicyError ||
        cause instanceof CustomerPortalAccessError ||
        cause instanceof CustomerPortalReadOnlyError
      ) {
        removeAttempt.current = undefined;
      }
      return reportError(cause) || t('withdrawFailedFallback');
    }
  }

  function handleBoothPriorityUpdated(message: string) {
    setNotice({ tone: 'ok', text: message });
    setAnnouncement(message);
    void load();
  }

  function handleSaved(taskId: string, message: string) {
    setNotice({ tone: 'ok', text: message });
    setAnnouncement(message);
    flash([taskId]);
    void load();
  }

  async function handleAdded(taskIds: readonly string[], message: string, options?: { keepOpen: boolean }) {
    if (options?.keepOpen) {
      setPendingSwitch(undefined);
      void load();
      return;
    }
    const activeKey = panel.kind === 'add' ? panel.key : null;
    if (activeKey !== null) {
      const current = addSessions.current.get(activeKey);
      if (current) current.submitting = true;
      setAddingSessionKey(activeKey);
    }
    setNotice({ tone: 'ok', text: message });
    setAnnouncement(message);
    if (hasFilters) clearFilters();
    try {
      await load();
    } finally {
      if (activeKey !== null) addDrafts.current.delete(activeKey);
      clearAddSessionsWithRevoke(addSessions.current);
      setAddingSessionKey(null);
      dirtyRef.current = false;
      setDirty(false);
    }
    setPanel(taskIds[0] ? { kind: 'task', taskId: taskIds[0] } : { kind: 'none' });
    flash(taskIds);
  }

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

  function clearFilters() {
    setQuery('');
    setStatus('all');
    resetSecondaryFilters();
  }

  if (phase === 'invalid') {
    return <main className="customer-portal" lang={locale} data-ui-root="" data-ui-scene={portalScene} data-portal-state="invalid">
      <PortalTopbar scene={portalScene} languageSwitcher={<LanguageSwitcher compact className="language-switcher--desktop-only" />} />
      <PortalStateCard tone="danger" title={t('invalidTitle')} message={t('invalidMessage')} />
    </main>;
  }

  if (phase === 'unavailable' || (phase === 'loading' && !client)) {
    return <main className="customer-portal" lang={locale} data-ui-root="" data-ui-scene={portalScene} data-portal-state="unavailable">
      <PortalTopbar scene={portalScene} languageSwitcher={<LanguageSwitcher compact className="language-switcher--desktop-only" />} />
      <PortalStateCard tone="warn" title={t('unavailableTitle')}
        message={client ? t('unavailableNetwork') : t('unavailableService')}
        action={client ? <Button variant="primary" size="md" scene={portalScene} loading={refreshing} onClick={() => void load()}>
          <RotateCw size={14} aria-hidden="true" />{t('retryLoad')}
        </Button> : undefined} />
    </main>;
  }

  if (phase === 'loading' || !snapshot || !portal) {
    return <main className="customer-portal" lang={locale} data-ui-root="" data-ui-scene={portalScene} data-portal-state="loading">
      <PortalTopbar scene={portalScene} languageSwitcher={<LanguageSwitcher compact className="language-switcher--desktop-only" />} />
      <PortalSkeleton />
    </main>;
  }

  const portalState = portal.eventFinalized ? 'event-finalized' : portal.eventClosed ? 'event-closed' : 'ok';
  const expiresAt = portal.expiresAt ? new Date(portal.expiresAt) : null;
  const expiresSoon = expiresAt !== null && expiresAt.getTime() - Date.now() < 3 * 24 * 60 * 60 * 1000;
  const formattedExpiry = formatPortalExpiryTokyo(portal.expiresAt);
  const rowWithdrawTask = rowWithdrawId ? taskMap.get(rowWithdrawId) : undefined;
  const noticeKey = activeNotice ? noticeKeyOf(portal.linkId, activeNotice) : null;
  const noticeAcked = noticeKey ? ackedNotices.has(noticeKey) : false;
  const needsAutoNotice = activeNotice !== null && !noticeAcked && shouldShowPortalNotice(portal.linkId, activeNotice);
  const mustReadNotice = needsAutoNotice || noticeUpdated;
  const noticeOpen = Boolean(activeNotice) && (mustReadNotice || noticeManualOpen);

  function confirmNotice() {
    if (!activeNotice || !portal) return;
    writePortalNoticeAck(portal.linkId, { version: activeNotice.version, contentHash: activeNotice.contentHash });
    const key = noticeKeyOf(portal.linkId, activeNotice);
    setAckedNotices(previous => {
      const next = new Set(previous);
      next.add(key);
      return next;
    });
    setNoticeUpdated(false);
    setNoticeManualOpen(false);
  }

  function detailPlaceholderText(): string {
    if (!canEdit) return t('detailReadOnlyHint');
    const parts: string[] = [t('detailPartQty')];
    if (fieldPolicy.referenceUnitPriceMinor !== 'hidden' || fieldPolicy.maxUnitPriceMinor !== 'hidden') parts.push(t('detailPartPrice'));
    if (priorityFieldVisible) parts.push(t('detailPartPriority'));
    if (fieldPolicy.note !== 'hidden') parts.push(t('detailPartNote'));
    const joined = parts.join(t('detailEditPartsJoin'));
    return canRemove ? t('detailEditHintWithWithdraw', { parts: joined }) : t('detailEditHint', { parts: joined });
  }

  function renderRow(task: ManagedTask, meta?: TaskRenderMeta) {
    const info = taskMap.get(task.row.taskId);
    if (!info) return null;
    const id = info.taskId;
    const rowStatus = taskStatus(task, info);
    const current = activeTaskId === id;
    const editable = canEdit && !info.locked;
    const purchase = info.purchase;
    const rowImages: PortalImagePreviewItem[] = [
      ...demandPreviewItems(info.demandImages, locale),
      ...info.externalImages.filter(image => image.source === 'request').map((image, i) => ({
        key: `request-${i}-${image.url}`, kind: 'external' as const, url: image.url, alt: t('rowProductImageAlt', { index: i + 1 }),
      })),
    ];
    const priorityTier = resolvePriorityDisplayTier(info.priority, priorityMode, priorityDisplayStyle, locale);
    const priorityBadgeLabel = priorityDisplayStyle.preset === 'standard' ? portalPriorityLabel(info.priority, locale) : priorityTier.label;
    const itemHeading = <span className="customer-portal__item-line">
      <strong>{info.itemName}</strong>
      {!priorityOff && info.priority !== 'normal' && <span className="customer-portal__priority" data-priority={info.priority} data-tone={priorityTier.tone}>{priorityBadgeLabel}</span>}
      {info.locked && (info.lockReason === 'out_of_portal_scope'
        ? <span className="customer-portal__lock-chip customer-portal__lock-chip--scope" data-reason="out_of_portal_scope"><Lock size={10} aria-hidden="true" />{t('rowOutOfScopeChip')}</span>
        : <span className="customer-portal__lock-chip"><Lock size={10} aria-hidden="true" />{t('rowLockedChip')}</span>)}
    </span>;
    const images = <PortalRowImageStrip items={rowImages} signedUrls={signedUrls} failedPaths={failedImagePaths}
      onImageError={handleSignedImageError} onOpenPreview={(items, index) => openPreview(info.itemName, items, index)} />;
    const statusBadge = <><span className="customer-portal__status" data-status={rowStatus}>{statusLabels[rowStatus]}</span>
        {rowStatus === 'pending' && info.executionStatus !== 'assigned' && <small className="customer-portal__exec">{executionLabels[info.executionStatus]}</small>}</>;
    const prices = <><span className="ui-mono">{money(info.referenceUnitPriceMinor)} × {info.quantityRequested}</span>
        {purchase ? <span className="ui-mono" data-kind="actual">{t('rowActualPrefix')}{money(purchase.unitPriceMinor)} × {purchase.quantity}</span>
          : info.maxUnitPriceMinor != null && <span className="ui-mono" data-kind="cap">{t('rowCapPrefix')}{money(info.maxUnitPriceMinor)}</span>}</>;
    if (!meta) return <div className="portal-mobile-product" data-highlight={highlight.has(id) || undefined}>
      <button type="button" data-task-trigger={id} aria-current={current || undefined} onClick={() => requestOpenTask(id)}>
        <span className="portal-mobile-product__heading">{itemHeading}<span>{statusBadge}</span></span>
        <span className="portal-mobile-product__prices ui-mono">{prices}</span>
        {info.note && <small className="customer-portal__note-preview">{info.note}</small>}
      </button>
      {images}
    </div>;
    return <tr className="task-management-task-row customer-portal__row" data-flat-row={meta.hideCustomerRow || undefined}
      data-last-item={meta.isLastInCustomer || undefined} data-locked={info.locked || undefined}
      data-current={current || undefined} data-highlight={highlight.has(id) || undefined}
      onClick={event => { if (!isInteractiveRowTarget(event.target)) requestOpenTask(id); }}>
      <td>
        <button type="button" className="customer-portal__item-trigger" data-task-trigger={id}
          aria-current={current ? 'true' : undefined} onClick={() => requestOpenTask(id)}>
          {itemHeading}
          {info.note && <small className="customer-portal__note-preview">{info.note}</small>}
        </button>
        {images}
      </td>
      <td>
        {statusBadge}
      </td>
      <td className="customer-portal__money">
        {prices}
      </td>
      <td data-stop-row className="customer-portal__actions">
        {editable ? <span className="customer-portal__action-group">
          <Button variant="ghost" size="icon" scene={portalScene} className="size-8" aria-label={t('rowEditAria', { item: info.itemName })} title={t('rowEditTitle')}
            onClick={() => requestOpenTask(id)}>
            <Pencil size={14} aria-hidden="true" />
          </Button>
          {canRemove && <Button variant="ghost" size="icon" scene={portalScene} className="customer-portal__withdraw-action size-8"
            aria-label={t('rowWithdrawAria', { item: info.itemName })} title={t('rowWithdrawTitle')} onClick={() => setRowWithdrawId(id)}>
            <Undo2 size={14} aria-hidden="true" />
          </Button>}
        </span> : info.locked ? <LockReasonPopover scene={portalScene} reason={info.lockReason} itemName={info.itemName} />
          : <span className="customer-portal__row-chevron" aria-hidden="true"><ChevronRight size={15} /></span>}
      </td>
    </tr>;
  }

  let detail: ReactNode = null;
  let detailTitle = t('detailTitle');
  if (panel.kind === 'task') {
    const task = taskMap.get(panel.taskId);
    const managedTask = managedMap.get(panel.taskId);
    if (task && managedTask) {
      const boothKey = taskBoothGroup(managedTask.row);
      const ownBoothTasks = managed.filter(item => taskBoothGroup(item.row) === boothKey)
        .flatMap(item => taskMap.get(item.row.taskId) ?? []);
      const owner = catalog?.locate(task.joinedBoothIds?.[0] ?? task.eventBoothId)?.booth
        ?? catalog?.joined.get(task.eventBoothId);
      const catalogItems = resolveBoothCatalogProducts(owner && { halls: [{ booths: [owner] }] }, {
        eventBoothId: task.eventBoothId,
        boothId: task.joinedBoothIds?.[0],
        joinedBoothId: task.joinedBoothIds?.[1],
      });
      const existingProducts = mergeBoothExistingProducts({
        catalogProducts: catalogItems,
        rows: ownBoothTasks,
        hideReferencePrice: fieldPolicy.referenceUnitPriceMinor === 'hidden',
        allowMaxPriceFallback: false,
      });
      detail = <TaskDetail scene={portalScene} compact={compact} key={task.taskId} task={task} existingProducts={existingProducts} managed={managedTask} portal={portal}
        canEdit={canEdit} canRemove={canRemove} fieldPolicy={fieldPolicy}
        editSessions={editSessions} actions={actions} onClose={requestClose} onOpenBooth={() => requestOpenBooth(managedTask)} onSaved={handleSaved}
        onRequestWithdraw={() => setRowWithdrawId(task.taskId)} onDirtyChange={reportDirty} />;
    } else {
      detail = <div className="customer-portal-detail" data-ui-scene={portalScene}>
        <p className="customer-portal-detail__hint" role="status">{t('detailMissingHint')}</p>
        <div className="customer-portal-detail__actions">
          <Button variant="secondary" size="md" scene={portalScene} onClick={requestClose}>{t('backToListBtn')}</Button>
        </div>
      </div>;
    }
  } else if (panel.kind === 'booth') {
    const task = taskMap.get(panel.taskId);
    if (task) {
      const boothKey = taskBoothGroup(managedMap.get(task.taskId)!.row);
      const boothTasks = managed.filter(item => taskBoothGroup(item.row) === boothKey)
        .flatMap(item => taskMap.get(item.row.taskId) ?? []);
      const found = catalog?.locate(task.joinedBoothIds?.[0] ?? task.eventBoothId);
      const location = found && (found.hall.mapId === task.eventMapId || found.hall.day === task.eventDay)
        ? catalog?.usableHall(found.hall.id, found.hall.day) : undefined;
      const booth = found?.booth;
      detailTitle = t('detailBoothTitle', { code: task.boothCode || t('unmatchedBooth') });
      detail = <BoothDetail scene={portalScene} compact={compact} key={boothKey} task={task} boothTasks={boothTasks} portal={portal}
        canEdit={canEdit} canAdd={canAdd && Boolean(location && booth)} actions={actions}
        onClose={requestClose} onOpenTask={requestOpenTask} onBoothPriorityUpdated={handleBoothPriorityUpdated}
        onAdd={location && booth ? () => requestQuickAdd(location, booth, task.joinedBoothIds ? task.boothCode : undefined) : undefined} />;
    }
  } else if (panel.kind === 'add' && catalog && ((canEdit && fieldPolicy.allowAdd) || addingSessionKey === panel.key)) {
    detailTitle = t('addTitle');
    detail = <AddDemandForm aiBoothNoteEnabled={portal?.aiBoothNoteEnabled} detectSourceUrl={detectPublicAutofillUrlFromInput} scene={portalScene} compact={compact} client={client} token={token} key={panel.key} sessionKey={panel.key} sessions={addSessions} draft={getAddDraft(panel.key)}
      transitioning={addingSessionKey === panel.key} catalog={catalog} existingTasks={snapshot.tasks}
      productQuickPresets={portal.showProductQuickPresets ? portal.productQuickPresets : EMPTY_QUICK_PRESETS}
      fieldPolicy={fieldPolicy}
      effectiveAi={effectiveAi}
      priorityMode={priorityMode} allowedPriorities={allowedPriorities}
      frozenDays={portal.frozenDays} days={days}
      allowedEventDays={portal.allowedEventDays} allowedHalls={portal.allowedHalls}
      target={{ day: panel.day, hallId: panel.hallId, boothId: panel.boothId, joinedBoothCode: panel.joinedBoothCode, aiExpanded: panel.aiExpanded }}
      actions={actions} onClose={requestClose} onAdded={handleAdded} onDirtyChange={reportDirty} />;
  }

  const mobileSheetOpen = isPortalSheetOpen(panel.kind, detail !== null);
  const guard = pendingSwitch && dirty ? <div ref={guardRef} className="customer-portal-detail__guard" role="alertdialog"
    aria-labelledby={guardTitleId} aria-describedby={guardDescriptionId} tabIndex={-1}>
    <div>
      <strong id={guardTitleId}>{t('dirtyGuardTitle')}</strong>
      <p id={guardDescriptionId}>{t('dirtyGuardDesc', { label: pendingSwitch.label })}</p>
    </div>
    <div className="customer-portal-detail__guard-actions">
      <Button variant="secondary" size="sm" scene={portalScene} onClick={() => commitSwitch(pendingSwitch.run)}>{t('dirtyGuardDiscard')}</Button>
      <Button variant="ghost" size="sm" scene={portalScene} onClick={() => setPendingSwitch(undefined)}>{t('dirtyGuardStay')}</Button>
    </div>
  </div> : null;

  const filterFields = <>
    <label className="customer-portal__filter">
      <span>{t('filterDayLabel')}</span>
      <select value={day} onChange={event => chooseDay(event.currentTarget.value)}>
        <option value="">{t('filterAllDays')}</option>
        {dayOptions.map(value => <option key={value} value={value}>{dayLabel(value, days, locale)}</option>)}
        {hasUndated && <option value={noDay}>{t('undatedDay')}</option>}
      </select>
    </label>
    <label className="customer-portal__filter">
      <span>{t('filterHallLabel')}</span>
      <select value={hall} onChange={event => chooseHall(event.currentTarget.value)}>
        <option value="">{t('filterAllHalls')}</option>
        {hallOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  </>;

  const effectiveTab = hasChatRooms ? activeTab : 'demands';
  const scopeDays = [...new Set((portal.allowedEventDays ?? []).filter(Boolean))].sort();
  const scopeHalls = portal.allowedHalls ?? [];
  const hasOutOfScopeTask = snapshot.tasks.some(task => task.lockReason === 'out_of_portal_scope');
  const modePillLabel = canEdit
    ? t('modeEditable')
    : portal.writeLockReason === 'cutoff_locked'
      ? t('modeCutoffLocked')
      : portal.writeLockReason === 'realtime_import_disabled'
        ? t('modeRealtimeDisabled')
        : t('modeReadOnly');
  const displayCustomerName = portal.customerName.trim() || t('unnamedCustomer');
  const portalUrl = (() => {
    if (!token) return window.location.href;
    try {
      return buildCustomerPortalUrl(window.location.origin, window.location.pathname, token);
    } catch {
      return '';
    }
  })();
  const hasIdentityOrPinControls = Boolean(
    portal.identity?.hasCollision || portal.identity?.canEditIdentity || portal.recoveryPin?.fromPublicIntake,
  );

  const modeBadges = <>
      {isLiveDirectThrough && (
        <span className="customer-portal__live-pill" role="status">
          <i className="customer-portal__live-dot" aria-hidden="true" />
          {t('liveDirectPill')}
        </span>
      )}
      <span className="customer-portal__mode-pill" data-mode={canEdit ? 'editable' : 'read_only'}>
        {canEdit ? <Pencil size={12} aria-hidden="true" /> : <Lock size={12} aria-hidden="true" />}
        {modePillLabel}
      </span>
  </>;
  const viewTabs = hasChatRooms ? (
        <nav className="customer-portal__view-tabs" role="tablist" aria-label={t('viewTabsAria')}>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'demands'}
            className="customer-portal__view-tab"
            data-active={effectiveTab === 'demands' || undefined}
            onClick={() => setActiveTab('demands')}
          >
            <ClipboardList size={15} aria-hidden="true" />
            <span>{t('tabDemands')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'chat'}
            className="customer-portal__view-tab"
            data-active={effectiveTab === 'chat' || undefined}
            onClick={() => setActiveTab('chat')}
          >
            <MessageSquare size={15} aria-hidden="true" />
            <span>{t('tabChat')}</span>
            <span className="customer-portal__view-tab-count ui-num">{portal.chatRooms.length}</span>
          </button>
        </nav>
      ) : null;
  // Claimed child portals may hide the event name; never render an empty title.
  const visibleEventTitle = portal && portal.showEventName !== false && portal.eventName.trim()
    ? portal.eventName : t('defaultEventTitle');

  return <PriorityDisplayStyleProvider mode={priorityMode} style={priorityDisplayStyle} locale={locale}>
    <main className="customer-portal" lang={locale} data-ui-root="" data-ui-scene={portalScene} data-portal-mode={portal.accessMode}
    data-portal-state={portalState} data-active-tab={effectiveTab}>
    <PortalTopbar scene={portalScene} languageSwitcher={!isMobileTouch ? <LanguageSwitcher compact className="language-switcher--desktop-only" /> : undefined}>
      <div className="customer-portal__identity">
        <strong className="customer-portal__event" title={visibleEventTitle}>{visibleEventTitle}</strong>
        <span className="customer-portal__customer">
          <span title={displayCustomerName}>{displayCustomerName}</span>{t('customerListSuffix')}
        </span>
      </div>
      {!isMobileTouch && modeBadges}
      {hasIdentityOrPinControls && (
        <Button
          variant="ghost"
          size="sm"
          scene={portalScene}
          className="customer-portal__notice-trigger"
          aria-label={t('identityPinAria')}
          title={t('identityPinAria')}
          onClick={() => setIdentityDialog({
            open: true,
            section: portal.identity?.hasCollision ? 'identity' : 'pin',
          })}
        >
          <KeyRound size={14} aria-hidden="true" />
          {!isMobileTouch && (
            portal.recoveryPin?.fromPublicIntake
              ? (portal.recoveryPin.enabled ? t('identityPinSetLabel') : t('identityPinLabel'))
              : t('identitySuffixLabel')
          )}
        </Button>
      )}
      <PortalTopbarNoticeSlot scene={portalScene} isMobileTouch={isMobileTouch} hasNotice={Boolean(activeNotice)}
        expiresAt={portal.expiresAt} onOpenNotice={() => setNoticeManualOpen(true)} />
      <Button variant="ghost" size="icon" scene={portalScene} className="customer-portal__refresh size-9" aria-label={t('refreshListAria')}
        title={t('refreshListAria')} disabled={refreshing} onClick={() => void load()}>
        <RotateCw size={15} aria-hidden="true" data-spinning={refreshing || undefined} />
      </Button>
    </PortalTopbar>

    <div className="customer-portal__main">
      <p className="customer-portal__sr" role="status" aria-live="polite">{announcement}</p>
      {effectiveTab === 'demands' && <>
        {portal.eventFinalized ? <section className="customer-portal__banner" data-tone="danger" role="status">
          <Lock size={15} aria-hidden="true" /><span>{t('bannerFinalized')}</span>
        </section> : portal.eventClosed ? <section className="customer-portal__banner" data-tone="warn" role="status">
          <Lock size={15} aria-hidden="true" /><span>{t('bannerClosed')}</span>
        </section> : portal.accessMode === 'read_only' ? <section className="customer-portal__banner" data-tone="info" role="status">
          <Info size={15} aria-hidden="true" /><span>{t('bannerReadOnly')}</span>
        </section> : portal.writeLockReason === 'cutoff_locked' ? <section className="customer-portal__banner" data-tone="warn" role="status">
          <Lock size={15} aria-hidden="true" /><span>{t('bannerCutoffLocked')}</span>
        </section> : portal.writeLockReason === 'realtime_import_disabled' ? <section className="customer-portal__banner" data-tone="warn" role="status">
          <Lock size={15} aria-hidden="true" /><span>{t('bannerRealtimeDisabled')}</span>
        </section> : null}
        {expiresSoon && formattedExpiry && <section className="customer-portal__banner" data-tone="info" role="status">
          <Info size={15} aria-hidden="true" /><span>{t('bannerExpiresSoon', { expiry: formattedExpiry })}</span>
        </section>}
        {portal.recoveryPin?.fromPublicIntake && (
          <PortalIntakeWelcomeBanner
            linkId={portal.linkId}
            portalUrl={portalUrl}
            recoveryPin={portal.recoveryPin}
            onOpenPinDialog={() => setIdentityDialog({ open: true, section: 'pin' })}
          />
        )}
        {portal.identity?.hasCollision && (
          <section className="customer-portal__banner" data-tone="info" role="status">
            <Info size={15} aria-hidden="true" />
            <span>
              {t('bannerCollisionPrefix')}<strong>#{portal.identity.nameSuffix}</strong>{t('bannerCollisionSuffix')}
            </span>
            {portal.identity.canEditIdentity !== false && (
              <Button
                variant="ghost"
                size="sm"
                scene={portalScene}
                onClick={() => setIdentityDialog({ open: true, section: 'identity' })}
              >
                {t('bannerEditIdentityBtn')}
              </Button>
            )}
          </section>
        )}
        {hasScopeRestriction && (
          <section className="customer-portal__scope-bar" aria-label={t('portalScopeBarAria')}>
            <div className="customer-portal__scope-head">
              <Compass size={15} aria-hidden="true" />
              <strong>{t('portalScopeBarTitle')}</strong>
            </div>
            <div className="customer-portal__scope-pills">
              <div className="customer-portal__scope-group">
                <span className="customer-portal__scope-label">{t('portalScopeDaysLabel')}</span>
                {scopeDays.length > 0
                  ? scopeDays.map(value => <span key={value} className="customer-portal__scope-pill ui-num">{dayLabel(value, days, locale)}</span>)
                  : <span className="customer-portal__scope-pill customer-portal__scope-pill--muted">{t('portalScopeAllDays')}</span>}
              </div>
              <div className="customer-portal__scope-group">
                <span className="customer-portal__scope-label">{t('portalScopeHallsLabel')}</span>
                {scopeHalls.length > 0
                  ? scopeHalls.map(item => <span key={item.id} className="customer-portal__scope-pill">{formatScopeHallName(item) || t('unnamedHall')}</span>)
                  : <span className="customer-portal__scope-pill customer-portal__scope-pill--muted">{t('portalScopeAllHalls')}</span>}
              </div>
            </div>
            {hasOutOfScopeTask && <small className="customer-portal__scope-note">{t('portalScopeReadonlyHint')}</small>}
          </section>
        )}
      </>}
      {refreshError && <section className="customer-portal__banner" data-tone="warn" role="alert">
        <AlertTriangle size={15} aria-hidden="true" /><span>{refreshError}</span>
        <Button variant="ghost" size="sm" scene={portalScene} onClick={() => void load()}>{t('retryBtn')}</Button>
      </section>}
      {notice && <section className="customer-portal__notice" data-tone={notice.tone} role="status">
        <span>{notice.text}</span>
        <Button variant="ghost" size="icon" scene={portalScene} className="size-7" aria-label={t('closeNoticeAria')} onClick={() => setNotice(undefined)}>
          <X size={13} aria-hidden="true" />
        </Button>
      </section>}

      {!isMobileTouch && hasChatRooms && (
        <div className="customer-portal__view-bar" data-active-tab={effectiveTab}>
          {viewTabs}
          {effectiveTab === 'chat' && (
            <PortalChatRoomTabs
              rooms={portal.chatRooms}
              days={portal.days}
              selectedRoomId={activeChatRoomId}
              sendingRoomId={chatSendingRoomId}
              onSelectRoom={setSelectedChatRoomId}
              className="customer-portal__chat-rooms"
            />
          )}
        </div>
      )}

      {hasChatRooms && client && token && (
        <div className="customer-portal__chat-pane" hidden={effectiveTab !== 'chat'}>
          <CustomerPortalChatPanel scene={portalScene} mobileShell={isMobileTouch}
            client={client}
            token={token}
            portal={portal}
            days={portal.days}
            active={effectiveTab === 'chat'}
            selectedRoomId={activeChatRoomId}
            onSelectRoom={setSelectedChatRoomId}
            onSendingRoomChange={setChatSendingRoomId}
            hideRoomTabs={!isMobileTouch}
            onReloadPortal={() => void load()}
          />
        </div>
      )}

      <div className="customer-portal__demands-pane" hidden={effectiveTab !== 'demands'}>
      {isMobileTouch ? <MobilePortalSummary customer={displayCustomerName} badges={modeBadges} summary={summary} /> : <section className="customer-portal__kpi" aria-label={t('summaryAria')}>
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
      </section>}

      <section className="customer-portal__toolbar" aria-label={t('toolbarAria')}>
        <label className="customer-portal__search">
          <Search size={15} aria-hidden="true" />
          <span className="customer-portal__sr">{t('searchSr')}</span>
          <input type="search" value={query} placeholder={t('searchPlaceholder')} onChange={event => setQuery(event.currentTarget.value)} />
          {query && <button type="button" className="customer-portal__search-clear" aria-label={t('clearSearchAria')} onClick={() => setQuery('')}>
            <X size={13} aria-hidden="true" />
          </button>}
        </label>
        {isMobileTouch ? <MobilePortalFilters scene={portalScene} count={secondaryFilterCount} fields={filterFields}
          reset={resetSecondaryFilters} /> : compact ? <Popover>
          <PopoverTrigger className="customer-portal__filter-trigger" aria-label={activeFilterCount ? t('filterTriggerAriaCount', { count: activeFilterCount }) : t('filterTriggerAria')}>
            <SlidersHorizontal size={14} aria-hidden="true" />{t('filterTrigger')}{activeFilterCount > 0 && <span className="ui-num">（{activeFilterCount}）</span>}
          </PopoverTrigger>
          <PopoverContent scene={portalScene} side="bottom" align="end" className="customer-portal-filter-popover w-[280px]">
            <PopoverTitle>{t('filterPopoverTitle')}</PopoverTitle>
            <div className="customer-portal-filter-popover__fields">
              <label className="customer-portal__filter">
                <span>{t('filterStatusLabel')}</span>
                <select value={status} onChange={event => setStatus(event.currentTarget.value as StatusFilter)}>
                  {statusFilters.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              {filterFields}
              {hasFilters && <Button variant="ghost" size="sm" scene={portalScene} onClick={clearFilters}>{t('resetFilters')}</Button>}
            </div>
          </PopoverContent>
        </Popover> : <>
          <div className="customer-portal__status-scroll">
            <SegmentedControl<StatusFilter> aria-label={t('filterStatusLabel')} size="sm" scene={portalScene} value={status} onValueChange={setStatus}>
              {statusFilters.map(([value, label]) => <SegmentedControlItem key={value} value={value}>{label}</SegmentedControlItem>)}
            </SegmentedControl>
          </div>
          <div className="customer-portal__filters">{filterFields}</div>
          {hasFilters && <Button variant="ghost" size="sm" scene={portalScene} onClick={clearFilters}>{t('resetFilters')}</Button>}
        </>}
        {isMobileTouch && <div className="portal-mobile-status" role="group" aria-label={t('filterStatusLabel')}>
          {statusFilters.map(([value, label]) => <button key={value} type="button" aria-pressed={status === value}
            onClick={() => setStatus(value)}>{label}</button>)}
        </div>}
        {!isMobileTouch && canAdd && <Button variant="primary" size="md" scene={portalScene} className="customer-portal__add" onClick={() => requestAdd()}>
          <Plus size={15} aria-hidden="true" />{t('addDemandBtn')}
        </Button>}
      </section>

      <div className="customer-portal__layout">
        <section className="customer-portal__list" aria-label={t('listAria')}>
          <div className="customer-portal__list-meta ui-num" aria-live="polite">
            <strong>{t('listCount', { count: filtered.length })}</strong>
            {hasFilters && <span>{t('listTotalCount', { total: managed.length })}</span>}
          </div>
          <div className="customer-portal__table-wrap">
            {filtered.length && isMobileTouch ? <MobilePortalStream tasks={filtered} halls={groupCatalog?.halls} frozenDays={portal.frozenDays}
              dayLabel={value => dayLabel(value, days, locale)} priorityMode={priorityMode} activeTaskId={activeTaskId} onOpenBooth={requestOpenBooth}
              onQuickAdd={canAdd ? requestQuickAdd : undefined} renderProduct={task => renderRow(task)} /> : filtered.length ? <table className="task-management-table customer-portal__table" aria-label={t('listAria')}>
              <thead><tr>
                <th scope="col">{t('colItem')}</th>
                <th scope="col">{t('colStatus')}</th>
                <th scope="col">{t('colBudgetActual')}</th>
                <th scope="col"><span className="customer-portal__sr">{t('colActionsSr')}</span></th>
              </tr></thead>
              <TaskManagementGroups tasks={filtered} catalog={groupCatalog} colSpan={4} dayLabel={value => dayLabel(value, days, locale)}
                selectedDay={day} hideCustomerRows showEmptyHalls={false} lockedDays={portal.frozenDays}
                priorityMode={priorityMode}
                activeTaskId={activeTaskId} activeBoothId={activeBoothId}
                onSelectBooth={requestOpenBooth} onQuickAddBooth={canAdd ? requestQuickAdd : undefined}
                renderTask={renderRow} />
            </table> : <div className="customer-portal__empty">
              <ClipboardList size={22} aria-hidden="true" />
              <p>{managed.length ? t('emptyFiltered') : t('emptyNone')}</p>
              {managed.length > 0 ? <Button variant="tonal" size="sm" scene={portalScene} onClick={clearFilters}>{t('clearFilters')}</Button>
                : canAdd && <Button variant="primary" size="sm" scene={portalScene} onClick={() => requestAdd()}>
                  <Plus size={14} aria-hidden="true" />{t('addDemandBtn')}
                </Button>}
            </div>}
          </div>
        </section>

        {!compact && <aside className="customer-portal__detail" aria-label={t('detailAria')} aria-live="polite"
          onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
            if (event.key === 'Escape' && !event.defaultPrevented && panel.kind !== 'none') {
              event.preventDefault();
              requestClose();
            }
          }}>
          {guard}
          {detail ?? <div className="customer-portal__detail-placeholder">
            <ClipboardList size={24} aria-hidden="true" />
            <strong>{t('detailSelectPrompt')}</strong>
            <p>{detailPlaceholderText()}</p>
            {canAdd && <Button variant="primary" size="md" scene={portalScene} onClick={() => requestAdd()}>
              <Plus size={14} aria-hidden="true" />{t('addDemandBtn')}
            </Button>}
          </div>}
        </aside>}
      </div>
      </div>
    </div>

    {isMobileTouch && !mobileSheetOpen && <MobilePortalThumbBar scene={portalScene} tabs={viewTabs}
      count={summary.total} recorded={summary.recorded}
      onAdd={effectiveTab === 'demands' && canAdd ? () => requestAdd() : undefined}
      onAiAdd={effectiveTab === 'demands' && canUseAi ? () => requestAdd({ aiExpanded: true }) : undefined} />}
    {!isMobileTouch && compact && effectiveTab === 'demands' && canAdd && panel.kind === 'none' && <Button variant="primary" size="lg" scene={portalScene} className="customer-portal__fab"
      aria-label={t('addDemandBtn')} onClick={() => requestAdd()}>
      <Plus size={18} aria-hidden="true" />{t('addDemandBtn')}
    </Button>}

    {compact && <MobileBottomSheet open={mobileSheetOpen} title={detailTitle} scene={portalScene}
      beforeClose={() => {
        if (panel.kind === 'add' && (addingSessionKey === panel.key || addSessions.current.get(panel.key)?.submitting)) return false;
        if (!dirty) return true;
        requestClose();
        return false;
      }}
      onClose={requestClose}>
      {guard}
      {detail}
    </MobileBottomSheet>}

    <WithdrawDialog scene={portalScene} task={rowWithdrawTask}
      open={Boolean(canRemove && rowWithdrawTask && !rowWithdrawTask.locked)}
      onOpenChange={open => { if (!open) setRowWithdrawId(undefined); }} onConfirm={withdraw} />

    {activeNotice && <PortalNoticeDialog token={token ?? null} scene={portalScene} client={client} notice={activeNotice} expiresAt={portal.expiresAt} open={noticeOpen} mustRead={mustReadNotice}
      updated={noticeUpdated} onConfirm={confirmNotice} onClose={() => setNoticeManualOpen(false)} />}
    {hasIdentityOrPinControls && token && (
      <PortalIdentityPinDialog
        open={identityDialog.open}
        onOpenChange={open => setIdentityDialog(prev => ({ ...prev, open }))}
        token={token}
        portalUrl={portalUrl}
        identity={portal.identity ?? null}
        recoveryPin={portal.recoveryPin ?? null}
        initialSection={identityDialog.section}
        onUpdated={() => void load()}
      />
    )}
    <PortalImageLightbox open={lightbox !== null} title={lightbox?.title ?? t('lightboxDefaultTitle')} items={lightbox?.items ?? []}
      index={lightbox?.index ?? 0} signedUrls={signedUrls} failedPaths={failedImagePaths} onImageError={handleSignedImageError}
      onRetry={handleRetrySignedImage} onIndexChange={next => setLightbox(prev => prev ? { ...prev, index: next } : null)}
      onOpenChange={open => { if (!open) setLightbox(null); }} />
  </main>
  </PriorityDisplayStyleProvider>;
}

export { formatPortalExpiryTokyo } from './customer-portal/portal-model.ts';

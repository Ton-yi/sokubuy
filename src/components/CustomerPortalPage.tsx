import {
  PRIORITY_LABELS as priorityLabels, type DemandPriority, type EventPriorityMode,
} from '../domain/priority.ts';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  AlertTriangle, Check, ChevronRight, ClipboardList, Clock, Info, KeyRound, Lock, MessageSquare, Pencil,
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
  EMPTY_QUICK_PRESETS, INVALID_MESSAGE, noDay, nameOrder, statusLabels, baseStatusFilters,
  statusFiltersWithAllocation, executionLabels, money, dayLabel, formatPortalExpiryTokyo, taskStatus,
  useMediaQuery, noticeKeyOf, demandPreviewItems, clearAddSessionsWithRevoke, discardPathsFor,
} from './customer-portal/portal-model.ts';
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
  const formattedExpiry = formatPortalExpiryTokyo(expiresAt);
  if (!formattedExpiry || !expiresAt) return null;
  return <p className="customer-portal-notice-dialog__expiry">
    <Clock size={13} aria-hidden="true" />
    <span className="customer-portal-notice-dialog__expiry-label">链接有效至</span>
    <time className="ui-num" dateTime={expiresAt}>{formattedExpiry}</time>
    <span className="customer-portal-notice-dialog__expiry-zone">日本时间</span>
  </p>;
}

export function PortalTopbarNoticeSlot({ scene: portalScene, isMobileTouch, hasNotice, expiresAt, onOpenNotice }: {
  scene: AppearanceScene;
  isMobileTouch: boolean;
  hasNotice: boolean;
  expiresAt: string | null | undefined;
  onOpenNotice: () => void;
}) {
  if (hasNotice) {
    return <Button variant="ghost" size="sm" scene={portalScene} className="customer-portal__notice-trigger"
      aria-label="查看填写须知" title="查看填写须知" onClick={onOpenNotice}>
      <ReceiptText size={14} aria-hidden="true" />{!isMobileTouch && '填写须知'}
    </Button>;
  }
  const formattedExpiry = formatPortalExpiryTokyo(expiresAt);
  if (!formattedExpiry || !expiresAt) return null;
  return <span
    className="customer-portal__expiry-pill ui-num"
    title={`链接有效至 ${formattedExpiry}（日本时间）`}
    aria-label={`链接有效至 ${formattedExpiry}`}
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
  return <Dialog open={open} onOpenChange={next => {
    if (next) return;
    if (mustRead) return;
    onClose();
  }}>
    <DialogContent size="md" scene={portalScene} showClose={!mustRead} closeLabel="关闭填写须知"
      className="customer-portal-notice-dialog">
      <DialogHeader className="customer-portal-notice-dialog__head" data-must-read={mustRead || undefined}>
        <span className="customer-portal-notice-dialog__icon" data-tone={updated ? 'warn' : 'accent'} aria-hidden="true">
          {updated ? <AlertTriangle size={18} /> : <ReceiptText size={18} />}
        </span>
        <div className="customer-portal-notice-dialog__title-wrap">
          <DialogTitle className="customer-portal-notice-dialog__title">{notice.title || '填写须知'}</DialogTitle>
          <div className="customer-portal-notice-dialog__meta">
            <span className="customer-portal-notice-dialog__subtitle">主办团队填写说明</span>
            <span className={updated ? 'customer-portal-notice-dialog__badge' : 'customer-portal-notice-dialog__version'}
              data-tone={updated ? 'warn' : undefined}>
              {updated ? <>说明已更新 · 第 <span className="ui-num">v{notice.version}</span> 版</>
                : <>第 <span className="ui-num">v{notice.version}</span> 版</>}
            </span>
          </div>
          <DialogDescription className="customer-portal-notice-dialog__desc">
            {mustRead ? '请先阅读本须知再继续填写需求。' : '以下为主办团队提供的填写说明，可随时回来重看。'}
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
            <Check size={14} aria-hidden="true" />我已阅读并知晓
          </Button>
          : <Button variant="primary" size="md" scene={portalScene} onClick={onClose}>我知道了</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
export default function CustomerPortalPage({ hash }: { hash: string }) {
  const token = useMemo(() => parseCustomerPortalHash(hash), [hash]);
  // Each link owns its snapshot, drafts and signed URLs, including during the first render after a switch.
  return <CustomerPortalSession key={token ?? ''} token={token} />;
}

function CustomerPortalSession({ token }: { token: ReturnType<typeof parseCustomerPortalHash> }) {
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
        ? '我的需求清单 · 即売会オーダーメイド'
        : `${portal.eventName} · 我的需求清单 · 即売会オーダーメイド`)
      : phase === 'invalid' ? '分享链接不可用 · 即売会オーダーメイド' : '客户需求清单 · 即売会オーダーメイド';
  }, [phase, portal]);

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
  const statusFilters = summary.pendingAllocation > 0 || status === 'pending_allocation'
    ? statusFiltersWithAllocation
    : baseStatusFilters;
  const hasUndated = managed.some(({ row }) => !row.eventDay);
  const dayOptions = [...new Set(managed.flatMap(({ row }) => row.eventDay ? [row.eventDay] : []))].sort();
  const hallOptions = [...new Map(managed.map(({ row }) => [JSON.stringify([row.venueName, row.hallName]),
    [row.venueName, row.hallName].filter(Boolean).join(' · ') || '未指定展厅'] as const)).entries()]
    .sort((a, b) => nameOrder.compare(a[1], b[1]));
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
  const secondaryFilterCount = activePortalSecondaryFilters(day, hall);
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
    setNotice({ tone: 'warn', text: '主办团队已关闭新增需求功能，已自动关闭新增表单。' });
  }, [phase, canEdit, fieldPolicy.allowAdd, panel, addingSessionKey]);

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
    guardSwitch(task ? [task.boothCode, task.itemName].filter(Boolean).join(' · ') : '需求详情',
      panel.kind === 'task' && panel.taskId === taskId, () => setPanel({ kind: 'task', taskId }));
  }

  function requestOpenBooth(task: ManagedTask) {
    rememberFocus();
    guardSwitch(`摊位 ${task.row.boothCode || '未匹配摊位'}`,
      panel.kind === 'booth' && boothAnchor !== undefined && taskBoothGroup(boothAnchor.row) === taskBoothGroup(task.row),
      () => setPanel({ kind: 'booth', taskId: task.row.taskId }));
  }

  function requestAdd(target: AddTarget = {}) {
    if (!canAdd) return;
    rememberFocus();
    const label = target.boothId ? `为 ${target.joinedBoothCode ?? '所选摊位'} 新增需求` : '新增需求';
    guardSwitch(label, false, () => setPanel({ kind: 'add', key: ++addKey.current, ...target }));
  }

  function requestQuickAdd(location: TaskEntryHall, booth: TaskEntryBooth, joinedBoothCode?: string) {
    if (!canAdd) return;
    requestAdd({ day: location.day, hallId: location.id, boothId: booth.id, joinedBoothCode: joinedBoothCode ?? booth.code });
  }

  function requestClose() {
    if (panel.kind === 'add' && (addingSessionKey === panel.key || addSessions.current.get(panel.key)?.submitting)) return;
    guardSwitch('需求清单', panel.kind === 'none', () => {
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
      return '该需求当前无法操作，已重新读取清单。';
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
    return cause instanceof Error ? cause.message : '暂时无法确认提交结果，可保留当前输入稍后重试。';
  }

  const actions: PortalActions = {
    edit: (patch, opId, signal) => {
      if (!client || !token) throw new CustomerPortalAccessError(INVALID_MESSAGE);
      return editCustomerPortalTask(client, token, patch, opId, signal);
    },
    add: (draft, opId, signal) => {
      if (!client || !token) throw new CustomerPortalAccessError(INVALID_MESSAGE);
      return addCustomerPortalDemand(client, token, draft, opId, signal);
    },
    updateBoothPriority: (input, signal) => {
      if (!client || !token) throw new CustomerPortalAccessError(INVALID_MESSAGE);
      return updateCustomerPortalBoothPriority(client, token, input, signal);
    },
    uploadDemandImage: async (file, scope, signal, options) => {
      if (!client || !token) throw new CustomerPortalAccessError(INVALID_MESSAGE);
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
    if (!canRemove) return '主办团队已关闭撤回需求功能。';
    if (!client || !token) return INVALID_MESSAGE;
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
      setNotice({ tone: 'ok', text: `已撤回「${task.itemName}」。` });
      setAnnouncement(`已撤回 ${task.itemName}`);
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
      return reportError(cause) || '暂时无法撤回，请稍后重试。';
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
    if (hasFilters) { setQuery(''); setStatus('all'); setDay(''); setHall(''); }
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

  function clearFilters() {
    setQuery('');
    setStatus('all');
    setDay('');
    setHall('');
  }

  if (phase === 'invalid') {
    return <main className="customer-portal" data-ui-root="" data-ui-scene={portalScene} data-portal-state="invalid">
      <PortalTopbar scene={portalScene} />
      <PortalStateCard tone="danger" title="分享链接不可用" message={INVALID_MESSAGE} />
    </main>;
  }

  if (phase === 'unavailable' || (phase === 'loading' && !client)) {
    return <main className="customer-portal" data-ui-root="" data-ui-scene={portalScene} data-portal-state="unavailable">
      <PortalTopbar scene={portalScene} />
      <PortalStateCard tone="warn" title="暂时无法打开需求清单"
        message={client ? '暂时无法读取客户清单，请检查网络后重试。' : '服务暂时不可用，请稍后再试。'}
        action={client ? <Button variant="primary" size="md" scene={portalScene} loading={refreshing} onClick={() => void load()}>
          <RotateCw size={14} aria-hidden="true" />重新读取
        </Button> : undefined} />
    </main>;
  }

  if (phase === 'loading' || !snapshot || !portal) {
    return <main className="customer-portal" data-ui-root="" data-ui-scene={portalScene} data-portal-state="loading">
      <PortalTopbar scene={portalScene} />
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
    if (!canEdit) return '可查看每项需求的现场进度与购买结果。';
    const parts: string[] = ['数量'];
    if (fieldPolicy.referenceUnitPriceMinor !== 'hidden' || fieldPolicy.maxUnitPriceMinor !== 'hidden') parts.push('价格');
    if (priorityFieldVisible) parts.push('优先级');
    if (fieldPolicy.note !== 'hidden') parts.push('备注');
    const withdraw = canRemove ? '，或撤回尚未开始购买的需求' : '';
    return `可在详情中修改${parts.join('、')}${withdraw}。`;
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
      ...demandPreviewItems(info.demandImages),
      ...info.externalImages.filter(image => image.source === 'request').map((image, i) => ({
        key: `request-${i}-${image.url}`, kind: 'external' as const, url: image.url, alt: `商品图 ${i + 1}`,
      })),
    ];
    const itemHeading = <span className="customer-portal__item-line">
      <strong>{info.itemName}</strong>
      {!priorityOff && info.priority !== 'normal' && <span className="customer-portal__priority" data-priority={info.priority}>{priorityLabels[info.priority]}</span>}
      {info.locked && <span className="customer-portal__lock-chip"><Lock size={10} aria-hidden="true" />已锁定</span>}
    </span>;
    const images = <PortalRowImageStrip items={rowImages} signedUrls={signedUrls} failedPaths={failedImagePaths}
      onImageError={handleSignedImageError} onOpenPreview={(items, index) => openPreview(info.itemName, items, index)} />;
    const statusBadge = <><span className="customer-portal__status" data-status={rowStatus}>{statusLabels[rowStatus]}</span>
        {rowStatus === 'pending' && info.executionStatus !== 'assigned' && <small className="customer-portal__exec">{executionLabels[info.executionStatus]}</small>}</>;
    const prices = <><span className="ui-mono">{money(info.referenceUnitPriceMinor)} × {info.quantityRequested}</span>
        {purchase ? <span className="ui-mono" data-kind="actual">实 {money(purchase.unitPriceMinor)} × {purchase.quantity}</span>
          : info.maxUnitPriceMinor != null && <span className="ui-mono" data-kind="cap">上限 {money(info.maxUnitPriceMinor)}</span>}</>;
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
          <Button variant="ghost" size="icon" scene={portalScene} className="size-8" aria-label={`编辑 ${info.itemName}`} title="编辑需求"
            onClick={() => requestOpenTask(id)}>
            <Pencil size={14} aria-hidden="true" />
          </Button>
          {canRemove && <Button variant="ghost" size="icon" scene={portalScene} className="customer-portal__withdraw-action size-8"
            aria-label={`撤回 ${info.itemName}`} title="撤回需求" onClick={() => setRowWithdrawId(id)}>
            <Undo2 size={14} aria-hidden="true" />
          </Button>}
        </span> : info.locked ? <LockReasonPopover scene={portalScene} reason={info.lockReason} itemName={info.itemName} />
          : <span className="customer-portal__row-chevron" aria-hidden="true"><ChevronRight size={15} /></span>}
      </td>
    </tr>;
  }

  let detail: ReactNode = null;
  let detailTitle = '需求详情';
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
        <p className="customer-portal-detail__hint" role="status">这项需求已不在清单中，可能已被撤回或调整。</p>
        <div className="customer-portal-detail__actions">
          <Button variant="secondary" size="md" scene={portalScene} onClick={requestClose}>返回清单</Button>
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
      detailTitle = `摊位 ${task.boothCode || '未匹配摊位'}`;
      detail = <BoothDetail scene={portalScene} compact={compact} key={boothKey} task={task} boothTasks={boothTasks} portal={portal}
        canEdit={canEdit} canAdd={canAdd && Boolean(location && booth)} actions={actions}
        onClose={requestClose} onOpenTask={requestOpenTask} onBoothPriorityUpdated={handleBoothPriorityUpdated}
        onAdd={location && booth ? () => requestQuickAdd(location, booth, task.joinedBoothIds ? task.boothCode : undefined) : undefined} />;
    }
  } else if (panel.kind === 'add' && catalog && ((canEdit && fieldPolicy.allowAdd) || addingSessionKey === panel.key)) {
    detailTitle = '新增需求';
    detail = <AddDemandForm aiBoothNoteEnabled={portal?.aiBoothNoteEnabled} detectSourceUrl={detectPublicAutofillUrlFromInput} scene={portalScene} compact={compact} client={client} token={token} key={panel.key} sessionKey={panel.key} sessions={addSessions} draft={getAddDraft(panel.key)}
      transitioning={addingSessionKey === panel.key} catalog={catalog} existingTasks={snapshot.tasks}
      productQuickPresets={portal.showProductQuickPresets ? portal.productQuickPresets : EMPTY_QUICK_PRESETS}
      fieldPolicy={fieldPolicy}
      effectiveAi={effectiveAi}
      priorityMode={priorityMode} allowedPriorities={allowedPriorities}
      frozenDays={portal.frozenDays} days={days}
      target={{ day: panel.day, hallId: panel.hallId, boothId: panel.boothId, joinedBoothCode: panel.joinedBoothCode, aiExpanded: panel.aiExpanded }}
      actions={actions} onClose={requestClose} onAdded={handleAdded} onDirtyChange={reportDirty} />;
  }

  const mobileSheetOpen = isPortalSheetOpen(panel.kind, detail !== null);
  const guard = pendingSwitch && dirty ? <div ref={guardRef} className="customer-portal-detail__guard" role="alertdialog"
    aria-labelledby={guardTitleId} aria-describedby={guardDescriptionId} tabIndex={-1}>
    <div>
      <strong id={guardTitleId}>当前编辑有尚未保存的修改</strong>
      <p id={guardDescriptionId}>切换到「{pendingSwitch.label}」会放弃未保存的内容。</p>
    </div>
    <div className="customer-portal-detail__guard-actions">
      <Button variant="secondary" size="sm" scene={portalScene} onClick={() => commitSwitch(pendingSwitch.run)}>放弃修改并切换</Button>
      <Button variant="ghost" size="sm" scene={portalScene} onClick={() => setPendingSwitch(undefined)}>留在当前编辑</Button>
    </div>
  </div> : null;

  const filterFields = <>
    <label className="customer-portal__filter">
      <span>活动日</span>
      <select value={day} onChange={event => setDay(event.currentTarget.value)}>
        <option value="">全部日期</option>
        {dayOptions.map(value => <option key={value} value={value}>{dayLabel(value, days)}</option>)}
        {hasUndated && <option value={noDay}>未指定日期</option>}
      </select>
    </label>
    <label className="customer-portal__filter">
      <span>展厅</span>
      <select value={hall} onChange={event => setHall(event.currentTarget.value)}>
        <option value="">全部展厅</option>
        {hallOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
  </>;

  const effectiveTab = hasChatRooms ? activeTab : 'demands';
  const modePillLabel = canEdit
    ? '可编辑需求'
    : portal.writeLockReason === 'cutoff_locked'
      ? '已截单锁定'
      : portal.writeLockReason === 'realtime_import_disabled'
        ? '活动期只读'
        : '只读查看';
  const displayCustomerName = portal.customerName.trim() || '未命名客户';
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
          即时直通中
        </span>
      )}
      <span className="customer-portal__mode-pill" data-mode={canEdit ? 'editable' : 'read_only'}>
        {canEdit ? <Pencil size={12} aria-hidden="true" /> : <Lock size={12} aria-hidden="true" />}
        {modePillLabel}
      </span>
  </>;
  const viewTabs = hasChatRooms ? (
        <nav className="customer-portal__view-tabs" role="tablist" aria-label="客户页视图切换">
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === 'demands'}
            className="customer-portal__view-tab"
            data-active={effectiveTab === 'demands' || undefined}
            onClick={() => setActiveTab('demands')}
          >
            <ClipboardList size={15} aria-hidden="true" />
            <span>需求清单</span>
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
            <span>现场聊天</span>
            <span className="customer-portal__view-tab-count ui-num">{portal.chatRooms.length}</span>
          </button>
        </nav>
      ) : null;
  // Claimed child portals may hide the event name; never render an empty title.
  const visibleEventTitle = portal && portal.showEventName !== false && portal.eventName.trim()
    ? portal.eventName : '我的需求清单';

  return <main className="customer-portal" data-ui-root="" data-ui-scene={portalScene} data-portal-mode={portal.accessMode}
    data-portal-state={portalState} data-active-tab={effectiveTab}>
    <PortalTopbar scene={portalScene}>
      <div className="customer-portal__identity">
        <strong className="customer-portal__event" title={visibleEventTitle}>{visibleEventTitle}</strong>
        <span className="customer-portal__customer">
          <span title={displayCustomerName}>{displayCustomerName}</span> 的需求清单
        </span>
      </div>
      {!isMobileTouch && modeBadges}
      {hasIdentityOrPinControls && (
        <Button
          variant="ghost"
          size="sm"
          scene={portalScene}
          className="customer-portal__notice-trigger"
          aria-label="名称、尾码与 6 位找回码设置"
          title="名称、尾码与 6 位找回码设置"
          onClick={() => setIdentityDialog({
            open: true,
            section: portal.identity?.hasCollision ? 'identity' : 'pin',
          })}
        >
          <KeyRound size={14} aria-hidden="true" />
          {!isMobileTouch && (
            portal.recoveryPin?.fromPublicIntake
              ? (portal.recoveryPin.enabled ? '找回码已设' : '名称 / 找回码')
              : '名称 / 尾码'
          )}
        </Button>
      )}
      <PortalTopbarNoticeSlot scene={portalScene} isMobileTouch={isMobileTouch} hasNotice={Boolean(activeNotice)}
        expiresAt={portal.expiresAt} onOpenNotice={() => setNoticeManualOpen(true)} />
      <Button variant="ghost" size="icon" scene={portalScene} className="customer-portal__refresh size-9" aria-label="刷新清单"
        title="刷新清单" disabled={refreshing} onClick={() => void load()}>
        <RotateCw size={15} aria-hidden="true" data-spinning={refreshing || undefined} />
      </Button>
    </PortalTopbar>

    <div className="customer-portal__main">
      <p className="customer-portal__sr" role="status" aria-live="polite">{announcement}</p>
      {effectiveTab === 'demands' && <>
        {portal.eventFinalized ? <section className="customer-portal__banner" data-tone="danger" role="status">
          <Lock size={15} aria-hidden="true" /><span>活动已完成最终结算，清单仅供查看。</span>
        </section> : portal.eventClosed ? <section className="customer-portal__banner" data-tone="warn" role="status">
          <Lock size={15} aria-hidden="true" /><span>活动已结束，清单仅供查看。如有疑问，请联系主办团队。</span>
        </section> : portal.accessMode === 'read_only' ? <section className="customer-portal__banner" data-tone="info" role="status">
          <Info size={15} aria-hidden="true" /><span>此链接为只读查看，可随时了解现场进度。如需修改需求，请联系主办团队。</span>
        </section> : portal.writeLockReason === 'cutoff_locked' ? <section className="customer-portal__banner" data-tone="warn" role="status">
          <Lock size={15} aria-hidden="true" /><span>主办团队已开启截单锁定，当前仅供查看进度，暂不可修改需求。</span>
        </section> : portal.writeLockReason === 'realtime_import_disabled' ? <section className="customer-portal__banner" data-tone="warn" role="status">
          <Lock size={15} aria-hidden="true" /><span>活动进行中已暂停即时直通改单，未锁定需求暂不可修改，可实时查看现场进度。</span>
        </section> : null}
        {expiresSoon && formattedExpiry && <section className="customer-portal__banner" data-tone="info" role="status">
          <Info size={15} aria-hidden="true" /><span>此链接将于 <span className="ui-num">{formattedExpiry}</span> 到期。</span>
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
              当前活动存在同名客户，已为您自动附加尾码 <strong>#{portal.identity.nameSuffix}</strong>。可随时自定义尾码或修改名称以消除尾码。
            </span>
            {portal.identity.canEditIdentity !== false && (
              <Button
                variant="ghost"
                size="sm"
                scene={portalScene}
                onClick={() => setIdentityDialog({ open: true, section: 'identity' })}
              >
                修改名称 / 尾码
              </Button>
            )}
          </section>
        )}
      </>}
      {refreshError && <section className="customer-portal__banner" data-tone="warn" role="alert">
        <AlertTriangle size={15} aria-hidden="true" /><span>{refreshError}</span>
        <Button variant="ghost" size="sm" scene={portalScene} onClick={() => void load()}>重试</Button>
      </section>}
      {notice && <section className="customer-portal__notice" data-tone={notice.tone} role="status">
        <span>{notice.text}</span>
        <Button variant="ghost" size="icon" scene={portalScene} className="size-7" aria-label="关闭提示" onClick={() => setNotice(undefined)}>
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
      {isMobileTouch ? <MobilePortalSummary customer={displayCustomerName} badges={modeBadges} summary={summary} /> : <section className="customer-portal__kpi" aria-label="需求概览">
        <article className="customer-portal__kpi-card">
          <h2>需求总数</h2>
          <p className="customer-portal__kpi-value ui-num"><strong>{summary.total}</strong><span>项</span></p>
          <small className="ui-num">{summary.boothCount} 个摊位 · {summary.hallCount} 个展厅</small>
        </article>
        <article className="customer-portal__kpi-card">
          <h2>现场进度 <span className="ui-num">{progressPercent}%</span></h2>
          <p className="customer-portal__kpi-value ui-num"><strong>{summary.recorded}</strong><span>/ {summary.total} 项已记录</span></p>
          <div className="customer-portal__kpi-bar" aria-hidden="true"><span style={{ width: `${progressPercent}%` }} /></div>
          <div className="customer-portal__kpi-chips ui-num">
            <span data-tone="ok">已买到 {summary.purchased}</span>
            {summary.pendingAllocation > 0 && <span data-tone="info">待分配 {summary.pendingAllocation}</span>}
            {summary.partial > 0 && <span data-tone="warn">少货 {summary.partial}</span>}
            {summary.unavailable > 0 && <span data-tone="danger">无货 {summary.unavailable}</span>}
            <span>待执行 {summary.pending}</span>
          </div>
        </article>
        <article className="customer-portal__kpi-card">
          <h2>金额</h2>
          <dl className="customer-portal__kpi-money">
            <div><dt>计划预算</dt><dd className="ui-mono">{money(summary.plannedMinor)}</dd></div>
            <div><dt>实付小计</dt><dd className="ui-mono">{money(summary.actualMinor)}</dd></div>
          </dl>
          <small className="ui-num">
            {summary.plannedUnknown > 0 ? `${summary.plannedUnknown} 项未填参考价` : '按参考单价 × 数量估算'}
            {summary.actualUnknown > 0 ? ` · ${summary.actualUnknown} 项实付待定` : ''}
          </small>
        </article>
      </section>}

      <section className="customer-portal__toolbar" aria-label="筛选需求">
        <label className="customer-portal__search">
          <Search size={15} aria-hidden="true" />
          <span className="customer-portal__sr">搜索需求</span>
          <input type="search" value={query} placeholder="商品名、摊位号或社团名" onChange={event => setQuery(event.currentTarget.value)} />
          {query && <button type="button" className="customer-portal__search-clear" aria-label="清除搜索" onClick={() => setQuery('')}>
            <X size={13} aria-hidden="true" />
          </button>}
        </label>
        {isMobileTouch ? <MobilePortalFilters scene={portalScene} count={secondaryFilterCount} fields={filterFields}
          reset={() => { setDay(''); setHall(''); }} /> : compact ? <Popover>
          <PopoverTrigger className="customer-portal__filter-trigger" aria-label={`筛选${activeFilterCount ? `（已选 ${activeFilterCount} 项）` : ''}`}>
            <SlidersHorizontal size={14} aria-hidden="true" />筛选{activeFilterCount > 0 && <span className="ui-num">（{activeFilterCount}）</span>}
          </PopoverTrigger>
          <PopoverContent scene={portalScene} side="bottom" align="end" className="customer-portal-filter-popover w-[280px]">
            <PopoverTitle>筛选需求</PopoverTitle>
            <div className="customer-portal-filter-popover__fields">
              <label className="customer-portal__filter">
                <span>购买状态</span>
                <select value={status} onChange={event => setStatus(event.currentTarget.value as StatusFilter)}>
                  {statusFilters.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              {filterFields}
              {hasFilters && <Button variant="ghost" size="sm" scene={portalScene} onClick={clearFilters}>重置筛选</Button>}
            </div>
          </PopoverContent>
        </Popover> : <>
          <div className="customer-portal__status-scroll">
            <SegmentedControl<StatusFilter> aria-label="购买状态" size="sm" scene={portalScene} value={status} onValueChange={setStatus}>
              {statusFilters.map(([value, label]) => <SegmentedControlItem key={value} value={value}>{label}</SegmentedControlItem>)}
            </SegmentedControl>
          </div>
          <div className="customer-portal__filters">{filterFields}</div>
          {hasFilters && <Button variant="ghost" size="sm" scene={portalScene} onClick={clearFilters}>重置筛选</Button>}
        </>}
        {isMobileTouch && <div className="portal-mobile-status" role="group" aria-label="购买状态">
          {statusFilters.map(([value, label]) => <button key={value} type="button" aria-pressed={status === value}
            onClick={() => setStatus(value)}>{label}</button>)}
        </div>}
        {!isMobileTouch && canAdd && <Button variant="primary" size="md" scene={portalScene} className="customer-portal__add" onClick={() => requestAdd()}>
          <Plus size={15} aria-hidden="true" />新增需求
        </Button>}
      </section>

      <div className="customer-portal__layout">
        <section className="customer-portal__list" aria-label="我的需求清单">
          <div className="customer-portal__list-meta ui-num" aria-live="polite">
            <strong>{filtered.length} 项需求</strong>
            {hasFilters && <span>共 {managed.length} 项</span>}
          </div>
          <div className="customer-portal__table-wrap">
            {filtered.length && isMobileTouch ? <MobilePortalStream tasks={filtered} halls={groupCatalog?.halls} frozenDays={portal.frozenDays}
              dayLabel={value => dayLabel(value, days)} priorityMode={priorityMode} activeTaskId={activeTaskId} onOpenBooth={requestOpenBooth}
              onQuickAdd={canAdd ? requestQuickAdd : undefined} renderProduct={task => renderRow(task)} /> : filtered.length ? <table className="task-management-table customer-portal__table" aria-label="我的需求清单">
              <thead><tr>
                <th scope="col">商品</th>
                <th scope="col">状态</th>
                <th scope="col">预算/实买</th>
                <th scope="col"><span className="customer-portal__sr">操作</span></th>
              </tr></thead>
              <TaskManagementGroups tasks={filtered} catalog={groupCatalog} colSpan={4} dayLabel={value => dayLabel(value, days)}
                selectedDay={day} hideCustomerRows showEmptyHalls={false} lockedDays={portal.frozenDays}
                priorityMode={priorityMode}
                activeTaskId={activeTaskId} activeBoothId={activeBoothId}
                onSelectBooth={requestOpenBooth} onQuickAddBooth={canAdd ? requestQuickAdd : undefined}
                renderTask={renderRow} />
            </table> : <div className="customer-portal__empty">
              <ClipboardList size={22} aria-hidden="true" />
              <p>{managed.length ? '没有符合筛选条件的需求。' : '目前还没有需求。'}</p>
              {managed.length > 0 ? <Button variant="tonal" size="sm" scene={portalScene} onClick={clearFilters}>清除筛选</Button>
                : canAdd && <Button variant="primary" size="sm" scene={portalScene} onClick={() => requestAdd()}>
                  <Plus size={14} aria-hidden="true" />新增需求
                </Button>}
            </div>}
          </div>
        </section>

        {!compact && <aside className="customer-portal__detail" aria-label="需求详情" aria-live="polite"
          onKeyDown={(event: KeyboardEvent<HTMLElement>) => {
            if (event.key === 'Escape' && !event.defaultPrevented && panel.kind !== 'none') {
              event.preventDefault();
              requestClose();
            }
          }}>
          {guard}
          {detail ?? <div className="customer-portal__detail-placeholder">
            <ClipboardList size={24} aria-hidden="true" />
            <strong>选择一项需求查看详情</strong>
            <p>{detailPlaceholderText()}</p>
            {canAdd && <Button variant="primary" size="md" scene={portalScene} onClick={() => requestAdd()}>
              <Plus size={14} aria-hidden="true" />新增需求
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
      aria-label="新增需求" onClick={() => requestAdd()}>
      <Plus size={18} aria-hidden="true" />新增需求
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
    <PortalImageLightbox open={lightbox !== null} title={lightbox?.title ?? '图片预览'} items={lightbox?.items ?? []}
      index={lightbox?.index ?? 0} signedUrls={signedUrls} failedPaths={failedImagePaths} onImageError={handleSignedImageError}
      onRetry={handleRetrySignedImage} onIndexChange={next => setLightbox(prev => prev ? { ...prev, index: next } : null)}
      onOpenChange={open => { if (!open) setLightbox(null); }} />
  </main>;
}

export { formatPortalExpiryTokyo } from './customer-portal/portal-model.ts';

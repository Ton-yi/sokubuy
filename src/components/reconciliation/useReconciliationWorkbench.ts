import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  allocateBoothPurchase,
  loadBoothPurchaseAllocations,
  type BoothPurchaseAllocation,
} from '../../lib/field-booth-purchase.ts';
import { initialBoothAllocation } from '../../lib/field-booth-allocation-draft.ts';
import { loadCustomerPortalLinks } from '../../lib/customer-portal/manager-links.ts';
import { FieldWriteRejectedError, withFieldRequestDeadline } from '../../lib/field-operations.ts';
import { operationId } from '../../lib/id.ts';
import { ledgerMoney, type ReconciliationLine } from '../../lib/field-reconciliation.ts';
import {
  addKpiSlot,
  buildClientReconciliationDeck,
  buildPortalUrlMapByCustomerKey,
  clampAllocationStep,
  defaultKpiPanelPrefs,
  evaluateAllocationProduct,
  isKpiPanelPrefsCustomized,
  readKpiPanelPrefs,
  removeKpiSlot,
  reorderKpiSlots,
  replaceKpiSlotInList,
  summarizeReconciliationV2Kpis,
  writeKpiPanelPrefs,
  type KpiPanelPrefs,
} from '../../lib/reconciliation-workbench-v2.ts';
import { formatSignedYenDelta, type ReconciliationOverviewStats } from '../../lib/reconciliation-grouped-view.ts';
import type { FormalReport } from '../../lib/field-formal-settlement.ts';
import type { TaskManagementScope } from '../../lib/task-management.ts';
import { useReconciliationV2Copy } from './reconciliation-v2-i18n.ts';
import type { CustomKpiOption } from './ReconciliationKpiStrip.tsx';

function getBrowserStorage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function getSiteOriginAndPath(): { origin: string; pathname: string } {
  if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
    return { origin: window.location.origin, pathname: window.location.pathname || '/' };
  }
  return { origin: 'https://skby.app', pathname: '/' };
}

function draftsFromReceipts(receipts: readonly BoothPurchaseAllocation[]): Record<string, Record<string, number>> {
  const next: Record<string, Record<string, number>> = {};
  for (const receipt of receipts) {
    const initial = initialBoothAllocation(receipt);
    for (const product of receipt.products) {
      const map: Record<string, number> = {};
      for (const req of product.requests) {
        const parsed = Number.parseInt(initial.tasks[req.taskId] ?? '0', 10);
        map[req.taskId] = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
      }
      next[`${receipt.id}:${product.key}`] = map;
    }
  }
  return next;
}

export function useReconciliationV2Data({
  scope,
  active,
  allocationAvailable,
  selectedDay,
  allocationTaskIds,
  pendingAllocationCount,
  revision,
  refreshKey,
  baseScopedLines,
  overviewStats,
  formalForDay,
  loaded,
  unspecifiedLabel,
  onAllocationSaved,
}: {
  scope: TaskManagementScope;
  active: boolean;
  allocationAvailable: boolean;
  selectedDay: string | null | undefined;
  allocationTaskIds?: ReadonlySet<string>;
  pendingAllocationCount: number;
  revision?: string;
  refreshKey?: number;
  baseScopedLines: readonly ReconciliationLine[];
  overviewStats: ReconciliationOverviewStats;
  formalForDay: (day: string | null) => FormalReport | undefined;
  loaded: boolean;
  unspecifiedLabel: string;
  onAllocationSaved: () => void | Promise<void>;
}) {
  const { r } = useReconciliationV2Copy();
  const { client, teamId, eventId, userId } = scope;

  /* ---------- 1. Account-persisted customizable KPI panel (0..4 slots, drag reorder, collapse) ---------- */
  const [kpiPrefs, setKpiPrefs] = useState<KpiPanelPrefs<'reconciliation'>>(() =>
    readKpiPanelPrefs(getBrowserStorage(), userId, 'reconciliation'),
  );
  useEffect(() => {
    setKpiPrefs(readKpiPanelPrefs(getBrowserStorage(), userId, 'reconciliation'));
  }, [userId]);

  const updateKpiPrefs = useCallback((updater: (prev: KpiPanelPrefs<'reconciliation'>) => KpiPanelPrefs<'reconciliation'>) => {
    setKpiPrefs(prev => {
      const next = updater(prev);
      writeKpiPanelPrefs(getBrowserStorage(), userId, 'reconciliation', next);
      return next;
    });
  }, [userId]);

  const isKpiCustomized = isKpiPanelPrefsCustomized(kpiPrefs, 'reconciliation');

  const handleSelectKpiSlot = useCallback((slotIndex: number, metricKey: string) => {
    updateKpiPrefs(prev => ({ ...prev, slots: replaceKpiSlotInList(prev.slots, slotIndex, metricKey, 'reconciliation') }));
  }, [updateKpiPrefs]);

  const handleReorderKpiSlots = useCallback((fromIndex: number, toIndex: number) => {
    updateKpiPrefs(prev => ({ ...prev, slots: reorderKpiSlots(prev.slots, fromIndex, toIndex) }));
  }, [updateKpiPrefs]);

  const handleRemoveKpiSlot = useCallback((metricKey: string) => {
    updateKpiPrefs(prev => ({ ...prev, slots: removeKpiSlot(prev.slots, metricKey) }));
  }, [updateKpiPrefs]);

  const handleAddKpiSlot = useCallback((metricKey: string) => {
    updateKpiPrefs(prev => ({ ...prev, collapsed: false, slots: addKpiSlot(prev.slots, metricKey, 'reconciliation') }));
  }, [updateKpiPrefs]);

  const handleCollapsedKpiChange = useCallback((collapsed: boolean) => {
    updateKpiPrefs(prev => ({ ...prev, collapsed }));
  }, [updateKpiPrefs]);

  const handleResetKpiSlots = useCallback(() => {
    updateKpiPrefs(() => defaultKpiPanelPrefs('reconciliation'));
  }, [updateKpiPrefs]);

  /* ---------- 2. Pinned live pending-allocation receipts & stepper state ---------- */
  const [receipts, setReceipts] = useState<BoothPurchaseAllocation[]>([]);
  const receiptsRef = useRef<BoothPurchaseAllocation[]>([]);
  const [allocDrafts, setAllocDrafts] = useState<Record<string, Record<string, number>>>({});
  const [savingReceiptId, setSavingReceiptId] = useState<string | null>(null);
  const [allocErrors, setAllocErrors] = useState<Record<string, string>>({});
  const [allocAttempt, setAllocAttempt] = useState(0);
  const saveWriteRef = useRef<AbortController | null>(null);
  const saveRetryRef = useRef<{ receiptId: string; payload: string; id: string } | null>(null);
  const onAllocationSavedRef = useRef(onAllocationSaved);
  onAllocationSavedRef.current = onAllocationSaved;

  useEffect(() => () => { saveWriteRef.current?.abort(); }, []);

  useEffect(() => {
    receiptsRef.current = [];
    setReceipts([]);
    setAllocDrafts({});
    setAllocErrors({});
  }, [client, teamId, eventId, userId, selectedDay]);

  useEffect(() => {
    if (!active || !allocationAvailable || pendingAllocationCount <= 0) {
      receiptsRef.current = [];
      setReceipts([]);
      setAllocDrafts({});
      setAllocErrors({});
      return;
    }
    const controller = new AbortController();
    void withFieldRequestDeadline(controller.signal, signal =>
      loadBoothPurchaseAllocations(client, { teamId, eventId, userId }, selectedDay, signal),
    ).then(result => {
      if (controller.signal.aborted) return;
      const prevRevs = new Map(receiptsRef.current.map(item => [item.id, item.revision]));
      receiptsRef.current = result;
      setReceipts(result);
      setAllocDrafts(prev => {
        const next = draftsFromReceipts(result);
        for (const rc of result) {
          if (prevRevs.get(rc.id) !== rc.revision) continue;
          for (const p of rc.products) {
            const k = `${rc.id}:${p.key}`;
            if (prev[k]) next[k] = { ...next[k], ...prev[k] };
          }
        }
        return next;
      });
      setAllocErrors(prev => Object.fromEntries(Object.entries(prev).filter(([id]) => result.some(x => x.id === id))));
    }).catch(() => {
      /* Inline card stays non-blocking; full modal remains available. */
    });
    return () => controller.abort();
  }, [active, allocationAvailable, pendingAllocationCount, client, teamId, eventId, userId, selectedDay, revision, refreshKey, allocAttempt]);

  const visibleReceipts = useMemo(() => receipts.filter(receipt =>
    !allocationTaskIds || receipt.products.some(product => product.requests.some(req => allocationTaskIds.has(req.taskId))),
  ), [receipts, allocationTaskIds]);

  const handleAllocationStep = useCallback((receiptId: string, productKey: string, taskId: string, delta: 1 | -1) => {
    const receipt = receipts.find(item => item.id === receiptId);
    const product = receipt?.products.find(item => item.key === productKey);
    if (!product) return;
    const draftKey = `${receiptId}:${productKey}`;
    setAllocDrafts(prev => {
      const currentAssigned = prev[draftKey] ?? {};
      const stepped = clampAllocationStep(
        { boughtQty: product.quantity, requests: product.requests, assignedByTaskId: currentAssigned },
        taskId,
        delta,
      );
      if (!stepped.changed) return prev;
      return { ...prev, [draftKey]: stepped.assignedByTaskId };
    });
    setAllocErrors(prev => {
      if (!prev[receiptId]) return prev;
      const next = { ...prev };
      delete next[receiptId];
      return next;
    });
  }, [receipts]);

  const handleSaveReceipt = useCallback(async (receipt: BoothPurchaseAllocation) => {
    if (saveWriteRef.current || savingReceiptId) return;
    const quantities: Record<string, number> = {};
    const unallocated: Record<string, number> = {};
    for (const product of receipt.products) {
      const assignedByTaskId = allocDrafts[`${receipt.id}:${product.key}`] ?? {};
      const evaluated = evaluateAllocationProduct({
        boughtQty: product.quantity,
        requests: product.requests,
        assignedByTaskId,
      });
      if (!evaluated.settled) return;
      for (const req of evaluated.requests) {
        quantities[req.taskId] = req.assigned;
      }
      unallocated[product.key] = evaluated.unallocatedRemaining;
    }
    const payload = JSON.stringify([receipt.id, receipt.revision, quantities, unallocated]);
    const opId = saveRetryRef.current?.receiptId === receipt.id && saveRetryRef.current.payload === payload
      ? saveRetryRef.current.id
      : operationId();
    saveRetryRef.current = { receiptId: receipt.id, payload, id: opId };
    const controller = new AbortController();
    saveWriteRef.current = controller;
    setSavingReceiptId(receipt.id);
    setAllocErrors(prev => {
      if (!prev[receipt.id]) return prev;
      const next = { ...prev };
      delete next[receipt.id];
      return next;
    });
    try {
      await withFieldRequestDeadline(controller.signal, signal =>
        allocateBoothPurchase(client, { teamId, eventId, userId }, opId, receipt, quantities, signal, unallocated),
      );
      if (controller.signal.aborted) return;
      saveRetryRef.current = null;
      receiptsRef.current = receiptsRef.current.filter(item => item.id !== receipt.id);
      setReceipts(prev => prev.filter(item => item.id !== receipt.id));
      setAllocAttempt(v => v + 1);
      await Promise.resolve(onAllocationSavedRef.current());
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof FieldWriteRejectedError) {
        saveRetryRef.current = null;
        setAllocAttempt(v => v + 1);
      }
      setAllocErrors(prev => ({
        ...prev,
        [receipt.id]: cause instanceof Error ? cause.message : r('allocSaveErr'),
      }));
    } finally {
      if (saveWriteRef.current === controller) saveWriteRef.current = null;
      if (!controller.signal.aborted) setSavingReceiptId(null);
    }
  }, [allocDrafts, client, eventId, r, savingReceiptId, teamId, userId]);

  /* ---------- 3. Real #portal= customer links for FanDeck ---------- */
  const [portalUrlMap, setPortalUrlMap] = useState<Map<string, string>>(() => new Map());
  useEffect(() => { setPortalUrlMap(new Map()); }, [client, teamId, eventId, userId]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void loadCustomerPortalLinks({ client, teamId, eventId, userId }, controller.signal)
      .then(response => {
        if (controller.signal.aborted) return;
        const { origin, pathname } = getSiteOriginAndPath();
        setPortalUrlMap(buildPortalUrlMapByCustomerKey(response.customers, origin, pathname));
      })
      .catch(() => {
        /* Non-managers or restricted accounts simply see the "Open Client Share" fallback. */
      });
    return () => controller.abort();
  }, [active, client, teamId, eventId, userId, refreshKey]);

  /* ---------- 4. Client Deck & Customizable KPI Option Registry ---------- */
  const clientDeck = useMemo(() => buildClientReconciliationDeck({
    lines: baseScopedLines,
    formalForDay,
    portalUrlByCustomerKey: portalUrlMap,
    unspecifiedLabel,
  }), [baseScopedLines, formalForDay, portalUrlMap, unspecifiedLabel]);

  const kpiSummary = useMemo(() => summarizeReconciliationV2Kpis({
    lines: baseScopedLines,
    overview: overviewStats,
    clientDeck,
    formalForDay,
  }), [baseScopedLines, overviewStats, clientDeck, formalForDay]);

  const kpiOptions = useMemo<CustomKpiOption[]>(() => {
    const dash = '—';
    const ov = kpiSummary.overview;
    const pct = ov.totalCount > 0 ? Math.round((ov.recordedCount / ov.totalCount) * 100) : 0;
    const verifiedPct = kpiSummary.totalActionableLineCount > 0
      ? Math.round((kpiSummary.confirmedLineCount / kpiSummary.totalActionableLineCount) * 100)
      : 0;
    const totalDeltaHint = !loaded ? ''
      : ov.delta !== null && ov.delta !== 0n ? r('kpiTotalDiffDelta', { delta: formatSignedYenDelta(ov.delta) })
        : kpiSummary.pendingAllocationCount > 0 ? r('kpiTotalDiffPendingAlloc', { n: kpiSummary.pendingAllocationCount })
          : r('kpiTotalDiffNoDelta');
    const unit = loaded ? r('kpiShortageUnit') : undefined;
    return [
      {
        key: 'copies', label: r('kpiCopiesLabel'), value: loaded ? String(kpiSummary.boughtCopies) : dash,
        unit: loaded ? `/ ${kpiSummary.requestedCopies}` : undefined,
        hint: loaded ? r('kpiCopiesHint', { booths: kpiSummary.boothCount }) : undefined, tone: 'accent',
      },
      {
        key: 'shortage_issues', label: r('kpiShortageLabel'), value: loaded ? String(kpiSummary.shortageIssueCount) : dash, unit,
        hint: loaded ? (kpiSummary.floorUnhandledCount > 0 ? r('kpiShortageHintWaiting', { n: kpiSummary.floorUnhandledCount }) : r('kpiShortageHintClear')) : undefined,
        tone: loaded && kpiSummary.shortageIssueCount > 0 ? 'danger' : 'ok',
      },
      {
        key: 'verified_progress', label: r('kpiVerifiedLabel'), value: loaded ? String(kpiSummary.verifiedClientCount) : dash,
        unit: loaded ? `/ ${kpiSummary.totalClientCount} ${r('kpiVerifiedUnit')}` : undefined,
        hint: loaded ? r('kpiVerifiedHintLines', { done: kpiSummary.confirmedLineCount, total: kpiSummary.totalActionableLineCount }) : undefined,
        barPercent: loaded ? verifiedPct : undefined,
        tone: loaded && kpiSummary.totalClientCount > 0 && kpiSummary.verifiedClientCount === kpiSummary.totalClientCount ? 'ok' : 'neutral',
      },
      {
        key: 'total_and_diff', label: r('kpiTotalDiffLabel'), value: loaded ? ledgerMoney(ov.actual) : dash, hint: totalDeltaHint,
        tone: loaded && ov.delta !== null && ov.delta > 0n ? 'warn' : 'neutral', mono: true,
      },
      { key: 'planned', label: r('kpiPlannedLabel'), value: loaded ? ledgerMoney(ov.planned) : dash, tone: 'neutral', mono: true },
      { key: 'actual', label: r('kpiActualLabel'), value: loaded ? ledgerMoney(ov.actual) : dash, tone: 'neutral', mono: true },
      {
        key: 'delta', label: r('kpiDeltaLabel'), value: loaded ? formatSignedYenDelta(ov.delta) : dash, mono: true,
        tone: loaded && ov.delta !== null && ov.delta > 0n ? 'warn' : loaded && ov.delta !== null && ov.delta < 0n ? 'ok' : 'neutral',
      },
      { key: 'pending', label: r('kpiPendingLabel'), value: loaded ? String(ov.pendingCount) : dash, unit, tone: loaded && ov.pendingCount > 0 ? 'warn' : 'ok' },
      { key: 'diff_count', label: r('kpiDiffCountLabel'), value: loaded ? String(ov.diffCount) : dash, unit, tone: loaded && ov.diffCount > 0 ? 'warn' : 'ok' },
      { key: 'pending_price', label: r('kpiPendingPriceLabel'), value: loaded ? String(ov.pendingPriceCount) : dash, unit, tone: loaded && ov.pendingPriceCount > 0 ? 'warn' : 'ok' },
      { key: 'pending_review', label: r('kpiPendingReviewLabel'), value: loaded ? String(ov.pendingReviewCount) : dash, unit, tone: loaded && ov.pendingReviewCount > 0 ? 'accent' : 'ok' },
      { key: 'unrecorded', label: r('kpiUnrecordedLabel'), value: loaded ? String(ov.unrecordedCount) : dash, unit, tone: loaded && ov.unrecordedCount > 0 ? 'danger' : 'ok' },
      {
        key: 'completion_rate', label: r('kpiCompletionLabel'), value: loaded ? `${pct}%` : dash,
        hint: loaded ? `${ov.recordedCount} / ${ov.totalCount}` : undefined, barPercent: loaded ? pct : undefined,
        tone: loaded && pct === 100 ? 'ok' : 'accent',
      },
    ];
  }, [kpiSummary, loaded, r]);

  return {
    kpiSlots: kpiPrefs.slots,
    kpiCollapsed: kpiPrefs.collapsed,
    kpiOptions,
    isKpiCustomized,
    onSelectKpiSlot: handleSelectKpiSlot,
    onReorderKpiSlots: handleReorderKpiSlots,
    onRemoveKpiSlot: handleRemoveKpiSlot,
    onAddKpiSlot: handleAddKpiSlot,
    onCollapsedKpiChange: handleCollapsedKpiChange,
    onResetKpiSlots: handleResetKpiSlots,
    visibleReceipts, allocDrafts, savingReceiptId, allocErrors,
    onAllocationStep: handleAllocationStep, onSaveReceipt: handleSaveReceipt, clientDeck,
  };
}

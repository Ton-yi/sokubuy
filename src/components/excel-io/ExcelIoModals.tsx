import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EventPriorityMode, ResolvedPriorityDisplayStyle } from '../../domain/priority.ts';
import { usePriorityDisplayStyle } from '../../lib/priority-display-style.ts';
import { useLocale } from '../../i18n/index.ts';
import { getTasksTranslator } from '../../i18n/tasks.ts';
import type { AppearanceScene } from '../../lib/appearance.ts';
import { resolveBoothInfoUrl } from '../../lib/booth-info-url.ts';
import { mergeBoothExistingProducts } from '../../lib/booth-product-catalog.ts';
import {
  buildExcelExportBundle,
  computeSplitMatrixPreview,
  DEFAULT_EXCEL_FILENAME_ORDER,
  executeExcelImportPlan,
  formatEventDayToExcelLabel,
  normalizeExcelColumnOptions,
  normalizeFileNameOrder,
  parseExcelImportFiles,
  planExcelImport,
  resolveExcelColumnConstraints,
  type ExcelAudience,
  type ExcelColumnOptions,
  type ExcelEventContext,
  type ExcelExistingCatalogItem,
  type ExcelExportMode,
  type ExcelExportOptions,
  type ExcelFileNameSegmentKey,
  type ExcelImportCommitProgress,
  type ExcelImportCommitResult,
  type ExcelImportMode,
  type ExcelLocale,
  type ExcelManualBoothOverride,
  type ExcelParsedBatch,
  type ExcelRowResolution,
  type ExcelSplitMatrix,
} from '../../lib/excel/index.ts';
import { withFieldRequestDeadline } from '../../lib/field-operations.ts';
import {
  ensureDayBoothDictionariesLoaded,
  isTaskEntryCatalogDayLoaded,
  loadTaskEntryCatalog,
  type TaskEntryCatalog,
} from '../../lib/task-entry.ts';
import type { ManagedTask, TaskManagementScope } from '../../lib/task-management.ts';
import ExcelExportDialog from './ExcelExportDialog.tsx';
import ExcelImportDialog, { type ExcelAvailableBoothOption } from './ExcelImportDialog.tsx';

const FILENAME_ORDER_STORAGE_KEY = 'sokubuy.excel.filename-order.v1';

function loadStoredFileNameOrder(): ExcelFileNameSegmentKey[] {
  try {
    const raw = window.localStorage.getItem(FILENAME_ORDER_STORAGE_KEY);
    if (!raw) return [...DEFAULT_EXCEL_FILENAME_ORDER];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return normalizeFileNameOrder(parsed as ExcelFileNameSegmentKey[]);
    }
  } catch {
    // Ignore storage read errors in restricted browsers.
  }
  return [...DEFAULT_EXCEL_FILENAME_ORDER];
}

function saveStoredFileNameOrder(order: readonly ExcelFileNameSegmentKey[]) {
  try {
    window.localStorage.setItem(FILENAME_ORDER_STORAGE_KEY, JSON.stringify(order));
  } catch {
    // Ignore storage quota errors.
  }
}

export type ExcelIoModalsProps = {
  modal: 'export' | 'import';
  onClose: () => void;
  scene: AppearanceScene;
  isMobile: boolean;
  scope: TaskManagementScope;
  eventName: string;
  teamName?: string;
  days: readonly string[];
  allTasks: readonly ManagedTask[];
  filteredTasks: readonly ManagedTask[];
  hasActiveFilters: boolean;
  catalog: TaskEntryCatalog | undefined;
  assignmentEnabled: boolean;
  requireTaskProducts: boolean;
  priorityMode: EventPriorityMode;
  priorityDisplayStyle?: ResolvedPriorityDisplayStyle;
  lockedDays?: readonly (string | null)[];
  baselineRevision: string;
  onImportCommitted: (result: ExcelImportCommitResult) => Promise<void> | void;
};

function triggerBrowserDownload(bytes: Uint8Array, fileName: string, mimeType: string) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function ExcelIoModals({
  modal,
  onClose,
  scene,
  isMobile,
  scope,
  eventName,
  teamName,
  days,
  allTasks,
  filteredTasks,
  hasActiveFilters,
  catalog,
  assignmentEnabled,
  requireTaskProducts,
  priorityMode,
  priorityDisplayStyle,
  lockedDays,
  baselineRevision,
  onImportCommitted,
}: ExcelIoModalsProps) {
  const { locale: uiLocale } = useLocale();
  const t = getTasksTranslator(uiLocale);
  const tRef = useRef(t);
  tRef.current = t;
  const { style: contextPriorityDisplayStyle } = usePriorityDisplayStyle();
  const resolvedPriorityDisplayStyle = priorityDisplayStyle ?? contextPriorityDisplayStyle;
  const [fullCatalog, setFullCatalog] = useState<TaskEntryCatalog | undefined>(catalog);
  const fullCatalogRef = useRef<TaskEntryCatalog | undefined>(catalog);
  fullCatalogRef.current = fullCatalog;
  const [catalogHydrating, setCatalogHydrating] = useState(false);
  const [catalogHydrationError, setCatalogHydrationError] = useState('');

  useEffect(() => {
    if (!catalog) return;
    setFullCatalog(current => {
      if (!current) return catalog;
      // Preserve already-loaded day booth dictionaries when parent catalog refreshes sparsely.
      const prevByHallId = new Map(current.halls.map(h => [h.id, h] as const));
      const mergedHalls = catalog.halls.map(h => {
        if (h.boothsLoaded !== false) return h;
        const prev = prevByHallId.get(h.id);
        return prev && prev.boothsLoaded !== false ? { ...h, booths: prev.booths, boothsLoaded: true } : h;
      });
      return { ...catalog, halls: mergedHalls };
    });
  }, [catalog]);

  useEffect(() => {
    const controller = new AbortController();
    setCatalogHydrationError('');
    const current = fullCatalogRef.current ?? catalog;
    const needsLoad = !current || current.halls.some(h => h.boothsLoaded === false);
    if (!needsLoad) {
      setCatalogHydrating(false);
      return;
    }
    if (modal === 'import') setCatalogHydrating(true);
    void (async () => {
      try {
        let base = current;
        if (!base) {
          base = await withFieldRequestDeadline(controller.signal, deadline =>
            loadTaskEntryCatalog(scope, deadline, { loadAllDays: true }), 20_000);
          if (!controller.signal.aborted) setFullCatalog(base);
          return;
        }
        const pendingDays = [...new Set(base.halls.filter(h => h.boothsLoaded === false).map(h => h.day))];
        let hydrated = base;
        for (const day of pendingDays) {
          if (controller.signal.aborted) return;
          if (!isTaskEntryCatalogDayLoaded(hydrated, day)) {
            hydrated = await withFieldRequestDeadline(controller.signal, deadline =>
              ensureDayBoothDictionariesLoaded(hydrated, scope, day, deadline), 20_000);
          }
        }
        if (!controller.signal.aborted) setFullCatalog(hydrated);
      } catch (cause) {
        if (!controller.signal.aborted && modal === 'import') {
          setCatalogHydrationError(cause instanceof Error ? cause.message : tRef.current('xlModDayBoothLoadError'));
        }
      } finally {
        if (!controller.signal.aborted) setCatalogHydrating(false);
      }
    })();
    return () => controller.abort();
  }, [modal, catalog, scope]);

  const effectiveCatalog = fullCatalog ?? catalog;

  const context = useMemo<ExcelEventContext>(() => {
    const hallsFromCatalog = effectiveCatalog?.halls.map(h => ({
      day: h.day,
      venueName: h.venueName,
      hallName: h.name,
      sampleBoothCodes: h.booths.slice(0, 6).map(b => b.code),
    })) ?? [];
    const seen = new Set(hallsFromCatalog.map(h => `${h.day ?? ''}::${h.hallName}`));
    const extraHalls = allTasks
      .map(t => ({ day: t.row.eventDay ?? null, venueName: t.row.venueName, hallName: t.row.hallName }))
      .filter(h => {
        const key = `${h.day ?? ''}::${h.hallName}`;
        if (!h.hallName || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    const existingCatalog: ExcelExistingCatalogItem[] = [];
    const seenCatalogKey = new Set<string>();
    const boothsWithProducts = new Set<string>();
    const pushCatalog = (item: ExcelExistingCatalogItem) => {
      if (!item.boothCode.trim()) return;
      const boothKey = `${item.day ?? ''}::${item.hallName}::${item.boothCode}`;
      if (item.itemName.trim()) boothsWithProducts.add(boothKey);
      const key = `${boothKey}::${item.itemName.trim()}`;
      if (seenCatalogKey.has(key)) return;
      seenCatalogKey.add(key);
      existingCatalog.push(item);
    };
    const seenJoinedIds = new Set<string>();
    for (const hall of effectiveCatalog?.halls ?? []) {
      for (const booth of hall.booths) {
        const bUrl = booth.boothInfoUrl ?? booth.boothURL ?? null;
        if (booth.existingProducts?.length) {
          for (const product of booth.existingProducts) {
            pushCatalog({
              day: hall.day,
              hallName: hall.name,
              boothCode: booth.code,
              boothName: booth.boothName ?? null,
              boothInfoUrl: bUrl,
              itemName: product.name,
              referenceUnitPriceMinor: product.referenceUnitPriceMinor ?? null,
            });
          }
        }
        const joined = booth.joinedBooth;
        if (joined && !seenJoinedIds.has(joined.id)) {
          seenJoinedIds.add(joined.id);
          const jUrl = joined.boothInfoUrl ?? joined.boothURL ?? null;
          if (joined.existingProducts?.length) {
            for (const product of joined.existingProducts) {
              pushCatalog({
                day: hall.day,
                hallName: hall.name,
                boothCode: joined.code,
                boothName: joined.boothName ?? null,
                boothInfoUrl: jUrl,
                itemName: product.name,
                referenceUnitPriceMinor: product.referenceUnitPriceMinor ?? null,
              });
            }
          }
        }
      }
    }
    // Consensus product prices from allTasks (never leaking one customer's non-consensus price when conflicted).
    const tasksByBooth = new Map<string, ManagedTask[]>();
    for (const task of allTasks) {
      const bKey = `${task.row.eventDay ?? ''}::${task.row.hallName}::${task.row.boothCode}`;
      const list = tasksByBooth.get(bKey);
      if (list) list.push(task);
      else tasksByBooth.set(bKey, [task]);
    }
    for (const group of tasksByBooth.values()) {
      const head = group[0].row;
      const boothName = group.find(t => t.row.boothName)?.row.boothName ?? null;
      const boothUrl = group.map(t => resolveBoothInfoUrl(t.row)).find(Boolean) ?? null;
      const consensus = mergeBoothExistingProducts({ rows: group.map(t => t.row) });
      for (const product of consensus) {
        pushCatalog({
          day: head.eventDay ?? null,
          hallName: head.hallName,
          boothCode: head.boothCode,
          boothName,
          boothInfoUrl: boothUrl,
          itemName: product.name,
          referenceUnitPriceMinor: product.priceConflict ? null : (product.referenceUnitPriceMinor ?? null),
        });
      }
    }
    // Add booth-only metadata entries ONLY for booths with zero named products (avoiding blank rows in product dropdown).
    for (const hall of effectiveCatalog?.halls ?? []) {
      for (const booth of hall.booths) {
        const bKey = `${hall.day ?? ''}::${hall.name}::${booth.code}`;
        const bUrl = booth.boothInfoUrl ?? booth.boothURL ?? null;
        if (!boothsWithProducts.has(bKey) && (booth.boothName || bUrl)) {
          pushCatalog({
            day: hall.day,
            hallName: hall.name,
            boothCode: booth.code,
            boothName: booth.boothName ?? null,
            boothInfoUrl: bUrl,
            itemName: '',
            referenceUnitPriceMinor: null,
          });
        }
      }
    }

    const existingCustomers = [...new Set([
      ...(effectiveCatalog?.customers ?? []),
      ...allTasks.map(t => t.row.customerName),
    ].map(c => c.trim()).filter(Boolean))];

    return {
      eventId: scope.eventId,
      eventName,
      teamName,
      days,
      halls: [...hallsFromCatalog, ...extraHalls],
      assignmentEnabled,
      requireTaskProducts,
      priorityMode,
      priorityDisplayStyle: resolvedPriorityDisplayStyle,
      lockedDays,
      baselineRevision,
      existingCatalog,
      existingCustomers,
    };
  }, [effectiveCatalog, allTasks, scope.eventId, eventName, teamName, days, assignmentEnabled, requireTaskProducts, priorityMode, resolvedPriorityDisplayStyle, lockedDays, baselineRevision]);

  const constraints = useMemo(() => resolveExcelColumnConstraints(context), [context]);

  // --- Export state ---
  const [exportMode, setExportMode] = useState<ExcelExportMode>(() => (filteredTasks.length > 0 ? 'tasks' : 'template'));
  const [exportAudience, setExportAudience] = useState<ExcelAudience>('admin');
  const [exportLocale, setExportLocale] = useState<ExcelLocale>(() => (uiLocale === 'ja' ? 'ja' : 'zh-CN'));
  const exportLocaleTouchedRef = useRef(false);
  useEffect(() => {
    if (!exportLocaleTouchedRef.current) {
      setExportLocale(uiLocale === 'ja' ? 'ja' : 'zh-CN');
    }
  }, [uiLocale]);
  const handleExportLocaleChange = useCallback((next: ExcelLocale) => {
    exportLocaleTouchedRef.current = true;
    setExportLocale(next);
  }, []);
  const [rawSplitMatrix, setRawSplitMatrix] = useState<ExcelSplitMatrix>({ byDay: 'none', byHall: 'none' });
  const splitMatrix = useMemo<ExcelSplitMatrix>(() => ({
    byDay: constraints.distinctDayCount <= 1 ? 'none' : rawSplitMatrix.byDay,
    byHall: constraints.distinctHallCount <= 1 ? 'none' : rawSplitMatrix.byHall,
  }), [constraints.distinctDayCount, constraints.distinctHallCount, rawSplitMatrix]);
  const [fileNameOrder, setFileNameOrder] = useState<ExcelFileNameSegmentKey[]>(() => loadStoredFileNameOrder());
  const [rawColumns, setRawColumns] = useState<ExcelColumnOptions>(() => normalizeExcelColumnOptions(context));
  const columns = useMemo(
    () => normalizeExcelColumnOptions(context, { ...rawColumns, audience: exportAudience }),
    [context, rawColumns, exportAudience],
  );
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');

  const handleFileNameOrderChange = useCallback((next: ExcelFileNameSegmentKey[]) => {
    const normalized = normalizeFileNameOrder(next);
    setFileNameOrder(normalized);
    saveStoredFileNameOrder(normalized);
  }, []);

  const handleResetFileNameOrder = useCallback(() => {
    const defaults = [...DEFAULT_EXCEL_FILENAME_ORDER];
    setFileNameOrder(defaults);
    saveStoredFileNameOrder(defaults);
  }, []);

  const exportOptions = useMemo<ExcelExportOptions>(() => ({
    mode: exportMode,
    audience: exportAudience,
    locale: exportLocale,
    splitMatrix,
    columns,
    fileNameOrder,
    isFilteredExport: exportMode === 'tasks' && hasActiveFilters,
    scopeLabel: exportMode === 'template'
      ? (exportLocale === 'ja' ? '新規テンプレート' : '空白模板')
      : hasActiveFilters
        ? (exportLocale === 'ja' ? `絞り込み結果（${filteredTasks.length}件）` : `当前筛选结果（${filteredTasks.length} 项）`)
        : (exportLocale === 'ja' ? `全依頼（${filteredTasks.length}件）` : `全部任务（${filteredTasks.length} 项）`),
  }), [exportMode, exportAudience, exportLocale, splitMatrix, columns, fileNameOrder, hasActiveFilters, filteredTasks.length]);

  const preview = useMemo(
    () => computeSplitMatrixPreview(context, exportOptions, filteredTasks),
    [context, exportOptions, filteredTasks],
  );

  const handleExport = useCallback(async () => {
    if (exporting) return;
    setExporting(true);
    setExportError('');
    try {
      const bundle = await buildExcelExportBundle({
        context,
        options: exportOptions,
        tasks: exportMode === 'tasks' ? filteredTasks : [],
      });
      triggerBrowserDownload(bundle.bytes, bundle.fileName, bundle.mimeType);
    } catch (cause) {
      setExportError(cause instanceof Error ? cause.message : tRef.current('xlModExportError'));
    } finally {
      setExporting(false);
    }
  }, [exporting, context, exportOptions, exportMode, filteredTasks]);

  // --- Import state ---
  const [uploadedFiles, setUploadedFiles] = useState<{ name: string; size: number }[]>([]);
  const [parsedBatch, setParsedBatch] = useState<ExcelParsedBatch | null>(null);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState('');
  const [importMode, setImportMode] = useState<ExcelImportMode>('incremental');
  const [ignoreOrderNotes, setIgnoreOrderNotes] = useState(false);
  const [fallbackCustomerName, setFallbackCustomerName] = useState('');
  const [manualBoothOverrides, setManualBoothOverrides] = useState<Map<string, ExcelManualBoothOverride>>(() => new Map());
  const [rowResolutions, setRowResolutions] = useState<Map<string, ExcelRowResolution>>(() => new Map());
  const [deleteSelections, setDeleteSelections] = useState<Map<string, boolean>>(() => new Map());
  const [globalNoteAcknowledged, setGlobalNoteAcknowledged] = useState(false);
  const [crossEventAcknowledged, setCrossEventAcknowledged] = useState(false);
  const [fullSyncConfirmed, setFullSyncConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ExcelImportCommitProgress | null>(null);
  const [commitResult, setCommitResult] = useState<ExcelImportCommitResult | null>(null);
  const commitAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => commitAbortRef.current?.abort(), []);

  const handleClearFiles = useCallback(() => {
    setUploadedFiles([]);
    setParsedBatch(null);
    setParseError('');
    setFallbackCustomerName('');
    setManualBoothOverrides(new Map());
    setRowResolutions(new Map());
    setDeleteSelections(new Map());
    setGlobalNoteAcknowledged(false);
    setCrossEventAcknowledged(false);
    setFullSyncConfirmed(false);
    setProgress(null);
    setCommitResult(null);
  }, []);

  const handleFilesSelected = useCallback(async (files: File[]) => {
    if (!files.length) return;
    setParsing(true);
    setParseError('');
    setParsedBatch(null);
    setCommitResult(null);
    setProgress(null);
    setGlobalNoteAcknowledged(false);
    setCrossEventAcknowledged(false);
    setFullSyncConfirmed(false);
    setFallbackCustomerName('');
    setManualBoothOverrides(new Map());
    setRowResolutions(new Map());
    setDeleteSelections(new Map());
    setUploadedFiles(files.map(f => ({ name: f.name, size: f.size })));
    try {
      const inputs = await Promise.all(
        files.map(async file => ({
          name: file.name,
          bytes: new Uint8Array(await file.arrayBuffer()),
        })),
      );
      const batch = await parseExcelImportFiles(inputs, context);
      setParsedBatch(batch);
    } catch (cause) {
      setParsedBatch(null);
      setParseError(cause instanceof Error ? cause.message : tRef.current('xlModParseError'));
    } finally {
      setParsing(false);
    }
  }, [context]);

  const needsFallbackCustomer = useMemo(
    () => Boolean(parsedBatch?.rows.some(r => !r.customerName.trim())),
    [parsedBatch],
  );

  const plan = useMemo(() => {
    if (!parsedBatch || !effectiveCatalog || catalogHydrating || catalogHydrationError) return null;
    return planExcelImport({
      batch: parsedBatch,
      catalog: effectiveCatalog,
      existingTasks: allTasks,
      context,
      options: {
        mode: importMode,
        ignoreOrderNotes,
        fallbackCustomerName,
        manualBoothOverrides,
        rowResolutions,
        deleteSelections,
      },
    });
  }, [parsedBatch, effectiveCatalog, catalogHydrating, catalogHydrationError, allTasks, context, importMode, ignoreOrderNotes, fallbackCustomerName, manualBoothOverrides, rowResolutions, deleteSelections]);

  const availableBooths = useMemo<ExcelAvailableBoothOption[]>(() => {
    if (!effectiveCatalog) return [];
    const options: ExcelAvailableBoothOption[] = [];
    for (const hall of effectiveCatalog.halls) {
      if (hall.canAdd === false) continue;
      if (lockedDays?.includes(hall.day)) continue;
      const dayText = hall.day ? formatEventDayToExcelLabel(hall.day, days) : t('xlModUndated');
      for (const booth of hall.booths) {
        options.push({
          boothId: booth.id,
          label: `${dayText} · ${hall.name} · ${booth.code}${booth.boothName ? `（${booth.boothName}）` : ''}`,
          day: hall.day,
          hallName: hall.name,
          code: booth.code,
        });
      }
    }
    return options;
  }, [effectiveCatalog, days, lockedDays, t]);

  const manualOverrideKeys = useMemo<ReadonlySet<string>>(
    () => new Set(manualBoothOverrides.keys()),
    [manualBoothOverrides],
  );

  const handleToggleItemResolution = useCallback((rowKey: string, resolution: ExcelRowResolution) => {
    setRowResolutions(prev => {
      const next = new Map(prev);
      next.set(rowKey, resolution);
      return next;
    });
  }, []);

  const handleSelectBoothOverride = useCallback((rowKey: string, override: ExcelManualBoothOverride | null) => {
    setManualBoothOverrides(prev => {
      const next = new Map(prev);
      if (override) next.set(rowKey, override);
      else next.delete(rowKey);
      return next;
    });
    setRowResolutions(prev => {
      const next = new Map(prev);
      if (override) next.set(rowKey, 'apply');
      else next.delete(rowKey);
      return next;
    });
  }, []);

  const handleToggleDeleteCandidate = useCallback((taskId: string, selected: boolean) => {
    setDeleteSelections(prev => {
      const next = new Map(prev);
      next.set(taskId, selected);
      return next;
    });
    setFullSyncConfirmed(false);
  }, []);

  const handleCommit = useCallback(async () => {
    if (!plan || !effectiveCatalog || busy || catalogHydrating || catalogHydrationError) return;
    const controller = new AbortController();
    commitAbortRef.current = controller;
    setBusy(true);
    setParseError('');
    try {
      const result = await executeExcelImportPlan({
        scope,
        plan,
        catalog: effectiveCatalog,
        baselineRevision,
        priorityMode,
        signal: controller.signal,
        onProgress: setProgress,
      });
      if (controller.signal.aborted) return;
      if (result.addedCount > 0 || result.updatedCount > 0 || result.deletedCount > 0) {
        setProgress({ completedSteps: 1, totalSteps: 1, phase: 'done', label: tRef.current('xlModRefreshingTasks') });
        await onImportCommitted(result);
      }
      if (!controller.signal.aborted) {
        setCommitResult(result);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setParseError(cause instanceof Error ? cause.message : tRef.current('xlModCommitError'));
      }
    } finally {
      if (commitAbortRef.current === controller) commitAbortRef.current = null;
      setBusy(false);
    }
  }, [plan, effectiveCatalog, busy, catalogHydrating, catalogHydrationError, scope, baselineRevision, priorityMode, onImportCommitted]);

  if (modal === 'export') {
    return (
      <ExcelExportDialog
        open
        onOpenChange={open => { if (!open && !exporting) onClose(); }}
        scene={scene}
        isMobile={isMobile}
        context={context}
        filteredTaskCount={filteredTasks.length}
        allTaskCount={allTasks.length}
        hasActiveFilters={hasActiveFilters}
        mode={exportMode}
        onModeChange={setExportMode}
        audience={exportAudience}
        onAudienceChange={next => {
          setExportAudience(next);
          setRawColumns(prev => normalizeExcelColumnOptions(context, {
            ...prev,
            audience: next,
            includeMaxPrice: next === 'admin',
            includeBoothNote: next === 'admin',
          }));
        }}
        locale={exportLocale}
        onLocaleChange={handleExportLocaleChange}
        splitMatrix={splitMatrix}
        onSplitMatrixChange={setRawSplitMatrix}
        fileNameOrder={fileNameOrder}
        onFileNameOrderChange={handleFileNameOrderChange}
        onResetFileNameOrder={handleResetFileNameOrder}
        columns={columns}
        constraints={constraints}
        onColumnsChange={setRawColumns}
        preview={preview}
        exporting={exporting}
        error={exportError}
        onExport={() => { void handleExport(); }}
      />
    );
  }

  return (
    <ExcelImportDialog
      open
      onOpenChange={open => { if (!open && !busy) onClose(); }}
      scene={scene}
      isMobile={isMobile}
      busy={busy}
      parsing={parsing || catalogHydrating}
      parseError={catalogHydrationError || parseError}
      uploadedFiles={uploadedFiles}
      onFilesSelected={files => { void handleFilesSelected(files); }}
      onClearFiles={handleClearFiles}
      mode={importMode}
      onModeChange={next => {
        setImportMode(next);
        setFullSyncConfirmed(false);
      }}
      ignoreOrderNotes={ignoreOrderNotes}
      onIgnoreOrderNotesChange={setIgnoreOrderNotes}
      needsFallbackCustomer={needsFallbackCustomer}
      fallbackCustomerName={fallbackCustomerName}
      onFallbackCustomerNameChange={setFallbackCustomerName}
      existingCustomers={context.existingCustomers}
      plan={plan}
      globalNoteAcknowledged={globalNoteAcknowledged}
      onGlobalNoteAcknowledgedChange={setGlobalNoteAcknowledged}
      crossEventAcknowledged={crossEventAcknowledged}
      onCrossEventAcknowledgedChange={setCrossEventAcknowledged}
      fullSyncConfirmed={fullSyncConfirmed}
      onFullSyncConfirmedChange={setFullSyncConfirmed}
      manualOverrideKeys={manualOverrideKeys}
      onToggleItemResolution={handleToggleItemResolution}
      onSelectBoothOverride={handleSelectBoothOverride}
      onToggleDeleteCandidate={handleToggleDeleteCandidate}
      availableBooths={availableBooths}
      progress={progress}
      commitResult={commitResult}
      onCommit={() => { void handleCommit(); }}
    />
  );
}

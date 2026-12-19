import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { EventPriorityMode } from '../../domain/priority.ts';
import type { AppearanceScene } from '../../lib/appearance.ts';
import {
  buildExcelExportBundle,
  computeSplitMatrixPreview,
  executeExcelImportPlan,
  formatEventDayToExcelLabel,
  normalizeExcelColumnOptions,
  parseExcelImportFiles,
  planExcelImport,
  resolveExcelColumnConstraints,
  type ExcelColumnOptions,
  type ExcelEventContext,
  type ExcelExportMode,
  type ExcelExportOptions,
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

export type ExcelIoModalsProps = {
  modal: 'export' | 'import';
  onClose: () => void;
  scene: AppearanceScene;
  isMobile: boolean;
  scope: TaskManagementScope;
  eventName: string;
  days: readonly string[];
  allTasks: readonly ManagedTask[];
  filteredTasks: readonly ManagedTask[];
  hasActiveFilters: boolean;
  catalog: TaskEntryCatalog | undefined;
  assignmentEnabled: boolean;
  requireTaskProducts: boolean;
  priorityMode: EventPriorityMode;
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
  days,
  allTasks,
  filteredTasks,
  hasActiveFilters,
  catalog,
  assignmentEnabled,
  requireTaskProducts,
  priorityMode,
  lockedDays,
  baselineRevision,
  onImportCommitted,
}: ExcelIoModalsProps) {
  const [fullCatalog, setFullCatalog] = useState<TaskEntryCatalog | undefined>(catalog);
  const [catalogHydrating, setCatalogHydrating] = useState(false);
  const [catalogHydrationError, setCatalogHydrationError] = useState('');

  useEffect(() => {
    setFullCatalog(current => current ?? catalog);
  }, [catalog]);

  useEffect(() => {
    if (modal !== 'import') return;
    const controller = new AbortController();
    setCatalogHydrationError('');
    const needsLoad = !catalog || catalog.halls.some(h => h.boothsLoaded === false);
    if (!needsLoad) {
      setFullCatalog(catalog);
      setCatalogHydrating(false);
      return;
    }
    setCatalogHydrating(true);
    void (async () => {
      try {
        let base = catalog;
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
        if (!controller.signal.aborted) {
          setCatalogHydrationError(cause instanceof Error ? cause.message : '部分活动日的摊位字典未能加载，请刷新后重试。');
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
    return {
      eventId: scope.eventId,
      eventName,
      days,
      halls: [...hallsFromCatalog, ...extraHalls],
      assignmentEnabled,
      requireTaskProducts,
      priorityMode,
      lockedDays,
      baselineRevision,
    };
  }, [effectiveCatalog, allTasks, scope.eventId, eventName, days, assignmentEnabled, requireTaskProducts, priorityMode, lockedDays, baselineRevision]);

  const constraints = useMemo(() => resolveExcelColumnConstraints(context), [context]);

  // --- Export state ---
  const [exportMode, setExportMode] = useState<ExcelExportMode>(() => (filteredTasks.length > 0 ? 'tasks' : 'template'));
  const [exportLocale, setExportLocale] = useState<ExcelLocale>('zh-CN');
  const [splitMatrix, setSplitMatrix] = useState<ExcelSplitMatrix>({ byDay: 'none', byHall: 'none' });
  const [rawColumns, setRawColumns] = useState<ExcelColumnOptions>(() => normalizeExcelColumnOptions(context));
  const columns = useMemo(() => normalizeExcelColumnOptions(context, rawColumns), [context, rawColumns]);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');

  const exportOptions = useMemo<ExcelExportOptions>(() => ({
    mode: exportMode,
    locale: exportLocale,
    splitMatrix,
    columns,
    isFilteredExport: exportMode === 'tasks' && hasActiveFilters,
    scopeLabel: exportMode === 'template'
      ? (exportLocale === 'ja' ? '新規テンプレート' : '空白模板')
      : hasActiveFilters
        ? (exportLocale === 'ja' ? `絞り込み結果（${filteredTasks.length}件）` : `当前筛选结果（${filteredTasks.length} 项）`)
        : (exportLocale === 'ja' ? `全依頼（${filteredTasks.length}件）` : `全部任务（${filteredTasks.length} 项）`),
  }), [exportMode, exportLocale, splitMatrix, columns, hasActiveFilters, filteredTasks.length]);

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
      setExportError(cause instanceof Error ? cause.message : '生成 Excel 文件失败，请稍后重试。');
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
      setParseError(cause instanceof Error ? cause.message : '无法解析所选 Excel 文件，请检查格式。');
    } finally {
      setParsing(false);
    }
  }, [context]);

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
        manualBoothOverrides,
        rowResolutions,
        deleteSelections,
      },
    });
  }, [parsedBatch, effectiveCatalog, catalogHydrating, catalogHydrationError, allTasks, context, importMode, ignoreOrderNotes, manualBoothOverrides, rowResolutions, deleteSelections]);

  const availableBooths = useMemo<ExcelAvailableBoothOption[]>(() => {
    if (!effectiveCatalog) return [];
    const options: ExcelAvailableBoothOption[] = [];
    for (const hall of effectiveCatalog.halls) {
      if (hall.canAdd === false) continue;
      if (lockedDays?.includes(hall.day)) continue;
      const dayText = hall.day ? formatEventDayToExcelLabel(hall.day, days) : '未定日期';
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
  }, [effectiveCatalog, days, lockedDays]);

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
      setCommitResult(result);
      if (result.addedCount > 0 || result.updatedCount > 0 || result.deletedCount > 0) {
        await onImportCommitted(result);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setParseError(cause instanceof Error ? cause.message : '执行导入时发生错误，请刷新核对后重试。');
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
        locale={exportLocale}
        onLocaleChange={setExportLocale}
        splitMatrix={splitMatrix}
        onSplitMatrixChange={setSplitMatrix}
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

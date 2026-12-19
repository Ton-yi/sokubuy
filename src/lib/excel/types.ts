import type { DemandPriority, EventPriorityMode } from '../../domain/priority.ts';
import type { ManagedTask, TaskManagementScope } from '../task-management.ts';
import type { TaskEntryCatalog } from '../task-entry.ts';
import type { ZipReadLimits } from '../zip-container.ts';

export type ExcelLocale = 'zh-CN' | 'ja';
export type ExcelExportMode = 'template' | 'tasks';
export type ExcelSplitStrategy = 'none' | 'sheet' | 'file';

export type ExcelSplitMatrix = {
  byDay: ExcelSplitStrategy;
  byHall: ExcelSplitStrategy;
};

export type ExcelColumnKey =
  | 'day'
  | 'hall'
  | 'boothCode'
  | 'boothName'
  | 'boothInfoUrl'
  | 'customerName'
  | 'itemName'
  | 'quantity'
  | 'referencePrice'
  | 'maxPrice'
  | 'priority'
  | 'orderNote';

export type ExcelColumnOptions = {
  includeDay: boolean;
  includeHall: boolean;
  /** Always forced true during export/template generation. */
  includeOrderNote: true;
  includePriority: boolean;
  includeMaxPrice: boolean;
  includeBoothInfoUrl: boolean;
};

export type ExcelColumnConstraints = {
  dayLocked: boolean;
  hallLocked: boolean;
  orderNoteLocked: true;
  priorityAvailable: boolean;
  distinctDayCount: number;
  distinctHallCount: number;
};

export type ExcelHallDescriptor = {
  day: string | null;
  venueName: string;
  hallName: string;
  boothPrefixes?: readonly string[];
  sampleBoothCodes?: readonly string[];
};

export type ExcelEventContext = {
  eventId: string;
  eventName: string;
  days: readonly string[];
  halls: readonly ExcelHallDescriptor[];
  assignmentEnabled: boolean;
  requireTaskProducts: boolean;
  priorityMode: EventPriorityMode;
  lockedDays?: readonly (string | null)[];
  baselineRevision?: string;
};

export type ExcelExportOptions = {
  mode: ExcelExportMode;
  locale: ExcelLocale;
  splitMatrix: ExcelSplitMatrix;
  columns: ExcelColumnOptions;
  /** Optional filter description persisted into `_sokubuy_meta` and Summary sheet. */
  scopeLabel?: string;
  /** True when exported from a filtered view (restricts full_sync deletions strictly to exported task baseline). */
  isFilteredExport?: boolean;
  /** Optional day/hall scope restriction when exporting filtered results. */
  scopeDays?: readonly string[];
  scopeHalls?: readonly string[];
};

export type ExcelSplitSheetPreview = {
  sheetName: string;
  rowCount: number;
  dayLabel?: string;
  eventDay?: string | null;
  hallName?: string;
};

export type ExcelSplitFilePreview = {
  fileName: string;
  sheets: readonly ExcelSplitSheetPreview[];
  totalRows: number;
  dayLabel?: string;
  hallName?: string;
};

export type ExcelSplitPreview = {
  isZip: boolean;
  fileCount: number;
  totalSheetCount: number;
  totalRows: number;
  archiveFileName: string;
  files: readonly ExcelSplitFilePreview[];
};

export type ExcelExportedFile = {
  fileName: string;
  bytes: Uint8Array;
  sheetNames: readonly string[];
  rowCount: number;
};

export type ExcelExportBundle = {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
  isZip: boolean;
  files: readonly ExcelExportedFile[];
  preview: ExcelSplitPreview;
};

export type ExcelMetaTaskBaseline = {
  taskId: string;
  eventDay: string | null;
  hallName: string;
  boothCode: string;
  customerName: string;
  itemName: string;
};

export type ExcelWorkbookMeta = {
  format: 'sokubuy.excel.v1';
  eventId: string;
  eventName: string;
  locale: ExcelLocale;
  exportMode: ExcelExportMode;
  exportedAt: string;
  baselineRevision?: string;
  splitMatrix: ExcelSplitMatrix;
  columns: ExcelColumnOptions;
  dayDates: Record<string, string>;
  hallNames: string[];
  isFilteredExport?: boolean;
  scopeDays?: string[];
  scopeHalls?: string[];
  exportedTasks: ExcelMetaTaskBaseline[];
  sheetScopes?: Record<string, { eventDay?: string | null; hallName?: string }>;
};

export type ExcelParsedRow = {
  rowKey: string;
  sourceFile: string;
  sheetName: string;
  rowNumber: number;
  taskId: string | null;
  dayNumber: number | null;
  rawDay: string;
  eventDay: string | null;
  hallName: string;
  boothCode: string;
  boothName: string | null;
  boothInfoUrl: string | null;
  customerName: string;
  itemName: string;
  quantityRequested: number | null;
  rawQuantity: string;
  /** `0` means free (¥0); `null` means blank / 待补价. */
  referenceUnitPriceMinor: number | null;
  rawReferencePrice: string;
  maxUnitPriceMinor: number | null;
  rawMaxPrice: string;
  priority: DemandPriority | null;
  rawPriority: string;
  orderNote: string | null;
  hasInvalidPrice?: boolean;
  hasInvalidMaxPrice?: boolean;
  hasInvalidUrl?: boolean;
  /** Columns physically present in the source worksheet header (missing columns never clear existing values). */
  presentColumns: readonly ExcelColumnKey[];
};

export type ExcelGlobalNote = {
  sourceFile: string;
  sheetName: string;
  text: string;
};

export type ExcelMetaMismatch = {
  sourceFile: string;
  workbookEventId: string;
  workbookEventName: string;
  currentEventId: string;
};

export type ExcelParsedWorkbook = {
  sourceFile: string;
  meta: ExcelWorkbookMeta | null;
  globalNote: ExcelGlobalNote | null;
  sheetNames: readonly string[];
  rowCount: number;
  warnings: readonly string[];
};

export type ExcelParsedBatch = {
  workbooks: readonly ExcelParsedWorkbook[];
  rows: readonly ExcelParsedRow[];
  globalNotes: readonly ExcelGlobalNote[];
  metaMismatches: readonly ExcelMetaMismatch[];
  warnings: readonly string[];
};

export type ExcelImportMode = 'incremental' | 'full_sync';

export type ExcelImportItemStatus =
  | 'new'
  | 'unchanged'
  | 'update'
  | 'conflict_unmatched_booth'
  | 'conflict_ambiguous_booth'
  | 'conflict_locked_task'
  | 'conflict_invalid_row';

export type ExcelFieldDiff = {
  field:
    | 'boothName'
    | 'boothInfoUrl'
    | 'itemName'
    | 'quantityRequested'
    | 'referenceUnitPriceMinor'
    | 'maxUnitPriceMinor'
    | 'priority'
    | 'orderNote';
  label: string;
  before: string;
  after: string;
};

export type ExcelMatchedBooth = {
  boothId: string;
  joinedBoothId?: string;
  boothCode: string;
  hallName: string;
  venueName: string;
  eventDay: string | null;
  currentBoothName: string | null;
  currentBoothInfoUrl: string | null;
};

export type ExcelManualBoothOverride = {
  boothId: string;
  joinedBoothId?: string;
};

export type ExcelRowResolution = 'apply' | 'skip';

export type ExcelImportPlanItem = {
  key: string;
  row: ExcelParsedRow;
  status: ExcelImportItemStatus;
  matchedBooth?: ExcelMatchedBooth;
  boothCandidates: readonly ExcelMatchedBooth[];
  existingTask?: ManagedTask;
  diffs: readonly ExcelFieldDiff[];
  reason?: string;
  resolution: ExcelRowResolution;
};

export type ExcelDeleteCandidate = {
  key: string;
  existingTask: ManagedTask;
  selected: boolean;
};

export type ExcelProtectedKeepItem = {
  key: string;
  existingTask: ManagedTask;
  reason: string;
};

export type ExcelImportSummary = {
  totalRows: number;
  newCount: number;
  unchangedCount: number;
  updateCount: number;
  conflictCount: number;
  unmatchedBoothCount: number;
  ambiguousBoothCount: number;
  lockedTaskCount: number;
  invalidRowCount: number;
  deleteCandidateCount: number;
  protectedKeepCount: number;
  actionableCount: number;
};

export type ExcelImportPlan = {
  mode: ExcelImportMode;
  ignoreOrderNotes: boolean;
  items: readonly ExcelImportPlanItem[];
  deleteCandidates: readonly ExcelDeleteCandidate[];
  protectedKeep: readonly ExcelProtectedKeepItem[];
  globalNotes: readonly ExcelGlobalNote[];
  metaMismatches: readonly ExcelMetaMismatch[];
  warnings: readonly string[];
  summary: ExcelImportSummary;
  /** True only when incremental, zero conflicts/updates/mismatches/globalNotes, and at least one new row. */
  canQuickCommit: boolean;
  /** Scope summary used when full_sync scans missing existing tasks. */
  syncScopeDays: readonly (string | null)[];
  syncScopeHalls: readonly string[];
};

export type ExcelImportPlanOptions = {
  mode: ExcelImportMode;
  ignoreOrderNotes: boolean;
  manualBoothOverrides?: ReadonlyMap<string, ExcelManualBoothOverride>;
  rowResolutions?: ReadonlyMap<string, ExcelRowResolution>;
  deleteSelections?: ReadonlyMap<string, boolean>;
};

export type ExcelImportCommitProgress = {
  completedSteps: number;
  totalSteps: number;
  phase: 'updating' | 'deleting' | 'adding' | 'done';
  label: string;
};

export type ExcelImportCommitResult = {
  addedCount: number;
  updatedCount: number;
  deletedCount: number;
  skippedCount: number;
  errors: readonly string[];
  globalNotes: readonly ExcelGlobalNote[];
};

export type ExcelImportExecutionInput = {
  scope: TaskManagementScope;
  plan: ExcelImportPlan;
  catalog: TaskEntryCatalog;
  baselineRevision: string;
  priorityMode?: EventPriorityMode;
  signal: AbortSignal;
  onProgress?: (progress: ExcelImportCommitProgress) => void;
};

export type ExcelParseInputFile = {
  name: string;
  bytes: Uint8Array;
};

export type ExcelParseLimits = ZipReadLimits & {
  maxXlsxFiles?: number;
  maxTotalRows?: number;
};

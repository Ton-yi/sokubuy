import { useId, useRef, useState, type DragEvent } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FileArchive,
  FileSpreadsheet,
  GripVertical,
  Info,
  Layers,
  Lock,
  RotateCcw,
  Table2,
} from 'lucide-react';
import { normalizeResolvedPriorityDisplayStyle, type EventPriorityMode } from '../../domain/priority.ts';
import { tasksExcelSegmentLabel, useTasksMessages } from '../../i18n/tasks.ts';
import { excelPriorityDropdownLabels } from '../../lib/excel/bilingual-dictionary.ts';
import type { AppearanceScene } from '../../lib/appearance.ts';
import { DEFAULT_EXCEL_FILENAME_ORDER } from '../../lib/excel/split-matrix.ts';
import type {
  ExcelAudience,
  ExcelColumnConstraints,
  ExcelColumnOptions,
  ExcelEventContext,
  ExcelExportMode,
  ExcelFileNameSegmentKey,
  ExcelLocale,
  ExcelSplitMatrix,
  ExcelSplitPreview,
  ExcelSplitStrategy,
} from '../../lib/excel/types.ts';
import {
  Button,
  Dialog,
  DialogCompactHeader,
  DialogContent,
  DialogDescription,
  DialogScrollBody,
  DialogStickyFooter,
  DialogTitle,
  SegmentedControl,
  SegmentedControlItem,
} from '../../ui/index.ts';
import './excel-io.css';

export type ExcelExportDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scene: AppearanceScene;
  isMobile: boolean;
  context: ExcelEventContext;
  filteredTaskCount: number;
  allTaskCount: number;
  hasActiveFilters: boolean;
  mode: ExcelExportMode;
  onModeChange: (mode: ExcelExportMode) => void;
  audience: ExcelAudience;
  onAudienceChange: (audience: ExcelAudience) => void;
  locale: ExcelLocale;
  onLocaleChange: (locale: ExcelLocale) => void;
  splitMatrix: ExcelSplitMatrix;
  onSplitMatrixChange: (matrix: ExcelSplitMatrix) => void;
  fileNameOrder: readonly ExcelFileNameSegmentKey[];
  onFileNameOrderChange: (order: ExcelFileNameSegmentKey[]) => void;
  onResetFileNameOrder: () => void;
  columns: ExcelColumnOptions;
  constraints: ExcelColumnConstraints;
  onColumnsChange: (columns: ExcelColumnOptions) => void;
  preview: ExcelSplitPreview;
  exporting: boolean;
  error: string;
  onExport: () => void;
};

const SYSTEM_TABS: Record<ExcelLocale, readonly string[]> = {
  'zh-CN': ['汇总', '既有摊位与商品表', '选项字典与输入技巧'],
  ja: ['集計', '登録済スペース一覧', '選択肢・入力のコツ'],
};

const MAX_FILES = 6;
const MAX_TABS = 6;

function sampleColumnsText(locale: ExcelLocale, audience: ExcelAudience): string {
  if (locale === 'ja') {
    return audience === 'customer'
      ? '開催日 / ホール / スペースNo. / サークル名 / 頒布物名'
      : '顧客名 / 開催日 / ホール / スペースNo. / サークル名';
  }
  return audience === 'customer'
    ? '举办日 / 展厅 / 摊位号 / 社团名 / 商品名'
    : '客户名 / 举办日 / 展厅 / 摊位号 / 社团名';
}

function isSameOrder(a: readonly ExcelFileNameSegmentKey[], b: readonly ExcelFileNameSegmentKey[]): boolean {
  return a.length === b.length && a.every((item, idx) => item === b[idx]);
}

type FieldRowProps = {
  label: string;
  note: string;
  checked: boolean;
  locked?: boolean;
  onChange?: (value: boolean) => void;
};

function FieldRow({ label, note, checked, locked = false, onChange }: FieldRowProps) {
  const { t } = useTasksMessages();
  return (
    <label className="excel-io-field" data-locked={locked || undefined} data-off={(locked && !checked) || undefined} title={locked ? note : undefined}>
      <input type="checkbox" checked={checked} disabled={locked} onChange={event => onChange?.(event.currentTarget.checked)} />
      <span className="excel-io-field-text">
        <span className="excel-io-field-label">
          {label}
          {locked && <Lock size={12} aria-label={t('xlExpLockedBadge')} />}
        </span>
        <span className="excel-io-field-note">{note}</span>
      </span>
    </label>
  );
}

function TopologyPreview({
  preview,
  locale,
  mode,
}: {
  preview: ExcelSplitPreview;
  locale: ExcelLocale;
  mode: ExcelExportMode;
}) {
  const { t } = useTasksMessages();
  const visibleFiles = preview.files.slice(0, MAX_FILES);
  const hiddenFiles = preview.files.length - visibleFiles.length;
  return (
    <section className="excel-io-topology" data-zip={preview.isZip || undefined} aria-live="polite" aria-label={t('xlExpPreviewAria')}>
      <header className="excel-io-topology-head">
        <span className="excel-io-badge" data-tone={preview.isZip ? 'accent' : 'ok'}>
          {preview.isZip ? <FileArchive size={14} aria-hidden="true" /> : <FileSpreadsheet size={14} aria-hidden="true" />}
          {preview.isZip ? t('xlExpZipTitle', { count: preview.fileCount }) : t('xlExpSingleXlsxTitle')}
        </span>
        <span className="excel-io-muted ui-num">
          {t('xlExpDataTabsCount', { count: preview.totalSheetCount })}
          {mode === 'tasks' ? <> · {t('xlExpTasksCount', { count: preview.totalRows })}</> : t('xlExpV3FourSheets')}
        </span>
      </header>
      {visibleFiles.length > 0 && (
        <ol className="excel-io-files">
          {visibleFiles.map(file => {
            const tabs = file.sheets.slice(0, MAX_TABS);
            const hiddenTabs = file.sheets.length - tabs.length;
            return (
              <li key={file.fileName} className="excel-io-mockup">
                <div className="excel-io-mockup-bar">
                  <FileSpreadsheet size={13} aria-hidden="true" />
                  <span className="excel-io-mockup-title">{file.fileName}</span>
                  <span className="excel-io-mockup-meta ui-num">
                    {mode === 'tasks' ? t('xlExpFileRowsCount', { count: file.totalRows }) : t('xlExpBlankTemplateTag')}
                  </span>
                </div>
                <div className="excel-io-mockup-band" aria-hidden="true">
                  <span className="excel-io-mockup-banner" />
                  <span className="excel-io-mockup-cols">
                    <span /><span /><span /><span />
                  </span>
                </div>
                <div className="excel-io-tabs" role="list" aria-label={t('xlExpBottomSheetTabsAria')}>
                  {tabs.map((sheet, idx) => (
                    <span key={sheet.sheetName} role="listitem" className="excel-io-tab" data-primary={idx === 0 || undefined}>
                      {sheet.sheetName}
                    </span>
                  ))}
                  {hiddenTabs > 0 && <span role="listitem" className="excel-io-tab" data-more="">+{hiddenTabs}</span>}
                  {SYSTEM_TABS[locale].map(name => (
                    <span key={name} role="listitem" className="excel-io-tab" data-system="">{name}</span>
                  ))}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {hiddenFiles > 0 && <p className="excel-io-muted">{t('xlExpMoreWorkbooks', { count: hiddenFiles })}</p>}
    </section>
  );
}

function FileNameOrderBuilder({
  order,
  archiveFileName,
  onOrderChange,
  onReset,
}: {
  order: readonly ExcelFileNameSegmentKey[];
  archiveFileName: string;
  onOrderChange: (next: ExcelFileNameSegmentKey[]) => void;
  onReset: () => void;
}) {
  const { locale: uiLocale, t } = useTasksMessages();
  const [expanded, setExpanded] = useState(false);
  const [dragKey, setDragKey] = useState<ExcelFileNameSegmentKey | null>(null);
  const [overKey, setOverKey] = useState<ExcelFileNameSegmentKey | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const panelId = useId();
  const isDefault = isSameOrder(order, DEFAULT_EXCEL_FILENAME_ORDER);

  const moveIndex = (from: number, to: number, focusDirection?: 'prev' | 'next') => {
    if (to < 0 || to >= order.length || from === to) return;
    const movedKey = order[from];
    const next = [...order];
    const [picked] = next.splice(from, 1);
    next.splice(to, 0, picked);
    onOrderChange(next);
    if (focusDirection) {
      const targetDir = (focusDirection === 'prev' && to === 0)
        ? 'next'
        : (focusDirection === 'next' && to === next.length - 1)
          ? 'prev'
          : focusDirection;
      window.requestAnimationFrame(() => {
        const btn = listRef.current?.querySelector<HTMLButtonElement>(
          `button[data-seg="${movedKey}"][data-dir="${targetDir}"]`,
        );
        btn?.focus();
      });
    }
  };

  const handleDrop = (targetKey: ExcelFileNameSegmentKey, event: DragEvent<HTMLLIElement>) => {
    event.preventDefault();
    setOverKey(null);
    const activeKey = dragKey ?? (event.dataTransfer.getData('text/plain') as ExcelFileNameSegmentKey);
    if (!activeKey || activeKey === targetKey) {
      setDragKey(null);
      return;
    }
    const from = order.indexOf(activeKey);
    const to = order.indexOf(targetKey);
    if (from >= 0 && to >= 0) moveIndex(from, to);
    setDragKey(null);
  };

  return (
    <section className="excel-io-order-box" aria-label={t('xlExpFileNameOrderTitle')}>
      <button
        type="button"
        className="excel-io-order-toggle"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded(prev => !prev)}
      >
        <span className="excel-io-order-toggle-main">
          <ChevronDown size={14} className="excel-io-order-chevron" data-open={expanded || undefined} aria-hidden="true" />
          <span className="excel-io-heading">{t('xlExpFileNameOrderTitle')}</span>
          {!isDefault && <span className="excel-io-pill" data-tone="accent">{t('xlExpCustomizedBadge')}</span>}
        </span>
        <code className="excel-io-order-toggle-preview">{archiveFileName}</code>
      </button>
      {expanded && (
        <div id={panelId} className="excel-io-order-body">
          <div className="excel-io-section-head">
            <span className="excel-io-muted">{t('xlExpFileNameOrderHint')}</span>
            {!isDefault && (
              <button type="button" className="excel-io-reset-btn" onClick={onReset}>
                <RotateCcw size={12} aria-hidden="true" />
                {t('xlExpRestoreDefault')}
              </button>
            )}
          </div>
          <div className="excel-io-order-row">
            <span className="excel-io-order-prefix" title={t('xlExpFixedPrefixTitle')}>
              <Lock size={11} aria-hidden="true" />
              sokubuy
            </span>
            <ol ref={listRef} className="excel-io-order-list" aria-label={t('xlExpDraggableSegmentsAria')}>
              {order.map((key, index) => {
                const segLabel = tasksExcelSegmentLabel(key, uiLocale);
                return (
                  <li
                    key={key}
                    className="excel-io-order-chip"
                    draggable
                    data-dragging={dragKey === key || undefined}
                    data-over={overKey === key && dragKey !== key ? 'true' : undefined}
                    onDragStart={event => {
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('text/plain', key);
                      setDragKey(key);
                    }}
                    onDragOver={event => {
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'move';
                      if (overKey !== key) setOverKey(key);
                    }}
                    onDragLeave={event => {
                      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
                      if (overKey === key) setOverKey(null);
                    }}
                    onDrop={event => handleDrop(key, event)}
                    onDragEnd={() => { setDragKey(null); setOverKey(null); }}
                  >
                    <GripVertical size={12} className="excel-io-order-grip" aria-hidden="true" />
                    <span className="excel-io-order-label">{segLabel}</span>
                    <span className="excel-io-order-arrows">
                      <button
                        type="button"
                        className="excel-io-order-btn"
                        data-seg={key}
                        data-dir="prev"
                        disabled={index === 0}
                        aria-label={t('xlExpMoveSegLeftAria', { label: segLabel })}
                        onClick={() => moveIndex(index, index - 1, 'prev')}
                      >
                        <ChevronLeft size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="excel-io-order-btn"
                        data-seg={key}
                        data-dir="next"
                        disabled={index === order.length - 1}
                        aria-label={t('xlExpMoveSegRightAria', { label: segLabel })}
                        onClick={() => moveIndex(index, index + 1, 'next')}
                      >
                        <ChevronRight size={12} aria-hidden="true" />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
          <div className="excel-io-filename-preview">
            <span className="excel-io-muted">{t('xlExpFileNamePreview')}</span>
            <code className="excel-io-filename">{archiveFileName}</code>
          </div>
        </div>
      )}
    </section>
  );
}

export default function ExcelExportDialog({
  open,
  onOpenChange,
  scene,
  isMobile,
  context,
  filteredTaskCount,
  allTaskCount,
  hasActiveFilters,
  mode,
  onModeChange,
  audience,
  onAudienceChange,
  locale,
  onLocaleChange,
  splitMatrix,
  onSplitMatrixChange,
  fileNameOrder,
  onFileNameOrderChange,
  onResetFileNameOrder,
  columns,
  constraints,
  onColumnsChange,
  preview,
  exporting,
  error,
  onExport,
}: ExcelExportDialogProps) {
  const { t } = useTasksMessages();
  const emptyTasks = mode === 'tasks' && filteredTaskCount === 0;
  const multiDay = constraints.distinctDayCount > 1;
  const multiHall = constraints.distinctHallCount > 1;
  const effectivePriorityTier: EventPriorityMode = columns.includePriority
    ? (columns.priorityTierOverride ?? constraints.maxPriorityMode)
    : 'off';

  const tabPresetMatrix: ExcelSplitMatrix = multiDay
    ? { byDay: 'sheet', byHall: 'none' }
    : { byDay: 'none', byHall: 'sheet' };
  const presets: {
    id: string;
    title: string;
    desc: string;
    badge?: string;
    matrix: ExcelSplitMatrix;
    disabled: boolean;
    icon: typeof Table2;
  }[] = [
    {
      id: 'single',
      title: t('xlExpPresetSingleTitle'),
      desc: t('xlExpPresetSingleSub'),
      matrix: { byDay: 'none', byHall: 'none' },
      disabled: false,
      icon: Table2,
    },
    {
      id: 'tabs',
      title: t(multiDay ? 'xlExpPresetDayTabsTitle' : 'xlExpPresetHallTabsTitle'),
      desc: t(multiDay ? 'xlExpPresetDayTabsSub' : 'xlExpPresetHallTabsSub'),
      matrix: tabPresetMatrix,
      disabled: !multiDay && !multiHall,
      icon: Layers,
    },
    {
      id: 'comiket',
      title: t('xlExpPresetDayFileHallTabTitle'),
      desc: t('xlExpPresetDayFileHallTabSub'),
      badge: multiDay && multiHall ? t('xlExpPresetRecommended') : undefined,
      matrix: { byDay: 'file', byHall: 'sheet' },
      disabled: !multiDay || !multiHall,
      icon: FileArchive,
    },
  ];

  const handleDayStrategy = (next: ExcelSplitStrategy) => {
    onSplitMatrixChange({ ...splitMatrix, byDay: multiDay ? next : 'none' });
  };
  const handleHallStrategy = (next: ExcelSplitStrategy) => {
    onSplitMatrixChange({ ...splitMatrix, byHall: multiHall ? next : 'none' });
  };

  const activePriorityStyle = normalizeResolvedPriorityDisplayStyle(context.priorityDisplayStyle);
  const fiveLabels = excelPriorityDropdownLabels('five_tier', locale, activePriorityStyle);
  const threeLabels = excelPriorityDropdownLabels('three_tier', locale, activePriorityStyle);
  const priorityFiveLabel = activePriorityStyle.preset === 'standard'
    ? t('xlExpFiveTierLabel', { first: locale === 'ja' ? '必須' : '必得', last: locale === 'ja' ? '任意' : '随缘' })
    : t('xlExpFiveTierLabel', { first: fiveLabels[0], last: fiveLabels[fiveLabels.length - 1] });
  const priorityThreeLabel = activePriorityStyle.preset === 'standard'
    ? t('xlExpThreeTierLabel', { labels: '高/中/低' })
    : t('xlExpThreeTierLabel', { labels: threeLabels.join('/') });
  const notes = [
    t('xlExpFeatureV3'),
    t('xlExpFeatureFreePrice'),
    t('xlExpFeatureGlobalNote'),
  ];
  if (!context.requireTaskProducts) notes.push(t('xlExpFeaturePureBooth'));

  return (
    <Dialog
      open={open}
      disablePointerDismissal={exporting}
      onOpenChange={(next, details) => {
        if (!next && exporting) {
          details.cancel();
          return;
        }
        onOpenChange(next);
      }}
    >
      <DialogContent scrollable size="lg" scene={scene} showClose={!exporting}>
        <DialogCompactHeader>
          <DialogTitle>{t('xlExpDialogTitle')}</DialogTitle>
          <DialogDescription>
            {context.eventName} · <span className="ui-num">{t('xlExpEventScopeDays', { days: constraints.distinctDayCount })}</span>{' '}
            <span className="ui-num">{t('xlExpEventScopeHalls', { halls: constraints.distinctHallCount })}</span>
          </DialogDescription>
        </DialogCompactHeader>
        <DialogScrollBody className="excel-io-body" data-mobile={isMobile || undefined}>
          <section className="excel-io-section" aria-label={t('xlExpModeGroupAria')}>
            <SegmentedControl<ExcelExportMode> className="excel-io-seg" value={mode} onValueChange={onModeChange} fullWidth scene={scene}>
              <SegmentedControlItem className="excel-io-seg-item" value="template">{t('xlExpModeTemplate')}</SegmentedControlItem>
              <SegmentedControlItem className="excel-io-seg-item" value="tasks">{t('xlExpModeTasks', { count: filteredTaskCount })}</SegmentedControlItem>
            </SegmentedControl>
            {mode === 'tasks' && (
              <div className="excel-io-inline">
                <span className="excel-io-pill ui-num" data-tone={hasActiveFilters ? 'accent' : 'neutral'}>
                  {hasActiveFilters
                    ? t('xlExpScopeFilteredBadge', { filtered: filteredTaskCount, total: allTaskCount })
                    : t('xlExpScopeAllBadge', { total: allTaskCount })}
                </span>
                {emptyTasks && <span className="excel-io-muted">{t('xlExpEmptyFilteredHint')}</span>}
              </div>
            )}
          </section>

          <div className="excel-io-dual-grid">
            <section className="excel-io-section" aria-label={t('xlExpAudienceLabel')}>
              <h3 className="excel-io-heading">{t('xlExpAudienceLabel')}</h3>
              <SegmentedControl<ExcelAudience> className="excel-io-seg" value={audience} onValueChange={onAudienceChange} fullWidth scene={scene}>
                <SegmentedControlItem className="excel-io-seg-item" value="admin">{t('xlExpAudienceAdmin')}</SegmentedControlItem>
                <SegmentedControlItem className="excel-io-seg-item" value="customer">{t('xlExpAudienceCustomer')}</SegmentedControlItem>
              </SegmentedControl>
              <p className="excel-io-muted">
                {t(audience === 'customer' ? 'xlExpAudienceCustomerHint' : 'xlExpAudienceAdminHint')}
              </p>
            </section>
            <section className="excel-io-section" aria-label={t('xlExpLocaleLabel')}>
              <h3 className="excel-io-heading">{t('xlExpLocaleLabel')}</h3>
              <SegmentedControl<ExcelLocale> className="excel-io-seg" value={locale} onValueChange={onLocaleChange} fullWidth scene={scene}>
                <SegmentedControlItem className="excel-io-seg-item" value="zh-CN">{t('xlExpLocaleZh')}</SegmentedControlItem>
                <SegmentedControlItem className="excel-io-seg-item" value="ja">{t('xlExpLocaleJa')}</SegmentedControlItem>
              </SegmentedControl>
              <p className="excel-io-sample" lang={locale}>{sampleColumnsText(locale, audience)}</p>
            </section>
          </div>

          <section className="excel-io-section" aria-label={t('xlExpSplitSectionAria')}>
            <h3 className="excel-io-heading">{t('xlExpSplitSectionTitle')}</h3>
            <div className="excel-io-presets" role="group" aria-label={t('xlExpSplitPresetsAria')}>
              {presets.map(preset => {
                const Icon = preset.icon;
                const active = !preset.disabled
                  && splitMatrix.byDay === preset.matrix.byDay
                  && splitMatrix.byHall === preset.matrix.byHall;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className="excel-io-preset-card"
                    disabled={preset.disabled}
                    aria-pressed={active}
                    data-active={active ? 'true' : undefined}
                    onClick={() => onSplitMatrixChange(preset.matrix)}
                  >
                    <span className="excel-io-preset-top">
                      <Icon size={15} aria-hidden="true" />
                      <strong>{preset.title}</strong>
                      {preset.badge && <span className="excel-io-preset-tag">{preset.badge}</span>}
                    </span>
                    <span className="excel-io-preset-desc">{preset.desc}</span>
                  </button>
                );
              })}
            </div>

            <div className="excel-io-axes">
              <div className="excel-io-axis-row">
                <div className="excel-io-axis-meta">
                  <span className="excel-io-axis-name">{t('enumExcelSegDay')}</span>
                  <span className="excel-io-axis-count ui-num">{t('xlExpDaysCountBadge', { count: constraints.distinctDayCount })}</span>
                  {!multiDay && <span className="excel-io-muted">{t('xlExpSingleDayNoSplit')}</span>}
                </div>
                <SegmentedControl<ExcelSplitStrategy>
                  className="excel-io-seg excel-io-axis-seg"
                  value={multiDay ? splitMatrix.byDay : 'none'}
                  onValueChange={handleDayStrategy}
                  fullWidth={isMobile}
                  scene={scene}
                >
                  <SegmentedControlItem className="excel-io-seg-item" value="none">{t('xlExpSplitNone')}</SegmentedControlItem>
                  <SegmentedControlItem className="excel-io-seg-item" value="sheet" disabled={!multiDay}>{t('xlExpSplitSheet')}</SegmentedControlItem>
                  <SegmentedControlItem className="excel-io-seg-item" value="file" disabled={!multiDay}>{t('xlExpSplitFile')}</SegmentedControlItem>
                </SegmentedControl>
              </div>
              <div className="excel-io-axis-row">
                <div className="excel-io-axis-meta">
                  <span className="excel-io-axis-name">{t('teHallLabel')}</span>
                  <span className="excel-io-axis-count ui-num">{t('xlExpHallsCountBadge', { count: constraints.distinctHallCount })}</span>
                  {!multiHall && <span className="excel-io-muted">{t('xlExpSingleHallNoSplit')}</span>}
                </div>
                <SegmentedControl<ExcelSplitStrategy>
                  className="excel-io-seg excel-io-axis-seg"
                  value={multiHall ? splitMatrix.byHall : 'none'}
                  onValueChange={handleHallStrategy}
                  fullWidth={isMobile}
                  scene={scene}
                >
                  <SegmentedControlItem className="excel-io-seg-item" value="none">{t('xlExpSplitNone')}</SegmentedControlItem>
                  <SegmentedControlItem className="excel-io-seg-item" value="sheet" disabled={!multiHall}>{t('xlExpSplitSheet')}</SegmentedControlItem>
                  <SegmentedControlItem className="excel-io-seg-item" value="file" disabled={!multiHall}>{t('xlExpSplitFile')}</SegmentedControlItem>
                </SegmentedControl>
              </div>
            </div>

            <TopologyPreview preview={preview} locale={locale} mode={mode} />
          </section>

          <FileNameOrderBuilder
            order={fileNameOrder}
            archiveFileName={preview.archiveFileName}
            onOrderChange={onFileNameOrderChange}
            onReset={onResetFileNameOrder}
          />

          <section className="excel-io-section" aria-label={t('xlExpColumnsSectionTitle')}>
            <h3 className="excel-io-heading">{t('xlExpColumnsSectionTitle')}</h3>
            <div className="excel-io-fields">
              {constraints.dayLocked ? (
                <FieldRow label={t('enumExcelSegDay')} note={t('xlExpColDayLockedDesc')} checked locked />
              ) : (
                <FieldRow label={t('enumExcelSegDay')} note={t('xlExpColDayOptionalDesc')} checked={columns.includeDay} onChange={value => onColumnsChange({ ...columns, includeDay: value })} />
              )}
              {constraints.hallLocked ? (
                <FieldRow label={t('teHallLabel')} note={t('xlExpColHallLockedDesc')} checked locked />
              ) : (
                <FieldRow label={t('teHallLabel')} note={t('xlExpColHallOptionalDesc')} checked={columns.includeHall} onChange={value => onColumnsChange({ ...columns, includeHall: value })} />
              )}
              <FieldRow label={t('xlExpColOrderNote')} note={t('xlExpColOrderNoteDesc')} checked locked />
              <FieldRow label={t('xlExpColBoothUrl')} note={t('xlExpColBoothUrlDesc')} checked={columns.includeBoothInfoUrl} onChange={value => onColumnsChange({ ...columns, includeBoothInfoUrl: value })} />
              <FieldRow label={t('commonMaxUnitPrice')} note={t('xlExpColMaxPriceDesc')} checked={columns.includeMaxPrice} onChange={value => onColumnsChange({ ...columns, includeMaxPrice: value })} />
              {audience === 'admin' ? (
                <FieldRow label={t('xlExpColBoothNote')} note={t('xlExpColBoothNoteAdminDesc')} checked={columns.includeBoothNote !== false} onChange={value => onColumnsChange({ ...columns, includeBoothNote: value })} />
              ) : (
                <FieldRow label={t('xlExpColBoothNote')} note={t('xlExpColBoothNoteCustomerDesc')} checked={false} locked />
              )}
            </div>

            {constraints.maxPriorityMode === 'off' ? (
              <FieldRow label={t('tmFiltPriorityLabel')} note={t('xlExpColPriorityOffDesc')} checked={false} locked />
            ) : (
              <div className="excel-io-priority-row">
                <div className="excel-io-field-text">
                  <span className="excel-io-field-label">{t('xlExpPriorityModeLabel')}</span>
                  <span className="excel-io-field-note">
                    {t(constraints.maxPriorityMode === 'three_tier'
                      ? 'xlExpPriorityThreeOnlyHint'
                      : 'xlExpPriorityFiveHint')}
                  </span>
                </div>
                <SegmentedControl<EventPriorityMode>
                  className="excel-io-seg"
                  value={effectivePriorityTier}
                  onValueChange={nextTier => onColumnsChange({
                    ...columns,
                    priorityTierOverride: nextTier,
                    includePriority: nextTier !== 'off',
                  })}
                  fullWidth={isMobile}
                  scene={scene}
                >
                  <SegmentedControlItem
                    className="excel-io-seg-item"
                    value="five_tier"
                    disabled={constraints.maxPriorityMode !== 'five_tier'}
                  >
                    {priorityFiveLabel}
                  </SegmentedControlItem>
                  <SegmentedControlItem className="excel-io-seg-item" value="three_tier">{priorityThreeLabel}</SegmentedControlItem>
                  <SegmentedControlItem className="excel-io-seg-item" value="off">{t('xlExpDoNotExport')}</SegmentedControlItem>
                </SegmentedControl>
              </div>
            )}
          </section>

          <p className="excel-io-note-strip">
            <Info size={14} aria-hidden="true" />
            <span>{notes.join(' · ')}</span>
          </p>
          {error && <p className="excel-io-error" role="alert">{error}</p>}
        </DialogScrollBody>
        <DialogStickyFooter className="excel-io-footer">
          <Button variant="ghost" scene={scene} disabled={exporting} onClick={() => onOpenChange(false)}>{t('commonCancel')}</Button>
          <Button variant="primary" scene={scene} loading={exporting} disabled={exporting || emptyTasks} onClick={onExport}>
            {!exporting && <Download size={15} aria-hidden="true" />}
            {t(preview.isZip ? 'xlExpDownloadZipBtn' : 'xlExpDownloadXlsxBtn')}
          </Button>
        </DialogStickyFooter>
      </DialogContent>
    </Dialog>
  );
}

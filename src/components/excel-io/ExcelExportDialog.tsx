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
import { excelPriorityDropdownLabels } from '../../lib/excel/bilingual-dictionary.ts';
import type { AppearanceScene } from '../../lib/appearance.ts';
import {
  DEFAULT_EXCEL_FILENAME_ORDER,
  EXCEL_FILENAME_SEGMENT_LABELS,
} from '../../lib/excel/split-matrix.ts';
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
  return (
    <label className="excel-io-field" data-locked={locked || undefined} data-off={(locked && !checked) || undefined} title={locked ? note : undefined}>
      <input type="checkbox" checked={checked} disabled={locked} onChange={event => onChange?.(event.currentTarget.checked)} />
      <span className="excel-io-field-text">
        <span className="excel-io-field-label">
          {label}
          {locked && <Lock size={12} aria-label="已锁定" />}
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
  const visibleFiles = preview.files.slice(0, MAX_FILES);
  const hiddenFiles = preview.files.length - visibleFiles.length;
  return (
    <section className="excel-io-topology" data-zip={preview.isZip || undefined} aria-live="polite" aria-label="输出结构示意">
      <header className="excel-io-topology-head">
        <span className="excel-io-badge" data-tone={preview.isZip ? 'accent' : 'ok'}>
          {preview.isZip ? <FileArchive size={14} aria-hidden="true" /> : <FileSpreadsheet size={14} aria-hidden="true" />}
          {preview.isZip ? `自动打包为 .zip（内含 ${preview.fileCount} 份独立 .xlsx）` : '生成 1 份 .xlsx 工作簿'}
        </span>
        <span className="excel-io-muted">
          共 <span className="ui-num">{preview.totalSheetCount}</span> 个数据 Tab
          {mode === 'tasks' ? <> · <span className="ui-num">{preview.totalRows}</span> 条任务</> : ' · 每份含 v3 四表结构'}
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
                    {mode === 'tasks' ? `${file.totalRows} 行` : '空白模板'}
                  </span>
                </div>
                <div className="excel-io-mockup-band" aria-hidden="true">
                  <span className="excel-io-mockup-banner" />
                  <span className="excel-io-mockup-cols">
                    <span /><span /><span /><span />
                  </span>
                </div>
                <div className="excel-io-tabs" role="list" aria-label="底部工作表标签">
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
      {hiddenFiles > 0 && <p className="excel-io-muted">另有 +{hiddenFiles} 份同结构工作簿未展开</p>}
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
    <section className="excel-io-order-box" aria-label="文件命名顺序">
      <button
        type="button"
        className="excel-io-order-toggle"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded(prev => !prev)}
      >
        <span className="excel-io-order-toggle-main">
          <ChevronDown size={14} className="excel-io-order-chevron" data-open={expanded || undefined} aria-hidden="true" />
          <span className="excel-io-heading">文件命名顺序</span>
          {!isDefault && <span className="excel-io-pill" data-tone="accent">已自定义</span>}
        </span>
        <code className="excel-io-order-toggle-preview">{archiveFileName}</code>
      </button>
      {expanded && (
        <div id={panelId} className="excel-io-order-body">
          <div className="excel-io-section-head">
            <span className="excel-io-muted">拖拽或点击左右箭头调整后缀顺序（前缀 sokubuy 固定）</span>
            {!isDefault && (
              <button type="button" className="excel-io-reset-btn" onClick={onReset}>
                <RotateCcw size={12} aria-hidden="true" />
                恢复默认
              </button>
            )}
          </div>
          <div className="excel-io-order-row">
            <span className="excel-io-order-prefix" title="固定系统前缀">
              <Lock size={11} aria-hidden="true" />
              sokubuy
            </span>
            <ol ref={listRef} className="excel-io-order-list" aria-label="可拖拽或按箭头调整顺序的命名片段">
              {order.map((key, index) => (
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
                  <span className="excel-io-order-label">{EXCEL_FILENAME_SEGMENT_LABELS[key]}</span>
                  <span className="excel-io-order-arrows">
                    <button
                      type="button"
                      className="excel-io-order-btn"
                      data-seg={key}
                      data-dir="prev"
                      disabled={index === 0}
                      aria-label={`将「${EXCEL_FILENAME_SEGMENT_LABELS[key]}」前移`}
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
                      aria-label={`将「${EXCEL_FILENAME_SEGMENT_LABELS[key]}」后移`}
                      onClick={() => moveIndex(index, index + 1, 'next')}
                    >
                      <ChevronRight size={12} aria-hidden="true" />
                    </button>
                  </span>
                </li>
              ))}
            </ol>
          </div>
          <div className="excel-io-filename-preview">
            <span className="excel-io-muted">下载文件名预览</span>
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
      title: '合为单表',
      desc: '1 份 .xlsx · 全部数据同页',
      matrix: { byDay: 'none', byHall: 'none' },
      disabled: false,
      icon: Table2,
    },
    {
      id: 'tabs',
      title: multiDay ? '按日分下方 Tab' : '按展厅分下方 Tab',
      desc: multiDay ? '1 份 .xlsx · 每天一个工作表' : '1 份 .xlsx · 每个展厅一个工作表',
      matrix: tabPresetMatrix,
      disabled: !multiDay && !multiHall,
      icon: Layers,
    },
    {
      id: 'comiket',
      title: '按日分文件 · 按厅分 Tab',
      desc: '自动打包 .zip · 每日独立文件',
      badge: multiDay && multiHall ? '多日多厅推荐' : undefined,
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
    ? (locale === 'ja' ? '5档 (必須~任意)' : '5档 (必得~随缘)')
    : `5档 (${fiveLabels[0]}~${fiveLabels[fiveLabels.length - 1]})`;
  const priorityThreeLabel = activePriorityStyle.preset === 'standard'
    ? '3档 (高/中/低)'
    : `3档 (${threeLabels.join('/')})`;
  const notes = [
    'v3 四表结构（含汇总公式 · 既有摊位联动 · 键盘技巧）',
    '¥0 = 无料配布 / 留空 = 待补价',
    '汇总页末尾含全局备注框',
  ];
  if (!context.requireTaskProducts) notes.push('允许纯摊位无商品行');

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
          <DialogTitle>导出 Excel</DialogTitle>
          <DialogDescription>
            {context.eventName} · <span className="ui-num">{constraints.distinctDayCount}</span> 个举办日 ·{' '}
            <span className="ui-num">{constraints.distinctHallCount}</span> 个展厅
          </DialogDescription>
        </DialogCompactHeader>
        <DialogScrollBody className="excel-io-body" data-mobile={isMobile || undefined}>
          <section className="excel-io-section" aria-label="导出内容">
            <SegmentedControl<ExcelExportMode> className="excel-io-seg" value={mode} onValueChange={onModeChange} fullWidth scene={scene}>
              <SegmentedControlItem className="excel-io-seg-item" value="template">空白填单模板</SegmentedControlItem>
              <SegmentedControlItem className="excel-io-seg-item" value="tasks">导出当前筛选任务（共 {filteredTaskCount} 项）</SegmentedControlItem>
            </SegmentedControl>
            {mode === 'tasks' && (
              <div className="excel-io-inline">
                <span className="excel-io-pill" data-tone={hasActiveFilters ? 'accent' : 'neutral'}>
                  {hasActiveFilters ? (
                    <>已应用筛选 · <span className="ui-num">{filteredTaskCount}</span> / <span className="ui-num">{allTaskCount}</span> 项</>
                  ) : (
                    <>全部 <span className="ui-num">{allTaskCount}</span> 项</>
                  )}
                </span>
                {emptyTasks && <span className="excel-io-muted">当前筛选下没有任务，可改为导出空白模板。</span>}
              </div>
            )}
          </section>

          <div className="excel-io-dual-grid">
            <section className="excel-io-section" aria-label="表格版本">
              <h3 className="excel-io-heading">表格版本</h3>
              <SegmentedControl<ExcelAudience> className="excel-io-seg" value={audience} onValueChange={onAudienceChange} fullWidth scene={scene}>
                <SegmentedControlItem className="excel-io-seg-item" value="admin">管理员完整版</SegmentedControlItem>
                <SegmentedControlItem className="excel-io-seg-item" value="customer">客户发放版</SegmentedControlItem>
              </SegmentedControl>
              <p className="excel-io-muted">
                {audience === 'customer'
                  ? '隐去「客户名」与「摊位备注（内部共享）」，可直接发给客户填单。'
                  : '包含客户名、单价上限与内部摊位备注，支持原样改后回导更新。'}
              </p>
            </section>
            <section className="excel-io-section" aria-label="表格语言">
              <h3 className="excel-io-heading">表格语言</h3>
              <SegmentedControl<ExcelLocale> className="excel-io-seg" value={locale} onValueChange={onLocaleChange} fullWidth scene={scene}>
                <SegmentedControlItem className="excel-io-seg-item" value="zh-CN">简体中文版</SegmentedControlItem>
                <SegmentedControlItem className="excel-io-seg-item" value="ja">日本語版</SegmentedControlItem>
              </SegmentedControl>
              <p className="excel-io-sample" lang={locale}>{sampleColumnsText(locale, audience)}</p>
            </section>
          </div>

          <section className="excel-io-section" aria-label="举办日与展厅切分">
            <h3 className="excel-io-heading">举办日 × 展厅 切分方式</h3>
            <div className="excel-io-presets" role="group" aria-label="常用切分快捷方案">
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
                  <span className="excel-io-axis-name">举办日</span>
                  <span className="excel-io-axis-count ui-num">{constraints.distinctDayCount} 天</span>
                  {!multiDay && <span className="excel-io-muted">单日无需拆分</span>}
                </div>
                <SegmentedControl<ExcelSplitStrategy>
                  className="excel-io-seg excel-io-axis-seg"
                  value={multiDay ? splitMatrix.byDay : 'none'}
                  onValueChange={handleDayStrategy}
                  fullWidth={isMobile}
                  scene={scene}
                >
                  <SegmentedControlItem className="excel-io-seg-item" value="none">不拆分（同表）</SegmentedControlItem>
                  <SegmentedControlItem className="excel-io-seg-item" value="sheet" disabled={!multiDay}>分下方 Tab</SegmentedControlItem>
                  <SegmentedControlItem className="excel-io-seg-item" value="file" disabled={!multiDay}>分独立文件</SegmentedControlItem>
                </SegmentedControl>
              </div>
              <div className="excel-io-axis-row">
                <div className="excel-io-axis-meta">
                  <span className="excel-io-axis-name">展厅</span>
                  <span className="excel-io-axis-count ui-num">{constraints.distinctHallCount} 个</span>
                  {!multiHall && <span className="excel-io-muted">单展厅无需拆分</span>}
                </div>
                <SegmentedControl<ExcelSplitStrategy>
                  className="excel-io-seg excel-io-axis-seg"
                  value={multiHall ? splitMatrix.byHall : 'none'}
                  onValueChange={handleHallStrategy}
                  fullWidth={isMobile}
                  scene={scene}
                >
                  <SegmentedControlItem className="excel-io-seg-item" value="none">不拆分（同表）</SegmentedControlItem>
                  <SegmentedControlItem className="excel-io-seg-item" value="sheet" disabled={!multiHall}>分下方 Tab</SegmentedControlItem>
                  <SegmentedControlItem className="excel-io-seg-item" value="file" disabled={!multiHall}>分独立文件</SegmentedControlItem>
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

          <section className="excel-io-section" aria-label="包含字段">
            <h3 className="excel-io-heading">包含字段</h3>
            <div className="excel-io-fields">
              {constraints.dayLocked ? (
                <FieldRow label="举办日" note="多日活动强制包含（全语言统一 1日目/2日目）" checked locked />
              ) : (
                <FieldRow label="举办日" note="单日活动可省略，导入时自动补齐" checked={columns.includeDay} onChange={value => onColumnsChange({ ...columns, includeDay: value })} />
              )}
              {constraints.hallLocked ? (
                <FieldRow label="展厅" note="多展厅强制包含（原样采用活动字段）" checked locked />
              ) : (
                <FieldRow label="展厅" note="单展厅可省略，导入时自动补齐" checked={columns.includeHall} onChange={value => onColumnsChange({ ...columns, includeHall: value })} />
              )}
              <FieldRow label="订单备注" note="导出强制包含，导入时可按需忽略" checked locked />
              <FieldRow label="摊位链接" note="单行显示不换行（wrapText=0）" checked={columns.includeBoothInfoUrl} onChange={value => onColumnsChange({ ...columns, includeBoothInfoUrl: value })} />
              <FieldRow label="单价上限" note="留空表示不设上限" checked={columns.includeMaxPrice} onChange={value => onColumnsChange({ ...columns, includeMaxPrice: value })} />
              {audience === 'admin' ? (
                <FieldRow label="摊位备注（内部共享）" note="仅内部成员跑摊可见" checked={columns.includeBoothNote !== false} onChange={value => onColumnsChange({ ...columns, includeBoothNote: value })} />
              ) : (
                <FieldRow label="摊位备注（内部共享）" note="客户发放版自动隐藏内部备注" checked={false} locked />
              )}
            </div>

            {constraints.maxPriorityMode === 'off' ? (
              <FieldRow label="优先级" note="本活动已关闭优先级" checked={false} locked />
            ) : (
              <div className="excel-io-priority-row">
                <div className="excel-io-field-text">
                  <span className="excel-io-field-label">优先级档位</span>
                  <span className="excel-io-field-note">
                    {constraints.maxPriorityMode === 'three_tier'
                      ? '本活动开启 3 档优先级（5 档不可选）'
                      : '活动已开启 5 档，可按需降为 3 档或不导出'}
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
                  <SegmentedControlItem className="excel-io-seg-item" value="off">不导出</SegmentedControlItem>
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
          <Button variant="ghost" scene={scene} disabled={exporting} onClick={() => onOpenChange(false)}>取消</Button>
          <Button variant="primary" scene={scene} loading={exporting} disabled={exporting || emptyTasks} onClick={onExport}>
            {!exporting && <Download size={15} aria-hidden="true" />}
            {preview.isZip ? '生成并下载 .zip' : '生成并下载 .xlsx'}
          </Button>
        </DialogStickyFooter>
      </DialogContent>
    </Dialog>
  );
}

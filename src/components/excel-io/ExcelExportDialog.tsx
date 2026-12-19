import { Fragment } from 'react';
import { Download, FileArchive, FileSpreadsheet, Info, Lock } from 'lucide-react';
import type { AppearanceScene } from '../../lib/appearance.ts';
import type {
  ExcelColumnConstraints,
  ExcelColumnOptions,
  ExcelEventContext,
  ExcelExportMode,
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
  locale: ExcelLocale;
  onLocaleChange: (locale: ExcelLocale) => void;
  splitMatrix: ExcelSplitMatrix;
  onSplitMatrixChange: (matrix: ExcelSplitMatrix) => void;
  columns: ExcelColumnOptions;
  constraints: ExcelColumnConstraints;
  onColumnsChange: (columns: ExcelColumnOptions) => void;
  preview: ExcelSplitPreview;
  exporting: boolean;
  error: string;
  onExport: () => void;
};

type Topology = 'single' | 'tabs' | 'zip';

const STRATEGIES: readonly { value: ExcelSplitStrategy; label: string }[] = [
  { value: 'none', label: '不拆分' },
  { value: 'sheet', label: '分下方 Tab' },
  { value: 'file', label: '分独立文件' },
];

const LOCALE_SAMPLE: Record<ExcelLocale, string> = {
  'zh-CN': '举办日 / 展厅 / 摊位编号 / 社团名',
  ja: '開催日 / ホール / 配置番号 / サークル名',
};

const SYSTEM_TABS: Record<ExcelLocale, readonly string[]> = {
  'zh-CN': ['汇总', '参考字典'],
  ja: ['集計', '参照辞書'],
};

const MAX_FILES = 6;
const MAX_TABS = 6;

function topologyOf(matrix: ExcelSplitMatrix): Topology {
  if (matrix.byDay === 'file' || matrix.byHall === 'file') return 'zip';
  if (matrix.byDay === 'sheet' || matrix.byHall === 'sheet') return 'tabs';
  return 'single';
}

function describeCell(matrix: ExcelSplitMatrix): string {
  const kind = topologyOf(matrix);
  if (kind === 'single') return '单页';
  if (kind === 'tabs') return '多 Tab';
  return matrix.byDay === 'sheet' || matrix.byHall === 'sheet' ? '多文件 · 分 Tab' : '多文件';
}

function TopologyGlyph({ kind }: { kind: Topology }) {
  return (
    <span className="excel-io-glyph" data-kind={kind} aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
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

function TopologyPreview({ preview, locale }: { preview: ExcelSplitPreview; locale: ExcelLocale }) {
  const visibleFiles = preview.files.slice(0, MAX_FILES);
  const hiddenFiles = preview.files.length - visibleFiles.length;
  return (
    <section className="excel-io-topology" aria-live="polite" aria-label="输出结构预览">
      <header className="excel-io-topology-head">
        <span className="excel-io-badge" data-tone={preview.isZip ? 'accent' : 'neutral'}>
          {preview.isZip ? <FileArchive size={14} aria-hidden="true" /> : <FileSpreadsheet size={14} aria-hidden="true" />}
          {preview.isZip ? `自动打包 .zip（含 ${preview.fileCount} 份 .xlsx）` : '单份 .xlsx 工作簿'}
        </span>
        <code className="excel-io-filename">{preview.archiveFileName}</code>
      </header>
      <p className="excel-io-muted">
        共 <span className="ui-num">{preview.totalSheetCount}</span> 个数据页 · <span className="ui-num">{preview.totalRows}</span> 行
      </p>
      {visibleFiles.length > 0 && (
        <ol className="excel-io-files">
          {visibleFiles.map(file => {
            const tabs = file.sheets.slice(0, MAX_TABS);
            const hiddenTabs = file.sheets.length - tabs.length;
            return (
              <li key={file.fileName} className="excel-io-file">
                <div className="excel-io-file-name">
                  <FileSpreadsheet size={13} aria-hidden="true" />
                  <span>{file.fileName}</span>
                  <span className="excel-io-muted ui-num">{file.totalRows} 行</span>
                </div>
                <div className="excel-io-tabs" role="list" aria-label="工作表标签">
                  {tabs.map(sheet => (
                    <span key={sheet.sheetName} role="listitem" className="excel-io-tab">{sheet.sheetName}</span>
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
      {hiddenFiles > 0 && <p className="excel-io-muted">另有 +{hiddenFiles} 份</p>}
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
  locale,
  onLocaleChange,
  splitMatrix,
  onSplitMatrixChange,
  columns,
  constraints,
  onColumnsChange,
  preview,
  exporting,
  error,
  onExport,
}: ExcelExportDialogProps) {
  const emptyTasks = mode === 'tasks' && filteredTaskCount === 0;
  const notes = ['¥0 = 无料配布', '留空 = 待补价', '汇总页末尾含两行全局备注区'];
  if (!context.requireTaskProducts) notes.push('允许纯摊位无商品行');
  const singleAxis = constraints.distinctDayCount <= 1 || constraints.distinctHallCount <= 1;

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
          <section className="excel-io-section" aria-label="表格语言">
            <h3 className="excel-io-heading">表格语言</h3>
            <SegmentedControl<ExcelLocale> className="excel-io-seg" value={locale} onValueChange={onLocaleChange} fullWidth={isMobile} scene={scene}>
              <SegmentedControlItem className="excel-io-seg-item" value="zh-CN">简体中文版</SegmentedControlItem>
              <SegmentedControlItem className="excel-io-seg-item" value="ja">日本語版</SegmentedControlItem>
            </SegmentedControl>
            <p className="excel-io-sample" lang={locale}>{LOCALE_SAMPLE[locale]}</p>
            <p className="excel-io-muted">全语言统一使用 1日目 / 2日目 举办日格式（汇总页附西历日期）与活动原展厅名。</p>
          </section>
          <section className="excel-io-section" aria-label="切分方式">
            <h3 className="excel-io-heading">举办日 × 展厅 切分</h3>
            <div className="excel-io-matrix" role="group" aria-label="举办日 × 展厅 切分方式">
              <span className="excel-io-matrix-corner" aria-hidden="true">
                <span>展厅 →</span>
                <span>举办日 ↓</span>
              </span>
              {STRATEGIES.map(col => (
                <span key={col.value} className="excel-io-matrix-head">{col.label}</span>
              ))}
              {STRATEGIES.map(row => (
                <Fragment key={row.value}>
                  <span className="excel-io-matrix-head" data-axis="row">{row.label}</span>
                  {STRATEGIES.map(col => {
                    const cell: ExcelSplitMatrix = { byDay: row.value, byHall: col.value };
                    const active = splitMatrix.byDay === row.value && splitMatrix.byHall === col.value;
                    return (
                      <button
                        key={col.value}
                        type="button"
                        className="excel-io-matrix-cell"
                        aria-pressed={active}
                        data-active={active ? 'true' : undefined}
                        aria-label={`举办日${row.label}，展厅${col.label}`}
                        onClick={() => onSplitMatrixChange(cell)}
                      >
                        <TopologyGlyph kind={topologyOf(cell)} />
                        <span>{describeCell(cell)}</span>
                      </button>
                    );
                  })}
                </Fragment>
              ))}
            </div>
            {singleAxis && <p className="excel-io-muted">本活动仅有单个举办日或展厅时，对应方向的拆分不会产生额外分页。</p>}
            <TopologyPreview preview={preview} locale={locale} />
          </section>
          <section className="excel-io-section" aria-label="包含字段">
            <h3 className="excel-io-heading">包含字段</h3>
            <div className="excel-io-fields">
              {constraints.dayLocked ? (
                <FieldRow label="举办日" note="多日活动强制包含" checked locked />
              ) : (
                <FieldRow label="举办日" note="单日活动可省略" checked={columns.includeDay} onChange={value => onColumnsChange({ ...columns, includeDay: value })} />
              )}
              {constraints.hallLocked ? (
                <FieldRow label="展厅" note="多展厅强制包含" checked locked />
              ) : (
                <FieldRow label="展厅" note="单展厅可省略" checked={columns.includeHall} onChange={value => onColumnsChange({ ...columns, includeHall: value })} />
              )}
              <FieldRow label="订单备注" note="导出强制包含，导入时可按需忽略" checked locked />
              <FieldRow label="摊位资讯链接" note="单行不换行" checked={columns.includeBoothInfoUrl} onChange={value => onColumnsChange({ ...columns, includeBoothInfoUrl: value })} />
              <FieldRow label="单价上限" note="留空表示不设上限" checked={columns.includeMaxPrice} onChange={value => onColumnsChange({ ...columns, includeMaxPrice: value })} />
              {constraints.priorityAvailable ? (
                <FieldRow label="优先级" note="按本活动优先级设置填写" checked={columns.includePriority} onChange={value => onColumnsChange({ ...columns, includePriority: value })} />
              ) : (
                <FieldRow label="优先级" note="本活动已关闭优先级" checked={false} locked />
              )}
            </div>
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

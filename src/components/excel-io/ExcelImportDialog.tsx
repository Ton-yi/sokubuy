import { useId, useRef, useState, type DragEvent } from 'react';
import { Check, Copy, FileSpreadsheet, StickyNote, TriangleAlert, Upload, UserRound, X } from 'lucide-react';
import type { AppearanceScene } from '../../lib/appearance.ts';
import type {
  ExcelGlobalNote,
  ExcelImportCommitProgress,
  ExcelImportCommitResult,
  ExcelImportMode,
  ExcelImportPlan,
  ExcelManualBoothOverride,
  ExcelRowResolution,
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
import ExcelImportConflictList from './ExcelImportConflictList.tsx';
import './excel-io.css';

export type ExcelAvailableBoothOption = {
  boothId: string;
  joinedBoothId?: string;
  label: string;
  day: string | null;
  hallName: string;
  code: string;
};

export type ExcelImportDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scene: AppearanceScene;
  isMobile: boolean;
  busy: boolean;
  parsing: boolean;
  parseError: string;
  uploadedFiles: readonly { name: string; size: number }[];
  onFilesSelected: (files: File[]) => void;
  onClearFiles: () => void;
  mode: ExcelImportMode;
  onModeChange: (mode: ExcelImportMode) => void;
  ignoreOrderNotes: boolean;
  onIgnoreOrderNotesChange: (value: boolean) => void;
  needsFallbackCustomer?: boolean;
  fallbackCustomerName?: string;
  onFallbackCustomerNameChange?: (value: string) => void;
  existingCustomers?: readonly string[];
  plan: ExcelImportPlan | null;
  globalNoteAcknowledged: boolean;
  onGlobalNoteAcknowledgedChange: (value: boolean) => void;
  crossEventAcknowledged?: boolean;
  onCrossEventAcknowledgedChange?: (value: boolean) => void;
  fullSyncConfirmed: boolean;
  onFullSyncConfirmedChange: (value: boolean) => void;
  manualOverrideKeys?: ReadonlySet<string>;
  onToggleItemResolution: (rowKey: string, resolution: ExcelRowResolution) => void;
  onSelectBoothOverride: (rowKey: string, override: ExcelManualBoothOverride | null) => void;
  onToggleDeleteCandidate: (taskId: string, selected: boolean) => void;
  availableBooths: readonly ExcelAvailableBoothOption[];
  progress: ExcelImportCommitProgress | null;
  commitResult: ExcelImportCommitResult | null;
  onCommit: () => void;
};

type Tone = 'ok' | 'accent' | 'warn' | 'danger' | 'neutral';
type Stat = { label: string; value: number; tone: Tone };

function partitionFiles(list: FileList | null): { accepted: File[]; rejected: string[] } {
  const accepted: File[] = [];
  const rejected: string[] = [];
  for (const file of Array.from(list ?? [])) {
    if (/\.(xlsx|zip)$/i.test(file.name)) accepted.push(file);
    else rejected.push(file.name);
  }
  return { accepted, rejected };
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function StatStrip({ stats, label }: { stats: readonly Stat[]; label: string }) {
  return (
    <ul className="excel-io-summary" aria-label={label}>
      {stats.map(stat => (
        <li key={stat.label} className="excel-io-stat" data-tone={stat.tone}>
          <span>{stat.label}</span>
          <span className="ui-num">{stat.value}</span>
        </li>
      ))}
    </ul>
  );
}

type GlobalNotesCardProps = {
  title: string;
  notes: readonly ExcelGlobalNote[];
  acknowledged?: boolean;
  onAcknowledgedChange?: (value: boolean) => void;
  disabled?: boolean;
};

function GlobalNotesCard({ title, notes, acknowledged = false, onAcknowledgedChange, disabled = false }: GlobalNotesCardProps) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    const text = notes.map(note => `【${note.sourceFile} · ${note.sheetName}】\n${note.text}`).join('\n\n');
    void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => setCopied(false));
  };
  return (
    <section className="excel-io-notes" aria-label={title}>
      <header className="excel-io-notes-head">
        <h3><StickyNote size={16} aria-hidden="true" />{title}</h3>
        <button type="button" className="excel-io-text-btn" onClick={copy}>
          {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          {copied ? '已复制' : '复制全文'}
        </button>
      </header>
      {notes.map(note => (
        <figure key={`${note.sourceFile}:${note.sheetName}`} className="excel-io-note">
          <figcaption>{note.sourceFile} · {note.sheetName}</figcaption>
          <p>{note.text}</p>
        </figure>
      ))}
      {onAcknowledgedChange && (
        <label className="excel-io-check excel-io-ack">
          <input type="checkbox" checked={acknowledged} disabled={disabled} onChange={event => onAcknowledgedChange(event.currentTarget.checked)} />
          <span>我已查看上述汇总页全局备注</span>
        </label>
      )}
    </section>
  );
}

function CompletionView({ result }: { result: ExcelImportCommitResult }) {
  const partial = result.errors.length > 0;
  return (
    <div className="excel-io-done">
      <p className="excel-io-done-title" data-tone={partial ? 'warn' : 'ok'}>
        {partial ? <TriangleAlert size={17} aria-hidden="true" /> : <Check size={17} aria-hidden="true" />}
        {partial ? '导入已完成，部分内容未写入' : '导入已完成'}
      </p>
      <StatStrip label="导入结果" stats={[
        { label: '新增', value: result.addedCount, tone: 'ok' },
        { label: '更新', value: result.updatedCount, tone: 'accent' },
        { label: '移除', value: result.deletedCount, tone: result.deletedCount > 0 ? 'danger' : 'neutral' },
        { label: '跳过', value: result.skippedCount, tone: 'neutral' },
      ]} />
      {result.globalNotes.length > 0 && <GlobalNotesCard title="汇总页全局备注提醒" notes={result.globalNotes} />}
      {partial && (
        <ul className="excel-io-errors" role="alert">
          {result.errors.map((message, index) => <li key={`${index}:${message}`}>{message}</li>)}
        </ul>
      )}
    </div>
  );
}

export default function ExcelImportDialog(props: ExcelImportDialogProps) {
  const {
    open, onOpenChange, scene, isMobile, busy, parsing, parseError, uploadedFiles, onFilesSelected, onClearFiles,
    mode, onModeChange, ignoreOrderNotes, onIgnoreOrderNotesChange,
    needsFallbackCustomer = false, fallbackCustomerName = '', onFallbackCustomerNameChange, existingCustomers = [],
    plan, globalNoteAcknowledged, onGlobalNoteAcknowledgedChange,
    crossEventAcknowledged = false, onCrossEventAcknowledgedChange,
    fullSyncConfirmed, onFullSyncConfirmedChange, manualOverrideKeys,
    onToggleItemResolution, onSelectBoothOverride, onToggleDeleteCandidate,
    availableBooths, progress, commitResult, onCommit,
  } = props;
  const inputRef = useRef<HTMLInputElement>(null);
  const customerListId = useId();
  const [dragging, setDragging] = useState(false);
  const [dropError, setDropError] = useState('');
  const locked = busy || parsing;
  const hasFiles = uploadedFiles.length > 0;
  const batchSignature = uploadedFiles.map(f => `${f.name}:${f.size}`).join('|');

  const hasMismatch = Boolean(plan && plan.metaMismatches.length > 0);
  const crossEventBlockedFullSync = hasMismatch && plan?.mode === 'full_sync';
  const needsCrossEventAck = Boolean(hasMismatch && !crossEventBlockedFullSync && !crossEventAcknowledged);
  const selectedDeleteCount = plan ? plan.deleteCandidates.filter(candidate => candidate.selected).length : 0;
  const needsNoteAck = Boolean(plan && plan.globalNotes.length > 0 && !globalNoteAcknowledged);
  const needsSyncConfirm = Boolean(plan && plan.mode === 'full_sync' && selectedDeleteCount > 0 && !fullSyncConfirmed);
  const commitDisabled = !plan || locked || plan.summary.actionableCount === 0
    || crossEventBlockedFullSync || needsCrossEventAck || needsNoteAck || needsSyncConfirm;
  const isQuick = Boolean(plan && plan.canQuickCommit && plan.summary.actionableCount > 0);
  const commitLabel = !plan ? '确认执行导入'
    : isQuick ? `一键快速导入（新增 ${plan.summary.actionableCount} 项）`
      : `确认执行导入（共 ${plan.summary.actionableCount} 项变更）`;
  const footerHint = !plan || locked ? ''
    : crossEventBlockedFullSync ? '跨活动工作簿禁止执行全量同步'
      : needsCrossEventAck ? '请先确认是否继续导入其他活动的工作簿'
        : needsNoteAck ? '请先确认已查看汇总页全局备注'
          : needsSyncConfirm ? '请先核对并确认移除表外任务'
            : plan.summary.actionableCount === 0 ? '没有需要写入的变更' : '';
  const ratio = progress ? Math.min(1, Math.max(0, progress.completedSteps / Math.max(1, progress.totalSteps))) : 0;

  function handlePicked(fileList: FileList | null) {
    const { accepted, rejected } = partitionFiles(fileList);
    if (rejected.length > 0) {
      setDropError(`不支持的文件格式：${rejected.join('、')}（仅支持 .xlsx 或 .zip）`);
    } else {
      setDropError('');
    }
    if (accepted.length > 0) onFilesSelected(accepted);
  }

  const pick = () => inputRef.current?.click();
  const dropHandlers = {
    onDragOver: (event: DragEvent<HTMLElement>) => { event.preventDefault(); if (!locked) setDragging(true); },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      setDragging(false);
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      setDragging(false);
      if (!locked) handlePicked(event.dataTransfer.files);
    },
  };

  const summaryStats: Stat[] = [];
  if (plan) {
    const s = plan.summary;
    summaryStats.push(
      { label: '新增', value: s.newCount, tone: 'ok' },
      { label: '更新', value: s.updateCount, tone: 'accent' },
      { label: '未变更', value: s.unchangedCount, tone: 'neutral' },
      { label: '冲突', value: s.conflictCount, tone: s.conflictCount > 0 ? 'warn' : 'neutral' },
    );
    if (plan.mode === 'full_sync') summaryStats.push({ label: '待移除', value: s.deleteCandidateCount, tone: s.deleteCandidateCount > 0 ? 'danger' : 'neutral' });
    if (s.protectedKeepCount > 0) summaryStats.push({ label: '受保护保留', value: s.protectedKeepCount, tone: 'neutral' });
  }

  return (
    <Dialog
      open={open}
      disablePointerDismissal={busy}
      onOpenChange={(next, details) => {
        if (!next && busy) {
          details.cancel();
          return;
        }
        onOpenChange(next);
      }}
    >
      <DialogContent scrollable size="lg" scene={scene} showClose={!busy}>
        <DialogCompactHeader>
          <DialogTitle>从 Excel 导入任务</DialogTitle>
          <DialogDescription>{commitResult ? '导入结果' : '支持 Sokubuy 导出的 .xlsx 工作簿或拆分 .zip，写入前逐项预检。'}</DialogDescription>
        </DialogCompactHeader>
        <DialogScrollBody className="excel-io-body" data-mobile={isMobile || undefined}>
          {commitResult ? <CompletionView result={commitResult} /> : (
            <>
              <section className="excel-io-section" aria-label="选择文件">
                <input ref={inputRef} type="file" accept=".xlsx,.zip" multiple hidden onChange={event => {
                  handlePicked(event.currentTarget.files);
                  event.currentTarget.value = '';
                }} />
                {!hasFiles ? (
                  <button type="button" className="excel-io-drop" data-dragging={dragging || undefined} disabled={locked} onClick={pick} {...dropHandlers}>
                    <Upload size={22} aria-hidden="true" />
                    <span>拖入或点击选择 .xlsx / .zip</span>
                    <span className="excel-io-drop-hint">可同时选择多份工作簿或拆分导出的压缩包</span>
                  </button>
                ) : (
                  <div className="excel-io-file-bar" data-dragging={dragging || undefined} {...dropHandlers}>
                    <ul className="excel-io-chips" aria-label="已选文件">
                      {uploadedFiles.map((file, index) => (
                        <li key={`${index}:${file.name}`} className="excel-io-chip">
                          <FileSpreadsheet size={13} aria-hidden="true" />
                          <span className="excel-io-chip-name">{file.name}</span>
                          <span className="excel-io-muted ui-num">{formatSize(file.size)}</span>
                        </li>
                      ))}
                    </ul>
                    <div className="excel-io-file-actions">
                      <Button variant="secondary" size="sm" scene={scene} disabled={locked} onClick={pick}>重新选择</Button>
                      <Button variant="ghost" size="sm" scene={scene} disabled={locked} onClick={() => { setDropError(''); onClearFiles(); }}>
                        <X size={14} aria-hidden="true" />清空
                      </Button>
                    </div>
                  </div>
                )}
                {parsing && <p className="excel-io-muted" role="status">正在读取摊位字典并解析工作簿…</p>}
                {(dropError || parseError) && <p className="excel-io-error" role="alert">{dropError || parseError}</p>}
              </section>
              {hasFiles && needsFallbackCustomer && onFallbackCustomerNameChange && (
                <section className="excel-io-fallback-cust" aria-label="客户版表格归属客户">
                  <div className="excel-io-fallback-cust-head">
                    <UserRound size={15} aria-hidden="true" />
                    <strong>检测到客户版表格（存在未填客户名行）</strong>
                  </div>
                  <p className="excel-io-muted">请指定这批需求归属的客户名称，系统将自动补齐缺失行并实时更新下方预检结果。</p>
                  <input
                    type="text"
                    className="excel-io-fallback-input"
                    list={customerListId}
                    value={fallbackCustomerName}
                    disabled={locked}
                    placeholder="输入或选择归属客户名…"
                    aria-label="归属客户名称"
                    onChange={event => onFallbackCustomerNameChange(event.currentTarget.value)}
                  />
                  {existingCustomers.length > 0 && (
                    <datalist id={customerListId}>
                      {existingCustomers.map(name => <option key={name} value={name} />)}
                    </datalist>
                  )}
                </section>
              )}
              {hasFiles && (
                <section className="excel-io-controls" aria-label="导入方式">
                  <SegmentedControl<ExcelImportMode> className="excel-io-seg" value={mode} onValueChange={onModeChange} disabled={locked} fullWidth={isMobile} scene={scene}>
                    <SegmentedControlItem className="excel-io-seg-item" value="incremental">增量导入</SegmentedControlItem>
                    <SegmentedControlItem className="excel-io-seg-item" value="full_sync">全量同步</SegmentedControlItem>
                  </SegmentedControl>
                  <label className="excel-io-check">
                    <input type="checkbox" checked={ignoreOrderNotes} disabled={locked} onChange={event => onIgnoreOrderNotesChange(event.currentTarget.checked)} />
                    <span>忽略订单备注</span>
                  </label>
                  <p className="excel-io-muted excel-io-controls-hint">
                    {mode === 'full_sync' ? '全量同步以表格为准：同步范围内表外且未执行的任务可勾选移除，已购买或已结算的任务自动保留。' : '增量导入只新增与更新，不移除表外任务。'}
                  </p>
                </section>
              )}
              {plan && hasMismatch && (
                <div className="excel-io-callout" data-tone="danger" role="alert">
                  <TriangleAlert size={16} aria-hidden="true" />
                  <div>
                    <strong>工作簿不属于当前活动</strong>
                    <ul>
                      {plan.metaMismatches.map(item => (
                        <li key={item.sourceFile}>「{item.sourceFile}」导出自活动「{item.workbookEventName || item.workbookEventId}」，请确认是否选错文件。</li>
                      ))}
                    </ul>
                    {crossEventBlockedFullSync ? (
                      <p className="excel-io-muted">跨活动工作簿已禁止全量同步，如需复用内容请切换为「增量导入」。</p>
                    ) : onCrossEventAcknowledgedChange && (
                      <label className="excel-io-check">
                        <input type="checkbox" checked={crossEventAcknowledged} disabled={locked}
                          onChange={event => onCrossEventAcknowledgedChange(event.currentTarget.checked)} />
                        <span>我确认仍要将该跨活动工作簿增量导入到当前活动</span>
                      </label>
                    )}
                  </div>
                </div>
              )}
              {plan && plan.globalNotes.length > 0 && (
                <GlobalNotesCard key={batchSignature} title="汇总页全局备注" notes={plan.globalNotes}
                  acknowledged={globalNoteAcknowledged} onAcknowledgedChange={onGlobalNoteAcknowledgedChange} disabled={locked} />
              )}
              {plan && <StatStrip label="预检汇总" stats={summaryStats} />}
              {plan && plan.warnings.length > 0 && (
                <ul className="excel-io-warnings">
                  {plan.warnings.map((warning, index) => <li key={`${index}:${warning}`}>{warning}</li>)}
                </ul>
              )}
              {plan && (
                <ExcelImportConflictList
                  key={`${batchSignature}:${plan.mode}`}
                  plan={plan}
                  availableBooths={availableBooths}
                  disabled={locked}
                  fullSyncConfirmed={fullSyncConfirmed}
                  manualOverrideKeys={manualOverrideKeys}
                  onFullSyncConfirmedChange={onFullSyncConfirmedChange}
                  onToggleItemResolution={onToggleItemResolution}
                  onSelectBoothOverride={onSelectBoothOverride}
                  onToggleDeleteCandidate={onToggleDeleteCandidate}
                />
              )}
            </>
          )}
        </DialogScrollBody>
        <DialogStickyFooter className="excel-io-footer">
          {busy && progress && (
            <div className="excel-io-progress" role="progressbar" aria-label="写入进度" aria-valuemin={0}
              aria-valuemax={progress.totalSteps} aria-valuenow={progress.completedSteps} aria-valuetext={progress.label}>
              <div className="excel-io-progress-track"><span style={{ transform: `scaleX(${ratio})` }} /></div>
              <p><span>{progress.label}</span><span className="ui-num">{progress.completedSteps} / {progress.totalSteps}</span></p>
            </div>
          )}
          {commitResult ? (
            <Button variant="primary" scene={scene} loading={busy} disabled={busy} onClick={() => onOpenChange(false)}>完成并关闭</Button>
          ) : (
            <>
              {footerHint && <span className="excel-io-footer-hint">{footerHint}</span>}
              <Button variant="ghost" scene={scene} disabled={busy} onClick={() => onOpenChange(false)}>取消</Button>
              <Button variant="primary" scene={scene} loading={busy} disabled={commitDisabled} onClick={onCommit}>{commitLabel}</Button>
            </>
          )}
        </DialogStickyFooter>
      </DialogContent>
    </Dialog>
  );
}

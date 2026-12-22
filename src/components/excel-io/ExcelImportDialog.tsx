import { useId, useRef, useState, type DragEvent } from 'react';
import { Check, Copy, FileSpreadsheet, StickyNote, TriangleAlert, Upload, UserRound, X } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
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
  const { t } = useTasksMessages();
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
          {t(copied ? 'commonCopied' : 'xlImpCopyAllText')}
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
          <span>{t('xlImpAckGlobalNotes')}</span>
        </label>
      )}
    </section>
  );
}

function CompletionView({ result }: { result: ExcelImportCommitResult }) {
  const { t } = useTasksMessages();
  const partial = result.errors.length > 0;
  return (
    <div className="excel-io-done">
      <p className="excel-io-done-title" data-tone={partial ? 'warn' : 'ok'}>
        {partial ? <TriangleAlert size={17} aria-hidden="true" /> : <Check size={17} aria-hidden="true" />}
        {t(partial ? 'xlImpResultPartialTitle' : 'xlImpResultSuccessTitle')}
      </p>
      <StatStrip label={t('xlImpResultAria')} stats={[
        { label: t('xlImpStatAdded'), value: result.addedCount, tone: 'ok' },
        { label: t('xlImpStatUpdated'), value: result.updatedCount, tone: 'accent' },
        { label: t('xlImpStatDeleted'), value: result.deletedCount, tone: result.deletedCount > 0 ? 'danger' : 'neutral' },
        { label: t('xlImpStatSkipped'), value: result.skippedCount, tone: 'neutral' },
      ]} />
      {result.globalNotes.length > 0 && <GlobalNotesCard title={t('xlImpGlobalNotesReminder')} notes={result.globalNotes} />}
      {partial && (
        <ul className="excel-io-errors" role="alert">
          {result.errors.map((message, index) => <li key={`${index}:${message}`}>{message}</li>)}
        </ul>
      )}
    </div>
  );
}

export default function ExcelImportDialog(props: ExcelImportDialogProps) {
  const { t } = useTasksMessages();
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
  const commitLabel = !plan ? t('xlImpConfirmExecuteBtn')
    : isQuick ? t('xlImpQuickCommitBtn', { count: plan.summary.actionableCount })
      : t('xlImpExecuteChangesBtn', { count: plan.summary.actionableCount });
  const footerHint = !plan || locked ? ''
    : crossEventBlockedFullSync ? t('xlImpBlockCrossEventFullSync')
      : needsCrossEventAck ? t('xlImpBlockCrossEventConfirm')
        : needsNoteAck ? t('xlImpBlockGlobalNotes')
          : needsSyncConfirm ? t('xlImpBlockConfirmDelete')
            : plan.summary.actionableCount === 0 ? t('xlImpBlockNoChanges') : '';
  const ratio = progress ? Math.min(1, Math.max(0, progress.completedSteps / Math.max(1, progress.totalSteps))) : 0;

  function handlePicked(fileList: FileList | null) {
    const { accepted, rejected } = partitionFiles(fileList);
    if (rejected.length > 0) {
      setDropError(t('xlImpUnsupportedFileFormat', { files: rejected.join('、') }));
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
      { label: t('xlImpStatAdded'), value: s.newCount, tone: 'ok' },
      { label: t('xlImpStatUpdated'), value: s.updateCount, tone: 'accent' },
      { label: t('xlImpStatUnchanged'), value: s.unchangedCount, tone: 'neutral' },
      { label: t('xlImpStatIssues'), value: s.conflictCount, tone: s.conflictCount > 0 ? 'warn' : 'neutral' },
    );
    if (plan.mode === 'full_sync') summaryStats.push({ label: t('xlImpStatPendingDelete'), value: s.deleteCandidateCount, tone: s.deleteCandidateCount > 0 ? 'danger' : 'neutral' });
    if (s.protectedKeepCount > 0) summaryStats.push({ label: t('xlImpProtectedHeading'), value: s.protectedKeepCount, tone: 'neutral' });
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
          <DialogTitle>{t('xlImpDialogTitle')}</DialogTitle>
          <DialogDescription>{t(commitResult ? 'xlImpResultAria' : 'xlImpDialogSubtitle')}</DialogDescription>
        </DialogCompactHeader>
        <DialogScrollBody className="excel-io-body" data-mobile={isMobile || undefined}>
          {commitResult ? <CompletionView result={commitResult} /> : (
            <>
              <section className="excel-io-section" aria-label={t('xlImpPickFileAria')}>
                <input ref={inputRef} type="file" accept=".xlsx,.zip" multiple hidden onChange={event => {
                  handlePicked(event.currentTarget.files);
                  event.currentTarget.value = '';
                }} />
                {!hasFiles ? (
                  <button type="button" className="excel-io-drop" data-dragging={dragging || undefined} disabled={locked} onClick={pick} {...dropHandlers}>
                    <Upload size={22} aria-hidden="true" />
                    <span>{t('xlImpDropzonePrompt')}</span>
                    <span className="excel-io-drop-hint">{t('xlImpDropzoneHint')}</span>
                  </button>
                ) : (
                  <div className="excel-io-file-bar" data-dragging={dragging || undefined} {...dropHandlers}>
                    <ul className="excel-io-chips" aria-label={t('xlImpPickedFilesAria')}>
                      {uploadedFiles.map((file, index) => (
                        <li key={`${index}:${file.name}`} className="excel-io-chip">
                          <FileSpreadsheet size={13} aria-hidden="true" />
                          <span className="excel-io-chip-name">{file.name}</span>
                          <span className="excel-io-muted ui-num">{formatSize(file.size)}</span>
                        </li>
                      ))}
                    </ul>
                    <div className="excel-io-file-actions">
                      <Button variant="secondary" size="sm" scene={scene} disabled={locked} onClick={pick}>{t('xlImpRepickFiles')}</Button>
                      <Button variant="ghost" size="sm" scene={scene} disabled={locked} onClick={() => { setDropError(''); onClearFiles(); }}>
                        <X size={14} aria-hidden="true" />{t('xlImpClearFiles')}
                      </Button>
                    </div>
                  </div>
                )}
                {parsing && <p className="excel-io-muted" role="status">{t('xlImpParsingWorkbook')}</p>}
                {(dropError || parseError) && <p className="excel-io-error" role="alert">{dropError || parseError}</p>}
              </section>
              {hasFiles && needsFallbackCustomer && onFallbackCustomerNameChange && (
                <section className="excel-io-fallback-cust" aria-label={t('xlImpFallbackCustomerAria')}>
                  <div className="excel-io-fallback-cust-head">
                    <UserRound size={15} aria-hidden="true" />
                    <strong>{t('xlImpFallbackCustomerTitle')}</strong>
                  </div>
                  <p className="excel-io-muted">{t('xlImpFallbackCustomerDesc')}</p>
                  <input
                    type="text"
                    className="excel-io-fallback-input"
                    list={customerListId}
                    value={fallbackCustomerName}
                    disabled={locked}
                    placeholder={t('xlImpFallbackCustomerPlaceholder')}
                    aria-label={t('xlImpFallbackCustomerInputAria')}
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
                <section className="excel-io-controls" aria-label={t('xlImpModeAria')}>
                  <SegmentedControl<ExcelImportMode> className="excel-io-seg" value={mode} onValueChange={onModeChange} disabled={locked} fullWidth={isMobile} scene={scene}>
                    <SegmentedControlItem className="excel-io-seg-item" value="incremental">{t('xlImpModeIncremental')}</SegmentedControlItem>
                    <SegmentedControlItem className="excel-io-seg-item" value="full_sync">{t('xlImpModeFullSync')}</SegmentedControlItem>
                  </SegmentedControl>
                  <label className="excel-io-check">
                    <input type="checkbox" checked={ignoreOrderNotes} disabled={locked} onChange={event => onIgnoreOrderNotesChange(event.currentTarget.checked)} />
                    <span>{t('xlImpIgnoreOrderNotes')}</span>
                  </label>
                  <p className="excel-io-muted excel-io-controls-hint">
                    {t(mode === 'full_sync' ? 'xlImpModeFullSyncHint' : 'xlImpModeIncrementalHint')}
                  </p>
                </section>
              )}
              {plan && hasMismatch && (
                <div className="excel-io-callout" data-tone="danger" role="alert">
                  <TriangleAlert size={16} aria-hidden="true" />
                  <div>
                    <strong>{t('xlImpCrossEventTitle')}</strong>
                    <ul>
                      {plan.metaMismatches.map(item => (
                        <li key={item.sourceFile}>{t('xlImpCrossEventDesc', { file: item.sourceFile, event: item.workbookEventName || item.workbookEventId })}</li>
                      ))}
                    </ul>
                    {crossEventBlockedFullSync ? (
                      <p className="excel-io-muted">{t('xlImpCrossEventNoFullSync')}</p>
                    ) : onCrossEventAcknowledgedChange && (
                      <label className="excel-io-check">
                        <input type="checkbox" checked={crossEventAcknowledged} disabled={locked}
                          onChange={event => onCrossEventAcknowledgedChange(event.currentTarget.checked)} />
                        <span>{t('xlImpCrossEventAck')}</span>
                      </label>
                    )}
                  </div>
                </div>
              )}
              {plan && plan.globalNotes.length > 0 && (
                <GlobalNotesCard key={batchSignature} title={t('xlImpGlobalNotesTitle')} notes={plan.globalNotes}
                  acknowledged={globalNoteAcknowledged} onAcknowledgedChange={onGlobalNoteAcknowledgedChange} disabled={locked} />
              )}
              {plan && <StatStrip label={t('xlImpPreviewSummaryAria')} stats={summaryStats} />}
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
            <div className="excel-io-progress" role="progressbar" aria-label={t('xlImpWriteProgressAria')} aria-valuemin={0}
              aria-valuemax={progress.totalSteps} aria-valuenow={progress.completedSteps} aria-valuetext={progress.label}>
              <div className="excel-io-progress-track"><span style={{ transform: `scaleX(${ratio})` }} /></div>
              <p><span>{progress.label}</span><span className="ui-num">{progress.completedSteps} / {progress.totalSteps}</span></p>
            </div>
          )}
          {commitResult ? (
            <Button variant="primary" scene={scene} loading={busy} disabled={busy} onClick={() => onOpenChange(false)}>{t('recModDoneAndClose')}</Button>
          ) : (
            <>
              {footerHint && <span className="excel-io-footer-hint">{footerHint}</span>}
              <Button variant="ghost" scene={scene} disabled={busy} onClick={() => onOpenChange(false)}>{t('commonCancel')}</Button>
              <Button variant="primary" scene={scene} loading={busy} disabled={commitDisabled} onClick={onCommit}>{commitLabel}</Button>
            </>
          )}
        </DialogStickyFooter>
      </DialogContent>
    </Dialog>
  );
}

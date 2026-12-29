import { useEffect, useId, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type RefObject } from 'react';
import { ImagePlus, MessageSquareText, Sparkles, Table2, X } from 'lucide-react';
import type { EventPriorityMode } from '../../domain/priority.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { isTabularPasteText, type AiBulkHandoffPayload } from '../../lib/ai-bulk-handoff.ts';
import { validateCopilotProposal } from '../../lib/ai-copilot-exec.ts';
import { formatFullImportedChatText, type ParsedChatImport } from '../../lib/copilot-chat-import.ts';
import {
  TASK_BULK_AI_MAX_IMAGES, commitTaskBulkAiDraft, commitTaskBulkAiDrafts, createTaskBulkAiDraft, findExistingTaskDuplicates,
  parseTabularBulkOrders, runTaskBulkAiParse, type TaskBulkAiCommitReceipt, type TaskBulkAiDraft, type TaskBulkAiDraftStatus,
  type TaskBulkAiRunProgress, type TaskBulkAiRunStage,
} from '../../lib/task-ai-bulk.ts';
import type { ManagedTask, TaskManagementScope } from '../../lib/task-management.ts';
import { Button, Dialog, DialogCompactHeader, DialogContent, DialogDescription, DialogScrollBody, DialogStickyFooter, DialogTitle } from '../../ui/index.ts';
import { CopilotChatPastePanel, type CopilotChatPasteDraft } from '../copilot/CopilotChatPastePanel.tsx';
import { TaskBulkAiDraftCard, taskBulkAiOrderKey, tidyTaskBulkAiProposal } from './TaskBulkAiDraftCard.tsx';
import './task-bulk-ai.css';

export type TaskBulkAiModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: TaskManagementScope;
  eventName?: string;
  days?: readonly string[];
  defaultDay?: string | null;
  priorityMode?: EventPriorityMode;
  existingTasks?: readonly ManagedTask[];
  initialHandoff?: AiBulkHandoffPayload | null;
  scene: 'crisp' | 'expressive';
  onCommitted: (summary: { savedDraftCount: number; savedTaskCount: number; failedCount: number }) => void;
};
export type TaskBulkAiWorkbenchProps = TaskBulkAiModalProps & { canClose?: RefObject<() => boolean> };

type SourceImage = { id: string; file: File };
type Notice = { tone: 'info' | 'ok' | 'warn' | 'danger'; text: string };
type HandoffBanner = { images: number; hasText: boolean };
type Intake = { text: string; images: readonly SourceImage[]; customer: string; chat: ParsedChatImport | null; handoffBanner: HandoffBanner | null };

const STAGES: readonly TaskBulkAiRunStage[] = ['encoding', 'analyzing', 'verifying', 'done'];
const IMAGE_NAME = /\.(avif|bmp|gif|heic|heif|jpe?g|png|webp)$/i;
const NO_FILES: readonly File[] = [], PARSE_SHORTCUT = 'Control+Enter Meta+Enter';
let imageSequence = 0;
const onlyImages = (files: ArrayLike<File>) => Array.from(files).filter(file => file.type.startsWith('image/') || IMAGE_NAME.test(file.name));
const toSourceImages = (files: readonly File[]): SourceImage[] => files.map(file => ({ id: `tba-image-${++imageSequence}`, file }));
const codeOf = (cause: unknown) => (cause instanceof Error && cause.message ? cause.message : 'UNKNOWN');

function intakeFrom(handoff?: AiBulkHandoffPayload | null): Intake {
  const chat = handoff?.importedChat ?? null, rawText = handoff?.text ?? '';
  const edited = Boolean(chat && rawText.trim() && rawText.trim() !== chat.promptText.trim() && rawText.trim() !== chat.cleanedText.trim());
  const text = edited ? rawText : (chat ? formatFullImportedChatText(chat) : rawText);
  const images = toSourceImages(handoff?.files.slice(0, TASK_BULK_AI_MAX_IMAGES) ?? []);
  return {
    text, images, chat: edited ? null : chat, customer: handoff?.overrideCustomerName ?? chat?.overrideCustomerName ?? '',
    handoffBanner: handoff ? { images: images.length, hasText: Boolean(text.trim()) } : null,
  };
}

/** One object URL per attached image, revoked as soon as that image leaves the list or the workbench unmounts. */
function useThumbnailUrls(images: readonly SourceImage[]): ReadonlyMap<string, string> {
  const held = useRef(new Map<string, string>());
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEffect(() => {
    const live = new Set(images.map(image => image.id));
    for (const [id, url] of held.current) if (!live.has(id)) { URL.revokeObjectURL(url); held.current.delete(id); }
    for (const { id, file } of images) if (!held.current.has(id)) held.current.set(id, URL.createObjectURL(file));
    setUrls(new Map(held.current));
  }, [images]);
  useEffect(() => () => { held.current.forEach(url => URL.revokeObjectURL(url)); held.current.clear(); }, []);
  return urls;
}

function RunProgress({ progress, onCancel }: { progress: TaskBulkAiRunProgress; onCancel: () => void }) {
  const { t } = useTasksMessages();
  const labels = { encoding: t('tbaStageEncoding'), analyzing: t('tbaStageAnalyzing'), verifying: t('tbaStageVerifying'), done: t('tbaStageDone') };
  const { stage, currentBatch, totalBatches, completedImages, totalImages, chunkIndex = 0, totalChunks = 0 } = progress;
  const active = STAGES.indexOf(stage);
  const percent = Math.round(Math.min(100, Math.max(0, progress.percent)));
  const counters = [
    totalBatches > 0 && t('tbaProgressBatch', { current: currentBatch, total: totalBatches }),
    totalImages > 0 && t('tbaProgressImages', { done: completedImages, total: totalImages }),
    totalChunks > 1 && t('tbaProgressChunk', { current: Math.min(chunkIndex + 1, totalChunks), total: totalChunks }),
  ].filter(Boolean).join(' · ');
  return <div className="tba-run">
    <div className="tba-run__head">
      <strong role="status">{labels[stage]}</strong>
      <span className="tba-run__count ui-num">{counters}</span>
      <span className="tba-run__percent ui-num">{`${percent}%`}</span>
      <Button variant="ghost" size="sm" onClick={onCancel}>{t('tbaRunCancel')}</Button>
    </div>
    <ol className="tba-run__stages" role="progressbar" aria-label={labels[stage]} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      {STAGES.map((key, i) => <li key={key} data-state={i < active || stage === 'done' ? 'done' : i === active ? 'active' : 'todo'}>{labels[key]}</li>)}
    </ol>
  </div>;
}

/** Everything below the dialog title. It needs no dialog portal, so it also renders on its own. */
export function TaskBulkAiWorkbench({
  onOpenChange, scope, eventName, days, defaultDay, priorityMode, existingTasks, initialHandoff, onCommitted, canClose,
}: TaskBulkAiWorkbenchProps) {
  const { t, locale } = useTasksMessages();
  const pasteId = useId();
  const [intake, setIntake] = useState(() => intakeFrom(initialHandoff));
  const [handoffId, setHandoffId] = useState(initialHandoff?.id);
  const [drafts, setDrafts] = useState<readonly TaskBulkAiDraft[]>([]);
  const [progress, setProgress] = useState<TaskBulkAiRunProgress | null>(null);
  const [saving, setSaving] = useState<'single' | 'all' | null>(null);
  const [feedback, setFeedback] = useState<Notice | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [fold, setFold] = useState<{ epoch: number; expanded?: boolean }>({ epoch: 0 });
  const draftsRef = useRef(drafts), sources = useRef(new Map<string, readonly File[]>()), seenOrders = useRef(new Map<string, readonly File[]>());
  const pasteDraft = useRef<CopilotChatPasteDraft>({ text: '', customerName: '' });
  const parseAbort = useRef<AbortController | null>(null), commitAbort = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement>(null), areaRef = useRef<HTMLTextAreaElement>(null), pasteToggleRef = useRef<HTMLButtonElement>(null);
  const ownGuard = useRef<() => boolean>(() => true);
  if (initialHandoff && initialHandoff.id !== handoffId) { setHandoffId(initialHandoff.id); setIntake(intakeFrom(initialHandoff)); }

  const { text, images, customer, chat, handoffBanner } = intake;
  const urls = useThumbnailUrls(images);
  const parsing = progress !== null, committing = saving !== null, locked = parsing || committing;
  if (locked && dragOver) setDragOver(false);
  const hasInput = Boolean(text.trim()) || images.length > 0;
  const isTabular = images.length === 0 && isTabularPasteText(text);
  const actionableDrafts = drafts.filter(draft => draft.status === 'pending' || draft.status === 'error');
  const actionableItemCount = actionableDrafts.reduce((sum, draft) => sum + draft.proposal.items.filter(item => item.itemName.trim()).length, 0);
  const savedCount = drafts.filter(draft => draft.status === 'saved').length, failedCount = drafts.filter(draft => draft.status === 'error').length;
  const confirming = confirmClose && (parsing || actionableDrafts.length > 0);
  const target = { client: scope.client, userId: scope.userId, teamId: scope.teamId, eventId: scope.eventId };
  const overrideCustomerName = customer.trim() || null;
  useEffect(() => {
    // An image that misses the frame would open in this tab and take every draft with it.
    const block = (event: globalThis.DragEvent) => { if (!event.defaultPrevented && event.dataTransfer?.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = 'none'; } };
    window.addEventListener('dragover', block); window.addEventListener('drop', block);
    return () => { window.removeEventListener('dragover', block); window.removeEventListener('drop', block); parseAbort.current?.abort(); commitAbort.current?.abort(); };
  }, []);
  const guard = canClose ?? ownGuard;
  guard.current = () => {
    if (committing || confirmClose || !(parsing || actionableDrafts.length > 0)) return !committing;
    setConfirmClose(true);
    return false;
  };

  const editIntake = (patch: Partial<Intake>) => setIntake(current => ({ ...current, ...patch }));
  const filesOf = (draft: TaskBulkAiDraft) => sources.current.get(draft.id) ?? NO_FILES;
  const replaceDrafts = (next: readonly TaskBulkAiDraft[]) => { draftsRef.current = next; setDrafts(next); };
  const patchDraft = (id: string, patch: Partial<TaskBulkAiDraft>) =>
    replaceDrafts(draftsRef.current.map(draft => (draft.id === id ? { ...draft, ...patch } : draft)));
  function changeDraft(id: string, updater: (current: TaskBulkAiDraft) => TaskBulkAiDraft) {
    replaceDrafts(draftsRef.current.map(draft => {
      if (draft.id !== id || draft.status === 'saving') return draft;
      const next = { ...updater(draft), operationId: draft.operationId };
      if (next.proposal === draft.proposal || !existingTasks?.length) return next;
      return { ...next, duplicates: findExistingTaskDuplicates(next.proposal, existingTasks) };
    }));
  }
  /** Reading the same input twice must not queue an order twice, so exact repeats of an earlier run stay out. Returns their count. */
  function addDrafts(incoming: readonly TaskBulkAiDraft[], runFiles: readonly File[]): number {
    const unseen = incoming.filter(draft => !sources.current.has(draft.id));
    const fresh = unseen.filter(draft => {
      const key = taskBulkAiOrderKey(draft.proposal);
      sources.current.set(draft.id, runFiles);
      if (!seenOrders.current.has(key)) seenOrders.current.set(key, runFiles);
      return seenOrders.current.get(key) === runFiles;
    });
    if (fresh.length > 0) replaceDrafts([...draftsRef.current, ...fresh]);
    return unseen.length - fresh.length;
  }
  function clearDrafts() { replaceDrafts([]); sources.current.clear(); seenOrders.current.clear(); setNotice(null); setConfirmClose(false); }
  function addImages(incoming: readonly File[]) {
    const room = Math.max(0, TASK_BULK_AI_MAX_IMAGES - images.length);
    if (room > 0 && incoming.length > 0) editIntake({ images: [...images, ...toSourceImages(incoming.slice(0, room))] });
    setFeedback(incoming.length > room ? { tone: 'warn', text: t('tbaImageCapNotice', { max: TASK_BULK_AI_MAX_IMAGES }) } : null);
  }
  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const { files, items } = event.clipboardData;
    const plain = event.clipboardData.getData('text/plain');
    const pasted = onlyImages(files.length > 0 ? files : Array.from(items).flatMap(item => (item.kind === 'file' ? item.getAsFile() ?? [] : [])));
    // Spreadsheets add a picture of the copied cells. Attaching it would hide the instant table reading.
    if (locked || pasted.length === 0 || plain.includes('\t')) return;
    if (!plain) event.preventDefault();
    addImages(pasted);
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat && !locked && hasInput) { if (isTabular) parseTable(); else void runAi(); }
  }
  function onDrag(event: DragEvent<HTMLDivElement>) {
    if (!Array.from(event.dataTransfer.types).includes('Files')) return;
    event.preventDefault();
    const dropped = event.type === 'drop' ? onlyImages(event.dataTransfer.files) : null;
    event.dataTransfer.dropEffect = locked ? 'none' : 'copy';
    setDragOver(!locked && !dropped);
    if (locked || !dropped) return;
    if (dropped.length > 0) addImages(dropped); else setFeedback({ tone: 'warn', text: t('tbaDropImagesOnly') });
  }
  function applyChat(parsed: ParsedChatImport) {
    editIntake({ text: formatFullImportedChatText(parsed), chat: parsed, customer: parsed.overrideCustomerName ?? '' });
    pasteDraft.current = { text: '', customerName: '' }; setFeedback(null); setPasteOpen(false);
    areaRef.current?.focus({ preventScroll: true });
  }
  const runErrorText = (code?: string): string => t(code === 'QUOTA_EXCEEDED' ? 'tbaErrQuota' : code === 'RATE_LIMITED' ? 'tbaErrRateLimited'
    : code === 'FORBIDDEN' || code === 'NO_PERMISSION' ? 'tbaErrNoPermission' : 'tbaErrParse');
  function report(tone: Notice['tone'], lines: ReadonlyArray<string | false>) {
    const shown = lines.filter(Boolean).join(' ');
    setFeedback(shown ? { tone, text: shown } : null);
  }
  function parseTable() {
    const defaults = { teamId: scope.teamId, eventId: scope.eventId, eventName, eventDays: days, defaultDay, overrideCustomerName };
    const { recognized, proposals, skippedRows } = parseTabularBulkOrders(text, defaults);
    if (!recognized || proposals.length === 0) { report('warn', [t('tbaTableUnrecognized')]); return; }
    const repeats = addDrafts(proposals.map(p => createTaskBulkAiDraft(p, { sourceKind: 'tabular', existingTasks, hasSourceImages: false })), []);
    report('info', [skippedRows > 0 && t('tbaTableSkippedRows', { count: skippedRows }), repeats > 0 && t('tbaRepeatsSkipped', { count: repeats })]);
  }
  function endParse() { parseAbort.current = null; setProgress(null); setConfirmClose(false); }
  function cancelRun() { parseAbort.current?.abort(); endParse(); report('info', [t('tbaRunCancelled')]); }
  async function runAi() {
    if (locked || parseAbort.current || !hasInput) return;
    const { signal } = parseAbort.current = new AbortController();
    const files = images.map(image => image.file);
    let repeats = 0;
    setFeedback(null); setConfirmClose(false);
    setProgress({ stage: files.length > 0 ? 'encoding' : 'analyzing', percent: 0, currentBatch: 0, totalBatches: 0, completedImages: 0, totalImages: files.length });
    try {
      const result = await runTaskBulkAiParse({
        ...target, eventName, defaultDay, priorityMode, locale, text, files, overrideCustomerName, existingTasks, signal,
        onProgress: event => { if (!signal.aborted) setProgress(event); },
        onBatchDrafts: batch => { if (!signal.aborted) repeats += addDrafts(batch, files); },
      });
      if (signal.aborted) return;
      repeats += addDrafts(result.drafts, files);
      const failed = result.failedBatches.length, empty = result.drafts.length === 0, warn = result.warnings?.join(' ') || false;
      report(failed > 0 || empty || warn ? 'warn' : 'info', [
        failed > 0 && `${t('tbaBatchesFailed', { failed, total: result.totalBatches })} ${runErrorText(result.failedBatches[0]?.error)}`,
        failed === 0 && empty && t('tbaNoDraftsFound'), warn,
        repeats > 0 && t('tbaRepeatsSkipped', { count: repeats }),
      ]);
    } catch (cause) { if (!signal.aborted) report('danger', [runErrorText(codeOf(cause))]); }
    if (!signal.aborted) endParse();
  }
  /** Returns the cleaned-up draft, or marks the card with its first problem and returns nothing to write. */
  function prepare(draft: TaskBulkAiDraft): TaskBulkAiDraft[] {
    const proposal = tidyTaskBulkAiProposal(draft.proposal);
    const error = validateCopilotProposal(proposal);
    patchDraft(draft.id, error ? { status: 'error', error } : { proposal, error: null });
    return error ? [] : [{ ...draft, proposal }];
  }
  async function commit(targets: readonly TaskBulkAiDraft[], kind: 'single' | 'all') {
    if (committing || commitAbort.current || targets.length === 0) return;
    const { signal } = commitAbort.current = new AbortController();
    const saved = new Map<string, number>();
    const settle = (id: string, status: TaskBulkAiDraftStatus, { receipt, error }: { receipt?: TaskBulkAiCommitReceipt; error?: string } = {}) => {
      if (status === 'saved') saved.set(id, receipt?.taskIds.length ?? saved.get(id) ?? 0);
      patchDraft(id, { status, error: error ?? null, ...(receipt ? { savedTaskIds: receipt.taskIds, savedBoothCode: receipt.boothCode } : {}) });
    };
    setSaving(kind); setNotice(null); setConfirmClose(false);
    try {
      const ready = targets.flatMap(prepare);
      if (kind === 'single') for (const draft of ready) {
        settle(draft.id, 'saving');
        settle(draft.id, 'saved', { receipt: await commitTaskBulkAiDraft({ ...target, draft, sourceFiles: filesOf(draft), priorityMode, signal }) });
      } else for (const sourceFiles of new Set(ready.map(filesOf))) {
        const group = ready.filter(draft => filesOf(draft) === sourceFiles);
        const outcomes = await commitTaskBulkAiDrafts({ ...target, drafts: group, sourceFiles, priorityMode, signal, onDraftStatus: settle });
        for (const outcome of outcomes) settle(outcome.draftId, outcome.status, outcome.status === 'saved' ? { receipt: outcome.receipt } : { error: outcome.error });
      }
    } catch (cause) {
      replaceDrafts(draftsRef.current.map(draft => (draft.status === 'saving' ? { ...draft, status: 'error', error: codeOf(cause) } : draft)));
    }
    commitAbort.current = null; setSaving(null);
    const savedTaskCount = [...saved.values()].reduce((sum, count) => sum + count, 0);
    const failed = targets.length - saved.size;
    setNotice(failed > 0 ? { tone: 'warn', text: t('tbaCommitPartial', { saved: saved.size, failed }) }
      : { tone: 'ok', text: t('tbaCommitDone', { booths: saved.size, tasks: savedTaskCount }) });
    if (saved.size > 0) onCommitted({ savedDraftCount: saved.size, savedTaskCount, failedCount: failed });
  }

  const chatSource = chat ? {
    qq: t('tbaChatSourceQq'), wechat: t('tbaChatSourceWechat'), line: t('tbaChatSourceLine'), discord: t('tbaChatSourceDiscord'), generic: t('tbaChatSourceGeneric'),
  }[chat.sourceKind] : '';
  const attachLabel = t('tbaAttachImages', { max: TASK_BULK_AI_MAX_IMAGES });
  return <>
    <DialogScrollBody className="tba-scroll">
      <section className="tba-intake" aria-label={t('tbaIntakeLabel')}>
        {handoffBanner && <div className="tba-banner" role="status">
          <p><strong>{t('tbaHandoffBanner')}</strong>
            {handoffBanner.images > 0 && <span className="ui-num">{t('tbaHandoffBannerImages', { count: handoffBanner.images })}</span>}
            {handoffBanner.hasText && <span>{t('tbaHandoffBannerText')}</span>}</p>
          <button type="button" className="tba-icon-btn" aria-label={t('tbaHandoffDismiss')} onClick={() => editIntake({ handoffBanner: null })}><X size={15} aria-hidden="true" /></button>
        </div>}
        <div className="tba-intake-box" data-drag-over={dragOver ? '' : undefined} onDragEnter={onDrag} onDragOver={onDrag} onDrop={onDrag}
          onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOver(false); }}>
          {images.length > 0 && <ul className="tba-thumbs">
            {images.map((image, i) => <li key={image.id}>
              {urls.has(image.id) && <img src={urls.get(image.id)} alt={image.file.name || `#${i + 1}`} draggable={false} decoding="async" />}
              <button type="button" disabled={locked} aria-label={t('tbaRemoveImage', { index: i + 1 })}
                onClick={() => editIntake({ images: images.filter(other => other.id !== image.id) })}><X size={12} aria-hidden="true" /></button>
            </li>)}
            {images.length > 1 && <li className="tba-thumbs__clear"><button type="button" className="tba-text-btn" disabled={locked} onClick={() => editIntake({ images: [] })}>{t('tbaClearImages')}</button></li>}
          </ul>}
          <textarea ref={areaRef} rows={6} spellCheck={false} value={text} readOnly={locked} aria-label={t('tbaIntakeLabel')} placeholder={t('tbaIntakePlaceholder')} onPaste={onPaste} onKeyDown={onKeyDown}
            onChange={event => { const { value } = event.currentTarget; editIntake({ text: value, ...(value.trim() ? {} : { chat: null }) }); }} />
          <div className="tba-intake-tools">
            {hasInput && !locked && <span className="tba-shortcut" aria-hidden="true">{t('aiBulkShortcutHint')}</span>}
            {images.length > 0 && <span className="tba-count ui-num">{`${images.length}/${TASK_BULK_AI_MAX_IMAGES}`}</span>}
            <button type="button" className="tba-attach" aria-label={attachLabel} title={attachLabel} disabled={locked || images.length >= TASK_BULK_AI_MAX_IMAGES}
              onClick={() => fileRef.current?.click()}><ImagePlus size={16} aria-hidden="true" /></button>
          </div>
          <input ref={fileRef} type="file" accept="image/*" multiple hidden
            onChange={event => { addImages(onlyImages(event.currentTarget.files ?? [])); event.currentTarget.value = ''; }} />
          {dragOver && <div className="tba-drop-veil" aria-hidden="true"><span><ImagePlus size={15} />{t(images.length < TASK_BULK_AI_MAX_IMAGES ? 'aiCardDropHint' : 'aiMaxManualImagesReached', { count: images.length, max: TASK_BULK_AI_MAX_IMAGES })}</span></div>}
        </div>
        <div className="tba-controls">
          <label className="tba-customer"><span>{t('tbaOverrideCustomerLabel')}</span>
            <input type="text" maxLength={80} autoComplete="off" value={customer} disabled={locked} placeholder={t('tbaOverrideCustomerPh')}
              onChange={event => editIntake({ customer: event.currentTarget.value })} /></label>
          <button ref={pasteToggleRef} type="button" className="tba-text-btn" aria-expanded={pasteOpen} aria-controls={pasteOpen ? pasteId : undefined} disabled={locked}
            onClick={() => setPasteOpen(!pasteOpen)}><MessageSquareText size={14} aria-hidden="true" />{t('tbaChatPasteBtn')}</button>
          {chat && <span className="tba-chip ui-num">{t('tbaChatChip', { source: chatSource, messages: chat.messageCount, booths: chat.detectedBoothCodes.length })}</span>}
          <div className="tba-cta">
            <Button variant={isTabular ? 'secondary' : 'primary'} size="sm" loading={parsing} disabled={locked || !hasInput} aria-keyshortcuts={isTabular ? undefined : PARSE_SHORTCUT} onClick={() => void runAi()}>
              <Sparkles size={14} aria-hidden="true" />{t('tbaParseAiBtn')}</Button>
            {isTabular && <Button variant="primary" size="sm" disabled={locked} aria-keyshortcuts={PARSE_SHORTCUT} onClick={parseTable}><Table2 size={14} aria-hidden="true" />{t('tbaParseTableBtn')}</Button>}
          </div>
        </div>
        {pasteOpen && <CopilotChatPastePanel id={pasteId} className="tba-paste" disabled={locked} applyLabel={t('tbaChatPasteApply')} onApply={applyChat}
          initialDraft={{ text: pasteDraft.current.text, customerName: pasteDraft.current.customerName || customer }} onDraftChange={next => { pasteDraft.current = next; }}
          onError={message => report('warn', [message])} onClose={() => { setPasteOpen(false); pasteToggleRef.current?.focus({ preventScroll: true }); }} />}
        {progress && <RunProgress progress={progress} onCancel={cancelRun} />}
        {feedback && <p className="tba-feedback" data-tone={feedback.tone} role={feedback.tone === 'danger' ? 'alert' : 'status'}>{feedback.text}</p>}
      </section>
      {drafts.length > 0 && <section className="tba-drafts" aria-label={t('tbaDraftsTitle', { count: drafts.length })}>
        <div className="tba-drafts__head ui-num">
          <h3>{t('tbaDraftsTitle', { count: drafts.length })}</h3>
          <p className="tba-drafts__stats"><span>{t('tbaDraftsPending', { count: actionableDrafts.length - failedCount })}</span>
            {savedCount > 0 && <span data-tone="ok">{t('tbaDraftsSaved', { count: savedCount })}</span>}
            {failedCount > 0 && <span data-tone="danger">{t('tbaDraftsFailed', { count: failedCount })}</span>}</p>
          <button type="button" className="tba-text-btn" onClick={() => setFold({ epoch: fold.epoch + 1, expanded: fold.expanded === false })}>{fold.expanded === false ? t('tbaExpandAll') : t('tbaCollapseAll')}</button>
        </div>
        {drafts.map((draft, i) => <TaskBulkAiDraftCard key={`${draft.id}:${fold.epoch}`} draft={draft} index={i} client={scope.client} userId={scope.userId}
          days={days} priorityMode={priorityMode} hasSourceImages={filesOf(draft).length > 0} busy={committing} defaultExpanded={fold.expanded ?? (drafts.length > 8 ? i < 6 : undefined)} onChange={changeDraft}
          onCommitSingle={id => commit(draftsRef.current.filter(item => item.id === id), 'single')} onDismiss={id => patchDraft(id, { status: 'dismissed', error: null })} />)}
      </section>}
    </DialogScrollBody>
    <DialogStickyFooter className="tba-footer" data-confirming={confirming ? '' : undefined}>
      <div className="tba-footer__copy">
        <p className="tba-footer__notice" role="status" data-tone={confirming ? 'warn' : notice?.tone}>
          {!confirming ? notice?.text : parsing ? t('tbaCloseConfirmParsing') : t('tbaCloseConfirmDrafts', { count: actionableDrafts.length })}</p>
        {!confirming && <p className="ui-num">{t('tbaFooterSummary', { booths: actionableDrafts.length, items: actionableItemCount })}</p>}
      </div>
      {confirming ? <>
        <Button variant="secondary" onClick={() => setConfirmClose(false)}>{t('tbaCloseStay')}</Button>
        <Button variant="danger" onClick={() => onOpenChange(false)}>{t('tbaCloseLeave')}</Button>
      </> : <>
        {drafts.length > 0 && <Button variant="ghost" className="tba-footer__clear" disabled={locked} onClick={clearDrafts}>{t('tbaClearDrafts')}</Button>}
        <Button variant="secondary" disabled={committing} onClick={() => { if (guard.current()) onOpenChange(false); }}>{t('tbaClose')}</Button>
        <Button variant="primary" className="tba-footer__commit" loading={saving === 'all'} disabled={locked || actionableDrafts.length === 0} onClick={() => void commit(actionableDrafts, 'all')}>{t('tbaCommitAll', { count: actionableDrafts.length })}</Button>
      </>}
    </DialogStickyFooter>
  </>;
}

/** Bulk AI workbench for tasks: reads tables, chats and up to 20 images into booth drafts, and writes only what is confirmed. */
export default function TaskBulkAiModal(props: TaskBulkAiModalProps) {
  const { open, onOpenChange, scene } = props;
  const { t } = useTasksMessages();
  const canClose = useRef<() => boolean>(() => true);
  return <Dialog open={open} onOpenChange={next => { if (next || canClose.current()) onOpenChange(next); }} disablePointerDismissal>
    <DialogContent size="xl" scrollable fixedHeight scene={scene} className="tba-dialog">
      <DialogCompactHeader>
        <DialogTitle>{t('tbaTitle')}</DialogTitle>
        <DialogDescription className="tba-subtitle">{t('tbaSubtitle')}</DialogDescription>
      </DialogCompactHeader>
      <TaskBulkAiWorkbench {...props} canClose={canClose} />
    </DialogContent>
  </Dialog>;
}

import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import {
  createCopilotThread, invokeSokubuyCopilot, uploadCopilotImages,
  type CopilotAttachment, type CopilotMessage, type CopilotThread,
} from '../../lib/ai-copilot.ts';
import {
  estimateCopilotWorkload, runCopilotBatchedInference, stripCopilotTweetUrls,
  type CopilotBatchProgressEvent, type CopilotWorkloadEstimate,
} from '../../lib/copilot-batch-runner.ts';
import type { CopilotThumbItem } from './CopilotDrawerChrome.tsx';
import {
  NON_RETRYABLE_SEND_ERRORS, appendCopilotReplyBatchCompat, appendCopilotUserMessageCompat, errorCode, matchPersistedRows,
  swapOptimisticRows,
} from './copilot-drawer-helpers.ts';

export type PendingImage = { file: File; url: string };
export type CopilotBanner = { text: string; retry?: () => void };

type InvokeInput = Parameters<typeof invokeSokubuyCopilot>[2];

/** Everything one saved user message needs to run, or re-run, its inference. */
type SavedTurn = {
  threadId: string;
  sourceMessageId: string;
  attachments: CopilotAttachment[];
  inlineImages: Array<{ mimeType: CopilotAttachment['mimeType']; dataBase64: string }>;
  content: string;
  history: NonNullable<InvokeInput['history']>;
  workload: CopilotWorkloadEstimate;
  raw: string;
  picked: PendingImage[];
  continuation?: boolean;
};

/** A generated batch whose save failed. `rows` reads its optimistic cards when needed. */
type FailedSave = {
  rows: () => readonly CopilotMessage[];
  retry: () => Promise<CopilotMessage[]>;
};

export type CopilotSendFlowOptions = {
  client: SupabaseClient;
  userId: string;
  activeTeamId: string | null;
  activeEventId: string | null;
  effectivePreviewEventId: string | null;
  locale: InvokeInput['locale'];
  threads: readonly CopilotThread[];
  threadId: string | null;
  messages: readonly CopilotMessage[];
  setThreads: Dispatch<SetStateAction<CopilotThread[]>>;
  setThreadId: (id: string | null) => void;
  setMessages: Dispatch<SetStateAction<CopilotMessage[]>>;
  setText: Dispatch<SetStateAction<string>>;
  setImages: Dispatch<SetStateAction<PendingImage[]>>;
  setBanner: Dispatch<SetStateAction<CopilotBanner | null>>;
  activeThreadIdRef: MutableRefObject<string | null>;
  localFilesRef: MutableRefObject<Map<string, File[]>>;
  localUrlsRef: MutableRefObject<Map<string, string>>;
  sendErrorText: (cause: unknown) => string;
};

const UPLOAD_START_PERCENT = 5;
const UPLOAD_END_PERCENT = 25;
const PREPARE_PERCENT = 28;

function assertActive(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
}

/** Upload → save user message → batched inference, with cancel and lossless restore into the composer. */
export function useCopilotSendFlow({
  client, userId, activeTeamId, activeEventId, effectivePreviewEventId, locale,
  threads, threadId, messages, setThreads, setThreadId, setMessages, setText, setImages, setBanner,
  activeThreadIdRef, localFilesRef, localUrlsRef, sendErrorText,
}: CopilotSendFlowOptions) {
  const { t } = useWorkspaceMessages();
  const [outgoing, setOutgoing] = useState<{ content: string; thumbs: CopilotThumbItem[] } | null>(null);
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [progress, setProgress] = useState<CopilotBatchProgressEvent | null>(null);
  const sendingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const partialRestoreRef = useRef<{ raw: string; remaining: PendingImage[] } | null>(null);
  useEffect(() => () => { abortRef.current?.abort(); }, []);

  // Failed saves outlive their run and the banner: thread id → `${sourceMessageId}:${batchIndex}` → retry entry.
  const failedSavesRef = useRef(new Map<string, Map<string, FailedSave>>());
  const retryingThreadsRef = useRef(new Set<string>());
  /** Rows whose save response arrived. They can never be evidence that a different, failed batch was saved. */
  const savedRowIdsRef = useRef(new Set<string>());
  const [, setFailedSaveRevision] = useState(0);
  const refreshFailedSaves = () => setFailedSaveRevision(revision => revision + 1);

  function showBannerFor(targetThreadId: string | null, banner: CopilotBanner) {
    if (activeThreadIdRef.current === targetThreadId) setBanner(banner);
  }
  function showSaveFailure(targetThreadId: string) {
    showBannerFor(targetThreadId, { text: t('copilotSaveReplyFailed'), retry: () => void retryThreadSaves(targetThreadId) });
  }
  function clearSaveFailureBanner(targetThreadId: string) {
    if (activeThreadIdRef.current !== targetThreadId) return;
    setBanner(prev => (prev?.retry && prev.text === t('copilotSaveReplyFailed') ? null : prev));
  }
  function recordFailedSave(targetThreadId: string, key: string, entry: FailedSave) {
    const entries = failedSavesRef.current.get(targetThreadId) ?? new Map<string, FailedSave>();
    entries.set(key, entry);
    failedSavesRef.current.set(targetThreadId, entries);
    refreshFailedSaves();
  }
  function dropFailedSave(targetThreadId: string, key: string) {
    const entries = failedSavesRef.current.get(targetThreadId);
    if (!entries?.delete(key)) return;
    if (entries.size === 0) failedSavesRef.current.delete(targetThreadId);
    refreshFailedSaves();
  }
  /** An empty result means the save failed: the optimistic cards stay until a retry returns real rows. */
  function landSavedRows(targetThreadId: string, optimistic: readonly CopilotMessage[], persisted: readonly CopilotMessage[]) {
    if (persisted.length === 0) return;
    persisted.forEach(row => savedRowIdsRef.current.add(row.id));
    if (activeThreadIdRef.current !== targetThreadId) return;
    const ids = new Set(optimistic.map(row => row.id));
    setMessages(prev => swapOptimisticRows(prev, ids, persisted));
  }
  async function retryThreadSaves(targetThreadId: string): Promise<void> {
    const keys = [...(failedSavesRef.current.get(targetThreadId)?.keys() ?? [])];
    if (keys.length === 0 || retryingThreadsRef.current.has(targetThreadId)) return;
    retryingThreadsRef.current.add(targetThreadId);
    refreshFailedSaves();
    try {
      for (const key of keys) {
        // A sync or a thread deletion may have settled this entry while an earlier one was retrying.
        const entry = failedSavesRef.current.get(targetThreadId)?.get(key);
        if (!entry) continue;
        const persisted = await entry.retry().catch((): CopilotMessage[] => []);
        if (persisted.length === 0) continue;
        dropFailedSave(targetThreadId, key);
        landSavedRows(targetThreadId, entry.rows(), persisted);
      }
    } finally {
      retryingThreadsRef.current.delete(targetThreadId);
      refreshFailedSaves();
    }
    if (failedSavesRef.current.has(targetThreadId)) showSaveFailure(targetThreadId);
    else clearSaveFailureBanner(targetThreadId);
  }
  const retryFailedSaves = () => (threadId ? retryThreadSaves(threadId) : Promise.resolve());

  /** Drops retries whose rows a sync found already saved, and returns the ids of the cards that are still unsaved. */
  function prunePersistedFailedSaves(targetThreadId: string, syncedRows: readonly CopilotMessage[]): ReadonlySet<string> {
    const unsaved = new Set<string>();
    const entries = [...(failedSavesRef.current.get(targetThreadId) ?? [])];
    if (entries.length === 0) return unsaved;
    const matched = matchPersistedRows(entries.flatMap(([, entry]) => entry.rows()), syncedRows, savedRowIdsRef.current);
    for (const [key, entry] of entries) {
      const rows = entry.rows();
      if (rows.length > 0 && rows.every(row => matched.has(row.id))) dropFailedSave(targetThreadId, key);
      else rows.forEach(row => unsaved.add(row.id));
    }
    if (!failedSavesRef.current.has(targetThreadId)) clearSaveFailureBanner(targetThreadId);
    return unsaved;
  }
  function clearThreadFailedSaves(deletedThreadId: string) {
    if (failedSavesRef.current.delete(deletedThreadId)) refreshFailedSaves();
  }

  function begin(workload: CopilotWorkloadEstimate, seed: Pick<CopilotBatchProgressEvent, 'stage' | 'percent' | 'uploadedCount' | 'totalImages'>) {
    const controller = new AbortController();
    abortRef.current = controller;
    sendingRef.current = true;
    setSending(true); setCancelling(false); setBanner(null);
    setProgress({
      ...seed, currentBatch: 1, totalBatches: Math.max(1, workload.batchCount), completedImages: 0, hasTweetUrl: workload.hasTweetUrl,
    });
    return controller;
  }
  function finish(controller: AbortController) {
    if (abortRef.current !== controller) return;
    abortRef.current = null;
    sendingRef.current = false;
    setOutgoing(null); setProgress(null); setCancelling(false); setSending(false);
  }
  /** Percent never goes backwards, and nothing moves once the run is cancelled or replaced. */
  function advance(controller: AbortController, patch: Partial<CopilotBatchProgressEvent>) {
    if (abortRef.current !== controller || controller.signal.aborted) return;
    setProgress(prev => prev && { ...prev, ...patch, percent: Math.max(prev.percent, patch.percent ?? 0) });
  }
  function cancelSend() {
    const controller = abortRef.current;
    // Rendering only saves replies that already exist, so there is nothing left to cancel.
    if (!controller || controller.signal.aborted || progress?.stage === 'rendering') return;
    setCancelling(true);
    controller.abort();
  }
  function restoreComposer(raw: string, remaining: PendingImage[]) {
    setText(prev => prev || raw);
    setImages(prev => (prev.length > 0 ? prev : remaining));
  }

  async function runTurn(turn: SavedTurn, controller: AbortController): Promise<void> {
    const { signal } = controller;
    const optimisticByBatch = new Map<number, readonly CopilotMessage[]>();
    const landed = { batches: 0, images: 0, all: false };
    // Keyed by turn as well as batch, so a later turn in the same thread never replaces an earlier retry.
    const saveKeyPrefix = `${turn.sourceMessageId}:`;
    const hasFailedSave = () =>
      [...(failedSavesRef.current.get(turn.threadId)?.keys() ?? [])].some(key => key.startsWith(saveKeyPrefix));
    const restorePartial = (startIndex: number) => {
      if (landed.all) return;
      if (landed.batches > 0) {
        const remaining = turn.picked.slice(startIndex);
        const restoredText = stripCopilotTweetUrls(turn.raw);
        partialRestoreRef.current = { raw: restoredText, remaining };
        restoreComposer(restoredText, remaining);
      } else {
        restoreComposer(turn.raw, turn.picked);
      }
    };
    const restoreRemaining = () => restorePartial(landed.images);

    try {
      assertActive(signal);
      const result = await runCopilotBatchedInference({
        threadId: turn.threadId,
        sourceMessageId: turn.sourceMessageId,
        sourceAttachments: turn.attachments,
        message: turn.content,
        images: turn.inlineImages,
        hasTweetUrl: turn.continuation ? false : turn.workload.hasTweetUrl,
        continuation: turn.continuation,
        signal,
        invokeBatch: ctx => invokeSokubuyCopilot(client, userId, {
          message: ctx.message, images: ctx.images, history: turn.history,
          activeTeamId, activeEventId, previewEventId: effectivePreviewEventId, locale,
          skipHallPrefixes: turn.workload.isLightweight,
        }, ctx.signal),
        persistBatch: (batchIndex, answer, totalBatches) =>
          appendCopilotReplyBatchCompat(client, userId, turn.threadId, turn.sourceMessageId, batchIndex, totalBatches, answer),
        onProgress: event => advance(controller, event),
        onBatchChunk: chunk => {
          landed.batches += 1;
          landed.images = chunk.imageOffset + chunk.imageCount;
          landed.all = chunk.batchIndex + 1 >= chunk.totalBatches;
          optimisticByBatch.set(chunk.batchIndex, chunk.optimisticMessages);
          if (activeThreadIdRef.current === turn.threadId) setMessages(prev => [...prev, ...chunk.optimisticMessages]);
          void chunk.persistedPromise.then(persisted => landSavedRows(turn.threadId, chunk.optimisticMessages, persisted));
        },
        onPersistError: (_error, batchIndex, retry) => {
          recordFailedSave(turn.threadId, `${saveKeyPrefix}${batchIndex}`, { rows: () => optimisticByBatch.get(batchIndex) ?? [], retry });
          showSaveFailure(turn.threadId);
        },
      });
      if (result.aborted && !landed.all) {
        restorePartial(result.completedBatches > 0 ? result.remainingImageStartIndex : 0);
      }
    } catch (cause) {
      restoreRemaining();
      if (hasFailedSave()) {
        // Saving an already generated reply comes first; the unsent remainder is back in the composer.
        showSaveFailure(turn.threadId);
      } else if (!signal.aborted) {
        // Once a batch has landed, a full re-run would repeat it, so only the restored remainder can be sent again.
        const canRetry = landed.batches === 0 && !NON_RETRYABLE_SEND_ERRORS.has(errorCode(cause));
        showBannerFor(turn.threadId, { text: sendErrorText(cause), retry: canRetry ? () => retryTurn(turn) : undefined });
      }
    } finally {
      finish(controller);
    }
  }

  /** Re-runs inference for the user message that is already saved, taking the restored copy back out of the composer. */
  function retryTurn(turn: SavedTurn) {
    if (sendingRef.current) return;
    setText(prev => (prev === turn.raw ? '' : prev));
    setImages(prev => (prev === turn.picked ? [] : prev));
    const count = turn.picked.length;
    void runTurn(turn, begin(turn.workload, { stage: 'preparing', percent: PREPARE_PERCENT, uploadedCount: count, totalImages: count }));
  }

  async function send(raw: string, picked: PendingImage[]): Promise<void> {
    if (sendingRef.current) return;
    const content = raw.trim();
    const pendingPartial = partialRestoreRef.current;
    const isContinuation = Boolean(
      pendingPartial && picked.length > 0
      && content === pendingPartial.raw.trim()
      && picked.every(img => pendingPartial.remaining.includes(img)),
    );
    partialRestoreRef.current = null;
    const history = messages.filter(item => item.content.trim()).slice(-10).map(item => ({ role: item.role, content: item.content }));
    const workload = estimateCopilotWorkload({ text: content, imageCount: picked.length });
    const controller = begin(workload, {
      stage: picked.length > 0 ? 'uploading' : 'preparing', percent: UPLOAD_START_PERCENT, uploadedCount: 0, totalImages: picked.length,
    });
    const { signal } = controller;
    setOutgoing({ content, thumbs: picked.map(({ url, file }) => ({ url, name: file.name })) });
    let turn: SavedTurn;
    // Until a new thread exists, an error belongs to whatever was open when the user pressed send.
    let errorThreadId = activeThreadIdRef.current;
    try {
      const thread = threads.find(item => item.id === threadId)
        ?? await createCopilotThread(client, userId, { activeTeamId, activeEventId }, signal);
      errorThreadId = thread.id;
      activeThreadIdRef.current = thread.id;
      setThreadId(thread.id);
      setThreads(prev => [thread, ...prev.filter(item => item.id !== thread.id)]);
      assertActive(signal);

      const uploads = await uploadCopilotImages(client, userId, thread.id, picked.map(({ file }) => file), {
        signal,
        onProgress: (completed, total) => {
          if (total <= 0) return;
          const share = Math.round((completed / total) * (UPLOAD_END_PERCENT - UPLOAD_START_PERCENT));
          advance(controller, { stage: 'uploading', uploadedCount: completed, totalImages: total, percent: UPLOAD_START_PERCENT + share });
        },
      });
      assertActive(signal);
      advance(controller, { stage: 'preparing', uploadedCount: picked.length, percent: PREPARE_PERCENT });

      const attachments = uploads.map(({ attachment }) => attachment);
      const saved = await appendCopilotUserMessageCompat(client, userId, { threadId: thread.id, content, attachments });
      localFilesRef.current.set(saved.id, picked.map(({ file }) => file));
      picked.forEach(({ url }, index) => localUrlsRef.current.set(attachments[index]!.path, url));
      if (activeThreadIdRef.current === thread.id) setMessages(prev => [...prev, saved]);
      setThreads(prev => prev.map(item => (item.id === thread.id ? { ...item, title: saved.threadTitle ?? item.title } : item)));
      setOutgoing(null);
      turn = {
        threadId: thread.id, sourceMessageId: saved.id, attachments,
        inlineImages: uploads.map(({ inlineImage }) => inlineImage),
        content, history, workload, raw, picked, continuation: isContinuation,
      };
    } catch (cause) {
      restoreComposer(raw, picked);
      if (!signal.aborted) showBannerFor(errorThreadId, { text: sendErrorText(cause) });
      finish(controller);
      return;
    }
    await runTurn(turn, controller);
  }

  return {
    send, cancelSend, cancelling, sending, sendingRef, outgoing, progress,
    hasPendingFailedSaves: Boolean(threadId && failedSavesRef.current.has(threadId)),
    retryingFailedSaves: Boolean(threadId && retryingThreadsRef.current.has(threadId)),
    retryFailedSaves, prunePersistedFailedSaves, clearThreadFailedSaves,
  };
}

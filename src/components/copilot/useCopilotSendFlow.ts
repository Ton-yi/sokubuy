import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import {
  createCopilotThread, invokeSokubuyCopilot, uploadCopilotImages,
  type CopilotAttachment, type CopilotMessage, type CopilotThread,
} from '../../lib/ai-copilot.ts';
import {
  estimateCopilotWorkload, runCopilotBatchedInference,
  type CopilotBatchProgressEvent, type CopilotWorkloadEstimate,
} from '../../lib/copilot-batch-runner.ts';
import type { CopilotThumbItem } from './CopilotDrawerChrome.tsx';
import {
  NON_RETRYABLE_SEND_ERRORS, appendCopilotReplyBatchCompat, appendCopilotUserMessageCompat, errorCode, swapOptimisticRows,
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
  setBanner: (banner: CopilotBanner | null) => void;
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
  useEffect(() => () => { abortRef.current?.abort(); }, []);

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
    if (!controller || controller.signal.aborted) return;
    setCancelling(true);
    controller.abort();
  }
  function restoreComposer(raw: string, remaining: PendingImage[]) {
    setText(prev => prev || raw);
    setImages(prev => (prev.length > 0 ? prev : remaining));
  }

  async function runTurn(turn: SavedTurn, controller: AbortController): Promise<void> {
    const { signal } = controller;
    const optimisticIdsByBatch = new Map<number, ReadonlySet<string>>();
    const failedSaves = new Map<number, () => Promise<CopilotMessage[]>>();
    const landed = { batches: 0, images: 0, all: false };

    // An empty result means the save failed: the optimistic cards stay until a retry returns real rows.
    const swapIn = (batchIndex: number, persisted: CopilotMessage[]) => {
      if (persisted.length === 0 || activeThreadIdRef.current !== turn.threadId) return;
      const ids = optimisticIdsByBatch.get(batchIndex) ?? new Set<string>();
      setMessages(prev => swapOptimisticRows(prev, ids, persisted));
    };
    const showSaveFailure = () => setBanner({ text: t('copilotSaveReplyFailed'), retry: () => void retrySaves() });
    async function retrySaves() {
      for (const [batchIndex, retry] of [...failedSaves]) {
        const persisted = await retry().catch((): CopilotMessage[] => []);
        if (persisted.length === 0) continue;
        failedSaves.delete(batchIndex);
        swapIn(batchIndex, persisted);
      }
      if (failedSaves.size > 0) showSaveFailure();
    }
    const restoreRemaining = () => {
      if (!landed.all) restoreComposer(turn.raw, landed.batches > 0 ? turn.picked.slice(landed.images) : turn.picked);
    };

    try {
      assertActive(signal);
      const result = await runCopilotBatchedInference({
        threadId: turn.threadId,
        sourceMessageId: turn.sourceMessageId,
        sourceAttachments: turn.attachments,
        message: turn.content,
        images: turn.inlineImages,
        hasTweetUrl: turn.workload.hasTweetUrl,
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
          optimisticIdsByBatch.set(chunk.batchIndex, new Set(chunk.optimisticMessages.map(item => item.id)));
          if (activeThreadIdRef.current === turn.threadId) setMessages(prev => [...prev, ...chunk.optimisticMessages]);
          void chunk.persistedPromise.then(persisted => swapIn(chunk.batchIndex, persisted));
        },
        onPersistError: (_error, batchIndex, retry) => {
          failedSaves.set(batchIndex, retry);
          showSaveFailure();
        },
      });
      if (result.aborted && !landed.all) {
        restoreComposer(turn.raw, result.completedBatches > 0 ? turn.picked.slice(result.remainingImageStartIndex) : turn.picked);
      }
    } catch (cause) {
      restoreRemaining();
      if (failedSaves.size > 0) {
        // Keep the only way to save an already generated reply; the unsent remainder is back in the composer.
        showSaveFailure();
      } else if (!signal.aborted) {
        // Once a batch has landed, a full re-run would repeat it, so only the restored remainder can be sent again.
        const canRetry = landed.batches === 0 && !NON_RETRYABLE_SEND_ERRORS.has(errorCode(cause));
        setBanner({ text: sendErrorText(cause), retry: canRetry ? () => retryTurn(turn) : undefined });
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
    const history = messages.filter(item => item.content.trim()).slice(-10).map(item => ({ role: item.role, content: item.content }));
    const workload = estimateCopilotWorkload({ text: content, imageCount: picked.length });
    const controller = begin(workload, {
      stage: picked.length > 0 ? 'uploading' : 'preparing', percent: UPLOAD_START_PERCENT, uploadedCount: 0, totalImages: picked.length,
    });
    const { signal } = controller;
    setOutgoing({ content, thumbs: picked.map(({ url, file }) => ({ url, name: file.name })) });
    let turn: SavedTurn;
    try {
      const thread = threads.find(item => item.id === threadId)
        ?? await createCopilotThread(client, userId, { activeTeamId, activeEventId }, signal);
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
        content, history, workload, raw, picked,
      };
    } catch (cause) {
      restoreComposer(raw, picked);
      if (!signal.aborted) setBanner({ text: sendErrorText(cause) });
      finish(controller);
      return;
    }
    await runTurn(turn, controller);
  }

  return { send, cancelSend, cancelling, sending, sendingRef, outgoing, progress };
}

import type { CopilotAttachment, CopilotInvokeResult, CopilotMessage, CopilotProposal } from './ai-copilot.ts';
import { COPILOT_MAX_IMAGES } from './copilot-images.ts';

export type CopilotInlineImage = { mimeType: CopilotAttachment['mimeType']; dataBase64: string };
export type CopilotProgressStage = 'uploading' | 'preparing' | 'analyzing' | 'rendering';
export type CopilotWorkloadEstimate = {
  heavy: boolean; reason: 'multi_image' | 'long_chat' | 'many_booths' | null;
  imageCount: number; batchCount: number; charCount: number; detectedBoothCount: number;
  hasTweetUrl: boolean; isLightweight: boolean;
};
export type CopilotBatchSlice = {
  batchIndex: number; totalBatches: number; imageOffset: number; images: CopilotInlineImage[];
};
export type CopilotBatchProgressEvent = {
  stage: CopilotProgressStage; percent: number; uploadedCount: number; totalImages: number;
  currentBatch: number; totalBatches: number; completedImages: number; hasTweetUrl: boolean;
};
export type CopilotBatchChunkEvent = {
  batchIndex: number; totalBatches: number; imageOffset: number; imageCount: number;
  completedImages: number; totalImages: number; answer: CopilotInvokeResult;
  optimisticMessages: CopilotMessage[]; persistedPromise: Promise<CopilotMessage[]>;
};
export type CopilotBatchRunResult = {
  completedBatches: number; totalBatches: number; aborted: boolean;
  remainingImageStartIndex: number; persistedMessages: CopilotMessage[];
};
export type CopilotBatchInvokeContext = CopilotBatchSlice & { message: string; signal: AbortSignal };
export type RunCopilotBatchedInferenceOptions = {
  threadId: string; sourceMessageId: string; sourceAttachments: readonly CopilotAttachment[];
  message: string; images: readonly CopilotInlineImage[]; hasTweetUrl?: boolean; continuation?: boolean; signal: AbortSignal;
  invokeBatch: (context: CopilotBatchInvokeContext) => Promise<CopilotInvokeResult>;
  persistBatch: (batchIndex: number, answer: CopilotInvokeResult, totalBatches: number) => Promise<CopilotMessage[]>;
  onProgress?: (event: CopilotBatchProgressEvent) => void;
  onBatchChunk: (event: CopilotBatchChunkEvent) => void;
  onPersistError?: (error: unknown, batchIndex: number, retry: () => Promise<CopilotMessage[]>) => void;
};

export function isOptimisticCopilotMessage(msg: Pick<CopilotMessage, 'id'>): boolean {
  return msg.id.startsWith('optimistic:');
}

const countBatches = (count: number) => Math.max(1, Math.ceil(count / 3));

export function sliceCopilotImageBatches(images: readonly CopilotInlineImage[]): CopilotBatchSlice[] {
  if (images.length > COPILOT_MAX_IMAGES) throw new RangeError('TOO_MANY_IMAGES');
  const totalBatches = countBatches(images.length);
  // Distribute the remainder across the earliest batches to avoid a lone final image.
  return Array.from({ length: totalBatches }, (_, batchIndex) => {
    const imageOffset = Math.ceil(batchIndex * images.length / totalBatches);
    const end = Math.ceil((batchIndex + 1) * images.length / totalBatches);
    return { batchIndex, totalBatches, imageOffset, images: images.slice(imageOffset, end) };
  });
}

// Mirror the Edge classifier without pulling provider and scraper dependencies into the browser.
const BOOTH_CODE = /(?<![a-z])[a-z]\s*-\s*\d+[ab]*|(?<![a-z])[a-z]\d{2}[ab]*(?![a-z0-9])|[ぁ-んァ-ヶ]\s*-?\s*\d+[ab]*|[东東西南北]\s*\d+\s*(?:馆|館|ホール)?\s*[a-z]\d+/iu;
const PRICE = /[¥￥]\s*\d|\d+\s*(?:円|日元|块|元|jpy)|单价|价格上限/i;
const DRAFT_REQUEST = /拆单|建单|下单|录入|帮.{0,12}[记录]|记到|记一下|添加任务|新增任务|加任务|创建任务|草稿|品书|新刊|既刊|立牌|徽章|挂画|色纸|画集|套装|要\s*\d+|(?:×|(?<![a-z])x)\s*\d+|\d+\s*[套本份个张枚点]|登録|追加|下書き|お品書き|タスク作成|注文|依頼|\b(?:create|add|draft|import|log|record)\s+(?:a\s+)?(?:task|tasks|order|orders|proposal|booth|item|items)\b/iu;

function isLightweightCopilotQuery(message: string, imageCount: number): boolean {
  const text = message.trim();
  if (imageCount !== 0 || !text || text.length > 220 || text.split(/\r\n?|\n/, 3).length > 2) return false;
  const normalized = text.normalize('NFKC');
  return !/https?:\/\//i.test(normalized) && !BOOTH_CODE.test(normalized)
    && !PRICE.test(normalized) && !DRAFT_REQUEST.test(normalized);
}

const TWEET_URL = /(?<![\w@./-])(?:https?:\/\/)?(?:[\w-]+\.)*(?:x|twitter)\.com(?![\w.-])(?:[/?#][^\s"'<>，。；！？、）】]*)?/iu;
const containsTweetUrl = (text: string) => TWEET_URL.test(text);

export function stripCopilotTweetUrls(text: string): string {
  return text.replace(new RegExp(TWEET_URL, 'giu'), ' ')
    .split(/\r\n?|\n/).map(line => line.trim().replace(/[ \t]+/g, ' ')).filter(Boolean).join('\n');
}

function messageForBatch(message: string, slice: CopilotBatchSlice, totalImages: number, continuation = false): string {
  const { batchIndex, totalBatches, imageOffset, images } = slice;
  if (!continuation && (batchIndex === 0 || totalBatches === 1)) return message;
  const text = stripCopilotTweetUrls(message);
  const instruction = continuation && totalBatches === 1
    ? `[Continuation batch: ${images.length} remaining image(s). Draft ONLY booths/items visible in these attached images; do not repeat earlier batches or pasted links.]`
    : `[Batch ${batchIndex + 1}/${totalBatches}: images ${imageOffset + 1}-${imageOffset + images.length} of ${totalImages}. Draft ONLY booths/items visible in these attached images; do not repeat earlier batches or pasted links.]`;
  return text ? `${text}\n\n${instruction}` : instruction;
}

export function estimateCopilotWorkload(input: {
  text: string; imageCount: number; detectedBoothCount?: number;
}): CopilotWorkloadEstimate {
  const { text, imageCount } = input;
  const charCount = text.trim().length;
  const detectedBoothCount = input.detectedBoothCount
    ?? new Set(text.normalize('NFKC').toLowerCase().match(new RegExp(BOOTH_CODE, 'giu')) ?? []).size;
  const reason = imageCount >= 4 ? 'multi_image' : charCount >= 800 ? 'long_chat' : detectedBoothCount >= 4 ? 'many_booths' : null;
  return {
    heavy: reason !== null, reason, imageCount, batchCount: countBatches(imageCount), charCount, detectedBoothCount,
    hasTweetUrl: containsTweetUrl(text), isLightweight: detectedBoothCount === 0 && isLightweightCopilotQuery(text, imageCount),
  };
}

export function remapProposalImageIndices(
  proposals: readonly CopilotProposal[], imageOffset: number, sliceLength: number,
): CopilotProposal[] {
  const valid = (idx: unknown): idx is number => typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 && idx < sliceLength;
  return proposals.map(proposal => {
    const indices = new Set((proposal.imageIndices ?? []).filter(valid).map(idx => idx + imageOffset));
    const items = proposal.items.map(({ imageIndex, cropBox, ...item }) => {
      if (!valid(imageIndex)) return imageIndex === null ? { ...item, imageIndex: null } : item;
      const mapped = imageIndex + imageOffset;
      indices.add(mapped);
      return { ...item, imageIndex: mapped, ...(cropBox ? { cropBox } : {}) };
    });
    return { ...proposal, imageIndices: [...indices], items };
  });
}

export function computeCopilotProgressPercent(state: {
  stage: CopilotProgressStage; uploadedCount: number; totalImages: number; completedImages: number;
  completedBatches: number; totalBatches: number;
}): number {
  const { stage, uploadedCount, totalImages, completedImages, completedBatches, totalBatches } = state;
  const ratio = (done: number, total: number) => Math.max(0, Math.min(1, done / Math.max(1, total)));
  if (stage === 'uploading') return Math.round(25 * ratio(uploadedCount, totalImages));
  if (stage === 'preparing') return 30;
  if (stage === 'rendering') {
    return completedBatches >= totalBatches ? 100 : 94 + Math.floor(6 * ratio(completedBatches, totalBatches));
  }
  const analyzed = totalImages ? ratio(completedImages, totalImages) : ratio(completedBatches, totalBatches);
  return 35 + Math.round(53 * analyzed);
}

function optimisticReplies(
  options: RunCopilotBatchedInferenceOptions, batchIndex: number, answer: CopilotInvokeResult,
): CopilotMessage[] {
  const { threadId, sourceMessageId, sourceAttachments } = options;
  const now = new Date().toISOString();
  return (answer.proposals.length ? answer.proposals : [null]).map((proposal, i) => ({
    id: `optimistic:${sourceMessageId}:b${batchIndex}:p${i}`, threadId, sourceMessageId,
    replyIndex: batchIndex * 8 + i, // Same per-source slot as ai_copilot_append_reply_batch.
    sourceAttachments: [...sourceAttachments], attachments: [], role: 'assistant',
    content: i === 0 ? answer.reply : '', navActions: i === 0 ? answer.navActions : [],
    proposal, proposalStatus: proposal ? 'pending' : null, executedResult: null, createdAt: now, updatedAt: now,
  }));
}

export async function runCopilotBatchedInference(options: RunCopilotBatchedInferenceOptions): Promise<CopilotBatchRunResult> {
  const { signal, message, images, continuation = false, hasTweetUrl = !continuation && containsTweetUrl(message) } = options;
  const slices = sliceCopilotImageBatches(images);
  const totalBatches = slices.length, totalImages = images.length;
  const persistPromises: Promise<CopilotMessage[]>[] = [];
  const saved: CopilotMessage[][] = [];
  let completedBatches = 0, completedImages = 0, percent = 0;
  function emit(stage: CopilotProgressStage, currentBatch: number) {
    const state = { stage, uploadedCount: totalImages, totalImages, completedImages, completedBatches, totalBatches };
    // Starting the next slice and finishing the previous one share the same image count.
    percent = Math.min(100, Math.max(percent + 1, computeCopilotProgressPercent(state)));
    options.onProgress?.({ stage, percent, currentBatch, completedImages, totalImages, uploadedCount: totalImages, totalBatches, hasTweetUrl });
  }
  const aborted = (remainingImageStartIndex: number): CopilotBatchRunResult => ({
    completedBatches, totalBatches, aborted: true, remainingImageStartIndex, persistedMessages: saved.flat(),
  });

  emit('preparing', 1);
  for (const slice of slices) {
    const { batchIndex, imageOffset } = slice;
    if (signal.aborted) return aborted(imageOffset);
    emit('analyzing', batchIndex + 1);
    let raw: CopilotInvokeResult;
    try {
      signal.throwIfAborted();
      raw = await options.invokeBatch({ ...slice, message: messageForBatch(message, slice, totalImages, continuation), signal });
      signal.throwIfAborted();
    } catch (error) {
      if (signal.aborted) return aborted(imageOffset);
      if (error && typeof error === 'object' && Object.isExtensible(error)) {
        Object.assign(error, { completedBatches, remainingImageStartIndex: imageOffset });
      }
      throw error;
    }
    const imageCount = slice.images.length;
    const proposals = remapProposalImageIndices(raw.proposals, imageOffset, imageCount);
    const answer = { ...raw, proposals, proposal: proposals[0] ?? null };
    const optimisticMessages = optimisticReplies(options, batchIndex, answer);
    const retry = async () => options.persistBatch(batchIndex, answer, totalBatches);
    const persistedPromise = retry().then(rows => {
      saved[batchIndex] = rows;
      return rows;
    }, async error => {
      // A failed error notification must not leave an unhandled background rejection.
      try { await options.onPersistError?.(error, batchIndex, retry); } catch { /* Keep the optimistic rows. */ }
      return [];
    });
    persistPromises.push(persistedPromise);
    completedBatches++;
    completedImages += imageCount;
    options.onBatchChunk({
      batchIndex, totalBatches, imageOffset, imageCount, completedImages, totalImages, answer, optimisticMessages, persistedPromise,
    });
    emit(completedBatches === totalBatches ? 'rendering' : 'analyzing', batchIndex + 1);
  }
  const persistedMessages = (await Promise.all(persistPromises)).flat();
  return { completedBatches, totalBatches, aborted: false, remainingImageStartIndex: totalImages, persistedMessages };
}

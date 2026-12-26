import { normalizeBoothInfoUrl, resolveBoothInfoUrl } from './booth-info-url.ts';
import type { BoothManagementDraft } from './booth-management.ts';
import { taskCatalogImages } from './field-task-images.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import type { TaskEntryBoothMeta } from './task-entry.ts';
import type { ManagedTask, TaskManagementScope } from './task-management.ts';
import type { SupportedLocale } from '../i18n/index.ts';
import type { getTasksTranslator } from '../i18n/tasks.ts';

export type CatalogFinderConfidence = 'high' | 'medium' | 'none';
export type CatalogFinderSourceTier = 'booth_url' | 'x_profile' | 'x_search' | 'pixiv' | 'public_web' | 'none';

export type CatalogFinderImage = {
  index: number;
  sourceUrl: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  byteSize: number;
  dataBase64: string;
};

export type CatalogFinderResult = {
  confidence: CatalogFinderConfidence;
  reason: string;
  sourceUrl: string | null;
  sourceTier: CatalogFinderSourceTier;
  detectedEventLabel: string | null;
  editionMismatch: boolean;
  images: CatalogFinderImage[];
  searchedTiers: string[];
  boothCodeVerified?: boolean;
  circleVerified?: boolean;
  effectiveSearchTerms?: string[];
  effectiveKeywords?: string[];
};

export type MissingCatalogBooth = {
  boothId: string;
  physicalBoothId: string;
  boothCode: string;
  boothName: string | null;
  hallName: string;
  venueName: string;
  eventDay: string | null;
  boothInfoUrl: string | null;
  existingItems: string[];
  tasks: ManagedTask[];
};

export type BatchCatalogJobStatus = 'queued' | 'searching' | 'done' | 'error';

export type BatchCatalogJob = {
  booth: MissingCatalogBooth;
  status: BatchCatalogJobStatus;
  result?: CatalogFinderResult;
  error?: string;
  selected: boolean;
  applySourceUrl: boolean;
  saved?: boolean;
  saveError?: string;
};

export type FindBoothCatalogRequest = {
  boothCode: string;
  boothName?: string | null;
  hallName?: string | null;
  eventDay?: string | null;
  boothInfoUrl?: string | null;
  existingItems?: readonly string[];
  locale?: SupportedLocale;
};

const VALID_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VALID_TIERS = new Set(['booth_url', 'x_profile', 'x_search', 'pixiv', 'public_web', 'none']);

type SearchTarget = FindBoothCatalogRequest & { boothId: string; physicalBoothId?: string };

/** The group ID survives a correction to the circle, address or requested products. */
export function catalogTargetMatches(before: SearchTarget, current: SearchTarget): boolean {
  return before.boothId === current.boothId && before.physicalBoothId === current.physicalBoothId
    && before.boothCode === current.boothCode
    && before.boothName === current.boothName && before.boothInfoUrl === current.boothInfoUrl
    && before.hallName === current.hallName && before.eventDay === current.eventDay
    && JSON.stringify(before.existingItems) === JSON.stringify(current.existingItems);
}

export function reconcileCatalogJob(job: BatchCatalogJob, live?: MissingCatalogBooth): BatchCatalogJob {
  if (job.saved || job.status === 'queued' || (live && catalogTargetMatches(job.booth, live))) return job;
  return {
    booth: live ?? job.booth, status: 'error', error: 'STALE', selected: false, applySourceUrl: job.applySourceUrl,
  };
}

/** A point read returns the metadata and revision together. The writer uses that same revision for its conditional edit. */
export function catalogWriteMatches(draft: BoothManagementDraft, point: TaskEntryBoothMeta | null): boolean {
  const expected = draft.catalogGuard;
  if (!expected || !point || point.revision !== draft.expectedEventRevision || point.day !== expected.eventDay) return false;
  const booth = point.booth.id === draft.boothId ? point.booth : point.booth.joinedBooth;
  if (!booth || booth.id !== draft.boothId || booth.code !== expected.boothCode
    || (booth.boothName?.trim() || null) !== expected.boothName
    || !Array.isArray(booth.catalogImages) || booth.catalogImages.length > 0) return false;
  const existingUrl = resolveBoothInfoUrl(booth);
  if (!existingUrl && (booth.boothInfoUrl || booth.boothURL)) return false;
  return existingUrl === expected.boothInfoUrl;
}

export function catalogReviewDetails(result: CatalogFinderResult, t: ReturnType<typeof getTasksTranslator>): string {
  const details: string[] = [];
  if (result.images.length) {
    if (result.detectedEventLabel) details.push(t('cfDetectedEvent', { edition: result.detectedEventLabel }));
    details.push(t(result.boothCodeVerified ? 'cfBoothVerified' : 'cfBoothUnverified'));
    details.push(t(result.circleVerified ? 'cfCircleVerified' : 'cfCircleUnverified'));
  }
  if (result.effectiveSearchTerms?.length) details.push(t('cfSearchTerms', { terms: result.effectiveSearchTerms.join(' / ') }));
  return details.join(' · ');
}

export function catalogFinderImageDataUrl(img: Pick<CatalogFinderImage, 'mimeType' | 'dataBase64'>): string {
  return `data:${img.mimeType};base64,${img.dataBase64}`;
}

export function catalogFinderImageToFile(img: CatalogFinderImage, boothCode: string, seq: number): File {
  const binary = atob(img.dataBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const ext = img.mimeType === 'image/png' ? 'png' : img.mimeType === 'image/webp' ? 'webp' : 'jpg';
  const safeCode = boothCode.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 32) || 'booth';
  return new File([bytes], `catalog-${safeCode}-${seq + 1}.${ext}`, { type: img.mimeType });
}

/** Collect all editable, mapped booths that currently have zero catalog images. */
export function collectMissingCatalogBooths(
  tasks: readonly ManagedTask[],
  options: { lockedDays?: readonly (string | null)[] } = {},
): MissingCatalogBooth[] {
  const lockedSet = new Set(options.lockedDays ?? []);
  const byBooth = new Map<string, ManagedTask[]>();
  for (const task of tasks) {
    if (task.row.boothIsMapped === false) continue;
    const id = task.row.eventBoothId;
    if (!id) continue;
    const list = byBooth.get(id);
    if (list) list.push(task);
    else byBooth.set(id, [task]);
  }
  const missing: MissingCatalogBooth[] = [];
  for (const [boothId, boothTasks] of byBooth) {
    const first = boothTasks[0]?.row;
    if (!first || first.boothIsMapped === false) continue;
    if (lockedSet.has(first.eventDay ?? null)) continue;
    if (boothTasks.some(t => t.state.settlementFrozen)) continue;
    const hasCatalog = boothTasks.some(t => taskCatalogImages(t.row).length > 0);
    if (hasCatalog) continue;
    const items = [...new Set(boothTasks.map(t => t.row.itemName.trim()).filter(Boolean))].slice(0, 10);
    const boothInfoUrl = boothTasks.map(t => resolveBoothInfoUrl(t.row)).find(Boolean) ?? null;
    const boothName = boothTasks.map(t => t.row.boothName?.trim() || '').find(Boolean) || null;
    missing.push({
      boothId,
      physicalBoothId: first.joinedBoothIds?.[0] ?? first.eventBoothId,
      boothCode: first.boothCode,
      boothName,
      hallName: first.hallName,
      venueName: first.venueName,
      eventDay: first.eventDay ?? null,
      boothInfoUrl,
      existingItems: items,
      tasks: boothTasks,
    });
  }
  const collator = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' });
  missing.sort((a, b) => (
    collator.compare(a.eventDay ?? '', b.eventDay ?? '')
    || collator.compare(a.hallName, b.hallName)
    || collator.compare(a.boothCode, b.boothCode)
  ));
  return missing;
}

/** Build a non-destructive BoothManagementDraft: writes ONLY catalogImages and (if blank) boothInfoUrl. */
export function buildCatalogFinderDraft(input: {
  booth: Pick<MissingCatalogBooth, 'boothId' | 'boothCode' | 'boothInfoUrl'> & Partial<Pick<MissingCatalogBooth, 'boothName' | 'eventDay'>>;
  result: CatalogFinderResult;
  expectedEventRevision: string;
  applySourceUrl: boolean;
  selectedImageIndices?: readonly number[];
}): BoothManagementDraft {
  const picked = input.selectedImageIndices?.length
    ? input.result.images.filter((_, idx) => input.selectedImageIndices!.includes(idx))
    : input.result.images;
  const files = picked.slice(0, 3).map((img, i) => catalogFinderImageToFile(img, input.booth.boothCode, i));
  const draft: BoothManagementDraft = {
    boothId: input.booth.boothId,
    expectedEventRevision: input.expectedEventRevision,
    catalogGuard: {
      boothCode: input.booth.boothCode, boothName: input.booth.boothName ?? null,
      boothInfoUrl: input.booth.boothInfoUrl, eventDay: input.booth.eventDay ?? null,
    },
    catalogImages: files,
    catalogImagesHd: true,
  };
  if (!input.booth.boothInfoUrl && input.applySourceUrl && input.result.sourceUrl) {
    const normalized = normalizeBoothInfoUrl(input.result.sourceUrl);
    if (normalized) draft.boothInfoUrl = normalized;
  }
  return draft;
}

export type CatalogFinderBucket = CatalogFinderConfidence | 'queued' | 'searching' | 'error' | 'saved';

/** Resolve display/review bucket for a batch catalog job (unverified high hits downgrade to medium for manual check). */
export function catalogJobBucket(job: BatchCatalogJob): CatalogFinderBucket {
  if (job.saved) return 'saved';
  if (job.status !== 'done') return job.status;
  if (!job.result) return 'none';
  if (job.result.confidence === 'high' && job.result.boothCodeVerified === false) return 'medium';
  return job.result.confidence;
}

/** Sort jobs for one-screen review: 🟡 medium (needs check) first, 🟢 high next, then searching/queued/none/error. */
export function sortBatchCatalogJobsForReview(jobs: readonly BatchCatalogJob[]): BatchCatalogJob[] {
  const rank = (job: BatchCatalogJob): number => {
    const bucket = catalogJobBucket(job);
    if (bucket === 'medium') return 0;
    if (bucket === 'high') return 1;
    if (bucket === 'searching') return 2;
    if (bucket === 'queued') return 3;
    if (bucket === 'none') return 4;
    if (bucket === 'error') return 5;
    return 6;
  };
  return [...jobs].sort((a, b) => rank(a) - rank(b));
}

/** Controlled concurrent queue runner (default concurrency 3) with pause/resume and abort support. */
export async function runConcurrentCatalogQueue<T>(
  items: readonly T[],
  worker: (item: T, index: number) => Promise<void>,
  options: {
    concurrency?: number;
    isPaused?: () => boolean;
    signal?: AbortSignal;
    pollMs?: number;
  } = {},
): Promise<void> {
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 3, 5));
  const pollMs = options.pollMs ?? 120;
  let cursor = 0;

  async function waitWhilePaused() {
    while (options.isPaused?.()) {
      if (options.signal?.aborted) return;
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
  }

  async function nextLoop() {
    while (true) {
      if (options.signal?.aborted) return;
      await waitWhilePaused();
      if (options.signal?.aborted) return;
      const idx = cursor++;
      if (idx >= items.length) return;
      await worker(items[idx]!, idx);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => nextLoop());
  await Promise.all(workers);
}

export async function findBoothCatalog(
  scope: TaskManagementScope,
  input: FindBoothCatalogRequest,
  signal?: AbortSignal,
): Promise<CatalogFinderResult> {
  const active = signal ?? new AbortController().signal;
  const bearer = await mapRequestBearer(scope.client, scope.userId, active);
  return withFieldRequestDeadline(active, async deadline => {
    const { data, error } = await scope.client.functions.invoke('booth-catalog-finder', {
      body: {
        teamId: scope.teamId,
        eventId: scope.eventId,
        boothCode: input.boothCode,
        ...(input.boothName ? { boothName: input.boothName } : {}),
        ...(input.hallName ? { hallName: input.hallName } : {}),
        ...(input.eventDay ? { eventDay: input.eventDay } : {}),
        ...(input.boothInfoUrl ? { boothInfoUrl: input.boothInfoUrl } : {}),
        ...(input.existingItems?.length ? { existingItems: input.existingItems.slice(0, 10) } : {}),
        ...(input.locale ? { locale: input.locale } : {}),
      },
      headers: { Authorization: bearer },
      signal: deadline,
    });
    deadline.throwIfAborted();
    if (error) {
      const response = (error as { context?: unknown }).context;
      const status = response instanceof Response ? response.status : 0;
      const body = response instanceof Response ? await response.json().catch(() => null) : null;
      if (status === 503 && body?.error === 'quota_refund_unconfirmed') throw new Error('REFUND_PENDING');
      if (status === 503 && body?.error === 'search_unavailable') throw new Error('SEARCH_UNAVAILABLE');
      if (status === 429) {
        throw Object.assign(new Error(body?.error === 'rate_limited' ? 'RATE_LIMITED' : 'QUOTA_EXCEEDED'), { status });
      }
      if (status === 403) throw Object.assign(new Error('FORBIDDEN'), { status });
      if (status === 401) throw Object.assign(new Error('UNAUTHORIZED'), { status });
      if (status === 404 || status === 503) throw Object.assign(new Error('UNAVAILABLE'), { status });
      throw Object.assign(new Error('FINDER_FAILED'), { status });
    }
    const row = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const confidence: CatalogFinderConfidence =
      row.confidence === 'high' || row.confidence === 'medium' || row.confidence === 'none'
        ? row.confidence
        : 'none';
    const rawImages = Array.isArray(row.images) ? row.images : [];
    const images: CatalogFinderImage[] = [];
    for (const item of rawImages) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      if (
        typeof rec.sourceUrl === 'string'
        && typeof rec.mimeType === 'string' && VALID_MIMES.has(rec.mimeType)
        && typeof rec.dataBase64 === 'string' && rec.dataBase64.length > 0
      ) {
        images.push({
          index: images.length,
          sourceUrl: rec.sourceUrl,
          mimeType: rec.mimeType as CatalogFinderImage['mimeType'],
          byteSize: typeof rec.byteSize === 'number' ? rec.byteSize : 0,
          dataBase64: rec.dataBase64,
        });
      }
    }
    const sourceTier = typeof row.sourceTier === 'string' && VALID_TIERS.has(row.sourceTier)
      ? row.sourceTier as CatalogFinderSourceTier
      : 'none';
    const boothCodeVerified = row.boothCodeVerified === true;
    const detectedEventLabel = typeof row.detectedEventLabel === 'string' && row.detectedEventLabel.trim()
      ? row.detectedEventLabel.trim() : null;
    const verified = boothCodeVerified && detectedEventLabel && row.editionMismatch === false;
    const effectiveSearchTerms = Array.isArray(row.effectiveSearchTerms)
      ? row.effectiveSearchTerms.flatMap(term => typeof term === 'string' && term.trim() ? [term.trim()] : []) : [];
    if (row.editionMismatch === true || confidence === 'none') images.length = 0;
    return {
      confidence: !images.length ? 'none' : confidence === 'high' && !verified ? 'medium' : confidence,
      boothCodeVerified,
      circleVerified: row.circleVerified === true,
      effectiveSearchTerms,
      reason: typeof row.reason === 'string' ? row.reason : '',
      sourceUrl: typeof row.sourceUrl === 'string' && row.sourceUrl.trim() ? row.sourceUrl.trim() : null,
      sourceTier,
      detectedEventLabel,
      editionMismatch: row.editionMismatch === true,
      images,
      searchedTiers: Array.isArray(row.searchedTiers)
        ? row.searchedTiers.filter((t): t is string => typeof t === 'string')
        : [],
    };
  }, 60_000);
}

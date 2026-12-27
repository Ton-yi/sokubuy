import type { SupabaseClient } from '@supabase/supabase-js';
import type { SupportedLocale } from '../i18n/index.ts';
import type { EventPriorityMode } from '../domain/priority.ts';
import type { ManagedTask } from './task-management.ts';
import type { TaskEntryCatalog } from './task-entry.ts';
import type { CopilotProposal } from './ai-copilot.ts';
import { AI_BULK_HANDOFF_MAX_IMAGES } from './ai-bulk-handoff.ts';

export const TASK_BULK_AI_MAX_IMAGES = AI_BULK_HANDOFF_MAX_IMAGES;
export const TASK_BULK_AI_BATCH_SIZE = 3;

export type TaskBulkAiDraftStatus = 'pending' | 'saving' | 'saved' | 'error' | 'dismissed';

export type TaskBulkAiDuplicateHit = {
  taskId: string;
  boothCode: string;
  customerName: string;
  itemName: string;
  quantityRequested: number;
};

export type TaskBulkAiDraft = {
  id: string;
  operationId: string;
  proposal: CopilotProposal;
  status: TaskBulkAiDraftStatus;
  attachCatalogImages: boolean;
  savedTaskIds?: string[];
  savedBoothCode?: string;
  error?: string | null;
  duplicates: TaskBulkAiDuplicateHit[];
  sourceKind: 'tabular' | 'ai_batch' | 'chat';
};

export type TaskBulkAiRunStage = 'encoding' | 'analyzing' | 'verifying' | 'done';

export type TaskBulkAiRunProgress = {
  stage: TaskBulkAiRunStage;
  percent: number;
  currentBatch: number;
  totalBatches: number;
  completedImages: number;
  totalImages: number;
  chunkIndex?: number;
  totalChunks?: number;
};

export type TabularBulkParseResult = {
  recognized: boolean;
  proposals: CopilotProposal[];
  skippedRows: number;
};

export type BulkImageSlice = {
  batchIndex: number;
  totalBatches: number;
  imageOffset: number;
  files: File[];
};

export type RunTaskBulkAiParseOptions = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  eventName?: string | null;
  defaultDay?: string | null;
  priorityMode?: EventPriorityMode;
  locale: SupportedLocale;
  text: string;
  files: readonly File[];
  overrideCustomerName?: string | null;
  existingTasks?: readonly ManagedTask[];
  signal: AbortSignal;
  onProgress?: (event: TaskBulkAiRunProgress) => void;
  onBatchDrafts?: (drafts: TaskBulkAiDraft[]) => void;
};

export type TaskBulkAiParseResult = {
  drafts: TaskBulkAiDraft[];
  completedBatches: number;
  totalBatches: number;
  aborted: boolean;
  failedBatches: Array<{ batchIndex: number; error: string }>;
};

export type CommitTaskBulkAiDraftOptions = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  draft: TaskBulkAiDraft;
  sourceFiles?: readonly File[];
  priorityMode?: EventPriorityMode;
  catalogs?: Map<string, TaskEntryCatalog>;
  signal?: AbortSignal;
};

export type TaskBulkAiCommitReceipt = {
  taskIds: string[];
  boothCode: string;
  itemCount: number;
  customerName: string;
};

export type TaskBulkAiCommitOutcome =
  | { draftId: string; status: 'saved'; receipt: TaskBulkAiCommitReceipt }
  | { draftId: string; status: 'error'; error: string };

export function parseTabularBulkOrders(
  _raw: string,
  _defaults: {
    teamId: string;
    eventId: string;
    eventName?: string | null;
    defaultDay?: string | null;
    overrideCustomerName?: string | null;
  },
): TabularBulkParseResult {
  return { recognized: false, proposals: [], skippedRows: 0 };
}

export function chunkLongChatForBulkAi(_text: string, _maxChars = 6400): string[] {
  return [];
}

export function sliceBulkAiImages(_files: readonly File[], _batchSize = TASK_BULK_AI_BATCH_SIZE): BulkImageSlice[] {
  return [];
}

export function findExistingTaskDuplicates(
  _proposal: CopilotProposal,
  _existingTasks: readonly ManagedTask[],
): TaskBulkAiDuplicateHit[] {
  return [];
}

export function createTaskBulkAiDraft(
  _proposal: CopilotProposal,
  _options: {
    sourceKind: TaskBulkAiDraft['sourceKind'];
    existingTasks?: readonly ManagedTask[];
    hasSourceImages?: boolean;
  },
): TaskBulkAiDraft {
  throw new Error('NOT_IMPLEMENTED');
}

export async function runTaskBulkAiParse(_options: RunTaskBulkAiParseOptions): Promise<TaskBulkAiParseResult> {
  return { drafts: [], completedBatches: 0, totalBatches: 0, aborted: false, failedBatches: [] };
}

export async function commitTaskBulkAiDraft(
  _options: CommitTaskBulkAiDraftOptions,
): Promise<TaskBulkAiCommitReceipt> {
  throw new Error('NOT_IMPLEMENTED');
}

export async function commitTaskBulkAiDrafts(options: {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  drafts: readonly TaskBulkAiDraft[];
  sourceFiles?: readonly File[];
  priorityMode?: EventPriorityMode;
  signal?: AbortSignal;
  onDraftStatus?: (draftId: string, status: TaskBulkAiDraftStatus, detail?: { receipt?: TaskBulkAiCommitReceipt; error?: string }) => void;
}): Promise<TaskBulkAiCommitOutcome[]> {
  void options;
  return [];
}

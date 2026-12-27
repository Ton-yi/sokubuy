import type { SupabaseClient } from '@supabase/supabase-js';
import type { DemandPriority } from './cloud-demand.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import { downloadManagedMediaBlob, signManagedMediaPaths } from './media-storage.ts';
import { MemberRpcFailure, rpcAsMember } from './member-operations.ts';
import { COPILOT_IMAGE_BUCKET, COPILOT_MAX_IMAGES, EXT_BY_MIME, randomUuidLower } from './copilot-images.ts';
import type { EventPriorityMode } from '../domain/priority.ts';
export {
  COPILOT_IMAGE_HD_MAX_EDGE,
  COPILOT_IMAGE_HD_QUALITY,
  COPILOT_IMAGE_MAX_EDGE,
  COPILOT_IMAGE_TARGET_BYTES,
  COPILOT_UPLOAD_CONCURRENCY,
} from './copilot-images.ts';
export { COPILOT_IMAGE_BUCKET, COPILOT_MAX_IMAGES, buildCopilotImagePath, uploadCopilotAttachment, uploadCopilotImages } from './copilot-images.ts';
export const COPILOT_HANDOFF_MAX_IMAGES = 20;
import type { SupportedLocale } from '../i18n/index.ts';

import type { CopilotNavAction, CopilotNavRoute } from './copilot-nav.ts';
export { resolveFieldCopilotNavigation, type CopilotNavAction, type CopilotNavRoute, type FieldCopilotNavigationTarget } from './copilot-nav.ts';

export type CopilotDesktopEntryMode = 'floating' | 'sidebar';
export type CopilotAttachment = {
  bucket?: string; path: string; mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; name?: string;
};
export type CopilotCropBox = { x: number; y: number; width: number; height: number };

export type CopilotProposalItem = {
  itemName: string; quantity: number; unitPriceMinor: number | null;
  maxUnitPriceMinor?: number | null; imageIndex?: number | null; cropBox?: CopilotCropBox | null;
};

export type CopilotBoothMatch = {
  matched: boolean; boothId: string | null; joinedBoothId: string | null;
  hallId: string | null; hallName: string | null; eventDay: string | null;
  boothCode: string | null; existingBoothName: string | null;
};

export type CopilotBoothCandidateReason =
  | 'exact'
  | 'tolerant'
  | 'hall_stripped'
  | 'homoglyph'
  | 'circle_lookup'
  | 'nearby';

export type CopilotBoothCandidate = {
  boothId: string;
  joinedBoothId: string | null;
  hallId: string | null;
  hallName: string | null;
  eventDay: string | null;
  boothCode: string;
  existingBoothName: string | null;
  reason?: CopilotBoothCandidateReason;
};

export type CopilotProposalAccessStatus = 'manageable' | 'runner_only' | 'unjoined_joinable' | 'unjoined_passphrase';
export type CopilotProposal = {
  kind: 'task_batch_proposal'; teamId: string | null; eventId: string | null;
  imageIndices?: number[]; previewEventId?: string | null; canJoinToWrite?: boolean;
  priorityMode?: EventPriorityMode;
  targetEventAccess?: 'writable' | 'readonly_member' | 'unjoined_team_event' | 'unknown';
  eventAccessStatus?: CopilotProposalAccessStatus; canJoinDirectly?: boolean;
  eventName: string | null; canManageEvent?: boolean; eventDay: string | null;
  hallName: string | null; boothCode: string | null; boothName: string | null;
  circleName?: string | null;
  boothInfoUrl: string | null; customerName: string | null; priority: DemandPriority;
  orderNote: string | null; items: CopilotProposalItem[]; boothMatch?: CopilotBoothMatch | null;
  boothCandidates?: CopilotBoothCandidate[];
  extraProposals?: CopilotProposal[];
};

export type CopilotProposalStatus = 'pending' | 'executed' | 'dismissed';

export type CopilotExecutedResult = {
  taskIds: string[]; eventId: string; boothCode: string;
  itemCount: number; customerName: string; executedAt: string;
  items?: Array<{ itemName: string; quantity: number; unitPriceMinor: number | null }>;
};

export type CopilotThread = {
  id: string; title: string; activeTeamId: string | null; activeEventId: string | null;
  createdAt: string; updatedAt: string; messageCount: number;
};

export type CopilotMessage = {
  id: string;
  threadId: string;
  role: 'user' | 'assistant';
  content: string;
  attachments: CopilotAttachment[];
  sourceMessageId?: string;
  sourceAttachments?: CopilotAttachment[];
  navActions: CopilotNavAction[];
  proposal: CopilotProposal | null;
  proposals?: CopilotProposal[];
  proposalStatus: CopilotProposalStatus | null;
  executedResult: CopilotExecutedResult | null;
  createdAt: string;
  updatedAt: string;
};

export type CopilotInvokeResult = {
  reply: string;
  navActions: CopilotNavAction[];
  proposal: CopilotProposal | null;
  proposals: CopilotProposal[];
  quota?: unknown;
};

const VALID_NAV_ROUTES = new Set<CopilotNavRoute>([
  'directory', 'event_overview', 'tasks', 'reconciliation', 'maps', 'portal', 'members', 'settings', 'field',
]);
export type CopilotProposalClaimResult =
  | { claimed: true; claimToken: string; operationId: string }
  | { claimed: false; reason: 'in_progress' | 'already_resolved'; proposalStatus: CopilotProposalStatus; executedResult: CopilotExecutedResult | null };

export function createCopilotUuid(): string {
  return randomUuidLower();
}

export function shouldHideFloatingCopilotTrigger(context: {
  isMobileViewport: boolean; desktopEntryMode: CopilotDesktopEntryMode; isFieldRoute: boolean;
  isMapEditorRoute: boolean; hasBottomActionBar?: boolean;
}): boolean {
  return context.isMobileViewport || context.desktopEntryMode === 'sidebar'
    || context.isFieldRoute || context.isMapEditorRoute || Boolean(context.hasBottomActionBar);
}

const asArray = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

function normalizeNavActions(raw: unknown): CopilotNavAction[] {
  return asArray<Record<string, unknown>>(raw)
    .filter(item => item && typeof item.label === 'string' && typeof item.route === 'string'
      && VALID_NAV_ROUTES.has(item.route as CopilotNavRoute))
    .slice(0, 4)
    .map(item => ({
      label: String(item.label).trim(),
      route: item.route as CopilotNavRoute,
      ...(typeof item.teamId === 'string' && item.teamId ? { teamId: item.teamId } : {}),
      ...(typeof item.eventId === 'string' && item.eventId ? { eventId: item.eventId } : {}),
    }))
    .filter(item => item.label.length > 0);
}

function normalizeMessage(raw: Record<string, unknown>): CopilotMessage {
  const status = raw.proposalStatus === 'pending' || raw.proposalStatus === 'executed' || raw.proposalStatus === 'dismissed'
    ? raw.proposalStatus : null;
  const rawProp = raw.proposal && typeof raw.proposal === 'object' ? (raw.proposal as CopilotProposal) : null;
  const extras = Array.isArray(rawProp?.extraProposals)
    ? rawProp.extraProposals.filter(p => p && typeof p === 'object' && Array.isArray(p.items))
    : [];
  const proposal = rawProp && extras.length > 0 ? (({ extraProposals: _ignored, ...rest }) => rest)(rawProp) : rawProp;
  const proposals = proposal && extras.length > 0 ? [proposal, ...extras] : undefined;
  return {
    id: String(raw.id ?? ''),
    threadId: String(raw.threadId ?? ''),
    role: raw.role === 'assistant' ? 'assistant' : 'user',
    content: typeof raw.content === 'string' ? raw.content : '',
    sourceMessageId: typeof raw.sourceMessageId === 'string' ? raw.sourceMessageId : undefined,
    sourceAttachments: asArray<CopilotAttachment>(raw.sourceAttachments),
    attachments: asArray<CopilotAttachment>(raw.attachments),
    navActions: normalizeNavActions(raw.navActions),
    proposal,
    ...(proposals ? { proposals } : {}),
    proposalStatus: status,
    executedResult: raw.executedResult && typeof raw.executedResult === 'object' ? (raw.executedResult as CopilotExecutedResult) : null,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
}

async function copilotRpc(
  client: SupabaseClient, userId: string, fn: string, args: Record<string, unknown>, fallbackMsg: string, signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const { data, error, status } = await rpcAsMember(client, userId, fn, args, signal);
  if (error || !data || typeof data !== 'object') {
    throw new MemberRpcFailure(error?.message || fallbackMsg, error?.code ?? 'RPC_ERROR', status);
  }
  return data as Record<string, unknown>;
}

export async function loadCopilotPrefs(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<CopilotDesktopEntryMode> {
  const { data, error } = await rpcAsMember(client, userId, 'ai_copilot_get_prefs', {}, signal);
  if (error || !data || typeof data !== 'object') return 'floating';
  return (data as { desktopEntryMode?: unknown }).desktopEntryMode === 'sidebar' ? 'sidebar' : 'floating';
}

export async function saveCopilotPrefs(
  client: SupabaseClient, userId: string, desktopEntryMode: CopilotDesktopEntryMode, signal?: AbortSignal,
): Promise<CopilotDesktopEntryMode> {
  const data = await copilotRpc(client, userId, 'ai_copilot_set_prefs', { p_desktop_entry_mode: desktopEntryMode }, 'COPILOT_PREFS_SAVE_FAILED', signal);
  return data.desktopEntryMode === 'sidebar' ? 'sidebar' : 'floating';
}

export async function listCopilotThreads(client: SupabaseClient, userId: string, limit = 30, signal?: AbortSignal): Promise<CopilotThread[]> {
  const data = await copilotRpc(client, userId, 'ai_copilot_list_threads', { p_limit: limit }, 'COPILOT_LIST_FAILED', signal);
  return asArray<CopilotThread>(data.threads);
}

export async function createCopilotThread(
  client: SupabaseClient, userId: string, input: { title?: string; activeTeamId?: string | null; activeEventId?: string | null } = {}, signal?: AbortSignal,
): Promise<CopilotThread> {
  const data = await copilotRpc(client, userId, 'ai_copilot_create_thread', {
    p_title: input.title ?? '', p_active_team_id: input.activeTeamId ?? null, p_active_event_id: input.activeEventId ?? null,
  }, 'COPILOT_CREATE_THREAD_FAILED', signal);
  return data as unknown as CopilotThread;
}

export async function deleteCopilotThread(client: SupabaseClient, userId: string, threadId: string, signal?: AbortSignal): Promise<void> {
  await copilotRpc(client, userId, 'ai_copilot_delete_thread', { p_thread_id: threadId }, 'COPILOT_DELETE_THREAD_FAILED', signal);
}

export async function listCopilotMessages(client: SupabaseClient, userId: string, threadId: string, limit = 60, signal?: AbortSignal): Promise<CopilotMessage[]> {
  const data = await copilotRpc(client, userId, 'ai_copilot_list_messages', { p_thread_id: threadId, p_limit: limit }, 'COPILOT_LIST_MESSAGES_FAILED', signal);
  return asArray<Record<string, unknown>>(data.messages).map(normalizeMessage);
}

export async function appendCopilotMessage(
  client: SupabaseClient, userId: string, input: {
    threadId: string; role: 'user' | 'assistant'; content: string; attachments?: CopilotAttachment[];
    navActions?: CopilotNavAction[]; proposal?: CopilotProposal | null; proposalStatus?: CopilotProposalStatus | null;
  }, signal?: AbortSignal,
): Promise<CopilotMessage & { threadTitle?: string }> {
  const rec = await copilotRpc(client, userId, 'ai_copilot_append_message', {
    p_thread_id: input.threadId, p_role: input.role, p_content: input.content,
    p_attachments: input.attachments ?? [], p_nav_actions: input.navActions ?? [],
    p_proposal: input.proposal ?? null, p_proposal_status: input.proposal ? (input.proposalStatus ?? 'pending') : null,
  }, 'COPILOT_APPEND_FAILED', signal);
  return { ...normalizeMessage(rec), ...(typeof rec.threadTitle === 'string' ? { threadTitle: rec.threadTitle } : {}) };
}

/** One database transaction per question. Replaying returns the original message IDs. */
export async function appendCopilotReply(
  client: SupabaseClient, userId: string, threadId: string, sourceMessageId: string, answer: CopilotInvokeResult,
): Promise<CopilotMessage[]> {
  return saveReply(client, userId, threadId, sourceMessageId, answer);
}

export function appendCopilotReplyBatch(
  client: SupabaseClient, userId: string, threadId: string, sourceMessageId: string, batchIndex: number, answer: CopilotInvokeResult,
): Promise<CopilotMessage[]> {
  return saveReply(client, userId, threadId, sourceMessageId, answer, batchIndex);
}

async function saveReply(
  client: SupabaseClient, userId: string, threadId: string, sourceMessageId: string, answer: CopilotInvokeResult, batchIndex?: number,
): Promise<CopilotMessage[]> {
  const rpc = batchIndex === undefined ? 'ai_copilot_append_reply' : 'ai_copilot_append_reply_batch';
  const data = await copilotRpc(client, userId, rpc, {
    ...(batchIndex === undefined ? {} : { p_batch_index: batchIndex }),
    p_thread_id: threadId, p_source_message_id: sourceMessageId, p_content: answer.reply,
    p_nav_actions: answer.navActions, p_proposals: answer.proposals,
  }, 'COPILOT_APPEND_FAILED').catch(cause => { throw new Error('COPILOT_APPEND_FAILED', { cause }); });
  const messages = asArray<Record<string, unknown>>(data.messages).map(normalizeMessage);
  if (!messages.length || new Set(messages.map(msg => msg.id)).size !== messages.length
    || messages.some(msg => !msg.id || msg.role !== 'assistant' || msg.threadId !== threadId || msg.sourceMessageId !== sourceMessageId)) {
    throw new Error('COPILOT_APPEND_FAILED');
  }
  return messages;
}

export async function updateCopilotProposalStatus(
  client: SupabaseClient, userId: string, messageId: string,
  proposalStatus: 'executed' | 'dismissed', executedResult: CopilotExecutedResult | null = null, signal?: AbortSignal,
): Promise<{ proposalStatus: CopilotProposalStatus; executedResult: CopilotExecutedResult | null }> {
  const rec = await copilotRpc(client, userId, 'ai_copilot_update_proposal_status', {
    p_message_id: messageId, p_status: proposalStatus, p_executed_result: executedResult,
  }, 'COPILOT_PROPOSAL_STATUS_FAILED', signal);
  if (rec.proposalStatus !== 'executed' && rec.proposalStatus !== 'dismissed') throw new Error('PROPOSAL_CONFLICT');
  return {
    proposalStatus: rec.proposalStatus,
    executedResult: rec.executedResult && typeof rec.executedResult === 'object' ? (rec.executedResult as CopilotExecutedResult) : executedResult,
  };
}

export async function claimCopilotProposalExecution(
  client: SupabaseClient, userId: string, messageId: string, claimToken = randomUuidLower(),
  leaseSeconds = 90, scope?: { teamId?: string | null; eventId?: string | null }, signal?: AbortSignal,
): Promise<CopilotProposalClaimResult> {
  const rec = await copilotRpc(client, userId, 'ai_copilot_claim_proposal_execution', {
    p_message_id: messageId, p_claim_token: claimToken, p_lease_seconds: leaseSeconds,
    p_team_id: scope?.teamId ?? null, p_event_id: scope?.eventId ?? null,
  }, 'COPILOT_PROPOSAL_CLAIM_FAILED', signal);
  if (rec.claimed === true) {
    if (rec.claimToken !== claimToken || rec.operationId !== messageId) throw new Error('PROPOSAL_CONFLICT');
    return { claimed: true, claimToken, operationId: messageId };
  }
  const proposalStatus: CopilotProposalStatus = rec.proposalStatus === 'executed' || rec.proposalStatus === 'dismissed' ? rec.proposalStatus : 'pending';
  if (rec.claimed !== false || (rec.reason === 'already_resolved' ? proposalStatus === 'pending' : rec.reason !== 'in_progress')) {
    throw new Error('PROPOSAL_CONFLICT');
  }
  return {
    claimed: false,
    reason: rec.reason === 'already_resolved' ? 'already_resolved' : 'in_progress',
    proposalStatus,
    executedResult: rec.executedResult && typeof rec.executedResult === 'object' ? (rec.executedResult as CopilotExecutedResult) : null,
  };
}

export async function releaseCopilotProposalClaim(
  client: SupabaseClient, userId: string, messageId: string, claimToken: string, signal?: AbortSignal,
): Promise<void> {
  try {
    await copilotRpc(client, userId, 'ai_copilot_release_proposal_claim', { p_message_id: messageId, p_claim_token: claimToken }, 'COPILOT_PROPOSAL_RELEASE_FAILED', signal);
  } catch { /* Lease expires automatically if release fails on a dropped connection. */ }
}

export async function signCopilotAttachmentUrls(
  client: SupabaseClient, userId: string, paths: readonly string[], signal?: AbortSignal,
): Promise<Map<string, string>> {
  if (paths.length === 0) return new Map();
  const active = signal ?? new AbortController().signal;
  const bearer = await mapRequestBearer(client, userId, active);
  return signManagedMediaPaths(client, COPILOT_IMAGE_BUCKET, paths, 300, active, bearer);
}

export async function downloadCopilotAttachmentFile(
  client: SupabaseClient, userId: string, attachment: CopilotAttachment, signal?: AbortSignal,
): Promise<File> {
  const active = signal ?? new AbortController().signal;
  const bearer = await mapRequestBearer(client, userId, active);
  const blob = await downloadManagedMediaBlob(client, COPILOT_IMAGE_BUCKET, attachment.path, active, bearer);
  return new File([blob], attachment.name || `copilot-image.${EXT_BY_MIME[attachment.mimeType] ?? 'jpg'}`, { type: attachment.mimeType });
}

export async function invokeSokubuyCopilot(
  client: SupabaseClient, userId: string, input: {
    message: string; images?: ReadonlyArray<{ mimeType: CopilotAttachment['mimeType']; dataBase64: string }>;
    history?: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>;
    activeTeamId?: string | null; activeEventId?: string | null; previewEventId?: string | null; locale?: SupportedLocale; skipHallPrefixes?: boolean;
  }, signal?: AbortSignal,
): Promise<CopilotInvokeResult> {
  if ((input.images?.length ?? 0) > COPILOT_MAX_IMAGES) throw new Error('PAYLOAD_TOO_LARGE');
  const active = signal ?? new AbortController().signal;
  const bearer = await mapRequestBearer(client, userId, active);
  return withFieldRequestDeadline(active, async deadline => {
    const { data, error } = await client.functions.invoke('sokubuy-copilot', {
      body: {
        message: input.message,
        ...(typeof input.skipHallPrefixes === 'boolean' ? { skipHallPrefixes: input.skipHallPrefixes } : {}),
        ...(input.images?.length ? { images: input.images.slice(0, COPILOT_MAX_IMAGES) } : {}),
        ...(input.history?.length ? { history: input.history.slice(-10) } : {}),
        ...(input.activeTeamId ? { activeTeamId: input.activeTeamId } : {}),
        ...(input.activeEventId ? { activeEventId: input.activeEventId } : {}),
        ...(input.previewEventId ? { previewEventId: input.previewEventId } : {}),
        ...(input.locale ? { locale: input.locale } : {}),
      },
      headers: { Authorization: bearer },
      signal: deadline,
    });
    deadline.throwIfAborted();
    if (error) {
      const response = (error as { context?: unknown }).context;
      const status = response instanceof Response ? response.status : 0;
      if (status === 413) throw Object.assign(new Error('PAYLOAD_TOO_LARGE'), { status });
      const detail = response instanceof Response ? await response.json().catch(() => null) : null;
      if (status === 429) throw Object.assign(new Error(detail?.error === 'rate_limited' ? 'RATE_LIMITED' : 'QUOTA_EXCEEDED'), { status });
      if (status === 503 && detail?.error === 'quota_refund_pending') throw new Error('REFUND_PENDING');
      if (status === 403) {
        const code = detail?.targetEventAccess === 'unjoined_team_event' ? 'JOIN_REQUIRED'
          : detail?.error === 'team_required' ? 'TEAM_REQUIRED' : 'FORBIDDEN';
        throw Object.assign(new Error(code), { status });
      }
      if (status === 401) throw Object.assign(new Error('UNAUTHORIZED'), { status });
      if (status === 404 || status === 503) throw Object.assign(new Error('UNAVAILABLE'), { status });
      throw Object.assign(new Error('COPILOT_FAILED'), { status });
    }
    const rec = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const proposals = asArray<CopilotProposal>(rec.proposals).filter(p => p?.kind === 'task_batch_proposal' && Array.isArray(p.items));
    if (!proposals.length && rec.proposal && typeof rec.proposal === 'object') proposals.push(rec.proposal as CopilotProposal);
    return {
      reply: typeof rec.reply === 'string' ? rec.reply : '',
      navActions: normalizeNavActions(rec.navActions),
      proposal: proposals[0] ?? null, proposals,
      quota: rec.quota,
    };
  }, 60_000);
}

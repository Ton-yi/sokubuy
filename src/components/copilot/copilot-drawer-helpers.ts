import type { SupabaseClient } from '@supabase/supabase-js';
import type { WorkspaceMessageKey } from '../../i18n/workspace.ts';
import { appendCopilotMessage, type CopilotAttachment, type CopilotMessage } from '../../lib/ai-copilot.ts';

export const QUICK_ASKS = ['copilotQuickAsk1', 'copilotQuickAsk2', 'copilotQuickAsk3'] as const;
export const OTHER_OPEN_LAYERS = 'dialog[open], [role="dialog"][data-open], [role="menu"][data-open]';
export const CHAT_EXT_RE = /\.(?:txt|html?|json)$/i;
export const SEND_ERRORS: Readonly<Record<string, WorkspaceMessageKey>> = {
  QUOTA_EXCEEDED: 'copilotErrQuota',
  FORBIDDEN: 'copilotErrForbidden',
  UNAVAILABLE: 'copilotErrUnavailable',
};

export const matchesMedia = (query: string) => typeof window !== 'undefined' && Boolean(window.matchMedia?.(query).matches);
export const isCompactViewport = () => matchesMedia('(max-width: 859.98px)');
export const hasFinePointer = () => matchesMedia('(hover: hover) and (pointer: fine)');
export const errorCode = (cause: unknown) => (cause instanceof Error ? cause.message : '');

function isLegacyAttachmentLimitError(cause: unknown): boolean {
  const rec = cause as { code?: unknown; message?: unknown } | null;
  if (rec?.code === '23514' || rec?.code === '22023') return true;
  const msg = typeof rec?.message === 'string' ? rec.message : '';
  return /invalid copilot message payload|attachments|check constraint|too many|23514|22023/i.test(msg);
}

/**
 * Persist a user message with up to 8 images, gracefully splitting into 2 rows ONLY when a pre-Wave-H
 * hosted DB rejects > 4 attachments with a CHECK constraint error.
 */
export async function appendCopilotUserMessageCompat(
  client: SupabaseClient,
  userId: string,
  input: { threadId: string; content: string; attachments: CopilotAttachment[] },
): Promise<CopilotMessage & { threadTitle?: string }> {
  try {
    return await appendCopilotMessage(client, userId, { ...input, role: 'user' });
  } catch (cause) {
    if (input.attachments.length <= 4 || !isLegacyAttachmentLimitError(cause)) throw cause;
    const first = await appendCopilotMessage(client, userId, {
      threadId: input.threadId,
      role: 'user',
      content: input.content,
      attachments: input.attachments.slice(0, 4),
    });
    try {
      const overflow = await appendCopilotMessage(client, userId, {
        threadId: input.threadId,
        role: 'user',
        content: '',
        attachments: input.attachments.slice(4),
      });
      return { ...first, attachments: [...first.attachments, ...overflow.attachments] };
    } catch {
      // First row is already persisted; avoid throwing so the caller never duplicates Row 1 on retry.
      return first;
    }
  }
}

/**
 * Resolve source attachments & local files for an assistant proposal message, merging consecutive
 * empty-content user attachment continuation rows written by legacy 4-attachment fallback.
 */
export function resolveProposalSourceContext(
  messages: readonly CopilotMessage[],
  assistantIndex: number,
  localFilesByMessageId: ReadonlyMap<string, File[]>,
): { attachments: CopilotAttachment[]; files: File[] | undefined } {
  const userRun: CopilotMessage[] = [];
  for (let i = assistantIndex - 1; i >= 0; i -= 1) {
    const item = messages[i]!;
    if (item.role !== 'user') {
      if (userRun.length > 0) break;
      continue;
    }
    userRun.unshift(item);
    // Stop once we reach a user message with text (any empty-content rows after it were continuation attachments).
    if (item.content.trim().length > 0) break;
  }
  if (userRun.length === 0) return { attachments: [], files: undefined };
  const attachments = userRun.flatMap(m => m.attachments);
  const files = userRun.flatMap(m => localFilesByMessageId.get(m.id) ?? []);
  return { attachments, files: files.length > 0 ? files : undefined };
}

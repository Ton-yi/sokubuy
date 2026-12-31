import type { SupabaseClient } from '@supabase/supabase-js';
import type { ParsedChatImport } from './copilot-chat-import.ts';
import { COPILOT_MAX_IMAGES } from './copilot-images.ts';
import { isTabularPasteText, TASK_BULK_AI_MAX_IMAGES } from './task-ai-bulk-parse.ts';

export { isTabularPasteText };
export const AI_BULK_HANDOFF_MAX_IMAGES = TASK_BULK_AI_MAX_IMAGES;

export type AiBulkHandoffReason = 'multi_image' | 'many_booths' | 'long_text' | 'tabular_paste' | 'manual';

export type AiBulkHandoffPayload = {
  id: string;
  createdAt: number;
  userId?: string | null;
  source: 'copilot_drawer';
  reason: AiBulkHandoffReason;
  teamId: string | null;
  eventId: string | null;
  text: string;
  files: File[];
  importedChat: ParsedChatImport | null;
  overrideCustomerName: string | null;
};

export type AiBulkHandoffNeed = {
  shouldSuggestHandoff: boolean;
  mustHandoff: boolean;
  reason: AiBulkHandoffReason | null;
  imageCount: number;
  detectedBoothCount: number;
  isTabular: boolean;
};

let pendingPayload: AiBulkHandoffPayload | null = null;
let releasePending: (() => void) | undefined;
let sequence = 0;
type HandoffListener = (payload: AiBulkHandoffPayload) => void;
const stagedListeners = new Set<HandoffListener>();
const consumedListeners = new Set<HandoffListener>();

function emitHandoff(listeners: ReadonlySet<HandoffListener>, payload: AiBulkHandoffPayload): void {
  for (const listener of [...listeners]) {
    try { listener(payload); } catch { /* Listener isolation. */ }
  }
}

export function matchesBulkHandoffScope(
  payload: Pick<AiBulkHandoffPayload, 'userId' | 'teamId' | 'eventId'>,
  scope: { userId?: string | null; teamId: string; eventId: string },
): boolean {
  if (!scope.teamId || !scope.eventId) return false;
  if (payload.userId && (!scope.userId || payload.userId !== scope.userId)) return false;
  if (payload.teamId && payload.teamId !== scope.teamId) return false;
  if (payload.eventId && payload.eventId !== scope.eventId) return false;
  return true;
}

export function subscribeAiBulkHandoff(listener: HandoffListener): () => void {
  stagedListeners.add(listener);
  return () => { stagedListeners.delete(listener); };
}

export function subscribeAiBulkHandoffConsumed(listener: HandoffListener): () => void {
  consumedListeners.add(listener);
  return () => { consumedListeners.delete(listener); };
}

export function detectBulkHandoffNeed(input: {
  text: string;
  imageCount: number;
  detectedBoothCount?: number;
}): AiBulkHandoffNeed {
  const imageCount = Number.isFinite(input.imageCount) ? Math.max(0, Math.floor(input.imageCount)) : 0;
  const rawBoothCount = input.detectedBoothCount ?? 0;
  const detectedBoothCount = Number.isFinite(rawBoothCount) ? Math.max(0, Math.floor(rawBoothCount)) : 0;
  const charCount = input.text.trim().length;
  const isTabular = isTabularPasteText(input.text);
  const mustHandoff = imageCount > COPILOT_MAX_IMAGES;
  const reason: AiBulkHandoffReason | null = imageCount > 3
    ? 'multi_image'
    : isTabular
      ? 'tabular_paste'
      : detectedBoothCount >= 4
        ? 'many_booths'
        : charCount >= 800
          ? 'long_text'
          : null;
  return {
    shouldSuggestHandoff: reason !== null,
    mustHandoff,
    reason,
    imageCount,
    detectedBoothCount,
    isTabular,
  };
}

export function stageAiBulkHandoff(
  input: Omit<AiBulkHandoffPayload, 'id' | 'createdAt'>,
  auth?: Pick<SupabaseClient['auth'], 'onAuthStateChange'>,
): AiBulkHandoffPayload {
  const overrideCustomerName = typeof input.overrideCustomerName === 'string' && input.overrideCustomerName.trim()
    ? input.overrideCustomerName.trim().slice(0, 80)
    : null;
  const payload: AiBulkHandoffPayload = {
    ...input,
    overrideCustomerName,
    files: input.files.slice(0, AI_BULK_HANDOFF_MAX_IMAGES),
    id: `handoff-${Date.now()}-${++sequence}`,
    createdAt: Date.now(),
  };
  clearAiBulkHandoff();
  pendingPayload = payload;
  if (auth && payload.userId) {
    // Keep files across a route change, but release them on account changes or abandoned navigation.
    const { id, userId } = payload;
    const discard = () => { if (pendingPayload?.id === id) clearAiBulkHandoff(); };
    const { data: { subscription } } = auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || session?.user.id !== userId) discard();
    });
    const timeout = setTimeout(discard, 120_000);
    releasePending = () => { clearTimeout(timeout); subscription.unsubscribe(); };
  }
  emitHandoff(stagedListeners, payload);
  return payload;
}

export function peekAiBulkHandoff(): AiBulkHandoffPayload | null {
  return pendingPayload;
}

export function consumeAiBulkHandoff(expectedId?: string): AiBulkHandoffPayload | null {
  if (!pendingPayload) return null;
  if (expectedId !== undefined && pendingPayload.id !== expectedId) return null;
  const current = pendingPayload;
  clearAiBulkHandoff();
  emitHandoff(consumedListeners, current);
  return current;
}

export function clearAiBulkHandoff(): void {
  pendingPayload = null;
  releasePending?.();
  releasePending = undefined;
}

import type { FieldChatBoothPick } from './field-chat-booths.ts';
import type { FieldChatMessage, FieldChatReferenceKind, FieldChatSend } from './field-chat.ts';
import type { FieldMarkTarget } from './field-marks.ts';
import { OutboxRepository } from './outbox.ts';

export type ChatImageDraft = {
  composer: { text: string; picks: readonly FieldChatBoothPick[] };
  selected: { kind: 'user' | 'hall' | 'all'; id: string; label: string; venueName?: string }[];
  kind: FieldChatMessage['kind'];
  task: { id: string; label: string; referenceKind?: FieldChatReferenceKind; eventDay?: string | null } | null;
  mark?: FieldMarkTarget;
};
export type ChatImageJob = {
  id: string; scope: string; createdAt: number; eventDay?: string | null; input: FieldChatSend & { roomId: string };
  draft?: ChatImageDraft; prepared: boolean; state: 'queued' | 'failed';
  error?: string; editable?: boolean; uncertain?: boolean; owner?: string; leaseUntil?: number;
};
export const chatImageLeaseMs = 45_000;
export const chatStore = new OutboxRepository();

export function listChatImageJobs(scope: string) {
  return chatStore.chatImages.where('scope').equals(scope).sortBy('createdAt');
}

export function claimChatImageJob(scope: string, owner: string) {
  return chatStore.transaction('rw', chatStore.chatImages, async () => {
    const now = Date.now();
    const entry = (await listChatImageJobs(scope)).find(job => job.state === 'queued' && (!job.owner || (job.leaseUntil ?? 0) <= now));
    if (!entry) return;
    await chatStore.chatImages.update(entry.id, { owner, leaseUntil: now + chatImageLeaseMs });
    return entry;
  });
}

export function updateOwnedChatImage(job: ChatImageJob, owner: string, changes?: Partial<ChatImageJob>) {
  return chatStore.transaction('rw', chatStore.chatImages, async () => {
    const current = await chatStore.chatImages.get(job.id);
    if (current?.scope !== job.scope || current.owner !== owner) return false;
    if (changes) await chatStore.chatImages.update(job.id, changes);
    else await chatStore.chatImages.delete(job.id);
    return true;
  });
}

export function updateFailedChatImage(scope: string, id: string, mode: 'retry' | 'discard') {
  return chatStore.transaction('rw', chatStore.chatImages, async () => {
    const job = await chatStore.chatImages.get(id);
    if (job?.scope !== scope || job.state !== 'failed') return false;
    if (mode === 'retry') await chatStore.chatImages.update(id, { state: 'queued', error: undefined, editable: undefined });
    else await chatStore.chatImages.delete(id);
    return true;
  });
}

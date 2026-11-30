import { liveQuery } from 'dexie';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FieldChatError, prepareFieldChatImages, sendFieldChatMessage, type FieldChatMessage, type FieldChatScope, type FieldChatSend } from '../lib/field-chat.ts';
import { chatImageLeaseMs, chatStore, claimChatImageJob, listChatImageJobs, updateFailedChatImage, updateOwnedChatImage,
  type ChatImageDraft, type ChatImageJob } from '../lib/field-chat-image-outbox.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { operationId } from '../lib/id.ts';

export type ChatImageOutbox = ReturnType<typeof useFieldChatImageOutbox>;
class ReplacedChatDraftError extends Error {}
const storageError = '本机未能保存聊天草稿，请检查设备可用空间后重试。';

export function useFieldChatImageOutbox(client: SupabaseClient, { userId, teamId, eventId }: FieldChatScope, projectRef: string) {
  const scope = JSON.stringify([projectRef, userId, teamId, eventId]);
  const receipts = useMemo(() => new EventTarget(), [scope]);
  const [view, setView] = useState<{ scope: string; entries: ChatImageJob[] }>();
  const entries = view?.scope === scope ? view.entries : [];

  useEffect(() => {
    const lifetime = new AbortController();
    const signal = lifetime.signal;
    const owner = operationId();
    const online = () => navigator.onLine !== false;
    let working = false;
    let wakeAgain = false;
    async function pump() {
      if (signal.aborted || !online()) return;
      if (working) { wakeAgain = true; return; }
      working = true;
      try {
        while (!signal.aborted && online()) {
          const job = await claimChatImageJob(scope, owner);
          if (!job) break;
          const pulse = window.setInterval(() => {
            void updateOwnedChatImage(job, owner, { leaseUntil: Date.now() + chatImageLeaseMs }).catch(() => {});
          }, chatImageLeaseMs / 3);
          let posting = false;
          try {
            signal.throwIfAborted();
            let input = job.input;
            if (!job.prepared) {
              const files = await prepareFieldChatImages(input.files ?? [], signal, { hd: input.hdImages });
              input = { ...input, files };
              signal.throwIfAborted();
              // Persist exact encoded bytes before any upload. Receipts and Storage paths stay identical on replay.
              if (!await updateOwnedChatImage(job, owner, { input, prepared: true })) continue;
            }
            posting = true;
            const message = await withFieldRequestDeadline(signal, deadline => sendFieldChatMessage(client, input, deadline), 90_000);
            signal.throwIfAborted();
            await updateOwnedChatImage(job, owner);
            receipts.dispatchEvent(new CustomEvent<FieldChatMessage>('sent', { detail: message }));
          } catch (cause) {
            if (signal.aborted) {
              await updateOwnedChatImage(job, owner, { owner: undefined, leaseUntil: undefined });
            } else {
              const definite = !posting || cause instanceof FieldChatError && cause.rejected;
              await updateOwnedChatImage(job, owner, { state: 'failed', owner: undefined, leaseUntil: undefined,
                editable: !job.uncertain && definite, uncertain: job.uncertain || !definite,
                error: cause instanceof Error ? cause.message : '发送未确认，可以重试同一条消息。' });
            }
          } finally { window.clearInterval(pulse); }
        }
      } catch { /* A later online or storage event retries transient local-store errors. */ }
      finally {
        working = false;
        if (wakeAgain) { wakeAgain = false; void pump(); }
      }
    }
    const subscription = liveQuery(() => listChatImageJobs(scope)).subscribe({
      next(entries) { if (!signal.aborted) { setView({ scope, entries }); void pump(); } },
      error() { /* An enqueue failure is reported directly while the editable draft is still present. */ },
    });
    const auth = client.auth.onAuthStateChange((_event, session) => {
      if (!session || session.user.id !== userId) lifetime.abort();
    });
    async function reconnect() {
      try {
        await chatStore.transaction('rw', chatStore.chatImages, async () => {
          const jobs = await listChatImageJobs(scope);
          for (const job of jobs) if (job.state === 'failed' && job.uncertain) {
            await chatStore.chatImages.update(job.id, { state: 'queued', error: undefined });
          }
        });
      } catch { /* A storage failure can still be retried from the room. */ }
      void pump();
    }
    const timer = window.setInterval(() => void pump(), 8_000);
    window.addEventListener('online', reconnect);
    return () => {
      lifetime.abort(); subscription.unsubscribe(); auth.data.subscription.unsubscribe();
      window.clearInterval(timer); window.removeEventListener('online', reconnect);
    };
  }, [client, receipts, scope, userId]);

  const enqueue = useCallback(async (input: FieldChatSend, draft?: ChatImageDraft, replacing?: string, eventDay?: string | null) => {
    if (!input.roomId || (!input.files?.length && !replacing) || input.userId !== userId || input.teamId !== teamId || input.eventId !== eventId) {
      throw new Error('聊天室已变化，请重新选择图片。');
    }
    try {
      const roomId = input.roomId;
      await chatStore.transaction('rw', chatStore.chatImages, async () => {
        if (replacing) {
          const old = await chatStore.chatImages.get(replacing);
          if (old?.scope !== scope || old.input.roomId !== roomId || old.state !== 'failed' || !old.editable) {
            throw new ReplacedChatDraftError('这条草稿已经更新，请返回聊天室核对。');
          }
          await chatStore.chatImages.delete(replacing);
        }
        await chatStore.chatImages.add({ id: input.operationId, scope, createdAt: Date.now(), eventDay, input: { ...input, roomId }, draft,
          prepared: !input.files?.length, state: 'queued' });
      });
    } catch (error) { throw error instanceof ReplacedChatDraftError ? error : new Error(storageError); }
  }, [scope, teamId, eventId, userId]);

  const change = useCallback(async (id: string, mode: 'retry' | 'discard') => {
    try { return await updateFailedChatImage(scope, id, mode); }
    catch { throw new Error(storageError); }
  }, [scope]);
  const acknowledge = useCallback((roomId: string, messages: readonly FieldChatMessage[]) => {
    const delivered = messages.filter(message => message.authorId === userId && message.roomId === roomId).map(message => message.id);
    if (!delivered.length) return;
    void chatStore.transaction('rw', chatStore.chatImages, async () => {
      const rows = await chatStore.chatImages.bulkGet(delivered);
      await chatStore.chatImages.bulkDelete(rows.flatMap(row => row?.scope === scope && row.input.roomId === roomId ? [row.id] : []));
    }).catch(() => {});
  }, [scope, userId]);
  return { entries, enqueue, change, acknowledge, receipts };
}

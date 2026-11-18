import type { SupabaseClient } from '@supabase/supabase-js';
import { prepareFieldChatImages } from './field-chat.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { FieldTaskCommentError, writeFieldTaskComment, type FieldTaskComment, type FieldTaskCommentScope, type FieldTaskCommentWrite } from './field-task-comments.ts';
import { OutboxRepository } from './outbox.ts';
import { cloudConfig } from './supabase.ts';

type EventScope = Omit<FieldTaskCommentScope, 'taskId'>;
export type CommentImageJob = {
  id: string;
  scope: string;
  target: FieldTaskCommentScope;
  draft: FieldTaskCommentWrite;
  prepared?: readonly File[];
  failure?: string;
  editable?: boolean;
  uncertain?: boolean;
  createdAt: number;
};
export const fieldCommentImageSent = 'stallrun:comment-image-sent';
export type FieldCommentImageSent = { scope: string; comment: FieldTaskComment };
const outbox = new OutboxRepository();
const sending = new Set<string>();
export const commentImageScope = ({ teamId, eventId, userId }: EventScope) =>
  JSON.stringify([cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local', teamId, eventId, userId]);

export function listCommentImages(scope: string) {
  return outbox.commentImages.where('scope').equals(scope).sortBy('createdAt');
}

export function addCommentImage(target: FieldTaskCommentScope, draft: FieldTaskCommentWrite) {
  return outbox.commentImages.add({ id: draft.operationId, scope: commentImageScope(target), target, draft, createdAt: Date.now() });
}

function updateFailedCommentImage(job: CommentImageJob, mode: 'retry' | 'retrieve') {
  return outbox.transaction('rw', outbox.commentImages, async () => {
    const current = await outbox.commentImages.get(job.id);
    if (current?.scope !== job.scope || !current.failure) return false;
    if (mode === 'retry') await outbox.commentImages.update(job.id, { failure: undefined, editable: undefined });
    else {
      if (!current.editable) return false;
      await outbox.commentImages.delete(job.id);
    }
    return true;
  });
}

export const retryCommentImage = (job: CommentImageJob) => updateFailedCommentImage(job, 'retry');
export const retrieveCommentImage = (job: CommentImageJob) => updateFailedCommentImage(job, 'retrieve');

export async function sendCommentImage(client: SupabaseClient, job: CommentImageJob, lifetime: AbortSignal) {
  if (job.failure || sending.has(job.id)) return;
  sending.add(job.id);
  let posting = false;
  try {
    // Persist the exact bytes before contacting the server. This also gives a
    // concurrent tab or retry the same hashes and operation receipt.
    let files = job.prepared;
    if (!files) {
      const prepared = await withFieldRequestDeadline(lifetime, signal => prepareFieldChatImages(job.draft.files, signal), 30_000);
      files = await outbox.transaction('rw', outbox.commentImages, async () => {
        const current = await outbox.commentImages.get(job.id);
        if (!current || current.failure) return;
        if (current.prepared) return current.prepared;
        await outbox.commentImages.update(job.id, { prepared });
        return prepared;
      });
    }
    if (!files) return;
    posting = true;
    const comment = await withFieldRequestDeadline(lifetime, signal =>
      writeFieldTaskComment(client, job.target, { ...job.draft, files }, signal), 75_000);
    await outbox.commentImages.delete(job.id);
    window.dispatchEvent(new CustomEvent<FieldCommentImageSent>(fieldCommentImageSent, { detail: { scope: job.scope, comment } }));
  } catch (cause) {
    if (!lifetime.aborted) {
      const definite = !posting || (cause instanceof FieldTaskCommentError && cause.rejected);
      await outbox.commentImages.update(job.id, {
        failure: cause instanceof Error ? cause.message : '评论图片发送尚未确认，可重试。',
        editable: !job.uncertain && definite, uncertain: Boolean(job.uncertain || !definite),
      });
    }
  } finally { sending.delete(job.id); }
}

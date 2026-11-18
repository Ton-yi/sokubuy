import { liveQuery } from 'dexie';
import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { commentImageScope, listCommentImages, sendCommentImage, type CommentImageJob } from '../lib/field-comment-image-outbox.ts';
import type { FieldTaskCommentScope } from '../lib/field-task-comments.ts';

export function useFieldCommentImages(client: SupabaseClient, target: Omit<FieldTaskCommentScope, 'taskId'>, enabled = true) {
  const scope = commentImageScope(target);
  const [state, setState] = useState<{ scope: string; jobs: CommentImageJob[] }>();
  useEffect(() => {
    if (!enabled) return;
    const lifetime = new AbortController();
    let jobs: CommentImageJob[] = [];
    function pump() {
      if (!navigator.onLine || lifetime.signal.aborted) return;
      const targets = new Set<string>();
      for (const job of jobs) {
        if (targets.size >= 2) break;
        if (job.failure || targets.has(job.target.taskId)) continue;
        targets.add(job.target.taskId);
        void sendCommentImage(client, job, lifetime.signal).catch(() => { /* Local storage errors surface at enqueue/retry. */ });
      }
    }
    const subscription = liveQuery(() => listCommentImages(scope)).subscribe({
      next: next => { jobs = next; setState({ scope, jobs }); pump(); },
      error: () => setState(undefined),
    });
    const auth = client.auth.onAuthStateChange?.((_event, session) => {
      if (!session || session.user.id !== target.userId) lifetime.abort();
    });
    window.addEventListener('online', pump);
    document.addEventListener('visibilitychange', pump);
    const interval = window.setInterval(pump, 8000);
    return () => {
      lifetime.abort();
      subscription.unsubscribe();
      auth?.data.subscription.unsubscribe();
      window.removeEventListener('online', pump);
      document.removeEventListener('visibilitychange', pump);
      window.clearInterval(interval);
    };
  }, [client, scope, enabled, target.userId]);
  return enabled && state?.scope === scope ? state.jobs : [];
}

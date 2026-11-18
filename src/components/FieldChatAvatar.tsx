import { useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { accountAvatarBucket, accountAvatarPath, checkAccountAvatar } from '../lib/account-profile.ts';
import type { FieldChatScope } from '../lib/field-chat.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import './field-chat-avatar.css';

type AvatarScope = FieldChatScope & { roomId: string };
type AvatarPath = { authorId: string; path: string };

const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const emptyAvatars: ReadonlyMap<string, string> = new Map();

async function avatarBearer(client: SupabaseClient, userId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const { data, error } = await client.auth.getSession();
  signal.throwIfAborted();
  const session = data.session;
  if (error || session?.user.id !== userId || session.user.is_anonymous === true || !session.access_token) {
    throw new Error('无法核对聊天头像的登录状态。');
  }
  return `Bearer ${session.access_token}`;
}

async function loadChatAvatarPaths(client: SupabaseClient, scope: AvatarScope, authors: string[], signal: AbortSignal) {
  const bearer = await avatarBearer(client, scope.userId, signal);
  const { data, error } = await client.rpc('list_field_chat_author_avatars', {
    p_team_id: scope.teamId, p_event_id: scope.eventId, p_room_id: scope.roomId, p_author_ids: authors,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  signal.throwIfAborted();
  if (error || !Array.isArray(data)) throw new Error('暂时无法读取聊天头像。');
  const paths: AvatarPath[] = [];
  const remaining = new Set(authors);
  for (const value of data) {
    if (!value || typeof value.authorId !== 'string' || !remaining.delete(value.authorId)) continue;
    const path = accountAvatarPath({ id: value.authorId, user_metadata: { avatar_storage_path: value.path } });
    if (path) paths.push({ authorId: value.authorId, path });
  }
  return paths;
}

async function loadChatAvatar(client: SupabaseClient, path: string, bearer: string, signal: AbortSignal) {
  const { data, error } = await client.storage.from(accountAvatarBucket).setHeader('Authorization', bearer)
    .download(path, {}, { signal, cache: 'no-store' });
  if (error || !data) throw new Error('暂时无法读取聊天头像。');
  checkAccountAvatar(data);
  return data;
}

export function useFieldChatAvatarUrls(client: SupabaseClient, scope: AvatarScope, authorIds: readonly string[]) {
  const { teamId, eventId, userId, roomId } = scope;
  const authorsKey = [...new Set(authorIds.filter(id => validId.test(id)))].sort().join(',');
  const cache = useMemo(() => ({
    request: null as AbortController | null,
    requested: new Set<string>(),
    urls: new Map<string, string>(),
  }), [client, teamId, eventId, userId, roomId]);
  const [display, setDisplay] = useState<{ cache: typeof cache; urls: ReadonlyMap<string, string> }>();

  useEffect(() => {
    const request = new AbortController();
    cache.request = request;
    return () => {
      request.abort();
      for (const url of cache.urls.values()) URL.revokeObjectURL(url);
      cache.urls.clear();
      cache.requested.clear();
    };
  }, [cache]);

  useEffect(() => {
    const signal = cache.request?.signal;
    if (!signal || !authorsKey) return;

    async function load(missing: string[], signal: AbortSignal) {
      try {
        const paths = await loadChatAvatarPaths(client, { teamId, eventId, userId, roomId }, missing, signal);
        if (!paths.length) return;
        const bearer = await avatarBearer(client, userId, signal);
        for (let index = 0; index < paths.length; index += 4) {
          const chunk = paths.slice(index, index + 4);
          const downloads = await Promise.allSettled(chunk.map(item => loadChatAvatar(client, item.path, bearer, signal)));
          await avatarBearer(client, userId, signal);
          downloads.forEach((download, offset) => {
            const author = chunk[offset].authorId;
            if (download.status === 'fulfilled') cache.urls.set(author, URL.createObjectURL(download.value));
            else cache.requested.delete(author);
          });
          setDisplay({ cache, urls: new Map(cache.urls) });
        }
      } catch {
        if (!signal.aborted) for (const id of missing) {
          if (!cache.urls.has(id)) cache.requested.delete(id);
        }
      }
    }

    function loadMissing() {
      if (!signal || signal.aborted) return;
      const pending = authorsKey.split(',').filter(id => !cache.requested.has(id));
      for (const id of pending) cache.requested.add(id);
      for (let index = 0; index < pending.length; index += 50) {
        void load(pending.slice(index, index + 50), signal);
      }
    }

    loadMissing();
    window.addEventListener('online', loadMissing);
    return () => window.removeEventListener('online', loadMissing);
  }, [authorsKey, cache, client, teamId, eventId, userId, roomId]);

  return display?.cache === cache ? display.urls : emptyAvatars;
}

export default function FieldChatAvatar({ url, authorName, onMention, onMentionRelease }: {
  url?: string; authorName: string; onMention?: (focus: boolean) => boolean; onMentionRelease?: () => void;
}) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const touchPointer = useRef<number | undefined>(undefined);
  const focusOnRelease = useRef<number | undefined>(undefined);
  const gesture = useFieldGesture({
    onHold: onMention && (() => {
      const isTouch = touchPointer.current !== undefined;
      if (onMention(!isTouch) && isTouch) focusOnRelease.current = touchPointer.current;
    }),
  });
  const image = url && url !== failedUrl
    ? <img src={url} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailedUrl(url)} />
    : Array.from(authorName.trim())[0] ?? '？';
  if (!onMention) return <span className="field-chat-avatar" aria-hidden="true">{image}</span>;

  return <button type="button" className="field-chat-avatar" aria-label={`提及 ${authorName}`} title={`长按提及 ${authorName}`} {...gesture}
    onMouseDown={event => event.preventDefault()}
    onPointerDown={event => {
      if (event.isPrimary && event.button === 0) {
        touchPointer.current = event.pointerType === 'touch' ? event.pointerId : undefined;
        focusOnRelease.current = undefined;
      }
      gesture.onPointerDown?.(event);
    }} onPointerUp={event => {
      const shouldFocus = focusOnRelease.current === event.pointerId;
      if (shouldFocus) focusOnRelease.current = undefined;
      gesture.onPointerUp?.(event);
      // Insert at the hold threshold, then let the trusted touch release open the keyboard.
      if (shouldFocus) onMentionRelease?.();
    }} onPointerCancel={event => {
      if (focusOnRelease.current === event.pointerId) focusOnRelease.current = undefined;
      gesture.onPointerCancel?.(event);
    }} onClick={event => {
      gesture.onClick?.(event);
      if (event.detail === 0) onMention(true);
    }}>{image}</button>;
}

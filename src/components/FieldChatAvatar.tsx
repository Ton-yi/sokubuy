import { downloadManagedMediaBlob } from '../lib/media-storage.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  accountAvatarBucket,
  accountAvatarPath,
  checkAccountAvatar,
  isSafeExternalAvatarUrl,
} from '../lib/account-profile.ts';
import type { FieldChatScope } from '../lib/field-chat.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import { getLocale } from '../i18n/index.ts';
import { getFieldDeepTranslator, useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-chat-avatar.css';

type AvatarScope = FieldChatScope & { roomId: string };
type ChatAvatarEntry = { authorId: string; path: string | null; fallbackUrl: string | null };

const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const emptyAvatars: ReadonlyMap<string, string> = new Map();

async function avatarBearer(client: SupabaseClient, userId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const { data, error } = await client.auth.getSession();
  signal.throwIfAborted();
  const session = data.session;
  if (error || session?.user.id !== userId || session.user.is_anonymous === true || !session.access_token) {
    throw new Error(getFieldDeepTranslator(getLocale())('avatarAuthError'));
  }
  return `Bearer ${session.access_token}`;
}

async function loadChatAvatarEntries(client: SupabaseClient, scope: AvatarScope, authors: string[], signal: AbortSignal) {
  const bearer = await avatarBearer(client, scope.userId, signal);
  const { data, error } = await client.rpc('list_field_chat_author_avatars', {
    p_team_id: scope.teamId, p_event_id: scope.eventId, p_room_id: scope.roomId, p_author_ids: authors,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  signal.throwIfAborted();
  if (error || !Array.isArray(data)) throw new Error(getFieldDeepTranslator(getLocale())('avatarLoadError'));
  const entries: ChatAvatarEntry[] = [];
  const remaining = new Set(authors);
  for (const value of data) {
    if (!value || typeof value.authorId !== 'string' || !remaining.delete(value.authorId)) continue;
    const path = accountAvatarPath({ id: value.authorId, user_metadata: { avatar_storage_path: value.path } }) ?? null;
    const fallbackUrl = !path && isSafeExternalAvatarUrl(value.fallbackUrl) ? value.fallbackUrl.trim() : null;
    if (path || fallbackUrl) entries.push({ authorId: value.authorId, path, fallbackUrl });
  }
  return entries;
}

async function loadChatAvatar(client: SupabaseClient, path: string, bearer: string, signal: AbortSignal) {
  const data = await downloadManagedMediaBlob(client, accountAvatarBucket, path, signal, bearer);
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
    objectUrls: new Set<string>(),
  }), [client, teamId, eventId, userId, roomId]);
  const [display, setDisplay] = useState<{ cache: typeof cache; urls: ReadonlyMap<string, string> }>();

  useEffect(() => {
    const request = new AbortController();
    cache.request = request;
    return () => {
      request.abort();
      for (const url of cache.objectUrls) URL.revokeObjectURL(url);
      cache.objectUrls.clear();
      cache.urls.clear();
      cache.requested.clear();
    };
  }, [cache]);

  useEffect(() => {
    const signal = cache.request?.signal;
    if (!signal || !authorsKey) return;

    async function load(missing: string[], activeSignal: AbortSignal) {
      try {
        const entries = await loadChatAvatarEntries(client, { teamId, eventId, userId, roomId }, missing, activeSignal);
        if (!entries.length) return;
        let dirty = false;
        const downloadable = entries.filter(item => Boolean(item.path));
        for (const item of entries) {
          if (!item.path && item.fallbackUrl) {
            cache.urls.set(item.authorId, item.fallbackUrl);
            dirty = true;
          }
        }
        if (dirty) setDisplay({ cache, urls: new Map(cache.urls) });
        if (!downloadable.length) return;

        const bearer = await avatarBearer(client, userId, activeSignal);
        for (let index = 0; index < downloadable.length; index += 4) {
          const chunk = downloadable.slice(index, index + 4);
          const downloads = await Promise.allSettled(chunk.map(item => loadChatAvatar(client, item.path!, bearer, activeSignal)));
          await avatarBearer(client, userId, activeSignal);
          downloads.forEach((download, offset) => {
            const author = chunk[offset].authorId;
            if (download.status === 'fulfilled') {
              const previous = cache.urls.get(author);
              if (previous && cache.objectUrls.has(previous)) {
                URL.revokeObjectURL(previous);
                cache.objectUrls.delete(previous);
              }
              const objectUrl = URL.createObjectURL(download.value);
              cache.objectUrls.add(objectUrl);
              cache.urls.set(author, objectUrl);
            } else {
              cache.requested.delete(author);
            }
          });
          setDisplay({ cache, urls: new Map(cache.urls) });
        }
      } catch {
        if (!activeSignal.aborted) for (const id of missing) {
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

export default function FieldChatAvatar({ url, authorName, onOpenProfile, onMention, onMentionRelease }: {
  url?: string;
  authorName: string;
  onOpenProfile?: () => void;
  onMention?: (focus: boolean) => boolean;
  onMentionRelease?: () => void;
}) {
  const { t } = useFieldDeepMessages();
  const [failedUrl, setFailedUrl] = useState<string>();
  const touchPointer = useRef<number | undefined>(undefined);
  const focusOnRelease = useRef<number | undefined>(undefined);
  const gesture = useFieldGesture({
    onSingle: onOpenProfile,
    onDouble: onMention && (() => {
      onMention(true);
    }),
    onHold: onMention && (() => {
      const isTouch = touchPointer.current !== undefined;
      if (onMention(!isTouch) && isTouch) focusOnRelease.current = touchPointer.current;
    }),
  });
  const image = url && url !== failedUrl
    ? <img src={url} alt="" loading="lazy" decoding="async" draggable={false} referrerPolicy="no-referrer" onError={() => setFailedUrl(url)} />
    : Array.from(authorName.trim())[0] ?? '？';
  if (!onOpenProfile && !onMention) return <span className="field-chat-avatar" aria-hidden="true">{image}</span>;

  const ariaLabel = onOpenProfile && onMention
    ? t('avatarProfileAndMentionAria', { name: authorName })
    : onOpenProfile
      ? t('avatarProfileAria', { name: authorName })
      : t('avatarMentionAria', { name: authorName });
  const title = onOpenProfile && onMention
    ? t('avatarProfileAndMentionTitle', { name: authorName })
    : onOpenProfile
      ? t('avatarProfileTitle', { name: authorName })
      : t('avatarMentionTitle', { name: authorName });

  return <button type="button" className="field-chat-avatar" aria-label={ariaLabel} title={title} {...gesture}
    onMouseDown={event => { if (onMention) event.preventDefault(); }}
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
      if (event.detail === 0 && !onOpenProfile) onMention?.(true);
    }}>{image}</button>;
}

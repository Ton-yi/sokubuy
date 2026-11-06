import { useEffect, useState } from 'react';
import { liveQuery } from 'dexie';
import { operationId } from './id.ts';
import { readMapDraftLastSavedAt } from './map-drafts.ts';

export type MapWorkspaceActor = { id: string; name: string };
export type MapWorkspaceEditor = MapWorkspaceActor & {
  isCurrentUser: boolean;
  sessionCount?: number;
  lastEditedAt?: string;
};

type Options = {
  scope: string;
  draftId?: string;
  enabled: boolean;
  actor?: MapWorkspaceActor;
  lastCloudSave?: string;
};
type PresenceMessage = { type: 'join' | 'pulse' | 'leave'; session: string };

const heartbeatMs = 8_000;
const presenceTimeoutMs = 25_000;

function readPresenceMessage(value: unknown): PresenceMessage | undefined {
  if (!value || typeof value !== 'object' || !('type' in value) || !('session' in value)) return;
  if ((value.type === 'join' || value.type === 'pulse' || value.type === 'leave') &&
    typeof value.session === 'string' && /^[a-f0-9-]{36}$/.test(value.session)) {
    return { type: value.type, session: value.session };
  }
}

/** Each browser tab for this account and draft represents the same actor. */
export function useMapWorkspaceCollaboration({ scope, draftId, enabled, actor, lastCloudSave }: Options) {
  const key = draftId ? `stallrun-map-editor:${JSON.stringify([scope, draftId])}` : undefined;
  const [presence, setPresence] = useState<{ key: string; sessionCount: number }>();
  const [history, setHistory] = useState<{ key: string; lastEditedAt?: string }>();

  useEffect(() => {
    if (!key || !draftId || !enabled) return;
    const subscription = liveQuery(() => readMapDraftLastSavedAt(scope, draftId)).subscribe({
      next: lastEditedAt => setHistory({ key, lastEditedAt }),
      error: () => setHistory({ key }),
    });
    return () => subscription.unsubscribe();
  }, [key, draftId, scope, enabled]);

  useEffect(() => {
    if (!key || !enabled) return;
    const channelKey = key;
    setPresence({ key: channelKey, sessionCount: 1 });
    if (typeof BroadcastChannel === 'undefined') return;

    let channel: BroadcastChannel;
    try {
      channel = new BroadcastChannel(channelKey);
    } catch {
      return;
    }

    const session = operationId();
    const peers = new Map<string, number>();
    function announce(type: PresenceMessage['type']) {
      channel.postMessage({ type, session } satisfies PresenceMessage);
    }
    function updatePresence() {
      const expiresBefore = Date.now() - presenceTimeoutMs;
      for (const [peer, lastSeen] of peers) {
        if (lastSeen <= expiresBefore) peers.delete(peer);
      }
      const sessionCount = 1 + peers.size;
      setPresence(previous => previous?.key === channelKey && previous.sessionCount === sessionCount ? previous : { key: channelKey, sessionCount });
    }
    channel.onmessage = ({ data }) => {
      const message = readPresenceMessage(data);
      if (!message || message.session === session) return;
      if (message.type === 'leave') peers.delete(message.session);
      else peers.set(message.session, Date.now());
      if (message.type === 'join') announce('pulse');
      updatePresence();
    };
    const onShow = () => announce('join');
    const onHide = () => announce('leave');
    window.addEventListener('pageshow', onShow);
    window.addEventListener('pagehide', onHide);
    window.addEventListener('focus', onShow);
    announce('join');
    const heartbeat = window.setInterval(() => {
      announce('pulse');
      updatePresence();
    }, heartbeatMs);
    return () => {
      window.clearInterval(heartbeat);
      window.removeEventListener('pageshow', onShow);
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('focus', onShow);
      announce('leave');
      channel.close();
    };
  }, [key, enabled]);

  const self = { id: actor?.id || 'local-editor', name: actor?.name.trim() || '你', isCurrentUser: true };
  const activeEditors: MapWorkspaceEditor[] = enabled && key ? [{
    ...self, sessionCount: presence?.key === key ? presence.sessionCount : 1,
  }] : [];
  const lastEditedAt = enabled && key ? lastCloudSave ?? (history?.key === key ? history.lastEditedAt : undefined) : undefined;
  const previousEditors: MapWorkspaceEditor[] = lastEditedAt ? [{ ...self, lastEditedAt }] : [];
  return { activeEditors, previousEditors };
}

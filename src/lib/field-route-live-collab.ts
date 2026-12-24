/**
 * Cross-device millisecond live route collaboration via Supabase Realtime Broadcast (Wave C5).
 *
 * Design invariants:
 * - Zero SQL migrations & zero database disk writes while dragging/reordering.
 * - Channel naming: `field-route-collab:<eventId>:<routeId>`.
 * - Outbound trailing 60 ms throttle coalesces drag bursts while guaranteeing the final stop order is sent.
 * - Monotonic per-sender `seq` + `senderTabId` anti-echo / anti-reorder filter prevents stale overwrites.
 * - Gracefully degrades to a silent no-op in rehearsal, offline, or non-Realtime environments.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { FieldRouteStop } from './field-route.ts';
import { operationId } from './id.ts';

export const ROUTE_COLLAB_BROADCAST_EVENT = 'route_draft_order';
export const ROUTE_COLLAB_THROTTLE_MS = 60;
export const ROUTE_COLLAB_IDLE_TIMEOUT_MS = 12_000;

export interface FieldRouteCollabStopRef {
  boothId: string;
  boothCode: string;
}

export interface FieldRouteCollabPayload {
  senderTabId: string;
  senderUserId: string;
  senderName?: string;
  seq: number;
  routeId: string;
  mapId: string;
  orderedBoothIds: readonly string[];
  stops?: readonly FieldRouteCollabStopRef[];
  /** Explicit signal that the sender abandoned or finished their local draft preview. */
  cleared?: boolean;
  updatedAt: number;
}

export function fieldRouteCollabChannelName(eventId: string, routeId: string): string {
  return `field-route-collab:${eventId}:${routeId}`;
}

export function isValidCollabPayload(raw: unknown): raw is FieldRouteCollabPayload {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Partial<FieldRouteCollabPayload>;
  if (typeof candidate.senderTabId !== 'string' || !candidate.senderTabId) return false;
  if (typeof candidate.senderUserId !== 'string') return false;
  if (typeof candidate.seq !== 'number' || !Number.isInteger(candidate.seq) || candidate.seq <= 0) return false;
  if (typeof candidate.routeId !== 'string' || !candidate.routeId) return false;
  if (typeof candidate.mapId !== 'string' || !candidate.mapId) return false;
  if (!Array.isArray(candidate.orderedBoothIds) || !candidate.orderedBoothIds.every(id => typeof id === 'string' && id.length > 0)) {
    return false;
  }
  if (candidate.stops !== undefined) {
    if (!Array.isArray(candidate.stops)) return false;
    for (const stop of candidate.stops) {
      if (!stop || typeof stop !== 'object' || typeof stop.boothId !== 'string' || typeof stop.boothCode !== 'string') {
        return false;
      }
    }
  }
  return typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt);
}

/**
 * Pure anti-echo & monotonic sequence filter.
 * Drops self-echoes, malformed payloads, route/map mismatches, and out-of-order / duplicate `seq`.
 */
export function createRouteCollabFilter(selfTabId: string) {
  const lastSeqBySender = new Map<string, number>();

  return {
    accept(raw: unknown, expectedRouteId: string, expectedMapId?: string): FieldRouteCollabPayload | null {
      if (!isValidCollabPayload(raw)) return null;
      if (raw.senderTabId === selfTabId) return null;
      if (raw.routeId !== expectedRouteId) return null;
      if (expectedMapId && raw.mapId !== expectedMapId) return null;
      const previousSeq = lastSeqBySender.get(raw.senderTabId) ?? 0;
      if (raw.seq <= previousSeq) return null;
      lastSeqBySender.set(raw.senderTabId, raw.seq);
      return raw;
    },
    reset() {
      lastSeqBySender.clear();
    },
  };
}

/**
 * Applies a remote broadcast stop ordering onto local route stops for live map preview.
 * Preserves local `visited` flags and gracefully incorporates stops sent via `fallbackStops`.
 */
export function applyCollabStopOrder(
  baseStops: readonly FieldRouteStop[],
  mapId: string,
  orderedBoothIds: readonly string[],
  fallbackStops?: readonly FieldRouteCollabStopRef[],
): FieldRouteStop[] {
  const byId = new Map<string, FieldRouteStop>(baseStops.map(stop => [stop.boothId, stop]));
  const codeById = new Map<string, string>();
  for (const ref of fallbackStops ?? []) {
    if (ref.boothId && ref.boothCode) codeById.set(ref.boothId, ref.boothCode);
  }
  const seen = new Set<string>();
  const next: FieldRouteStop[] = [];
  for (const boothId of orderedBoothIds) {
    if (!boothId || seen.has(boothId)) continue;
    seen.add(boothId);
    const existing = byId.get(boothId);
    if (existing) {
      next.push(existing);
    } else {
      const boothCode = codeById.get(boothId);
      if (boothCode) next.push({ mapId, boothId, boothCode, visited: false });
    }
  }
  return next;
}

export interface TrailingThrottleHandle<T> {
  schedule: (value: T) => void;
  flush: () => void;
  cancel: () => void;
}

/**
 * Leading + trailing throttle (default 60 ms) that coalesces bursty drag events
 * while guaranteeing the final value is always emitted.
 */
export function createTrailingThrottle<T>(
  emit: (value: T) => void,
  delayMs = ROUTE_COLLAB_THROTTLE_MS,
  clock: { now: () => number; setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout } = {
    now: () => Date.now(),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  },
): TrailingThrottleHandle<T> {
  let lastEmitAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hasPending = false;
  let pendingValue: T | undefined;

  const fire = (value: T) => {
    lastEmitAt = clock.now();
    hasPending = false;
    pendingValue = undefined;
    emit(value);
  };

  return {
    schedule(value: T) {
      const elapsed = clock.now() - lastEmitAt;
      if (elapsed >= delayMs && timer === undefined) {
        fire(value);
        return;
      }
      hasPending = true;
      pendingValue = value;
      if (timer === undefined) {
        const wait = Math.max(0, delayMs - elapsed);
        timer = clock.setTimeout(() => {
          timer = undefined;
          if (hasPending) {
            const latest = pendingValue as T;
            fire(latest);
          }
        }, wait);
      }
    },
    flush() {
      if (timer !== undefined) {
        clock.clearTimeout(timer);
        timer = undefined;
      }
      if (hasPending) {
        const latest = pendingValue as T;
        fire(latest);
      }
    },
    cancel() {
      if (timer !== undefined) {
        clock.clearTimeout(timer);
        timer = undefined;
      }
      hasPending = false;
      pendingValue = undefined;
    },
  };
}

export interface SubscribeFieldRouteLiveCollabOptions {
  client: SupabaseClient | null | undefined;
  enabled: boolean;
  eventId: string;
  routeId: string | undefined;
  userId: string;
  getSenderName?: () => string | undefined;
  senderName?: string;
  selfTabId?: string;
  throttleMs?: number;
  idleTimeoutMs?: number;
  onRemoteOrder: (payload: FieldRouteCollabPayload) => void;
  onPeerIdle?: () => void;
}

export interface FieldRouteLiveCollabHandle {
  readonly tabId: string;
  readonly active: boolean;
  publishOrder: (mapId: string, stops: readonly FieldRouteStop[]) => void;
  publishClear: (mapId: string) => void;
  dispose: () => void;
}

const NOOP_HANDLE = (tabId: string): FieldRouteLiveCollabHandle => ({
  tabId,
  active: false,
  publishOrder() {},
  publishClear() {},
  dispose() {},
});

/**
 * Subscribes to the in-memory Supabase Realtime Broadcast channel for one route.
 * Silent no-op when offline, in rehearsal mode, or when `client.channel` is unavailable.
 */
export function subscribeFieldRouteLiveCollab(
  options: SubscribeFieldRouteLiveCollabOptions,
): FieldRouteLiveCollabHandle {
  const selfTabId = options.selfTabId ?? operationId();
  const { client, enabled, eventId, routeId, userId, getSenderName, senderName, onRemoteOrder, onPeerIdle } = options;

  if (!enabled || !client || typeof client.channel !== 'function' || !eventId || !routeId) {
    return NOOP_HANDLE(selfTabId);
  }

  let disposed = false;
  let subscribed = false;
  let seq = 0;
  let queuedBeforeSubscribe: FieldRouteCollabPayload | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const filter = createRouteCollabFilter(selfTabId);
  const idleMs = options.idleTimeoutMs ?? ROUTE_COLLAB_IDLE_TIMEOUT_MS;

  const clearIdleTimer = () => {
    if (idleTimer !== undefined) {
      clearTimeout(idleTimer);
      idleTimer = undefined;
    }
  };

  const bumpIdleTimer = () => {
    clearIdleTimer();
    if (!onPeerIdle || idleMs <= 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      if (!disposed) onPeerIdle();
    }, idleMs);
  };

  let channel: ReturnType<SupabaseClient['channel']>;
  try {
    channel = client.channel(fieldRouteCollabChannelName(eventId, routeId), {
      config: { broadcast: { self: false, ack: false } },
    });
  } catch {
    return NOOP_HANDLE(selfTabId);
  }

  const sendRaw = (payload: FieldRouteCollabPayload) => {
    if (disposed) return;
    if (!subscribed) {
      queuedBeforeSubscribe = payload;
      return;
    }
    try {
      const maybePromise = channel.send({
        type: 'broadcast',
        event: ROUTE_COLLAB_BROADCAST_EVENT,
        payload,
      });
      if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === 'function') {
        void (maybePromise as Promise<unknown>).catch(() => {
          /* Silent graceful degradation when offline or disconnected. */
        });
      }
    } catch {
      /* Silent graceful degradation. */
    }
  };

  const throttle = createTrailingThrottle<FieldRouteCollabPayload>(
    sendRaw,
    options.throttleMs ?? ROUTE_COLLAB_THROTTLE_MS,
  );

  try {
    channel
      .on('broadcast', { event: ROUTE_COLLAB_BROADCAST_EVENT }, message => {
        if (disposed) return;
        const accepted = filter.accept(message?.payload, routeId);
        if (!accepted) return;
        if (accepted.cleared) {
          clearIdleTimer();
          onPeerIdle?.();
          return;
        }
        bumpIdleTimer();
        onRemoteOrder(accepted);
      })
      .subscribe(status => {
        if (disposed) return;
        if (status === 'SUBSCRIBED') {
          subscribed = true;
          if (queuedBeforeSubscribe) {
            const pending = queuedBeforeSubscribe;
            queuedBeforeSubscribe = null;
            sendRaw(pending);
          }
        } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          subscribed = false;
        }
      });
  } catch {
    throttle.cancel();
    return NOOP_HANDLE(selfTabId);
  }

  return {
    tabId: selfTabId,
    active: true,
    publishOrder(mapId: string, stops: readonly FieldRouteStop[]) {
      if (disposed || !mapId) return;
      seq += 1;
      const resolvedName = getSenderName ? getSenderName() : senderName;
      const payload: FieldRouteCollabPayload = {
        senderTabId: selfTabId,
        senderUserId: userId,
        ...(resolvedName ? { senderName: resolvedName } : {}),
        seq,
        routeId,
        mapId,
        orderedBoothIds: stops.map(stop => stop.boothId),
        stops: stops.map(stop => ({ boothId: stop.boothId, boothCode: stop.boothCode })),
        updatedAt: Date.now(),
      };
      throttle.schedule(payload);
    },
    publishClear(mapId: string) {
      if (disposed || !mapId) return;
      throttle.cancel();
      seq += 1;
      sendRaw({
        senderTabId: selfTabId,
        senderUserId: userId,
        seq,
        routeId,
        mapId,
        orderedBoothIds: [],
        cleared: true,
        updatedAt: Date.now(),
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      subscribed = false;
      queuedBeforeSubscribe = null;
      throttle.cancel();
      clearIdleTimer();
      filter.reset();
      try {
        if (typeof client.removeChannel === 'function') {
          void Promise.resolve(client.removeChannel(channel)).catch(() => {});
        }
      } catch {
        /* Ignore cleanup errors during disconnect/unmount. */
      }
    },
  };
}

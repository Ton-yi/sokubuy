import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { boothLabelPoint } from '../../domain/booths.ts';
import type { BoothUnit } from '../../domain/types.ts';
import type { FieldJoinedBooth } from '../../lib/field-joined-booths.ts';
import type { FieldRouteStop } from '../../lib/field-route.ts';
import {
  applyCollabStopOrder,
  subscribeFieldRouteLiveCollab,
  type FieldRouteCollabPayload,
  type FieldRouteLiveCollabHandle,
} from '../../lib/field-route-live-collab.ts';

export interface RouteRemotePreview {
  routeId: string;
  mapId: string;
  orderedBoothIds: readonly string[];
  stops?: FieldRouteCollabPayload['stops'];
  senderName?: string;
  senderTabId: string;
  receivedAt: number;
  pulsing: boolean;
}

export function buildRouteBoothCoordsMap(
  units: readonly BoothUnit[] | undefined,
  joinedBooths: ReadonlyMap<string, FieldJoinedBooth> | undefined,
): Map<string, { x: number; y: number }> {
  const coords = new Map<string, { x: number; y: number }>();
  if (units) {
    for (const unit of units) {
      coords.set(unit.id, boothLabelPoint(unit.hitArea));
    }
  }
  if (joinedBooths) {
    for (const joined of joinedBooths.values()) {
      const point = boothLabelPoint(joined.area);
      coords.set(joined.id, point);
      for (const half of joined.halves) coords.set(half.id, point);
    }
  }
  return coords;
}

/**
 * React controller bridging `field-route-collab:<eventId>:<routeId>` Broadcast channel
 * with live map preview redrawing and draft editor order publishing (zero DB writes).
 */
export function useFieldRouteLiveCollab({
  client,
  enabled,
  eventId,
  routeId,
  routeVersion,
  userId,
  senderName,
}: {
  client: SupabaseClient | null | undefined;
  enabled: boolean;
  eventId: string;
  routeId: string | undefined;
  routeVersion?: number | string;
  userId: string;
  senderName?: string;
}) {
  const handleRef = useRef<FieldRouteLiveCollabHandle | null>(null);
  const pulseTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const senderNameRef = useRef(senderName);
  senderNameRef.current = senderName;
  const [remotePreview, setRemotePreview] = useState<RouteRemotePreview | null>(null);

  const clearPulseTimer = useCallback(() => {
    if (pulseTimerRef.current !== undefined) {
      clearTimeout(pulseTimerRef.current);
      pulseTimerRef.current = undefined;
    }
  }, []);

  // Clear preview whenever route changes or server route version advances (i.e. saved to DB).
  useEffect(() => {
    setRemotePreview(null);
    clearPulseTimer();
  }, [eventId, routeId, routeVersion, clearPulseTimer]);

  useEffect(() => {
    if (!enabled || !routeId || !eventId) {
      handleRef.current = null;
      setRemotePreview(null);
      clearPulseTimer();
      return;
    }
    const handle = subscribeFieldRouteLiveCollab({
      client,
      enabled,
      eventId,
      routeId,
      userId,
      getSenderName: () => senderNameRef.current,
      onRemoteOrder(payload) {
        setRemotePreview({
          routeId: payload.routeId,
          mapId: payload.mapId,
          orderedBoothIds: payload.orderedBoothIds,
          stops: payload.stops,
          senderName: payload.senderName,
          senderTabId: payload.senderTabId,
          receivedAt: Date.now(),
          pulsing: true,
        });
        clearPulseTimer();
        pulseTimerRef.current = setTimeout(() => {
          pulseTimerRef.current = undefined;
          setRemotePreview(prev => (prev ? { ...prev, pulsing: false } : null));
        }, 3200);
      },
      onPeerIdle() {
        clearPulseTimer();
        setRemotePreview(null);
      },
    });
    handleRef.current = handle;
    return () => {
      clearPulseTimer();
      setRemotePreview(null);
      handle.dispose();
      if (handleRef.current === handle) handleRef.current = null;
    };
  }, [client, enabled, eventId, routeId, userId, clearPulseTimer]);

  const publishOrder = useCallback((mapId: string, stops: readonly FieldRouteStop[]) => {
    // Publishing a local edit supersedes any stale incoming preview on this device.
    setRemotePreview(null);
    clearPulseTimer();
    handleRef.current?.publishOrder(mapId, stops);
  }, [clearPulseTimer]);

  const publishClear = useCallback((mapId: string) => {
    setRemotePreview(null);
    clearPulseTimer();
    handleRef.current?.publishClear(mapId);
  }, [clearPulseTimer]);

  const dismissRemotePreview = useCallback(() => {
    setRemotePreview(null);
    clearPulseTimer();
  }, [clearPulseTimer]);

  const resolvePreviewStops = useCallback(
    (displayedRouteId: string | undefined, displayedMapId: string | undefined, baseStops: readonly FieldRouteStop[]) => {
      if (
        !remotePreview
        || !displayedRouteId
        || !displayedMapId
        || remotePreview.routeId !== displayedRouteId
        || remotePreview.mapId !== displayedMapId
      ) {
        return { stops: baseStops, isRemotePreview: false };
      }
      return {
        stops: applyCollabStopOrder(baseStops, displayedMapId, remotePreview.orderedBoothIds, remotePreview.stops),
        isRemotePreview: true,
      };
    },
    [remotePreview],
  );

  return useMemo(() => ({
    remotePreview,
    publishOrder,
    publishClear,
    dismissRemotePreview,
    resolvePreviewStops,
  }), [remotePreview, publishOrder, publishClear, dismissRemotePreview, resolvePreviewStops]);
}

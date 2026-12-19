/**
 * Live field teammate presence derivation — pure, framework-free bridge between
 * real field sightings (purchases, booth marks, location marks, hall presence)
 * and the finalized Scheme C presence rules in `field-teammate-presence.ts`.
 */

import {
  PRESENCE_CLOSE_ZOOM_THRESHOLD,
  type PresenceMarkerSize,
  type PresenceOutlineTone,
} from './field-teammate-presence.ts';
import { readableFieldMapScale } from './field-map-locate-gesture.ts';
import { mapFitScale, type MapEditorSize } from './map-editor-zoom.ts';

export const LIVE_PRESENCE_SIZE_LABELS: Record<PresenceMarkerSize, string> = {
  compact: '紧凑',
  standard: '标准',
};

export const LIVE_PRESENCE_OUTLINE_LABELS: Record<PresenceOutlineTone, string> = {
  none: '无外框',
  ink: '墨',
  slate: '石板',
  sage: '鼠尾草',
  moss: '苔绿',
  sand: '砂',
  clay: '陶土',
  plum: '梅紫',
};

export interface LivePresenceMapSummary {
  id: string;
  event_day?: string | null;
  hall?: { id?: string | null; name?: string | null } | null;
}

export interface LivePresenceUnit {
  id: string;
  code: string;
  hitArea: { x: number; y: number; width: number; height: number };
}

export interface LivePresenceTaskRow {
  taskId: string;
  eventMapId?: string | null;
  eventBoothId?: string | null;
  boothCode: string;
  eventDay?: string | null;
  boothIsMapped?: boolean;
}

export interface LivePresenceTaskState {
  purchase?: { recordedBy: string; recordedAt: string } | null;
}

export interface LivePresenceBoothMark {
  boothId: string;
  userId: string;
  markedAt: string;
}

export interface LivePresenceLocationMark {
  actorId: string;
  actorName?: string | null;
  mapId: string;
  boothId?: string | null;
  boothNumber?: string | null;
  createdAt: string;
  eventDay?: string | null;
}

export interface LivePresenceHallMark {
  userId: string;
  displayName?: string | null;
  hallId?: string | null;
  markedAt: string;
}

export interface LiveTeammateMapEntry {
  userId: string;
  displayName: string;
  initial: string;
  hue: number;
  avatarUrl?: string;
  mapId: string;
  boothCode: string | null;
  atMs: number;
}

export interface LiveTeammateMarker extends LiveTeammateMapEntry {
  boothId: string;
  boothCode: string;
  /** Normalized map coordinate in [0, 1] (booth centre). */
  anchorX: number;
  /** Normalized map coordinate in [0, 1] (booth centre). */
  anchorY: number;
}

export interface DeriveLiveTeammatePresenceInput {
  currentUserId: string;
  selectedDay: string | null;
  activeMapId?: string;
  activeMapUnits: readonly LivePresenceUnit[];
  dayMaps: readonly LivePresenceMapSummary[];
  rows: readonly LivePresenceTaskRow[];
  states: ReadonlyMap<string, LivePresenceTaskState>;
  boothMarks: readonly LivePresenceBoothMark[];
  locationMarks: readonly LivePresenceLocationMark[];
  hallMarks: readonly LivePresenceHallMark[];
  members: readonly { id: string; name: string }[];
  avatarUrls: ReadonlyMap<string, string>;
}

export interface LiveTeammatePresenceResult {
  /** Teammates whose latest sighting sits on a mapped booth of the active map (freshest first). */
  activeMapMarkers: LiveTeammateMarker[];
  /** Teammates grouped by day map id for the map-and-route picker panel (freshest first). */
  byMapId: Map<string, LiveTeammateMapEntry[]>;
  /** All distinct teammate user ids seen on the selected day (used to fetch avatars). */
  teammateUserIds: string[];
}

/** Stable calm hue in [0, 360) derived from a teammate's userId. */
export function teammateAvatarHue(userId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < userId.length; i += 1) {
    hash ^= userId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 360;
}

/** First visible glyph of a member's name for avatar fallbacks. */
export function teammateAvatarInitial(name: string): string {
  const clean = name.trim();
  if (!clean) return '队';
  const [first] = Array.from(clean);
  return first ? first.toUpperCase() : '队';
}

export function formatLivePresenceAge(seconds: number): string {
  const whole = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  if (whole < 5) return '刚刚';
  if (whole < 60) return `${whole} 秒前`;
  if (whole < 3600) return `${Math.floor(whole / 60)} 分钟前`;
  return `${Math.floor(whole / 3600)} 小时前`;
}

/**
 * Returns true while at least one marker is still actively decaying toward `minOpacity`,
 * so the live map only ticks its 1 s timer when opacity/ring sweep actually needs updating.
 */
export function hasActivePresenceDecay(
  markers: readonly Pick<LiveTeammateMarker, 'atMs'>[],
  nowMs: number,
  decaySeconds: number,
): boolean {
  if (!markers.length) return false;
  const windowMs = (Math.max(15, decaySeconds) + 2) * 1000;
  return markers.some(marker => nowMs - marker.atMs < windowMs);
}

/**
 * Maps the live map camera scale into the normalized zoom domain consumed by
 * `resolvePresenceOpacity` (1.0 = overview fit -> 80% fresh; >= 1.8 = booth-readable -> 10% cap).
 * Automatically adapts to both small halls (~40 booths) and giant Comiket halls (~15k+ booths).
 */
export function resolveFieldPresenceZoom(
  cameraScale: number,
  viewport: MapEditorSize,
  canvas: MapEditorSize,
  sampleBooth?: { width: number; height: number },
): number {
  if (
    !Number.isFinite(cameraScale) || cameraScale <= 0
    || !Number.isFinite(viewport.width) || viewport.width <= 0
    || !Number.isFinite(viewport.height) || viewport.height <= 0
    || !Number.isFinite(canvas.width) || canvas.width <= 0
    || !Number.isFinite(canvas.height) || canvas.height <= 0
  ) {
    return 1;
  }
  const fit = mapFitScale(viewport, canvas);
  if (!Number.isFinite(fit) || fit <= 0) return 1;
  if (cameraScale <= fit) return cameraScale / fit;

  const readable = readableFieldMapScale(fit, viewport, canvas, fit, fit * 60, sampleBooth);
  // When booth-readable scale sits meaningfully above fit (typical medium & huge halls),
  // map [fit .. readable] smoothly onto [1.0 .. PRESENCE_CLOSE_ZOOM_THRESHOLD].
  if (readable > fit * 1.25) {
    const progress = (cameraScale - fit) / (readable - fit);
    return 1 + progress * (PRESENCE_CLOSE_ZOOM_THRESHOLD - 1);
  }
  // Tiny halls where booths are already large at overview still fade smoothly on manual zoom-in.
  return cameraScale / fit;
}

interface RawSighting {
  userId: string;
  displayName?: string;
  mapId: string;
  boothId: string | null;
  boothCode: string | null;
  atMs: number;
}

function parseTimestamp(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

export function deriveLiveTeammatePresence(input: DeriveLiveTeammatePresenceInput): LiveTeammatePresenceResult {
  const {
    currentUserId, selectedDay, activeMapId, activeMapUnits, dayMaps,
    rows, states, boothMarks, locationMarks, hallMarks, members, avatarUrls,
  } = input;

  const dayMapIds = new Set(dayMaps.map(map => map.id));
  const mapByHallId = new Map<string, string>();
  for (const map of dayMaps) {
    const hallId = map.hall?.id;
    if (hallId && !mapByHallId.has(hallId)) mapByHallId.set(hallId, map.id);
  }
  const memberNames = new Map(members.map(member => [member.id, member.name]));
  const unitsById = new Map(activeMapUnits.map(unit => [unit.id, unit]));
  const unitsByCode = new Map(activeMapUnits.map(unit => [unit.code, unit]));

  const latestByUser = new Map<string, RawSighting>();
  const recordSighting = (sighting: RawSighting) => {
    if (!sighting.userId || sighting.userId === currentUserId) return;
    if (!dayMapIds.has(sighting.mapId)) return;
    const prev = latestByUser.get(sighting.userId);
    if (!prev || sighting.atMs > prev.atMs || (sighting.atMs === prev.atMs && sighting.boothId && !prev.boothId)) {
      latestByUser.set(sighting.userId, {
        ...sighting,
        displayName: sighting.displayName || prev?.displayName,
      });
    } else if (!prev.displayName && sighting.displayName) {
      prev.displayName = sighting.displayName;
    }
  };

  // 1. Live purchase records across all maps of the selected day.
  for (const row of rows) {
    if (row.boothIsMapped === false || !row.eventMapId) continue;
    if (selectedDay !== null && row.eventDay !== undefined && row.eventDay !== null && row.eventDay !== selectedDay) continue;
    const purchase = states.get(row.taskId)?.purchase;
    const atMs = parseTimestamp(purchase?.recordedAt);
    if (!purchase?.recordedBy || atMs === null) continue;
    recordSighting({
      userId: purchase.recordedBy,
      mapId: row.eventMapId,
      boothId: row.eventBoothId ?? null,
      boothCode: row.boothCode || null,
      atMs,
    });
  }

  // 2. Active map booth marks.
  if (activeMapId && dayMapIds.has(activeMapId)) {
    for (const mark of boothMarks) {
      const atMs = parseTimestamp(mark.markedAt);
      if (atMs === null) continue;
      const unit = unitsById.get(mark.boothId);
      recordSighting({
        userId: mark.userId,
        mapId: activeMapId,
        boothId: mark.boothId,
        boothCode: unit?.code ?? null,
        atMs,
      });
    }
  }

  // 3. Field location marks (cross-map booth & hall marks on the selected day).
  for (const mark of locationMarks) {
    if (selectedDay !== null && mark.eventDay !== undefined && mark.eventDay !== null && mark.eventDay !== selectedDay) continue;
    const atMs = parseTimestamp(mark.createdAt);
    if (atMs === null) continue;
    recordSighting({
      userId: mark.actorId,
      displayName: mark.actorName ?? undefined,
      mapId: mark.mapId,
      boothId: mark.boothId ?? null,
      boothCode: mark.boothNumber ?? null,
      atMs,
    });
  }

  // 4. Day hall presence marks (maps to day maps via hallId).
  for (const mark of hallMarks) {
    if (!mark.hallId) continue;
    const mapId = mapByHallId.get(mark.hallId);
    const atMs = parseTimestamp(mark.markedAt);
    if (!mapId || atMs === null) continue;
    recordSighting({
      userId: mark.userId,
      displayName: mark.displayName ?? undefined,
      mapId,
      boothId: null,
      boothCode: null,
      atMs,
    });
  }

  const ordered = [...latestByUser.values()].sort((a, b) => b.atMs - a.atMs || a.userId.localeCompare(b.userId));
  const byMapId = new Map<string, LiveTeammateMapEntry[]>();
  const activeMapMarkers: LiveTeammateMarker[] = [];

  for (const sighting of ordered) {
    const displayName = memberNames.get(sighting.userId)?.trim() || sighting.displayName?.trim() || '队友';
    const entry: LiveTeammateMapEntry = {
      userId: sighting.userId,
      displayName,
      initial: teammateAvatarInitial(displayName),
      hue: teammateAvatarHue(sighting.userId),
      avatarUrl: avatarUrls.get(sighting.userId),
      mapId: sighting.mapId,
      boothCode: sighting.boothCode,
      atMs: sighting.atMs,
    };
    const list = byMapId.get(sighting.mapId);
    if (list) list.push(entry);
    else byMapId.set(sighting.mapId, [entry]);

    if (activeMapId && sighting.mapId === activeMapId) {
      const unit = (sighting.boothId ? unitsById.get(sighting.boothId) : undefined)
        ?? (sighting.boothCode ? unitsByCode.get(sighting.boothCode) : undefined);
      if (unit) {
        activeMapMarkers.push({
          ...entry,
          boothId: unit.id,
          boothCode: unit.code,
          anchorX: unit.hitArea.x + unit.hitArea.width / 2,
          anchorY: unit.hitArea.y + unit.hitArea.height / 2,
        });
      }
    }
  }

  return {
    activeMapMarkers,
    byMapId,
    teammateUserIds: ordered.map(item => item.userId),
  };
}

import { useEffect, useState, type CSSProperties } from 'react';
import { hasActivePresenceDecay, type LiveTeammateMarker } from '../lib/field-live-presence.ts';
import type { FieldTeammatePresencePreferences } from '../lib/field-map-preferences.ts';
import {
  groupPresenceByBooth,
  presenceFreshness,
  presenceMarkerSpec,
  presenceOutlineColor,
  presenceOverlapOffset,
  resolvePresenceOpacity,
} from '../lib/field-teammate-presence.ts';
import './field-teammate-presence.css';

export interface FieldMapTeammateOverlayProps {
  markers: readonly LiveTeammateMarker[];
  preferences: FieldTeammatePresencePreferences;
  /** Normalized presence zoom (1 = overview fit, >= 1.8 = booth-readable 10 % cap). */
  effectiveZoom: number;
  /** Optional controlled clock (ms) for previews and SSR tests; omit on live maps to use the leaf 1 s clock. */
  nowMs?: number;
}

const round = (value: number, digits = 3) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/**
 * Teammate position markers for the live field map — finalized Scheme C freshness ring.
 *
 * Each teammate's latest sighting is an avatar centred on its booth. It starts at 80 % opacity,
 * eases to the configured floor over the decay window, and a hairline ring sweeps closed as the
 * sighting ages. Once the map is zoomed in far enough to read booth numbers, markers smoothly cap
 * at 10 % so they never hide the labels underneath.
 *
 * The layer lives inside the camera art box. That box is resized on zoom rather than CSS-scaled,
 * so markers keep one screen size automatically. With `pointer-events: none`, taps, pans and
 * pinches always reach the booths.
 */
export default function FieldMapTeammateOverlay({ markers, preferences, effectiveZoom, nowMs }: FieldMapTeammateOverlayProps) {
  // Avatar URLs that failed to load fall back to the initial; a changed URL is tried again.
  const [failedAvatars, setFailedAvatars] = useState<ReadonlySet<string>>(() => new Set());
  // Self-contained 1 s decay clock for live maps so fading never re-renders LiveFieldPage or FieldMapCanvas.
  const [clockMs, setClockMs] = useState(() => nowMs ?? Date.now());
  const effectiveNow = nowMs ?? clockMs;
  const shouldTick = nowMs === undefined
    && preferences.enabled
    && hasActivePresenceDecay(markers, effectiveNow, preferences.decaySeconds);

  useEffect(() => {
    if (nowMs === undefined && markers.length) setClockMs(Date.now());
  }, [nowMs, markers]);

  useEffect(() => {
    if (!shouldTick || typeof window === 'undefined') return undefined;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setClockMs(current);
      if (!hasActivePresenceDecay(markers, current, preferences.decaySeconds)) {
        window.clearInterval(timer);
      }
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [shouldTick, markers, preferences.decaySeconds]);

  if (!preferences.enabled || markers.length === 0) return null;

  const spec = presenceMarkerSpec(preferences.size);
  const outlineColor = presenceOutlineColor(preferences.outline);
  const minOpacity = preferences.minOpacityPercent / 100;

  const rendered = [...groupPresenceByBooth(markers).values()].flatMap(group => {
    // Oldest first, so the freshest teammate at a shared booth paints last (on top).
    const ordered = [...group].sort((a, b) => a.atMs - b.atMs);
    return ordered.map((marker, index) => {
      const elapsedSeconds = Math.max(0, (effectiveNow - marker.atMs) / 1000);
      const opacity = resolvePresenceOpacity({
        elapsedSeconds,
        decaySeconds: preferences.decaySeconds,
        minOpacity,
        zoom: effectiveZoom,
      });
      const freshness = presenceFreshness(elapsedSeconds, preferences.decaySeconds);
      const offset = presenceOverlapOffset(index, ordered.length, spec.avatar);
      const avatarUrl = marker.avatarUrl && !failedAvatars.has(marker.avatarUrl) ? marker.avatarUrl : undefined;
      const style = {
        left: `${(marker.anchorX * 100).toFixed(4)}%`,
        top: `${(marker.anchorY * 100).toFixed(4)}%`,
        opacity: round(opacity),
        '--fp-size': `${spec.avatar}px`,
        '--fp-stroke': `${spec.stroke}px`,
        '--fp-font': `${spec.font}px`,
        '--fp-hue': marker.hue,
        '--fp-fresh': round(freshness),
        '--fp-dx': `${round(offset.x, 2)}px`,
        ...(outlineColor ? { '--fp-outline': outlineColor } : null),
      } as CSSProperties;

      return <span key={marker.userId} className="field-pm" data-presence-scheme="c"
        data-outline={outlineColor ? 'tone' : 'none'}
        data-presence-overlap={ordered.length > 1 ? ordered.length : undefined}
        style={style}>
        <span className="field-pm-body">
          <span className="field-pm-ring" />
          <span className="field-pm-avatar">
            {avatarUrl
              ? <img className="field-pm-img" src={avatarUrl} alt="" decoding="async"
                onError={() => setFailedAvatars(previous => new Set(previous).add(avatarUrl))} />
              : marker.initial}
          </span>
        </span>
      </span>;
    });
  });

  return <div className="field-presence-layer" data-field-presence-layer="" aria-hidden="true">{rendered}</div>;
}

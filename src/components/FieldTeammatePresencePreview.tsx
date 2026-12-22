import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Map as MapIcon, Pause, Play, RotateCcw, ScanSearch } from 'lucide-react';
import type { LiveTeammateMarker } from '../lib/field-live-presence.ts';
import type { FieldTeammatePresencePreferences } from '../lib/field-map-preferences.ts';
import {
  PRESENCE_CLOSE_ZOOM_OPACITY,
  PRESENCE_CLOSE_ZOOM_THRESHOLD,
  closeZoomBlend,
  isCloseZoom,
  resolvePresenceOpacity,
} from '../lib/field-teammate-presence.ts';
import FieldMapTeammateOverlay from './FieldMapTeammateOverlay.tsx';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-teammate-presence.css';

/** Same zoom domain as the live map: 1 = overview fit, >= 1.8 = booth-readable (10 % cap). */
export const PRESENCE_PREVIEW_ZOOM = { min: 0.6, max: 3, step: 0.05, overview: 0.9, close: 2.4 } as const;

const ELAPSED_MAX = 180;
const PLAY_SPEEDS = [1, 5, 15] as const;
type PlaySpeed = typeof PLAY_SPEEDS[number];
type ZoomState = 'overview' | 'blend' | 'close';

type PreviewBooth = { code: string; x: number; y: number; state?: 'bought' | 'todo' };
const BOOTH_W = 0.08;
const BOOTH_H = 0.2;
const BOOTH_STATES: Partial<Record<string, 'bought' | 'todo'>> = {
  'A-02': 'bought', 'A-05': 'todo', 'A-07': 'todo', 'B-01': 'todo',
  'B-03': 'bought', 'B-04': 'bought', 'B-08': 'todo', 'B-10': 'bought',
};

/** Two back-to-back doujin islands (A / B), five desks per row: 20 tidy booths on a 16:7 stage. */
const BOOTHS: readonly PreviewBooth[] = [0.07, 0.53].flatMap((left, island) => [0.36, 0.56].flatMap((top, row) =>
  Array.from({ length: 5 }, (_, column) => {
    const code = `${island ? 'B' : 'A'}-${String(row * 5 + column + 1).padStart(2, '0')}`;
    return { code, x: left + column * BOOTH_W, y: top, state: BOOTH_STATES[code] };
  })));

/** Four sample teammates; みお and Ken share A-03 to show the same-booth fan-out. */
const TEAMMATES = [
  { userId: 'preview-mio', displayName: 'みお', initial: 'み', hue: 18, booth: 'A-03', secondsAgo: 0 },
  { userId: 'preview-ken', displayName: 'Ken', initial: 'K', hue: 210, booth: 'A-03', secondsAgo: 24 },
  { userId: 'preview-haru', displayName: 'ハル', initial: 'ハ', hue: 150, booth: 'B-07', secondsAgo: 10 },
  { userId: 'preview-rin', displayName: 'りん', initial: 'り', hue: 300, booth: 'A-09', secondsAgo: 70 },
] as const;

const boothByCode = new Map(BOOTHS.map(booth => [booth.code, booth]));
/** Sightings sit on a simulated clock: at preview time `elapsed`, each one is `elapsed + secondsAgo` old. */
const MARKERS: readonly LiveTeammateMarker[] = TEAMMATES.flatMap(mate => {
  const booth = boothByCode.get(mate.booth);
  return booth ? [{
    userId: mate.userId, displayName: mate.displayName, initial: mate.initial, hue: mate.hue,
    mapId: 'preview', boothId: booth.code, boothCode: booth.code,
    anchorX: booth.x + BOOTH_W / 2, anchorY: booth.y + BOOTH_H / 2,
    atMs: -mate.secondsAgo * 1000,
  }] : [];
});
const FOCUS = MARKERS[0] ? { x: MARKERS[0].anchorX, y: MARKERS[0].anchorY } : { x: 0.5, y: 0.5 };

const pct = (value: number) => `${Math.round(value * 1000) / 1000}%`;

function zoomState(zoom: number): ZoomState {
  if (isCloseZoom(zoom)) return 'close';
  return closeZoomBlend(zoom) > 0 ? 'blend' : 'overview';
}

/** Resized (never CSS-scaled) like the live camera art; zooming in glides onto the shared booth. */
function artLayout(zoom: number): CSSProperties {
  const glide = Math.max(0, Math.min(1, (zoom - 1) / (PRESENCE_CLOSE_ZOOM_THRESHOLD - 1)));
  const fx = 0.5 + (FOCUS.x - 0.5) * glide;
  const fy = 0.5 + (FOCUS.y - 0.5) * glide;
  return {
    width: pct(zoom * 100), height: pct(zoom * 100),
    left: pct(50 - fx * zoom * 100), top: pct(50 - fy * zoom * 100),
    fontSize: `${Math.round(6 * zoom * 100) / 100}px`,
  };
}

/**
 * Scroll-following Scheme C preview for the teammate-presence subpage: a paper hall with the real
 * map overlay, live status chips and a compact simulation bar (time playback, speed, zoom toggle).
 * Simulation state stays local so 60 fps playback never re-renders the settings below.
 */
export function FieldTeammatePresencePreview({ presence, zoom, onZoomChange }: {
  presence: FieldTeammatePresencePreferences;
  zoom: number;
  onZoomChange: (zoom: number) => void;
}) {
  const { t } = useFieldDeepMessages();
  const [elapsed, setElapsed] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<PlaySpeed>(5);
  const elapsedRef = useRef(0);
  const speedRef = useRef<PlaySpeed>(speed);
  speedRef.current = speed;

  useEffect(() => {
    if (!playing) return undefined;
    let frame = 0;
    let last: number | undefined;
    const tick = (time: number) => {
      // Clamp each frame so a backgrounded tab never jumps ahead on return.
      const dt = last === undefined ? 0 : Math.max(0, Math.min(0.25, (time - last) / 1000));
      last = time;
      const next = Math.min(ELAPSED_MAX, elapsedRef.current + dt * speedRef.current);
      elapsedRef.current = next;
      setElapsed(next);
      if (next >= ELAPSED_MAX) {
        setPlaying(false);
        return;
      }
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [playing]);

  function seek(value: number) {
    const next = Math.max(0, Math.min(ELAPSED_MAX, value));
    elapsedRef.current = next;
    setElapsed(next);
  }

  function togglePlay() {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (elapsedRef.current >= ELAPSED_MAX) seek(0);
    setPlaying(true);
  }

  const close = isCloseZoom(zoom);
  const state = zoomState(zoom);
  const whole = Math.round(elapsed);
  const minOpacity = presence.minOpacityPercent / 100;
  const opacities = MARKERS.map(marker => resolvePresenceOpacity({
    elapsedSeconds: elapsed - marker.atMs / 1000, decaySeconds: presence.decaySeconds, minOpacity, zoom,
  }));
  const freshest = Math.round(Math.max(...opacities) * 100);
  const stalest = Math.round(Math.min(...opacities) * 100);
  const zoomStateLabels: Record<ZoomState, string> = {
    overview: t('setPresZoomOverview'),
    blend: t('setPresZoomBlend'),
    close: t('setPresZoomClose', { cap: Math.round(PRESENCE_CLOSE_ZOOM_OPACITY * 100) }),
  };
  const playLabel = playing ? t('setPresPause') : t('setPresPlay');
  const zoomLabel = close
    ? t('setPresSwitchOverview', { zoom: zoom.toFixed(2) })
    : t('setPresSwitchClose', { zoom: zoom.toFixed(2) });

  return <div className="field-presence-preview-sticky" data-field-presence-sticky-preview="">
    <div className="field-presence-preview">
      <div className="field-presence-preview__board" data-presence-scheme="c" data-presence-off={presence.enabled ? undefined : ''}>
        <div className="field-presence-preview__stage" aria-hidden="true">
          <div className="field-presence-preview__art" style={artLayout(zoom)}>
            {BOOTHS.map(booth => <span key={booth.code} className="field-presence-preview__booth" data-booth-state={booth.state}
              style={{ left: pct(booth.x * 100), top: pct(booth.y * 100), width: pct(BOOTH_W * 100), height: pct(BOOTH_H * 100) }}>
              {booth.code}
            </span>)}
            <FieldMapTeammateOverlay markers={MARKERS} preferences={presence} effectiveZoom={zoom} nowMs={elapsed * 1000} />
          </div>
        </div>
        <div className="field-presence-preview__hud">
          {presence.enabled ? <>
            <span className="field-presence-preview__chip" data-zoom-state={state}>{zoomStateLabels[state]}</span>
            <span className="field-presence-preview__chip">{t('setPresFreshStale', { freshest, stalest })}</span>
          </> : <span className="field-presence-preview__chip" data-zoom-state="off">{t('setStatusDisabled')}</span>}
        </div>
      </div>

      <div className="field-presence-sim" role="group" aria-label={t('setPresSimAria')}>
        <div className="field-presence-sim__time">
          {/* The label flips between 播放 / 暂停, so the button carries no aria-pressed. */}
          <button type="button" className="field-presence-sim__btn" data-presence-action="play"
            aria-label={playLabel} title={playLabel} onClick={togglePlay}>
            {playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
          </button>
          <button type="button" className="field-presence-sim__btn" data-presence-action="restart"
            aria-label={t('setPresRestartAria')} title={t('setPresRestartAria')} onClick={() => seek(0)}>
            <RotateCcw size={15} aria-hidden="true" />
          </button>
          <input type="range" className="field-settings-range" data-presence-control="elapsed"
            aria-label={t('setPresElapsedAria')} aria-valuetext={t('setPresSecondsVal', { value: whole })} min={0} max={ELAPSED_MAX} step={1} value={whole}
            style={{ '--field-settings-range-fill': pct((whole / ELAPSED_MAX) * 100) } as CSSProperties}
            onChange={event => seek(Number(event.currentTarget.value))} />
          {/* Visual only: the range already exposes the value, and a live region would chatter during playback. */}
          <span className="field-presence-sim__value" aria-hidden="true">{t('setPresSecondsVal', { value: whole })}</span>
        </div>
        <div className="field-presence-sim__view">
          <div className="field-presence-sim__speed" role="group" aria-label={t('setPresSpeedAria')}>
            {PLAY_SPEEDS.map(value => <button key={value} type="button" aria-pressed={speed === value}
              onClick={() => setSpeed(value)}>{`${value}×`}</button>)}
          </div>
          <button type="button" className="field-presence-sim__zoom" data-presence-action="zoom-toggle"
            aria-label={zoomLabel} title={zoomLabel}
            onClick={() => onZoomChange(close ? PRESENCE_PREVIEW_ZOOM.overview : PRESENCE_PREVIEW_ZOOM.close)}>
            {close ? <MapIcon size={15} aria-hidden="true" /> : <ScanSearch size={15} aria-hidden="true" />}
            <span data-active={close ? undefined : ''}>{t('setPresOverviewShort')}</span>
            <span aria-hidden="true">↔</span>
            <span data-active={close ? '' : undefined}>{t('setPresCloseShort')}</span>
            <span className="field-presence-sim__zoom-value">{`${zoom.toFixed(2)}×`}</span>
          </button>
        </div>
      </div>
    </div>
  </div>;
}

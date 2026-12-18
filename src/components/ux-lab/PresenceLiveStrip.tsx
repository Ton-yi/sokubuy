import { Map as MapIcon, Pause, Play, RotateCcw, ScanSearch } from 'lucide-react';
import { isCloseZoom } from '../../lib/field-teammate-presence.ts';
import {
  PRESENCE_LAB_ELAPSED_MAX,
  PRESENCE_LAB_ZOOM_CLOSE,
  PRESENCE_LAB_ZOOM_OVERVIEW,
} from '../../lib/ux-lab-presence-fixtures.ts';
import { useUxLabI18n } from './i18n.ts';

export const PRESENCE_PLAY_SPEEDS = [1, 5, 15] as const;
export type PresencePlaySpeed = typeof PRESENCE_PLAY_SPEEDS[number];

export interface PresenceLiveStripProps {
  elapsed: number;
  zoom: number;
  playing: boolean;
  speed: PresencePlaySpeed;
  onTogglePlay: () => void;
  onRestart: () => void;
  onSpeedChange: (speed: PresencePlaySpeed) => void;
  onElapsedChange: (elapsed: number) => void;
  onZoomChange: (zoom: number) => void;
}

/**
 * Compact simulation strip attached under the sticky map: time playback on one
 * group, speed + one-tap overview ↔ close zoom on the other. The two groups share
 * a row when there is room and wrap into two rows on phones.
 */
export function PresenceLiveStrip({
  elapsed, zoom, playing, speed, onTogglePlay, onRestart, onSpeedChange, onElapsedChange, onZoomChange,
}: PresenceLiveStripProps) {
  const { t } = useUxLabI18n();
  const close = isCloseZoom(zoom);
  const elapsedWhole = Math.round(elapsed);
  const elapsedText = t('presence.seconds', { n: elapsedWhole });
  // The label flips between play / pause, so the button carries no aria-pressed.
  const playLabel = t(playing ? 'presence.pause' : 'presence.play');
  const zoomLabel = t(close ? 'presence.zoom.toOverview' : 'presence.zoom.toClose');

  return (
    <div className="ux-pl-strip" role="group" aria-label={t('presence.strip.label')}>
      <div className="ux-pl-strip-time">
        <button
          type="button" className="ux-btn ux-btn--icon ux-btn--tonal" data-presence-action="play"
          aria-label={playLabel} title={playLabel} onClick={onTogglePlay}
        >
          {playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
        </button>
        <button
          type="button" className="ux-btn ux-btn--icon ux-btn--ghost" data-presence-action="restart"
          aria-label={t('presence.restart')} title={t('presence.restart')} onClick={onRestart}
        >
          <RotateCcw size={15} aria-hidden="true" />
        </button>
        <input
          className="ux-pl-range" type="range" data-presence-control="elapsed"
          aria-label={t('presence.elapsed.label')} aria-valuetext={elapsedText}
          min={0} max={PRESENCE_LAB_ELAPSED_MAX} step={1} value={elapsedWhole}
          onChange={event => onElapsedChange(Number(event.currentTarget.value))}
        />
        {/* Visual only: the range already exposes the value, and a live region would chatter during playback. */}
        <span className="ux-pl-strip-value ux-num" aria-hidden="true">{elapsedText}</span>
      </div>

      <div className="ux-pl-strip-view">
        <div className="ux-seg ux-pl-speed" role="group" aria-label={t('presence.speed.label')}>
          {PRESENCE_PLAY_SPEEDS.map(value => (
            <button key={value} type="button" aria-pressed={speed === value} onClick={() => onSpeedChange(value)}>
              <span className="ux-num">{value}×</span>
            </button>
          ))}
        </div>
        <button
          type="button" className="ux-btn ux-pl-zoom-toggle" data-presence-action="zoom-toggle"
          title={zoomLabel} onClick={() => onZoomChange(close ? PRESENCE_LAB_ZOOM_OVERVIEW : PRESENCE_LAB_ZOOM_CLOSE)}
        >
          {close ? <MapIcon size={15} aria-hidden="true" /> : <ScanSearch size={15} aria-hidden="true" />}
          <span>{zoomLabel}</span>
        </button>
        <span className="ux-pl-strip-zoom ux-num" title={t('presence.zoom.label')}>{zoom.toFixed(2)}×</span>
      </div>
    </div>
  );
}

import { Pause, Play, RotateCcw, ScanSearch, Map as MapIcon } from 'lucide-react';
import type { CSSProperties } from 'react';
import {
  PRESENCE_DECAY_SECONDS_MAX,
  PRESENCE_DECAY_SECONDS_MIN,
  PRESENCE_MARKER_SIZES,
  PRESENCE_MIN_OPACITY_CEILING,
  PRESENCE_OUTLINE_TONES,
  isCloseZoom,
  presenceOutlineColor,
} from '../../lib/field-teammate-presence.ts';
import {
  PRESENCE_LAB_ELAPSED_MAX,
  PRESENCE_LAB_ZOOM_CLOSE,
  PRESENCE_LAB_ZOOM_MAX,
  PRESENCE_LAB_ZOOM_MIN,
  PRESENCE_LAB_ZOOM_OVERVIEW,
} from '../../lib/ux-lab-presence-fixtures.ts';
import type { PresenceLabSettings } from './PresenceCanvas.tsx';
import { useUxLabI18n } from './i18n.ts';

export const PRESENCE_PLAY_SPEEDS = [1, 5, 15] as const;
export type PresencePlaySpeed = typeof PRESENCE_PLAY_SPEEDS[number];

export interface PresenceControlsProps {
  settings: PresenceLabSettings;
  onChange: (patch: Partial<PresenceLabSettings>) => void;
  playing: boolean;
  onTogglePlay: () => void;
  onRestart: () => void;
  speed: PresencePlaySpeed;
  onSpeedChange: (speed: PresencePlaySpeed) => void;
  /** Opacity of the freshest and the stalest marker right now (0–1). */
  readout: { fresh: number; stale: number };
}

const pct = (value: number) => `${Math.round(value * 100)}%`;

export function PresenceControls({
  settings, onChange, playing, onTogglePlay, onRestart, speed, onSpeedChange, readout,
}: PresenceControlsProps) {
  const { t } = useUxLabI18n();
  const close = isCloseZoom(settings.zoom);
  const elapsedWhole = Math.round(settings.elapsed);

  return (
    <section className="ux-pl-panel ux-pl-controls" aria-labelledby="ux-pl-controls-heading">
      <h3 id="ux-pl-controls-heading" className="ux-pl-panel-title">{t('presence.controls.heading')}</h3>

      <div className="ux-pl-field">
        <div className="ux-pl-field-head">
          <label htmlFor="ux-pl-zoom">{t('presence.zoom.label')}</label>
          <output className="ux-num" htmlFor="ux-pl-zoom">{settings.zoom.toFixed(2)}×</output>
        </div>
        <input
          id="ux-pl-zoom" className="ux-pl-range" type="range" data-presence-control="zoom"
          min={PRESENCE_LAB_ZOOM_MIN} max={PRESENCE_LAB_ZOOM_MAX} step={0.05} value={settings.zoom}
          onChange={event => onChange({ zoom: Number(event.currentTarget.value) })}
        />
        <div className="ux-pl-field-foot">
          <span className="ux-pl-state" data-close={close ? 'true' : 'false'}>
            {t(close ? 'presence.zoom.closeActive' : 'presence.zoom.overviewActive')}
          </span>
          <button
            type="button" className="ux-btn ux-pl-zoom-toggle" data-presence-action="zoom-toggle"
            onClick={() => onChange({ zoom: close ? PRESENCE_LAB_ZOOM_OVERVIEW : PRESENCE_LAB_ZOOM_CLOSE })}
          >
            {close ? <MapIcon size={15} aria-hidden="true" /> : <ScanSearch size={15} aria-hidden="true" />}
            <span>{t(close ? 'presence.zoom.toOverview' : 'presence.zoom.toClose')}</span>
          </button>
        </div>
      </div>

      <div className="ux-pl-field">
        <div className="ux-pl-field-head">
          <label htmlFor="ux-pl-decay">{t('presence.decay.label')}</label>
          <output className="ux-num" htmlFor="ux-pl-decay">{t('presence.seconds', { n: settings.decaySeconds })}</output>
        </div>
        <input
          id="ux-pl-decay" className="ux-pl-range" type="range" data-presence-control="decay"
          min={PRESENCE_DECAY_SECONDS_MIN} max={PRESENCE_DECAY_SECONDS_MAX} step={5} value={settings.decaySeconds}
          onChange={event => onChange({ decaySeconds: Number(event.currentTarget.value) })}
        />
      </div>

      <div className="ux-pl-field">
        <div className="ux-pl-field-head">
          <label htmlFor="ux-pl-min-opacity">{t('presence.minOpacity.label')}</label>
          <output className="ux-num" htmlFor="ux-pl-min-opacity">{t('presence.percent', { n: settings.minOpacityPct })}</output>
        </div>
        <input
          id="ux-pl-min-opacity" className="ux-pl-range" type="range" data-presence-control="min-opacity"
          min={0} max={Math.round(PRESENCE_MIN_OPACITY_CEILING * 100)} step={5} value={settings.minOpacityPct}
          onChange={event => onChange({ minOpacityPct: Number(event.currentTarget.value) })}
        />
      </div>

      <div className="ux-pl-field">
        <div className="ux-pl-field-head">
          <label htmlFor="ux-pl-elapsed">{t('presence.elapsed.label')}</label>
          <output className="ux-num" htmlFor="ux-pl-elapsed">{t('presence.seconds', { n: elapsedWhole })}</output>
        </div>
        <div className="ux-pl-scrub">
          <button
            type="button" className="ux-btn ux-btn--icon" data-presence-action="play"
            aria-label={t(playing ? 'presence.pause' : 'presence.play')}
            title={t(playing ? 'presence.pause' : 'presence.play')} onClick={onTogglePlay}
          >
            {playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
          </button>
          <input
            id="ux-pl-elapsed" className="ux-pl-range" type="range" data-presence-control="elapsed"
            min={0} max={PRESENCE_LAB_ELAPSED_MAX} step={1} value={elapsedWhole}
            onChange={event => onChange({ elapsed: Number(event.currentTarget.value) })}
          />
          <button
            type="button" className="ux-btn ux-btn--icon ux-btn--ghost" data-presence-action="restart"
            aria-label={t('presence.restart')} title={t('presence.restart')} onClick={onRestart}
          >
            <RotateCcw size={15} aria-hidden="true" />
          </button>
        </div>
        <div className="ux-pl-field-foot">
          <div className="ux-seg ux-pl-speed" role="group" aria-label={t('presence.speed.label')}>
            {PRESENCE_PLAY_SPEEDS.map(value => (
              <button key={value} type="button" aria-pressed={speed === value} onClick={() => onSpeedChange(value)}>
                <span className="ux-num">{value}×</span>
              </button>
            ))}
          </div>
          <span className="ux-pl-readout ux-num">
            {t('presence.readout.fresh', { value: pct(readout.fresh) })}
            {' · '}
            {t('presence.readout.stale', { value: pct(readout.stale) })}
          </span>
        </div>
      </div>

      <div className="ux-pl-field">
        <span className="ux-pl-field-label" id="ux-pl-size-label">{t('presence.size.label')}</span>
        <div className="ux-seg ux-pl-size" role="group" aria-labelledby="ux-pl-size-label">
          {PRESENCE_MARKER_SIZES.map(size => (
            <button
              key={size} type="button" data-presence-size={size}
              aria-pressed={settings.size === size} onClick={() => onChange({ size })}
            >
              <span>{t(`presence.size.${size}` as const)}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="ux-pl-field">
        <span className="ux-pl-field-label" id="ux-pl-outline-label">
          {t('presence.outline.label')}
          <span className="ux-pl-field-value">{t(`presence.outline.${settings.outline}` as const)}</span>
        </span>
        <div className="ux-pl-swatches" role="group" aria-labelledby="ux-pl-outline-label">
          {PRESENCE_OUTLINE_TONES.map(tone => {
            const color = presenceOutlineColor(tone);
            return (
              <button
                key={tone} type="button" className="ux-pl-swatch" data-presence-outline={tone}
                aria-pressed={settings.outline === tone} aria-label={t(`presence.outline.${tone}` as const)}
                title={t(`presence.outline.${tone}` as const)}
                style={color ? ({ '--pl-swatch': color } as CSSProperties) : undefined}
                onClick={() => onChange({ outline: tone })}
              />
            );
          })}
        </div>
      </div>
    </section>
  );
}

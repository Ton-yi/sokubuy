import { Minus, Plus } from 'lucide-react';
import type { CSSProperties } from 'react';
import {
  PRESENCE_CLOSE_ZOOM_BLEND_START,
  PRESENCE_CLOSE_ZOOM_OPACITY,
  PRESENCE_CLOSE_ZOOM_THRESHOLD,
  PRESENCE_DECAY_SECONDS_MAX,
  PRESENCE_DECAY_SECONDS_MIN,
  PRESENCE_DECAY_STEP_SECONDS,
  PRESENCE_DEFAULT_DECAY_SECONDS,
  PRESENCE_DEFAULT_MIN_OPACITY,
  PRESENCE_MARKER_SIZES,
  PRESENCE_MIN_OPACITY_CEILING,
  PRESENCE_MIN_OPACITY_FLOOR,
  PRESENCE_MIN_OPACITY_STEP_PCT,
  PRESENCE_OUTLINE_TONES,
  presenceOutlineColor,
  stepPresenceSetting,
} from '../../lib/field-teammate-presence.ts';
import { PRESENCE_LAB_ZOOM_MAX, PRESENCE_LAB_ZOOM_MIN } from '../../lib/ux-lab-presence-fixtures.ts';
import type { PresenceLabSettings } from './PresenceCanvas.tsx';
import { useUxLabI18n } from './i18n.ts';

/** One-tap jumps (all on the 5-unit grid); the stepper fine-tunes in between. */
const DECAY_PRESETS = [15, 30, 50, 90, 180] as const;
const MIN_OPACITY_PRESETS = [0, 10, 20, 30, 50] as const;
const MIN_OPACITY_MIN_PCT = Math.round(PRESENCE_MIN_OPACITY_FLOOR * 100);
const MIN_OPACITY_MAX_PCT = Math.round(PRESENCE_MIN_OPACITY_CEILING * 100);

interface PresenceStepperProps {
  id: 'decay' | 'min-opacity';
  label: string;
  /** Quiet cue beside the label, e.g. 「默认 50 秒 · 刻度 5 秒」. */
  cue: string;
  value: number;
  min: number;
  max: number;
  step: number;
  presets: readonly number[];
  format: (value: number) => string;
  decLabel: string;
  incLabel: string;
  presetsLabel: string;
  onChange: (value: number) => void;
}

/**
 * Step-5 stepper: [ − ] value [ + ] joined like a printed tally box, a stepped meter
 * (one segment per step) and one-tap presets. No range thumb fights vertical scrolling,
 * and `touch-action: manipulation` keeps rapid taps from triggering double-tap zoom.
 * The end buttons use aria-disabled (not `disabled`) so keyboard focus is never dropped.
 */
function PresenceStepper({
  id, label, cue, value, min, max, step, presets, format, decLabel, incLabel, presetsLabel, onChange,
}: PresenceStepperProps) {
  const labelId = `ux-pl-${id}-label`;
  const atMin = value <= min;
  const atMax = value >= max;
  const fill = max > min ? Math.round(((value - min) / (max - min)) * 10000) / 100 : 0;
  const meterStyle = { '--pl-fill': `${fill}%`, '--pl-steps': Math.max(1, Math.round((max - min) / step)) } as CSSProperties;
  const nudge = (direction: -1 | 1) => {
    if (direction < 0 ? atMin : atMax) return;
    onChange(stepPresenceSetting(value, direction, min, max, step));
  };

  return (
    <div className="ux-pl-field">
      <div className="ux-pl-field-head">
        <span className="ux-pl-field-label" id={labelId}>{label}</span>
        <span className="ux-pl-field-cue ux-num">{cue}</span>
      </div>
      <div className="ux-pl-stepper" role="group" aria-labelledby={labelId} data-presence-stepper={id}>
        <button
          type="button" className="ux-pl-step-btn" data-presence-step={`${id}:dec`}
          aria-label={decLabel} title={decLabel} aria-disabled={atMin || undefined} onClick={() => nudge(-1)}
        >
          <Minus size={18} strokeWidth={2.2} aria-hidden="true" />
        </button>
        <output className="ux-pl-stepper-value ux-num" aria-live="polite">{format(value)}</output>
        <button
          type="button" className="ux-pl-step-btn" data-presence-step={`${id}:inc`}
          aria-label={incLabel} title={incLabel} aria-disabled={atMax || undefined} onClick={() => nudge(1)}
        >
          <Plus size={18} strokeWidth={2.2} aria-hidden="true" />
        </button>
      </div>
      <span className="ux-pl-meter" aria-hidden="true" style={meterStyle} />
      <div className="ux-pl-presets" role="group" aria-label={presetsLabel}>
        {presets.map(preset => (
          <button
            key={preset} type="button" className="ux-pl-preset ux-num"
            aria-pressed={value === preset} onClick={() => onChange(preset)}
          >
            {format(preset)}
          </button>
        ))}
      </div>
    </div>
  );
}

export interface PresenceControlsProps {
  settings: PresenceLabSettings;
  onChange: (patch: Partial<PresenceLabSettings>) => void;
}

export function PresenceControls({ settings, onChange }: PresenceControlsProps) {
  const { t } = useUxLabI18n();
  const seconds = (n: number) => t('presence.seconds', { n });
  const percent = (n: number) => t('presence.percent', { n });
  const decayLabel = t('presence.decay.label');
  const minOpacityLabel = t('presence.minOpacity.label');

  return (
    <section className="ux-pl-panel ux-pl-controls" aria-labelledby="ux-pl-controls-heading">
      <h3 id="ux-pl-controls-heading" className="ux-pl-panel-title">{t('presence.controls.heading')}</h3>

      <PresenceStepper
        id="decay" label={decayLabel}
        cue={t('presence.decay.cue', { def: PRESENCE_DEFAULT_DECAY_SECONDS, step: PRESENCE_DECAY_STEP_SECONDS })}
        value={settings.decaySeconds} min={PRESENCE_DECAY_SECONDS_MIN} max={PRESENCE_DECAY_SECONDS_MAX}
        step={PRESENCE_DECAY_STEP_SECONDS} presets={DECAY_PRESETS} format={seconds}
        decLabel={t('presence.decay.dec', { n: PRESENCE_DECAY_STEP_SECONDS })}
        incLabel={t('presence.decay.inc', { n: PRESENCE_DECAY_STEP_SECONDS })}
        presetsLabel={t('presence.presets', { label: decayLabel })}
        onChange={decaySeconds => onChange({ decaySeconds })}
      />

      <PresenceStepper
        id="min-opacity" label={minOpacityLabel}
        cue={t('presence.minOpacity.cue', {
          def: Math.round(PRESENCE_DEFAULT_MIN_OPACITY * 100), step: PRESENCE_MIN_OPACITY_STEP_PCT,
        })}
        value={settings.minOpacityPct} min={MIN_OPACITY_MIN_PCT} max={MIN_OPACITY_MAX_PCT}
        step={PRESENCE_MIN_OPACITY_STEP_PCT} presets={MIN_OPACITY_PRESETS} format={percent}
        decLabel={t('presence.minOpacity.dec', { n: PRESENCE_MIN_OPACITY_STEP_PCT })}
        incLabel={t('presence.minOpacity.inc', { n: PRESENCE_MIN_OPACITY_STEP_PCT })}
        presetsLabel={t('presence.presets', { label: minOpacityLabel })}
        onChange={minOpacityPct => onChange({ minOpacityPct })}
      />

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
        <p className="ux-pl-field-note ux-num">
          {t('presence.zoom.band', {
            start: PRESENCE_CLOSE_ZOOM_BLEND_START.toFixed(1),
            full: PRESENCE_CLOSE_ZOOM_THRESHOLD.toFixed(1),
            cap: Math.round(PRESENCE_CLOSE_ZOOM_OPACITY * 100),
          })}
        </p>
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

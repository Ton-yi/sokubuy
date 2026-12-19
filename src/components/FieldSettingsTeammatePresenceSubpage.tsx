import { useId, useMemo, useState, type CSSProperties } from 'react';
import { Minus, Palette, Plus, Timer, Users } from 'lucide-react';
import { LIVE_PRESENCE_OUTLINE_LABELS, LIVE_PRESENCE_SIZE_LABELS } from '../lib/field-live-presence.ts';
import {
  defaultFieldTeammatePresencePreferences,
  type FieldTeammatePresencePreferences,
} from '../lib/field-map-preferences.ts';
import {
  PRESENCE_CLOSE_ZOOM_BLEND_START,
  PRESENCE_CLOSE_ZOOM_OPACITY,
  PRESENCE_CLOSE_ZOOM_THRESHOLD,
  PRESENCE_DECAY_SECONDS_MAX,
  PRESENCE_DECAY_SECONDS_MIN,
  PRESENCE_DECAY_STEP_SECONDS,
  PRESENCE_DEFAULT_DECAY_SECONDS,
  PRESENCE_DEFAULT_MIN_OPACITY,
  PRESENCE_INITIAL_OPACITY,
  PRESENCE_MARKER_SIZES,
  PRESENCE_MIN_OPACITY_CEILING,
  PRESENCE_MIN_OPACITY_FLOOR,
  PRESENCE_MIN_OPACITY_STEP_PCT,
  PRESENCE_OUTLINE_TONES,
  presenceMarkerSpec,
  presenceOutlineColor,
  stepPresenceSetting,
  type PresenceMarkerSize,
} from '../lib/field-teammate-presence.ts';
import { SegmentedControl, SegmentedControlItem } from '../ui/SegmentedControl.tsx';
import { FieldTeammatePresencePreview, PRESENCE_PREVIEW_ZOOM } from './FieldTeammatePresencePreview.tsx';
import { PillToggle, ResetFooter, SectionCard, type FieldSettingsProps } from './FieldSettingsPrimitives.tsx';
import './field-teammate-presence.css';

const sectionIcon = { size: 15, strokeWidth: 2.25 } as const;

/** One-tap jumps (all on the 5-unit grid); the stepper fine-tunes in between. */
const DECAY_PRESETS = [15, 30, 50, 90, 180] as const;
const MIN_OPACITY_PRESETS = [0, 10, 20, 30, 50] as const;
const MIN_OPACITY_MIN_PCT = Math.round(PRESENCE_MIN_OPACITY_FLOOR * 100);
const MIN_OPACITY_MAX_PCT = Math.round(PRESENCE_MIN_OPACITY_CEILING * 100);
const MIN_OPACITY_DEFAULT_PCT = Math.round(PRESENCE_DEFAULT_MIN_OPACITY * 100);
const INITIAL_PCT = Math.round(PRESENCE_INITIAL_OPACITY * 100);
const CAP_PCT = Math.round(PRESENCE_CLOSE_ZOOM_OPACITY * 100);

const seconds = (value: number) => `${value} 秒`;
const percent = (value: number) => `${value}%`;

type StepperProps = {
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
  onChange: (value: number) => void;
};

/**
 * Step-5 stepper: [ − ] value [ + ] joined like a printed tally box, a segmented meter (one segment
 * per step) and one-tap presets. No range thumb fights vertical sheet scrolling, and the end buttons
 * use aria-disabled (not `disabled`) so keyboard focus is never dropped at a bound.
 */
function PresenceStepper({ id, label, cue, value, min, max, step, presets, format, decLabel, incLabel, onChange }: StepperProps) {
  const labelId = useId();
  const atMin = value <= min;
  const atMax = value >= max;
  const fill = max > min ? Math.round(((value - min) / (max - min)) * 10000) / 100 : 0;
  const meterStyle = { '--fps-fill': `${fill}%`, '--fps-steps': Math.max(1, Math.round((max - min) / step)) } as CSSProperties;
  const nudge = (direction: -1 | 1) => {
    if (direction < 0 ? atMin : atMax) return;
    onChange(stepPresenceSetting(value, direction, min, max, step));
  };

  return <div className="field-presence-field">
    <div className="field-presence-field__head">
      <span id={labelId} className="field-settings-label">{label}</span>
      <span className="field-presence-field__cue">{cue}</span>
    </div>
    <div className="field-presence-stepper" role="group" aria-labelledby={labelId} data-presence-stepper={id}>
      <button type="button" className="field-presence-stepper__btn" data-presence-step={`${id}:dec`}
        aria-label={decLabel} title={decLabel} aria-disabled={atMin || undefined} onClick={() => nudge(-1)}>
        <Minus size={18} strokeWidth={2.2} aria-hidden="true" />
      </button>
      <output className="field-presence-stepper__value" aria-live="polite">{format(value)}</output>
      <button type="button" className="field-presence-stepper__btn" data-presence-step={`${id}:inc`}
        aria-label={incLabel} title={incLabel} aria-disabled={atMax || undefined} onClick={() => nudge(1)}>
        <Plus size={18} strokeWidth={2.2} aria-hidden="true" />
      </button>
    </div>
    <span className="field-presence-meter" aria-hidden="true" style={meterStyle} />
    <div className="field-presence-presets" role="group" aria-label={`${label}快捷值`}>
      {presets.map(preset => <button key={preset} type="button" className="field-presence-preset"
        aria-pressed={value === preset} onClick={() => onChange(preset)}>{format(preset)}</button>)}
    </div>
  </div>;
}

/** 「队友位置图标」 subpage: sticky Scheme C live preview, master switch, step-5 steppers and appearance. */
export function TeammatePresenceSubpage({ preferences, onChange }: FieldSettingsProps) {
  const defaults = useMemo(() => defaultFieldTeammatePresencePreferences(), []);
  const presence = preferences.map.teammatePresence;
  const [zoom, setZoom] = useState<number>(PRESENCE_PREVIEW_ZOOM.overview);
  const outlineLabelId = useId();
  const zoomId = useId();
  const isDefault = presence.enabled === defaults.enabled
    && presence.decaySeconds === defaults.decaySeconds
    && presence.minOpacityPercent === defaults.minOpacityPercent
    && presence.size === defaults.size
    && presence.outline === defaults.outline;
  const zoomFill = Math.round(((zoom - PRESENCE_PREVIEW_ZOOM.min) / (PRESENCE_PREVIEW_ZOOM.max - PRESENCE_PREVIEW_ZOOM.min)) * 10000) / 100;
  const compactPx = presenceMarkerSpec('compact').avatar;
  const standardPx = presenceMarkerSpec('standard').avatar;

  function update(patch: Partial<FieldTeammatePresencePreferences>) {
    onChange(v => ({ ...v, map: { ...v.map, teammatePresence: { ...v.map.teammatePresence, ...patch } } }));
  }

  return <div className="field-settings-subpage field-presence-subpage">
    {/* Direct first child of the subpage so it pins to the settings sheet scroller above the cards. */}
    <FieldTeammatePresencePreview presence={presence} zoom={zoom} onZoomChange={setZoom} />

    <SectionCard title="队友位置图标" icon={<Users {...sectionIcon} />}>
      <PillToggle label="在地图上显示队友位置图标"
        description="按队友最近一次购买、摊位标记或展厅签到显示头像；不会挡住摊位点选与拖动。"
        checked={presence.enabled} onChange={enabled => update({ enabled })} />
    </SectionCard>

    <SectionCard title="渐隐与失效" icon={<Timer {...sectionIcon} />}
      badge={<span className="field-settings-status-pill">刻度 5</span>}>
      <p className="field-settings-hint">
        {`最新位置以 ${INITIAL_PCT}% 显示，随时间平滑淡出至失效透明度，外圈细环同步收拢；放大到能看清摊位编号时自动压至 ${CAP_PCT}%。`}
      </p>
      <PresenceStepper id="decay" label="失效时间"
        cue={`默认 ${PRESENCE_DEFAULT_DECAY_SECONDS} 秒 · 刻度 ${PRESENCE_DECAY_STEP_SECONDS} 秒`}
        value={presence.decaySeconds} min={PRESENCE_DECAY_SECONDS_MIN} max={PRESENCE_DECAY_SECONDS_MAX}
        step={PRESENCE_DECAY_STEP_SECONDS} presets={DECAY_PRESETS} format={seconds}
        decLabel={`减少 ${PRESENCE_DECAY_STEP_SECONDS} 秒`} incLabel={`增加 ${PRESENCE_DECAY_STEP_SECONDS} 秒`}
        onChange={decaySeconds => update({ decaySeconds })} />
      <PresenceStepper id="min-opacity" label="失效透明度"
        cue={`默认 ${MIN_OPACITY_DEFAULT_PCT}% · 刻度 ${PRESENCE_MIN_OPACITY_STEP_PCT}%`}
        value={presence.minOpacityPercent} min={MIN_OPACITY_MIN_PCT} max={MIN_OPACITY_MAX_PCT}
        step={PRESENCE_MIN_OPACITY_STEP_PCT} presets={MIN_OPACITY_PRESETS} format={percent}
        decLabel={`降低 ${PRESENCE_MIN_OPACITY_STEP_PCT}%`} incLabel={`提高 ${PRESENCE_MIN_OPACITY_STEP_PCT}%`}
        onChange={minOpacityPercent => update({ minOpacityPercent })} />
    </SectionCard>

    <SectionCard title="外观" icon={<Palette {...sectionIcon} />}>
      <div className="field-settings-segmented-row">
        <span className="field-settings-label">标记尺寸</span>
        <SegmentedControl<PresenceMarkerSize> aria-label="标记尺寸" value={presence.size}
          onValueChange={size => update({ size })} fullWidth size="sm" scene="expressive">
          {PRESENCE_MARKER_SIZES.map(size => <SegmentedControlItem key={size} value={size} data-presence-size={size}>
            {LIVE_PRESENCE_SIZE_LABELS[size]}
          </SegmentedControlItem>)}
        </SegmentedControl>
        <p className="field-settings-hint">{`紧凑 ${compactPx} px · 标准 ${standardPx} px；地图缩放时始终保持同一屏幕尺寸。`}</p>
      </div>

      <div className="field-presence-field">
        <div className="field-presence-field__head">
          <span id={outlineLabelId} className="field-settings-label">外框色</span>
          <span className="field-presence-field__cue">{LIVE_PRESENCE_OUTLINE_LABELS[presence.outline]}</span>
        </div>
        <div className="field-presence-swatches" role="group" aria-labelledby={outlineLabelId}>
          {PRESENCE_OUTLINE_TONES.map(tone => {
            const color = presenceOutlineColor(tone);
            const label = LIVE_PRESENCE_OUTLINE_LABELS[tone];
            return <button key={tone} type="button" className="field-presence-swatch" data-presence-outline={tone}
              aria-pressed={presence.outline === tone} aria-label={label} title={label}
              style={color ? { '--fps-swatch': color } as CSSProperties : undefined}
              onClick={() => update({ outline: tone })} />;
          })}
        </div>
        <p className="field-settings-hint">默认无外框，细环保持纸白；选择色调后细环改用该低饱和色，便于区分底图。</p>
      </div>

      <div className="field-presence-field">
        <div className="field-presence-field__head">
          <label htmlFor={zoomId} className="field-settings-label">预览缩放</label>
          <output htmlFor={zoomId} className="field-presence-field__readout">{`${zoom.toFixed(2)}×`}</output>
        </div>
        <input id={zoomId} type="range" className="field-settings-range" data-presence-control="zoom"
          min={PRESENCE_PREVIEW_ZOOM.min} max={PRESENCE_PREVIEW_ZOOM.max} step={PRESENCE_PREVIEW_ZOOM.step} value={zoom}
          aria-valuetext={`${zoom.toFixed(2)} 倍`}
          style={{ '--field-settings-range-fill': `${zoomFill}%` } as CSSProperties}
          onChange={event => setZoom(Number(event.currentTarget.value))} />
        <p className="field-settings-hint">
          {`仅影响上方预览。实际地图从 ${PRESENCE_CLOSE_ZOOM_BLEND_START.toFixed(1)}× 起平滑渐隐，${PRESENCE_CLOSE_ZOOM_THRESHOLD.toFixed(1)}× 起压至 ${CAP_PCT}%，摊位编号始终清晰可读。`}
        </p>
      </div>
    </SectionCard>

    <ResetFooter disabled={isDefault} onClick={() => onChange(v => ({
      ...v, map: { ...v.map, teammatePresence: defaultFieldTeammatePresencePreferences() },
    }))} />
  </div>;
}

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Link2, Minus, Pencil, Pipette, Plus, RotateCcw, Route, SlidersHorizontal } from 'lucide-react';
import {
  DEFAULT_FIELD_ROUTE_SKIP_CLOSE_DISTANCE_UNITS,
  FIELD_ROUTE_ARROW_COLOR_PRESETS,
  FIELD_ROUTE_ARROW_HEADS,
  FIELD_ROUTE_ARROW_PATTERNS,
  FIELD_ROUTE_COLLINEAR_CURVE_DIRECTIONS,
  FIELD_ROUTE_START_CAPS,
  defaultFieldRouteArrowStyle,
  fieldRouteArrowBounds,
  fieldRouteCollinearCurveSetting,
  fieldRouteCurrentSegmentSetting,
  fieldRouteSkipCloseDistanceUnits,
  resolveFieldRouteSegmentOpacities,
  type FieldRouteArrowHead,
  type FieldRouteArrowPattern,
  type FieldRouteArrowStyle,
  type FieldRouteCollinearCurveDirection,
  type FieldRouteStartCap,
} from '../lib/field-route-arrow-style.ts';
import {
  fieldRouteArrowEndpoints,
  fieldRouteArrowMetrics,
  fieldRouteCollinearInfo,
  fieldRouteSegmentShapes,
  type FieldRouteBoothPosition,
} from '../lib/field-route-map.ts';
import { formatFieldRouteArrowSummary, getFieldTranslator } from '../i18n/field.ts';
import { useFieldDeepMessages, type FieldDeepTranslator } from '../i18n/field-deep.ts';
import { fieldDeepRouteColorLabel } from '../i18n/field-deep-helpers.ts';
import { SegmentedControl, SegmentedControlItem } from '../ui/SegmentedControl.tsx';
import './field-route-arrow-settings.css';

/*
 * Discrete parameters use quick presets plus −/+ nudges; only opacity-like values keep a free slider.
 * Each preset list includes the default value so one tap restores it.
 */
const stepPresets = {
  width: [1, 1.5, 2, 3, 4, 6],
  startOffset: [0, 4, 8, 14, 20],
  endOffset: [0, 6, 9, 14, 20],
  startCapSize: [6, 7, 8, 10, 12, 16],
} as const satisfies Record<string, readonly number[]>;

const skipCloseOptions = Array.from(
  { length: fieldRouteArrowBounds.skipCloseDistanceUnits.max - fieldRouteArrowBounds.skipCloseDistanceUnits.min + 1 },
  (_, index) => fieldRouteArrowBounds.skipCloseDistanceUnits.min + index,
);

function skipCloseStatus(units: number, t: FieldDeepTranslator): string {
  return units === 0 ? t('routeSkipAllDraw') : t('routeSkipWithinUnits', { units });
}

type StepBounds = { readonly min: number; readonly max: number; readonly step: number };

function snapToStep(raw: number, { min, max, step }: StepBounds): number {
  return Math.min(max, Math.max(min, Math.round(raw / step) * step));
}

/** Preset chips flanked by −/+ nudges; every change is discrete (`continuous = false`). */
function RouteStepControl({ label, value, bounds, presets, defaultValue, unit, onSelect, children }: {
  label: string;
  value: number;
  bounds: StepBounds;
  presets: readonly number[];
  defaultValue: number;
  unit: string;
  onSelect: (next: number) => void;
  /** Optional native control kept for assistive technology and the existing slider contract. */
  children?: ReactNode;
}) {
  const { t } = useFieldDeepMessages();
  const titleId = useId();
  const select = (next: number) => {
    const snapped = snapToStep(next, bounds);
    if (snapped !== value) onSelect(snapped);
  };
  return <div className="field-route-style-step" role="group" aria-labelledby={titleId}>
    <div className="field-route-style-step__head">
      <span id={titleId}>{label}</span>
      <output className="field-route-style-step__value">{value}{unit}</output>
    </div>
    <div className="field-route-style-step__controls">
      <button type="button" className="field-route-style-step__nudge"
        aria-label={t('routeStepDecAria', { label, step: bounds.step, unit })}
        disabled={value <= bounds.min} onClick={() => select(value - bounds.step)}>
        <Minus size={15} strokeWidth={2.4} aria-hidden="true" />
      </button>
      <div className="field-route-style-step__presets" data-ui-scene="expressive">
        {presets.map(preset => <button key={preset} type="button" className="field-route-style-step__preset"
          aria-pressed={value === preset}
          aria-label={t('routeStepPresetAria', { label, preset, unit, suffix: preset === defaultValue ? t('routeStepDefaultSuffix') : '' })}
          title={preset === defaultValue ? t('routeStepDefaultTitle') : undefined}
          data-default={preset === defaultValue || undefined}
          onClick={() => select(preset)}>{preset}</button>)}
      </div>
      <button type="button" className="field-route-style-step__nudge"
        aria-label={t('routeStepIncAria', { label, step: bounds.step, unit })}
        disabled={value >= bounds.max} onClick={() => select(value + bounds.step)}>
        <Plus size={15} strokeWidth={2.4} aria-hidden="true" />
      </button>
    </div>
    {children}
  </div>;
}

/*
 * Preview geometry: three booths in one row, the route skipping the middle one.
 * The canvas is taller than the visible band so the control point clamp leaves room to bend either way;
 * the SVG viewBox only shows the band around the row.
 */
const previewCanvas = { width: 260, height: 176 };
const previewView = { y: 40, height: 96 };
const previewBoothSize = { width: 52, height: 26 };
const previewRowY = previewCanvas.height / 2;
function previewBooth(code: string, centerX: number): FieldRouteBoothPosition {
  return {
    code,
    point: { x: centerX / previewCanvas.width, y: previewRowY / previewCanvas.height },
    area: {
      x: (centerX - previewBoothSize.width / 2) / previewCanvas.width,
      y: (previewRowY - previewBoothSize.height / 2) / previewCanvas.height,
      width: previewBoothSize.width / previewCanvas.width,
      height: previewBoothSize.height / previewCanvas.height,
    },
  };
}
const previewBooths = [previewBooth('A-01a', 44), previewBooth('A-02a', 130), previewBooth('A-03a', 216)] as const;
const previewSegment = {
  index: 0,
  from: previewBooths[0].point,
  to: previewBooths[2].point,
  fromBoundary: previewBoothSize.width / 2 / (216 - 44),
  toBoundary: 1 - previewBoothSize.width / 2 / (216 - 44),
};
const previewCollinear = fieldRouteCollinearInfo(previewBooths[0], previewBooths[2], previewBooths, previewSegment);
// The following leg A-03a → A-02a only appears when the current-segment highlight dims the other legs.
const previewNextSegment = {
  index: 1,
  from: previewBooths[2].point,
  to: previewBooths[1].point,
  fromBoundary: previewBoothSize.width / 2 / (216 - 130),
  toBoundary: 1 - previewBoothSize.width / 2 / (216 - 130),
};
const previewNextCollinear = fieldRouteCollinearInfo(previewBooths[2], previewBooths[1], previewBooths, previewNextSegment);
const previewBoothFills = ['#d6362c96', '#eef0ec', '#d66b4152'] as const;
const previewIncludedFill = '#d66b4152';

type PreviewLegShapes = NonNullable<ReturnType<typeof fieldRouteSegmentShapes>>;

function PreviewLeg({ shapes, style, opacity, state }: {
  shapes: PreviewLegShapes;
  style: FieldRouteArrowStyle;
  opacity?: number;
  state?: 'current' | 'dimmed';
}) {
  const dash = style.pattern === 'dashed' ? `${shapes.strokeWidth * 3} ${shapes.strokeWidth * 2.4}` : undefined;
  const startCapFill = style.startCapColor ?? style.color;
  const arrowHeadFill = style.arrowHeadColor ?? style.color;
  return <g opacity={opacity} data-field-route-preview-segment={state}>
    {shapes.curvePath
      ? <path d={shapes.curvePath} fill="none" stroke={style.color} strokeWidth={shapes.strokeWidth}
        strokeDasharray={dash} data-field-route-curve="true" />
      : <line x1={shapes.x1} y1={shapes.y1} x2={shapes.x2} y2={shapes.y2}
        stroke={style.color} strokeWidth={shapes.strokeWidth} strokeDasharray={dash} />}
    {shapes.startCap?.kind === 'circle' && <circle data-field-route-start-cap="circle"
      cx={shapes.startCap.cx} cy={shapes.startCap.cy} r={shapes.startCap.r} fill={startCapFill} />}
    {shapes.startCap?.kind === 'square' && <polygon data-field-route-start-cap="square"
      points={shapes.startCap.points} fill={startCapFill} />}
    {shapes.arrowHeadPath && <path data-field-route-head-shape={style.arrowHead}
      d={shapes.arrowHeadPath} fill={arrowHeadFill} />}
  </g>;
}

export function FieldRouteArrowPreview({ style }: { style: FieldRouteArrowStyle }) {
  const { t } = useFieldDeepMessages();
  const metrics = fieldRouteArrowMetrics(style);
  const { shapes, nextShapes } = useMemo(() => {
    const curve = fieldRouteCollinearCurveSetting(style);
    const shapeStyle = { ...style, collinearCurveDirection: curve.direction, collinearCurveAmount: curve.amount };
    const endpoints = fieldRouteArrowEndpoints(previewSegment, previewCanvas, 1, style, metrics.minArrowPixels);
    const nextEndpoints = fieldRouteArrowEndpoints(previewNextSegment, previewCanvas, 1, style, metrics.minArrowPixels);
    return {
      shapes: fieldRouteSegmentShapes(endpoints, previewCanvas, 1, shapeStyle, previewCollinear),
      nextShapes: fieldRouteSegmentShapes(nextEndpoints, previewCanvas, 1, shapeStyle, previewNextCollinear),
    };
  }, [style, metrics.minArrowPixels]);
  const segmentOpacities = resolveFieldRouteSegmentOpacities(style, Boolean(shapes));
  const showNextLeg = segmentOpacities.activeHighlight && Boolean(nextShapes);
  const startCapFill = style.startCapColor ?? style.color;
  const arrowHeadFill = style.arrowHeadColor ?? style.color;
  // The demo legs always render (they are not adjacent); the threshold is only annotated in the corner.
  const skipCloseUnits = fieldRouteSkipCloseDistanceUnits(style);

  return <div className="field-route-style-preview" aria-hidden="true">
    <span className="field-route-style-preview__badge" data-off={skipCloseUnits === 0 || undefined}>
      {skipCloseUnits === 0 ? t('routeSkipBadgeAll') : t('routeSkipBadgeWithin', { units: skipCloseUnits })}
    </span>
    <svg viewBox={`0 ${previewView.y} ${previewCanvas.width} ${previewView.height}`} width={previewCanvas.width}
      height={previewView.height} overflow="visible">
      {previewBooths.map((booth, index) => {
        const x = booth.area.x * previewCanvas.width, y = booth.area.y * previewCanvas.height;
        return <g key={booth.code}>
          <rect x={x} y={y} width={previewBoothSize.width} height={previewBoothSize.height} rx="4"
            fill={showNextLeg && index === 1 ? previewIncludedFill : previewBoothFills[index]} stroke="#c8cfc6" strokeWidth="1.2" />
          <text x={x + previewBoothSize.width / 2} y={previewRowY + 4} textAnchor="middle"
            className="field-route-style-preview__label">{booth.code}</text>
        </g>;
      })}
      {shapes && <g opacity={segmentOpacities.activeHighlight ? undefined : style.opacity / 100} data-field-route-preview-layer=""
        data-field-route-color={style.color}
        data-field-route-head={style.arrowHead}
        data-field-route-head-color={arrowHeadFill}
        data-field-route-start-cap={style.startCap}
        data-field-route-start-cap-size={style.startCapSize}
        data-field-route-start-cap-color={startCapFill}
        data-field-route-pattern={style.pattern}>
        {showNextLeg && nextShapes && <PreviewLeg shapes={nextShapes} style={style}
          opacity={segmentOpacities.otherOpacity} state="dimmed" />}
        <PreviewLeg shapes={shapes} style={style}
          opacity={segmentOpacities.activeHighlight ? segmentOpacities.currentOpacity : undefined}
          state={segmentOpacities.activeHighlight ? 'current' : undefined} />
      </g>}
    </svg>
  </div>;
}

/** Preview pinned to the top of the surrounding scroll container while the style controls scroll beneath it. */
export function FieldRouteStylePreviewSticky({ style }: { style: FieldRouteArrowStyle }) {
  return <div className="field-route-style-preview-sticky">
    <FieldRouteArrowPreview style={style} />
  </div>;
}

function isLightHexColor(hex: string): boolean {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return false;
  const r = parseInt(match[1].slice(0, 2), 16);
  const g = parseInt(match[1].slice(2, 4), 16);
  const b = parseInt(match[1].slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 >= 170;
}

function EndpointColorRow({
  label,
  value,
  mainColor,
  collapsed,
  panelOpen = true,
  onChange,
  onCommit,
}: {
  label: string;
  value?: string;
  mainColor: string;
  collapsed: boolean;
  panelOpen?: boolean;
  onChange: (color: string | undefined, continuous?: boolean) => void;
  onCommit?: () => void;
}) {
  const { locale, t } = useFieldDeepMessages();
  const [expanded, setExpanded] = useState(false);
  const groupName = useId();
  const stripId = useId();
  const isCustom = value !== undefined && !FIELD_ROUTE_ARROW_COLOR_PRESETS.some(preset => preset.hex === value);
  const isMainColorCustom = !FIELD_ROUTE_ARROW_COLOR_PRESETS.some(preset => preset.hex === mainColor);
  const customInk = isCustom && value ? (isLightHexColor(value) ? '#1a2421' : '#ffffff') : undefined;
  const followText = t('routeColorFollowLine');

  useEffect(() => {
    if (collapsed || !panelOpen) setExpanded(false);
  }, [collapsed, panelOpen]);

  return <div className="field-route-style-color-row" data-expanded={expanded || undefined} data-independent={value !== undefined || undefined}>
    <div className="field-route-style-color-row__bar">
      <button type="button" className="field-route-style-color-row__chip"
        aria-expanded={expanded} aria-controls={stripId}
        onClick={() => setExpanded(open => !open)}>
        <i className="field-route-style-color-row__dot"
          data-mirror={value === undefined || undefined}
          style={{ backgroundColor: value ?? mainColor }} aria-hidden="true" />
        <span className="field-route-style-color-row__text">
          {t('routeColorPairLabel', { label, value: value ? fieldDeepRouteColorLabel(locale, value) : followText })}
        </span>
        <ChevronDown size={13} className="field-route-style-color-row__chevron" aria-hidden="true" />
      </button>
      {value !== undefined && <button type="button" className="text-button field-route-style-color-row__inherit"
        aria-label={t('routeColorInheritAria', { label })}
        onClick={() => onChange(undefined, false)}>{followText}</button>}
    </div>
    <div id={stripId} className="field-route-style-color-row__strip"
      data-expanded={expanded || undefined}
      aria-hidden={!expanded || undefined}
      inert={!expanded}>
      <div className="field-route-style-color-row__strip-inner">
        <div className="field-route-style-color-row__swatches" role="radiogroup" aria-label={label}>
          <label className="field-route-style-swatch field-route-style-swatch--inherit"
            title={followText} data-active={value === undefined || undefined}>
            <input type="radio" name={groupName} aria-label={t('routeColorPairLabel', { label, value: followText })}
              checked={value === undefined}
              onChange={() => onChange(undefined, false)} />
            <i aria-hidden="true"><Link2 size={11} /></i>
          </label>
          {FIELD_ROUTE_ARROW_COLOR_PRESETS.map(preset => {
            const presetLabel = fieldDeepRouteColorLabel(locale, preset.hex);
            return <label key={preset.hex} title={presetLabel} className="field-route-style-swatch">
              <input type="radio" name={groupName} aria-label={t('routeColorPairLabel', { label, value: presetLabel })}
                checked={value === preset.hex}
                onChange={() => onChange(preset.hex, false)} />
              <i style={{ backgroundColor: preset.hex }} aria-hidden="true" />
            </label>;
          })}
          <label className="field-route-style-swatch field-route-style-custom-color" title={t('routeColorCustomTitle')} data-active={isCustom || undefined}>
            <input type="color" aria-label={t('routeColorCustomAria', { label })} value={value ?? mainColor}
              onChange={event => onChange(event.currentTarget.value.toLowerCase(), true)}
              onBlur={onCommit} />
            <span style={{ backgroundColor: isCustom ? value : undefined, color: customInk }} aria-hidden="true">
              <Pipette size={12} />
            </span>
          </label>
        </div>
        {value === undefined && isMainColorCustom && <button type="button" className="text-button field-route-style-color-row__pin"
          aria-label={t('routeColorPinAria', { label })}
          onClick={() => onChange(mainColor, false)}>
          <i className="field-route-style-color-row__pin-dot" style={{ backgroundColor: mainColor }} aria-hidden="true" />
          {t('routeColorPinText', { color: fieldDeepRouteColorLabel(locale, mainColor) })}
        </button>}
      </div>
    </div>
  </div>;
}

export function FieldRouteArrowStyleEditor({ value, onChange, onCommit, compact = false, panelOpen = true }: {
  value: FieldRouteArrowStyle;
  onChange: (patch: Partial<FieldRouteArrowStyle>, continuous?: boolean) => void;
  onCommit?: () => void;
  compact?: boolean;
  panelOpen?: boolean;
}) {
  const { locale, t } = useFieldDeepMessages();
  const arrowHeadLabels: Record<FieldRouteArrowHead, string> = { standard: t('routeHeadStandard'), wide: t('routeHeadWide'), none: t('routeHeadNone') };
  const startCapLabels: Record<FieldRouteStartCap, string> = { none: t('routeCapNone'), circle: t('routeCapCircle'), square: t('routeCapSquare') };
  const patternLabels: Record<FieldRouteArrowPattern, string> = { solid: t('routePatternSolid'), dashed: t('routePatternDashed') };
  const collinearDirectionLabels: Record<FieldRouteCollinearCurveDirection, { label: string; title: string }> = {
    auto: { label: t('routeCollinearAuto'), title: t('routeCollinearAutoTitle') },
    'up-left': { label: t('routeCollinearUpLeft'), title: t('routeCollinearUpLeftTitle') },
    'down-right': { label: t('routeCollinearDownRight'), title: t('routeCollinearDownRightTitle') },
  };
  const colorGroup = useId();
  const arrowHeadTitleId = useId();
  const startCapTitleId = useId();
  const collinearTitleId = useId();
  const collinearHintId = useId();
  const currentSegmentTitleId = useId();
  const currentSegmentHintId = useId();
  const lineTitleId = useId();
  const offsetTitleId = useId();
  const skipCloseTitleId = useId();
  const skipCloseHintId = useId();
  const skipCloseUnits = fieldRouteSkipCloseDistanceUnits(value);
  const currentSegment = fieldRouteCurrentSegmentSetting(value);
  const currentSegmentCollapsed = !currentSegment.highlight;
  const collinear = fieldRouteCollinearCurveSetting(value);
  const collinearStraight = collinear.amount === 0;
  const collinearAmountText = collinearStraight ? t('routeCollinearStraightText') : `${collinear.amount}%`;
  const isCustomColor = !FIELD_ROUTE_ARROW_COLOR_PRESETS.some(preset => preset.hex === value.color);
  const customInk = isCustomColor ? (isLightHexColor(value.color) ? '#1a2421' : '#ffffff') : undefined;
  const arrowHeadCollapsed = value.arrowHead === 'none';
  const startCapCollapsed = value.startCap === 'none';

  return <div className={`field-route-style-editor${compact ? ' is-compact' : ''}`}>
    <fieldset className="field-route-style-colors">
      <legend>{t('routeColorLegend', { color: fieldDeepRouteColorLabel(locale, value.color) })}</legend>
      <div className="field-route-style-swatches">
        {FIELD_ROUTE_ARROW_COLOR_PRESETS.map(preset => {
          const presetLabel = fieldDeepRouteColorLabel(locale, preset.hex);
          return <label key={preset.hex} title={presetLabel} className="field-route-style-swatch">
            <input type="radio" name={colorGroup} aria-label={presetLabel}
              checked={value.color === preset.hex}
              onChange={() => onChange({ color: preset.hex }, false)} />
            <i style={{ backgroundColor: preset.hex }} aria-hidden="true" />
          </label>;
        })}
        <label className="field-route-style-swatch field-route-style-custom-color" title={t('routeColorCustomTitle')} data-active={isCustomColor || undefined}>
          <input type="color" aria-label={t('routeColorCustomRouteAria')} value={value.color}
            onChange={event => onChange({ color: event.currentTarget.value.toLowerCase() }, true)}
            onBlur={onCommit} />
          <span style={{ backgroundColor: isCustomColor ? value.color : undefined, color: customInk }} aria-hidden="true">
            <Pipette size={12} />
          </span>
        </label>
      </div>
    </fieldset>

    <div className="field-route-style-segmented">
      <div className="field-route-style-segment">
        <span className="field-route-style-label">{t('routePatternLabel')}</span>
        <SegmentedControl<FieldRouteArrowPattern> aria-label={t('routePatternLabel')} value={value.pattern}
          onValueChange={pattern => onChange({ pattern }, false)} fullWidth size="sm" scene="expressive">
          {FIELD_ROUTE_ARROW_PATTERNS.map(option =>
            <SegmentedControlItem key={option} value={option}>{patternLabels[option]}</SegmentedControlItem>)}
        </SegmentedControl>
      </div>

      <div className="field-route-style-group" data-group="line" role="group" aria-labelledby={lineTitleId}>
        <div className="field-route-style-group__head">
          <span id={lineTitleId} className="field-route-style-label">{t('routeLineGroupLabel')}</span>
          <span className="field-route-style-group__status">{value.width} px · {value.opacity}%</span>
        </div>
        <div className="field-route-style-group__body field-route-style-group__body--stack">
          <RouteStepControl label={t('routeWidthLabel')} unit=" px" value={value.width}
            bounds={fieldRouteArrowBounds.width} presets={stepPresets.width}
            defaultValue={defaultFieldRouteArrowStyle.width}
            onSelect={width => onChange({ width }, false)} />
          <label className="field-route-style-slider-row">
            <span>{t('routeOpacityLabel')}</span>
            <output aria-hidden="true">{value.opacity}%</output>
            <input type="range" {...fieldRouteArrowBounds.opacity} value={value.opacity}
              aria-label={t('routeOpacityLabel')} aria-valuetext={`${value.opacity}%`}
              onChange={event => onChange({ opacity: event.currentTarget.valueAsNumber }, true)}
              onPointerUp={onCommit} onPointerCancel={onCommit} onKeyUp={onCommit} onBlur={onCommit} />
          </label>
        </div>
      </div>

      <div className="field-route-style-group" data-group="arrow-head" role="group" aria-labelledby={arrowHeadTitleId}>
        <div className="field-route-style-group__head">
          <span id={arrowHeadTitleId} className="field-route-style-label">{t('routeArrowHeadLabel')}</span>
          <span className="field-route-style-group__status"
            data-independent={(!arrowHeadCollapsed && Boolean(value.arrowHeadColor)) ? 'true' : undefined}>
            {arrowHeadCollapsed ? t('routeStateOff')
              : `${arrowHeadLabels[value.arrowHead]} · ${value.arrowHeadColor ? fieldDeepRouteColorLabel(locale, value.arrowHeadColor) : t('routeColorFollowLine')}`}
          </span>
        </div>
        <div className="field-route-style-group__body">
          <SegmentedControl<FieldRouteArrowHead> aria-label={t('routeArrowHeadLabel')} value={value.arrowHead}
            onValueChange={arrowHead => onChange({ arrowHead }, false)} fullWidth size="sm" scene="expressive">
            {FIELD_ROUTE_ARROW_HEADS.map(option =>
              <SegmentedControlItem key={option} value={option}>{arrowHeadLabels[option]}</SegmentedControlItem>)}
          </SegmentedControl>
          <div className="field-route-style-conditional"
            data-collapsed={arrowHeadCollapsed || undefined}
            aria-hidden={arrowHeadCollapsed || undefined}
            inert={arrowHeadCollapsed}>
            <div className="field-route-style-conditional__inner">
              <div className="field-route-style-conditional__body">
                <EndpointColorRow
                  label={t('routeEndColorLabel')}
                  value={value.arrowHeadColor}
                  mainColor={value.color}
                  collapsed={arrowHeadCollapsed}
                  panelOpen={panelOpen}
                  onChange={(arrowHeadColor, continuous) => onChange({ arrowHeadColor }, continuous)}
                  onCommit={onCommit}
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="field-route-style-group" data-group="start-cap" role="group" aria-labelledby={startCapTitleId}>
        <div className="field-route-style-group__head">
          <span id={startCapTitleId} className="field-route-style-label">{t('routeStartCapLabel')}</span>
          <span className="field-route-style-group__status"
            data-independent={(!startCapCollapsed && Boolean(value.startCapColor)) ? 'true' : undefined}>
            {startCapCollapsed ? t('routeStateOff')
              : `${startCapLabels[value.startCap]} · ${value.startCapSize} px${value.startCapColor ? ` · ${fieldDeepRouteColorLabel(locale, value.startCapColor)}` : ''}`}
          </span>
        </div>
        <div className="field-route-style-group__body">
          <SegmentedControl<FieldRouteStartCap> aria-label={t('routeStartCapLabel')} value={value.startCap}
            onValueChange={startCap => onChange({ startCap }, false)} fullWidth size="sm" scene="expressive">
            {FIELD_ROUTE_START_CAPS.map(option =>
              <SegmentedControlItem key={option} value={option}>{startCapLabels[option]}</SegmentedControlItem>)}
          </SegmentedControl>
          <div className="field-route-style-conditional"
            data-collapsed={startCapCollapsed || undefined}
            aria-hidden={startCapCollapsed || undefined}
            inert={startCapCollapsed}>
            <div className="field-route-style-conditional__inner">
              <div className="field-route-style-conditional__body">
                <RouteStepControl label={t('routeStartCapSizeLabel')} unit=" px" value={value.startCapSize}
                  bounds={fieldRouteArrowBounds.startCapSize} presets={stepPresets.startCapSize}
                  defaultValue={defaultFieldRouteArrowStyle.startCapSize}
                  onSelect={startCapSize => onChange({ startCapSize }, false)}>
                  {/* Visually hidden native slider: keeps arrow-key adjustment for assistive technology. */}
                  <input type="range" className="field-route-style-step__native"
                    {...fieldRouteArrowBounds.startCapSize} value={value.startCapSize}
                    aria-label={t('routeStartCapSizeLabel')} aria-valuetext={`${value.startCapSize} px`}
                    onChange={event => onChange({ startCapSize: event.currentTarget.valueAsNumber }, true)}
                    onPointerUp={onCommit} onPointerCancel={onCommit} onKeyUp={onCommit} onBlur={onCommit} />
                </RouteStepControl>
                <EndpointColorRow
                  label={t('routeStartColorLabel')}
                  value={value.startCapColor}
                  mainColor={value.color}
                  collapsed={startCapCollapsed}
                  panelOpen={panelOpen}
                  onChange={(startCapColor, continuous) => onChange({ startCapColor }, continuous)}
                  onCommit={onCommit}
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="field-route-style-group" data-group="offsets" role="group" aria-labelledby={offsetTitleId}>
        <div className="field-route-style-group__head">
          <span id={offsetTitleId} className="field-route-style-label">{t('routeOffsetGroupLabel')}</span>
          <span className="field-route-style-group__status">{t('routeOffsetStatus', { start: value.startOffset, end: value.endOffset })}</span>
        </div>
        <div className="field-route-style-group__body field-route-style-group__body--stack">
          <RouteStepControl label={t('routeStartOffsetLabel')} unit=" px" value={value.startOffset}
            bounds={fieldRouteArrowBounds.startOffset} presets={stepPresets.startOffset}
            defaultValue={defaultFieldRouteArrowStyle.startOffset}
            onSelect={startOffset => onChange({ startOffset }, false)} />
          <RouteStepControl label={t('routeEndOffsetLabel')} unit=" px" value={value.endOffset}
            bounds={fieldRouteArrowBounds.endOffset} presets={stepPresets.endOffset}
            defaultValue={defaultFieldRouteArrowStyle.endOffset}
            onSelect={endOffset => onChange({ endOffset }, false)} />
        </div>
      </div>

      <div className="field-route-style-group" data-group="collinear-curve" role="group"
        aria-labelledby={collinearTitleId} aria-describedby={collinearHintId}>
        <div className="field-route-style-group__head">
          <span id={collinearTitleId} className="field-route-style-label">{t('routeCollinearGroupLabel')}</span>
          <span className="field-route-style-group__status" data-straight={collinearStraight || undefined}>
            {collinearStraight ? t('routeCollinearStraightShort') : `${collinearDirectionLabels[collinear.direction].label} · ${collinear.amount}%`}
          </span>
        </div>
        <div className="field-route-style-group__body field-route-style-collinear">
          <SegmentedControl<FieldRouteCollinearCurveDirection> aria-label={t('routeCollinearDirAria')} value={collinear.direction}
            onValueChange={collinearCurveDirection => onChange({ collinearCurveDirection }, false)}
            fullWidth size="sm" scene="expressive">
            {FIELD_ROUTE_COLLINEAR_CURVE_DIRECTIONS.map(option =>
              <SegmentedControlItem key={option} value={option} title={collinearDirectionLabels[option].title}>
                {collinearDirectionLabels[option].label}
              </SegmentedControlItem>)}
          </SegmentedControl>
          <label className="field-route-style-slider-row" data-straight={collinearStraight || undefined}>
            <span>{t('routeCollinearAmountLabel')}</span>
            <output aria-hidden="true">{collinearAmountText}</output>
            <input type="range" {...fieldRouteArrowBounds.collinearCurveAmount} value={collinear.amount}
              aria-label={t('routeCollinearAmountLabel')} aria-valuetext={collinearAmountText}
              onChange={event => onChange({ collinearCurveAmount: event.currentTarget.valueAsNumber }, true)}
              onPointerUp={onCommit} onPointerCancel={onCommit} onKeyUp={onCommit} onBlur={onCommit} />
          </label>
          <p id={collinearHintId} className="field-route-style-hint">
            {t('routeCollinearHint')}
          </p>
        </div>
      </div>

      <div className="field-route-style-group" data-group="current-segment" role="group"
        aria-labelledby={currentSegmentTitleId} aria-describedby={currentSegmentHintId}>
        <div className="field-route-style-group__head">
          <span id={currentSegmentTitleId} className="field-route-style-label">{t('routeCurrentSegLabel')}</span>
          <span className="field-route-style-group__status">
            {currentSegment.highlight ? t('routeCurrentSegOnStatus', { opacity: currentSegment.opacity }) : t('routeStateOff')}
          </span>
        </div>
        <div className="field-route-style-group__body">
          <SegmentedControl<'on' | 'off'> aria-label={t('routeCurrentSegLabel')} value={currentSegment.highlight ? 'on' : 'off'}
            onValueChange={next => onChange({ highlightCurrentSegment: next === 'on' }, false)}
            fullWidth size="sm" scene="expressive">
            <SegmentedControlItem value="on">{t('routeStateOn')}</SegmentedControlItem>
            <SegmentedControlItem value="off">{t('routeStateOff')}</SegmentedControlItem>
          </SegmentedControl>
          <div className="field-route-style-conditional"
            data-collapsed={currentSegmentCollapsed || undefined}
            aria-hidden={currentSegmentCollapsed || undefined}
            inert={currentSegmentCollapsed}>
            <div className="field-route-style-conditional__inner">
              <div className="field-route-style-conditional__body">
                <label className="field-route-style-slider-row">
                  <span>{t('routeCurrentSegOpacityLabel')}</span>
                  <output aria-hidden="true">{currentSegment.opacity}%</output>
                  <input type="range" {...fieldRouteArrowBounds.currentSegmentOpacity} value={currentSegment.opacity}
                    aria-label={t('routeCurrentSegOpacityLabel')} aria-valuetext={`${currentSegment.opacity}%`}
                    onChange={event => onChange({ currentSegmentOpacity: event.currentTarget.valueAsNumber }, true)}
                    onPointerUp={onCommit} onPointerCancel={onCommit} onKeyUp={onCommit} onBlur={onCommit} />
                </label>
              </div>
            </div>
          </div>
          <p id={currentSegmentHintId} className="field-route-style-hint">
            {t('routeCurrentSegHint')}
          </p>
        </div>
      </div>

      <div className="field-route-style-group" data-group="skip-close" role="group"
        aria-labelledby={skipCloseTitleId} aria-describedby={skipCloseHintId}>
        <div className="field-route-style-group__head">
          <span id={skipCloseTitleId} className="field-route-style-label">{t('routeSkipCloseLabel')}</span>
          <span className="field-route-style-group__status">
            {skipCloseStatus(skipCloseUnits, t)}
          </span>
        </div>
        <div className="field-route-style-group__body field-route-style-group__body--stack">
          <SegmentedControl<string> aria-label={t('routeSkipCloseLabel')} value={String(skipCloseUnits)}
            onValueChange={next => onChange({
              skipCloseDistanceUnits: snapToStep(Number(next), fieldRouteArrowBounds.skipCloseDistanceUnits),
            }, false)}
            fullWidth size="md" scene="expressive" className="field-route-style-skip-scale">
            {skipCloseOptions.map(units => <SegmentedControlItem key={units} value={String(units)}
              className="field-route-style-skip-scale__item"
              aria-label={units === 0 ? t('routeSkipAllDraw') : t('routeSkipCloseItemAria', { units })}
              title={`${skipCloseStatus(units, t)}${units === DEFAULT_FIELD_ROUTE_SKIP_CLOSE_DISTANCE_UNITS ? t('routeStepDefaultSuffix') : ''}`}
              data-default={units === DEFAULT_FIELD_ROUTE_SKIP_CLOSE_DISTANCE_UNITS || undefined}>
              {units === 0 ? t('routeSkipBadgeAll') : units}
            </SegmentedControlItem>)}
          </SegmentedControl>
          <p id={skipCloseHintId} className="field-route-style-hint">
            {t('routeSkipCloseHint')}
          </p>
        </div>
      </div>
    </div>
  </div>;
}

export type FieldRouteArrowSettingsProps = {
  routeName: string;
  progress?: string;
  practice?: boolean;
  editable: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  value: FieldRouteArrowStyle;
  /** 'run': live/practice capsule (personal switch + jump to editor, no shared style mutation). 'draft': route editor draft map preview. */
  mode?: 'run' | 'draft';
  visibility?: 'shared' | 'private';
  usePersonalStyle?: boolean;
  toggleDisabled?: boolean;
  onTogglePersonalStyle?: (usePersonalStyle: boolean) => void;
  onEditRoute?: () => void;
  onOpenPersonalSettings?: () => void;
  draftIntrinsicStyle?: FieldRouteArrowStyle;
  matchesPersonalDefault?: boolean;
  onLoadPersonalDefault?: () => void;
  /** Legacy / draft props preserved for compatibility */
  hasOverride?: boolean;
  saveNotice?: string;
  onPatch?: (patch: Partial<FieldRouteArrowStyle>, continuous?: boolean) => void;
  onCommit?: () => void;
  onResetOverride?: () => void;
};

export default function FieldRouteArrowSettings({
  routeName,
  progress,
  practice = false,
  editable,
  open,
  onOpenChange,
  value,
  mode,
  visibility = 'shared',
  usePersonalStyle = false,
  toggleDisabled = false,
  onTogglePersonalStyle,
  onEditRoute,
  onOpenPersonalSettings,
  draftIntrinsicStyle,
  matchesPersonalDefault = false,
  onLoadPersonalDefault,
  hasOverride = false,
  saveNotice,
  onPatch,
  onCommit,
  onResetOverride,
}: FieldRouteArrowSettingsProps) {
  const { locale, t } = useFieldDeepMessages();
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const panelId = useId();
  const expanded = editable && open;
  const isRunMode = mode === 'run';
  const isDraftMode = mode === 'draft';
  const ringActive = isRunMode ? usePersonalStyle : (isDraftMode ? !matchesPersonalDefault : hasOverride);

  useEffect(() => {
    if (!expanded) return;
    function closeOutside(event: Event) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) onOpenChangeRef.current(false);
    }
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('focusin', closeOutside);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('focusin', closeOutside);
    };
  }, [expanded]);

  if (!editable) {
    return <div className="live-field-route-map-title" title={routeName}>
      <Route size={17} aria-hidden="true" />
      <div>
        <strong>{routeName}</strong>
        {progress && <span role="status">{practice ? t('routePracticePrefix') : ''}{progress}</span>}
      </div>
    </div>;
  }

  return <div ref={container} className="field-route-arrow-settings"
    data-open={expanded || undefined}
    data-mode={mode}
    data-visibility={mode ? visibility : undefined}
    data-override={ringActive || undefined}
    data-no-swipe
    onKeyDown={event => {
      if (!expanded || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      trigger.current?.focus({ preventScroll: true });
    }}>
    <button ref={trigger} type="button" className="live-field-route-map-title"
      title={isRunMode ? t('routeRunTitleHint', { name: routeName }) : t('routeDraftTitleHint', { name: routeName })}
      aria-expanded={expanded} aria-controls={panelId}
      onClick={() => onOpenChange(!expanded)}>
      <Route size={17} aria-hidden="true" />
      <div>
        <strong>{isDraftMode ? t('routeDraftPrefix', { name: routeName }) : routeName}</strong>
        {progress ? <span role="status">{practice ? t('routePracticePrefix') : ''}{progress}</span>
          : isDraftMode && <span role="status">{t('routeDraftPreviewStatus')}</span>}
      </div>
      <span className="live-field-route-map-title__indicator" aria-hidden="true">
        {isRunMode && <small className="live-field-route-map-title__vis" data-visibility={visibility}>
          {visibility === 'private' ? t('routeVisPrivateShort') : t('routeVisSharedShort')}
        </small>}
        <i className="live-field-route-map-title__swatch" style={{ backgroundColor: value.color }} />
        <ChevronDown size={15} className="live-field-route-map-title__chevron" />
      </span>
    </button>
    <div id={panelId} className="field-route-arrow-settings__collapse" data-open={expanded || undefined}
      aria-hidden={!expanded || undefined} inert={!expanded}>
      <div className="field-route-arrow-settings__collapse-inner">
        {isRunMode ? (
          <div className="field-route-arrow-settings__fields" role="region" aria-label={t('routeRunSettingsAria')}>
            <div className="field-route-arrow-settings__panel-head">
              <div className="field-route-arrow-settings__panel-title">
                <strong>{t('routeRunSettingsTitle')}</strong>
                <span className="field-route-arrow-settings__badge" data-customized={usePersonalStyle || undefined}>
                  {usePersonalStyle ? t('routeBadgePersonal') : t('routeBadgeRouteStyle')}
                </span>
              </div>
              <span className="field-route-arrow-settings__vis-pill" data-visibility={visibility}>
                {visibility === 'private' ? t('routeVisPrivateFull') : t('routeVisSharedFull')}
              </span>
            </div>
            {saveNotice && <p className="field-route-arrow-settings__notice" role="status">{saveNotice}</p>}
            <FieldRouteArrowPreview style={value} />
            <p className="field-route-arrow-settings__summary">{formatFieldRouteArrowSummary(value, locale, getFieldTranslator(locale))}</p>
            <label className="field-route-arrow-settings__personal-toggle">
              <span>
                <strong>{t('routeUsePersonalTitle')}</strong>
                <small>{t('routeUsePersonalDescRun')}</small>
              </span>
              <input type="checkbox" role="switch" aria-label={t('routeUsePersonalTitle')}
                checked={usePersonalStyle} disabled={toggleDisabled}
                onChange={event => onTogglePersonalStyle?.(event.currentTarget.checked)} />
            </label>
            {(onEditRoute || onOpenPersonalSettings) && <div className="field-route-arrow-settings__actions">
              {onEditRoute && <button type="button" className="secondary" onClick={() => {
                onOpenChange(false);
                onEditRoute();
              }}><Pencil size={14} aria-hidden="true" />{t('routeEditBtn')}</button>}
              {onOpenPersonalSettings && <button type="button" className="text-button" onClick={() => {
                onOpenChange(false);
                onOpenPersonalSettings();
              }}><SlidersHorizontal size={14} aria-hidden="true" />{t('routePersonalDefaultBtn')}</button>}
            </div>}
          </div>
        ) : isDraftMode ? (
          <div className="field-route-arrow-settings__fields" role="region" aria-label={t('routeDraftStyleTitle')}>
            <div className="field-route-arrow-settings__panel-head">
              <div className="field-route-arrow-settings__panel-title">
                <strong>{t('routeDraftStyleTitle')}</strong>
                <span className="field-route-arrow-settings__badge">{t('routeSavedToApplyBadge')}</span>
              </div>
              {onLoadPersonalDefault && <button type="button" className="text-button field-route-arrow-settings__reset"
                title={t('routeLoadPersonalTitle')} aria-label={t('routeLoadPersonalTitle')}
                disabled={matchesPersonalDefault} onClick={onLoadPersonalDefault}>
                <RotateCcw size={13} aria-hidden="true" />{t('routeLoadPersonalShort')}
              </button>}
            </div>
            <FieldRouteStylePreviewSticky style={draftIntrinsicStyle ?? value} />
            {onTogglePersonalStyle && <label className="field-route-arrow-settings__personal-toggle">
              <span>
                <strong>{t('routeUsePersonalTitle')}</strong>
                <small>{t('routeUsePersonalDescDraft')}</small>
              </span>
              <input type="checkbox" role="switch" aria-label={t('routeUsePersonalTitle')}
                checked={usePersonalStyle} disabled={toggleDisabled}
                onChange={event => onTogglePersonalStyle(event.currentTarget.checked)} />
            </label>}
            {usePersonalStyle && <p className="field-route-arrow-settings__notice" role="status">
              {t('routeDraftPersonalNotice')}
            </p>}
            {saveNotice && <p className="field-route-arrow-settings__notice" role="status">{saveNotice}</p>}
            {onPatch && <FieldRouteArrowStyleEditor value={draftIntrinsicStyle ?? value}
              onChange={onPatch} onCommit={onCommit} compact panelOpen={expanded} />}
          </div>
        ) : (
          <div className="field-route-arrow-settings__fields" role="region" aria-label={t('routeCurrentStyleTitle')}>
            <div className="field-route-arrow-settings__panel-head">
              <div className="field-route-arrow-settings__panel-title">
                <strong>{t('routeCurrentStyleTitle')}</strong>
                <span className="field-route-arrow-settings__badge" data-customized={hasOverride || undefined}>
                  {hasOverride ? t('routeCustomizedBadge') : t('routeFollowDefaultBadge')}
                </span>
              </div>
              <button type="button" className="text-button field-route-arrow-settings__reset"
                title={t('routeRestorePersonalTitle')} aria-label={t('routeRestorePersonalTitle')}
                disabled={!hasOverride} onClick={onResetOverride}>
                <RotateCcw size={13} aria-hidden="true" />{t('routeRestoreDefaultBtn')}
              </button>
            </div>
            <FieldRouteStylePreviewSticky style={value} />
            {saveNotice && <p className="field-route-arrow-settings__notice" role="status">{saveNotice}</p>}
            {onPatch && <FieldRouteArrowStyleEditor value={value} onChange={onPatch} onCommit={onCommit} compact panelOpen={expanded} />}
          </div>
        )}
      </div>
    </div>
  </div>;
}

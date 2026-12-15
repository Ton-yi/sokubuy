import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Link2, Pencil, Pipette, RotateCcw, Route, SlidersHorizontal } from 'lucide-react';
import {
  FIELD_ROUTE_ARROW_COLOR_PRESETS,
  FIELD_ROUTE_ARROW_HEADS,
  FIELD_ROUTE_ARROW_PATTERNS,
  FIELD_ROUTE_COLLINEAR_CURVE_DIRECTIONS,
  FIELD_ROUTE_START_CAPS,
  fieldRouteArrowBounds,
  fieldRouteArrowColorLabel,
  fieldRouteCollinearCurveSetting,
  fieldRouteCurrentSegmentSetting,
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
import { summarizeRouteArrowStyle } from '../lib/field-settings-presets.ts';
import { SegmentedControl, SegmentedControlItem } from '../ui/SegmentedControl.tsx';
import './field-route-arrow-settings.css';

const sliders = [
  { key: 'width', label: '粗细', unit: ' px' },
  { key: 'opacity', label: '透明度', unit: '%' },
  { key: 'startOffset', label: '起点离摊位', unit: ' px' },
  { key: 'endOffset', label: '终点离摊位', unit: ' px' },
] as const;

const arrowHeadLabels: Record<FieldRouteArrowHead, string> = {
  standard: '标准',
  wide: '宽大',
  none: '无',
};

const startCapLabels: Record<FieldRouteStartCap, string> = {
  none: '无',
  circle: '圆形',
  square: '方形',
};

const patternLabels: Record<FieldRouteArrowPattern, string> = {
  solid: '实线',
  dashed: '虚线',
};

const collinearDirectionLabels: Record<FieldRouteCollinearCurveDirection, { label: string; title: string }> = {
  auto: { label: '自动避让', title: '自动选择障碍较少、离地图边缘较远的一侧' },
  'up-left': { label: '上／左', title: '统一向一侧（上／左）弯曲' },
  'down-right': { label: '下／右', title: '统一向另一侧（下／右）弯曲' },
};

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

  return <div className="field-route-style-preview" aria-hidden="true">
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
  const [expanded, setExpanded] = useState(false);
  const groupName = useId();
  const stripId = useId();
  const isCustom = value !== undefined && !FIELD_ROUTE_ARROW_COLOR_PRESETS.some(preset => preset.hex === value);
  const isMainColorCustom = !FIELD_ROUTE_ARROW_COLOR_PRESETS.some(preset => preset.hex === mainColor);
  const customInk = isCustom && value ? (isLightHexColor(value) ? '#1a2421' : '#ffffff') : undefined;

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
          {label}：{value ? fieldRouteArrowColorLabel(value) : '跟随线色'}
        </span>
        <ChevronDown size={13} className="field-route-style-color-row__chevron" aria-hidden="true" />
      </button>
      {value !== undefined && <button type="button" className="text-button field-route-style-color-row__inherit"
        aria-label={`${label}恢复跟随线色`}
        onClick={() => onChange(undefined, false)}>跟随线色</button>}
    </div>
    <div id={stripId} className="field-route-style-color-row__strip"
      data-expanded={expanded || undefined}
      aria-hidden={!expanded || undefined}
      inert={!expanded}>
      <div className="field-route-style-color-row__strip-inner">
        <div className="field-route-style-color-row__swatches" role="radiogroup" aria-label={label}>
          <label className="field-route-style-swatch field-route-style-swatch--inherit"
            title="跟随线色" data-active={value === undefined || undefined}>
            <input type="radio" name={groupName} aria-label={`${label}：跟随线色`}
              checked={value === undefined}
              onChange={() => onChange(undefined, false)} />
            <i aria-hidden="true"><Link2 size={11} /></i>
          </label>
          {FIELD_ROUTE_ARROW_COLOR_PRESETS.map(preset => <label key={preset.hex} title={preset.label} className="field-route-style-swatch">
            <input type="radio" name={groupName} aria-label={`${label}：${preset.label}`}
              checked={value === preset.hex}
              onChange={() => onChange(preset.hex, false)} />
            <i style={{ backgroundColor: preset.hex }} aria-hidden="true" />
          </label>)}
          <label className="field-route-style-swatch field-route-style-custom-color" title="自定义颜色" data-active={isCustom || undefined}>
            <input type="color" aria-label={`自定义${label}`} value={value ?? mainColor}
              onChange={event => onChange(event.currentTarget.value.toLowerCase(), true)}
              onBlur={onCommit} />
            <span style={{ backgroundColor: isCustom ? value : undefined, color: customInk }} aria-hidden="true">
              <Pipette size={12} />
            </span>
          </label>
        </div>
        {value === undefined && isMainColorCustom && <button type="button" className="text-button field-route-style-color-row__pin"
          aria-label={`${label}固定当前线色`}
          onClick={() => onChange(mainColor, false)}>
          <i className="field-route-style-color-row__pin-dot" style={{ backgroundColor: mainColor }} aria-hidden="true" />
          固定当前线色（{fieldRouteArrowColorLabel(mainColor)}）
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
  const colorGroup = useId();
  const arrowHeadTitleId = useId();
  const startCapTitleId = useId();
  const collinearTitleId = useId();
  const collinearHintId = useId();
  const currentSegmentTitleId = useId();
  const currentSegmentHintId = useId();
  const currentSegment = fieldRouteCurrentSegmentSetting(value);
  const currentSegmentCollapsed = !currentSegment.highlight;
  const collinear = fieldRouteCollinearCurveSetting(value);
  const collinearStraight = collinear.amount === 0;
  const collinearAmountText = collinearStraight ? '0%（直线）' : `${collinear.amount}%`;
  const isCustomColor = !FIELD_ROUTE_ARROW_COLOR_PRESETS.some(preset => preset.hex === value.color);
  const customInk = isCustomColor ? (isLightHexColor(value.color) ? '#1a2421' : '#ffffff') : undefined;
  const arrowHeadCollapsed = value.arrowHead === 'none';
  const startCapCollapsed = value.startCap === 'none';

  return <div className={`field-route-style-editor${compact ? ' is-compact' : ''}`}>
    <fieldset className="field-route-style-colors">
      <legend>路线颜色 · {fieldRouteArrowColorLabel(value.color)}</legend>
      <div className="field-route-style-swatches">
        {FIELD_ROUTE_ARROW_COLOR_PRESETS.map(preset => <label key={preset.hex} title={preset.label} className="field-route-style-swatch">
          <input type="radio" name={colorGroup} aria-label={preset.label}
            checked={value.color === preset.hex}
            onChange={() => onChange({ color: preset.hex }, false)} />
          <i style={{ backgroundColor: preset.hex }} aria-hidden="true" />
        </label>)}
        <label className="field-route-style-swatch field-route-style-custom-color" title="自定义颜色" data-active={isCustomColor || undefined}>
          <input type="color" aria-label="自定义路线颜色" value={value.color}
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
        <span className="field-route-style-label">线型</span>
        <SegmentedControl<FieldRouteArrowPattern> aria-label="线型" value={value.pattern}
          onValueChange={pattern => onChange({ pattern }, false)} fullWidth size="sm" scene="expressive">
          {FIELD_ROUTE_ARROW_PATTERNS.map(option =>
            <SegmentedControlItem key={option} value={option}>{patternLabels[option]}</SegmentedControlItem>)}
        </SegmentedControl>
      </div>

      <div className="field-route-style-group" data-group="arrow-head" role="group" aria-labelledby={arrowHeadTitleId}>
        <div className="field-route-style-group__head">
          <span id={arrowHeadTitleId} className="field-route-style-label">箭头顶点</span>
          <span className="field-route-style-group__status"
            data-independent={(!arrowHeadCollapsed && Boolean(value.arrowHeadColor)) ? 'true' : undefined}>
            {arrowHeadCollapsed ? '关闭'
              : `${arrowHeadLabels[value.arrowHead]} · ${value.arrowHeadColor ? fieldRouteArrowColorLabel(value.arrowHeadColor) : '跟随线色'}`}
          </span>
        </div>
        <div className="field-route-style-group__body">
          <SegmentedControl<FieldRouteArrowHead> aria-label="箭头顶点" value={value.arrowHead}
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
                  label="终点颜色"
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
          <span id={startCapTitleId} className="field-route-style-label">起点样式</span>
          <span className="field-route-style-group__status"
            data-independent={(!startCapCollapsed && Boolean(value.startCapColor)) ? 'true' : undefined}>
            {startCapCollapsed ? '关闭'
              : `${startCapLabels[value.startCap]} · ${value.startCapSize} px${value.startCapColor ? ` · ${fieldRouteArrowColorLabel(value.startCapColor)}` : ''}`}
          </span>
        </div>
        <div className="field-route-style-group__body">
          <SegmentedControl<FieldRouteStartCap> aria-label="起点样式" value={value.startCap}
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
                <label className="field-route-style-slider-row">
                  <span>起点大小</span>
                  <output aria-hidden="true">{value.startCapSize} px</output>
                  <input type="range" {...fieldRouteArrowBounds.startCapSize} value={value.startCapSize}
                    aria-label="起点大小" aria-valuetext={`${value.startCapSize} px`}
                    onChange={event => onChange({ startCapSize: event.currentTarget.valueAsNumber }, true)}
                    onPointerUp={onCommit} onPointerCancel={onCommit} onKeyUp={onCommit} onBlur={onCommit} />
                </label>
                <EndpointColorRow
                  label="起点颜色"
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

      <div className="field-route-style-group" data-group="collinear-curve" role="group"
        aria-labelledby={collinearTitleId} aria-describedby={collinearHintId}>
        <div className="field-route-style-group__head">
          <span id={collinearTitleId} className="field-route-style-label">共线绕行</span>
          <span className="field-route-style-group__status" data-straight={collinearStraight || undefined}>
            {collinearStraight ? '直线' : `${collinearDirectionLabels[collinear.direction].label} · ${collinear.amount}%`}
          </span>
        </div>
        <div className="field-route-style-group__body field-route-style-collinear">
          <SegmentedControl<FieldRouteCollinearCurveDirection> aria-label="共线弯曲方向" value={collinear.direction}
            onValueChange={collinearCurveDirection => onChange({ collinearCurveDirection }, false)}
            fullWidth size="sm" scene="expressive">
            {FIELD_ROUTE_COLLINEAR_CURVE_DIRECTIONS.map(option =>
              <SegmentedControlItem key={option} value={option} title={collinearDirectionLabels[option].title}>
                {collinearDirectionLabels[option].label}
              </SegmentedControlItem>)}
          </SegmentedControl>
          <label className="field-route-style-slider-row" data-straight={collinearStraight || undefined}>
            <span>共线弯曲曲度</span>
            <output aria-hidden="true">{collinearAmountText}</output>
            <input type="range" {...fieldRouteArrowBounds.collinearCurveAmount} value={collinear.amount}
              aria-label="共线弯曲曲度" aria-valuetext={collinearAmountText}
              onChange={event => onChange({ collinearCurveAmount: event.currentTarget.valueAsNumber }, true)}
              onPointerUp={onCommit} onPointerCancel={onCommit} onKeyUp={onCommit} onBlur={onCommit} />
          </label>
          <p id={collinearHintId} className="field-route-style-hint">
            仅在起终点同行／同列且中间隔着其他摊位时弯曲绕开；0% 保持直线。
          </p>
        </div>
      </div>

      <div className="field-route-style-group" data-group="current-segment" role="group"
        aria-labelledby={currentSegmentTitleId} aria-describedby={currentSegmentHintId}>
        <div className="field-route-style-group__head">
          <span id={currentSegmentTitleId} className="field-route-style-label">当前前往路段高亮</span>
          <span className="field-route-style-group__status">
            {currentSegment.highlight ? `开启 · ${currentSegment.opacity}%` : '关闭'}
          </span>
        </div>
        <div className="field-route-style-group__body">
          <SegmentedControl<'on' | 'off'> aria-label="当前前往路段高亮" value={currentSegment.highlight ? 'on' : 'off'}
            onValueChange={next => onChange({ highlightCurrentSegment: next === 'on' }, false)}
            fullWidth size="sm" scene="expressive">
            <SegmentedControlItem value="on">开启</SegmentedControlItem>
            <SegmentedControlItem value="off">关闭</SegmentedControlItem>
          </SegmentedControl>
          <div className="field-route-style-conditional"
            data-collapsed={currentSegmentCollapsed || undefined}
            aria-hidden={currentSegmentCollapsed || undefined}
            inert={currentSegmentCollapsed}>
            <div className="field-route-style-conditional__inner">
              <div className="field-route-style-conditional__body">
                <label className="field-route-style-slider-row">
                  <span>当前路段不透明度</span>
                  <output aria-hidden="true">{currentSegment.opacity}%</output>
                  <input type="range" {...fieldRouteArrowBounds.currentSegmentOpacity} value={currentSegment.opacity}
                    aria-label="当前路段不透明度" aria-valuetext={`${currentSegment.opacity}%`}
                    onChange={event => onChange({ currentSegmentOpacity: event.currentTarget.valueAsNumber }, true)}
                    onPointerUp={onCommit} onPointerCancel={onCommit} onKeyUp={onCommit} onBlur={onCommit} />
                </label>
              </div>
            </div>
          </div>
          <p id={currentSegmentHintId} className="field-route-style-hint">
            切换路线时高亮「当前摊 → 下一摊」路段，其余路段相对降调。
          </p>
        </div>
      </div>
    </div>

    <div className="field-route-style-sliders">
      {sliders.map(({ key, label, unit }) => <label key={key}>
        <span>{label}</span><output aria-hidden="true">{value[key]}{unit}</output>
        <input type="range" {...fieldRouteArrowBounds[key]} value={value[key]} aria-label={label} aria-valuetext={`${value[key]}${unit}`}
          onChange={event => onChange({ [key]: event.currentTarget.valueAsNumber }, true)}
          onPointerUp={onCommit} onPointerCancel={onCommit} onKeyUp={onCommit} onBlur={onCommit} />
      </label>)}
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
        {progress && <span role="status">{practice ? '演练 · ' : ''}{progress}</span>}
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
      title={isRunMode ? `${routeName} · 点击切换个人样式或编辑路线` : `${routeName} · 点击调整当前路线样式`}
      aria-expanded={expanded} aria-controls={panelId}
      onClick={() => onOpenChange(!expanded)}>
      <Route size={17} aria-hidden="true" />
      <div>
        <strong>{isDraftMode ? `草稿 · ${routeName}` : routeName}</strong>
        {progress ? <span role="status">{practice ? '演练 · ' : ''}{progress}</span>
          : isDraftMode && <span role="status">草稿预览 · 保存路线后生效</span>}
      </div>
      <span className="live-field-route-map-title__indicator" aria-hidden="true">
        {isRunMode && <small className="live-field-route-map-title__vis" data-visibility={visibility}>
          {visibility === 'private' ? '私人' : '共享'}
        </small>}
        <i className="live-field-route-map-title__swatch" style={{ backgroundColor: value.color }} />
        <ChevronDown size={15} className="live-field-route-map-title__chevron" />
      </span>
    </button>
    <div id={panelId} className="field-route-arrow-settings__collapse" data-open={expanded || undefined}
      aria-hidden={!expanded || undefined} inert={!expanded}>
      <div className="field-route-arrow-settings__collapse-inner">
        {isRunMode ? (
          <div className="field-route-arrow-settings__fields" role="region" aria-label="当前路线显示设置">
            <div className="field-route-arrow-settings__panel-head">
              <div className="field-route-arrow-settings__panel-title">
                <strong>路线显示设置</strong>
                <span className="field-route-arrow-settings__badge" data-customized={usePersonalStyle || undefined}>
                  {usePersonalStyle ? '个人预设' : '路线样式'}
                </span>
              </div>
              <span className="field-route-arrow-settings__vis-pill" data-visibility={visibility}>
                {visibility === 'private' ? '仅自己可见' : '团队共享'}
              </span>
            </div>
            {saveNotice && <p className="field-route-arrow-settings__notice" role="status">{saveNotice}</p>}
            <FieldRouteArrowPreview style={value} />
            <p className="field-route-arrow-settings__summary">{summarizeRouteArrowStyle(value)}</p>
            <label className="field-route-arrow-settings__personal-toggle">
              <span>
                <strong>使用个人路线设置</strong>
                <small>仅影响自己画面，不改动共享路线样式</small>
              </span>
              <input type="checkbox" role="switch" aria-label="使用个人路线设置"
                checked={usePersonalStyle} disabled={toggleDisabled}
                onChange={event => onTogglePersonalStyle?.(event.currentTarget.checked)} />
            </label>
            {(onEditRoute || onOpenPersonalSettings) && <div className="field-route-arrow-settings__actions">
              {onEditRoute && <button type="button" className="secondary" onClick={() => {
                onOpenChange(false);
                onEditRoute();
              }}><Pencil size={14} aria-hidden="true" />编辑路线</button>}
              {onOpenPersonalSettings && <button type="button" className="text-button" onClick={() => {
                onOpenChange(false);
                onOpenPersonalSettings();
              }}><SlidersHorizontal size={14} aria-hidden="true" />个人默认样式</button>}
            </div>}
          </div>
        ) : isDraftMode ? (
          <div className="field-route-arrow-settings__fields" role="region" aria-label="草稿路线样式">
            <div className="field-route-arrow-settings__panel-head">
              <div className="field-route-arrow-settings__panel-title">
                <strong>草稿路线样式</strong>
                <span className="field-route-arrow-settings__badge">保存后生效</span>
              </div>
              {onLoadPersonalDefault && <button type="button" className="text-button field-route-arrow-settings__reset"
                title="载入我的个人预设" aria-label="载入我的个人预设"
                disabled={matchesPersonalDefault} onClick={onLoadPersonalDefault}>
                <RotateCcw size={13} aria-hidden="true" />载入个人预设
              </button>}
            </div>
            {onTogglePersonalStyle && <label className="field-route-arrow-settings__personal-toggle">
              <span>
                <strong>使用个人路线设置</strong>
                <small>仅影响自己显示，默认关闭</small>
              </span>
              <input type="checkbox" role="switch" aria-label="使用个人路线设置"
                checked={usePersonalStyle} disabled={toggleDisabled}
                onChange={event => onTogglePersonalStyle(event.currentTarget.checked)} />
            </label>}
            {usePersonalStyle && <p className="field-route-arrow-settings__notice" role="status">
              当前预览正显示你的个人默认样式；下方编辑的是这条路线的固有样式。
            </p>}
            {saveNotice && <p className="field-route-arrow-settings__notice" role="status">{saveNotice}</p>}
            {onPatch && <FieldRouteArrowStyleEditor value={draftIntrinsicStyle ?? value}
              onChange={onPatch} onCommit={onCommit} compact panelOpen={expanded} />}
          </div>
        ) : (
          <div className="field-route-arrow-settings__fields" role="region" aria-label="当前路线样式">
            <div className="field-route-arrow-settings__panel-head">
              <div className="field-route-arrow-settings__panel-title">
                <strong>当前路线样式</strong>
                <span className="field-route-arrow-settings__badge" data-customized={hasOverride || undefined}>
                  {hasOverride ? '已自定义' : '跟随默认'}
                </span>
              </div>
              <button type="button" className="text-button field-route-arrow-settings__reset"
                title="恢复跟随个人默认" aria-label="恢复跟随个人默认"
                disabled={!hasOverride} onClick={onResetOverride}>
                <RotateCcw size={13} aria-hidden="true" />恢复默认
              </button>
            </div>
            {saveNotice && <p className="field-route-arrow-settings__notice" role="status">{saveNotice}</p>}
            {onPatch && <FieldRouteArrowStyleEditor value={value} onChange={onPatch} onCommit={onCommit} compact panelOpen={expanded} />}
          </div>
        )}
      </div>
    </div>
  </div>;
}

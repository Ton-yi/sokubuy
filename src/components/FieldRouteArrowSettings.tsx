import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import { fieldRouteArrowBounds, type FieldRouteArrowStyle } from '../lib/field-route-arrow-style.ts';
import './field-route-arrow-settings.css';

const sliders = [
  { key: 'opacity', label: '透明度', unit: '%' },
  { key: 'width', label: '粗细', unit: ' px' },
  { key: 'startOffset', label: '起点离摊位', unit: ' px' },
  { key: 'endOffset', label: '终点离摊位', unit: ' px' },
] as const;

export default function FieldRouteArrowSettings({ value, onChange }: {
  value: FieldRouteArrowStyle;
  onChange: (value: FieldRouteArrowStyle) => void;
}) {
  return <details className="field-route-arrow-settings" data-no-swipe>
    <summary><SlidersHorizontal size={16} aria-hidden="true" />箭头样式<ChevronDown size={14} className="field-route-arrow-settings__chevron" aria-hidden="true" /></summary>
    <fieldset className="field-route-arrow-settings__fields" aria-label="路线箭头样式">
      {sliders.map(({ key, label, unit }) => <label key={key}>
        <span>{label}</span><output aria-hidden="true">{value[key]}{unit}</output>
        <input type="range" {...fieldRouteArrowBounds[key]} value={value[key]} aria-label={label} aria-valuetext={`${value[key]}${unit}`}
          onChange={event => onChange({ ...value, [key]: event.currentTarget.valueAsNumber })} />
      </label>)}
      <label className="field-route-arrow-settings__pattern"><span>线型</span>
        <select aria-label="线型" value={value.pattern} onChange={event => onChange({ ...value, pattern: event.currentTarget.value === 'dashed' ? 'dashed' : 'solid' })}>
          <option value="solid">实线</option><option value="dashed">虚线</option>
        </select>
      </label>
    </fieldset>
  </details>;
}

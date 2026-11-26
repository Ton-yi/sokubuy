import { useRef, useState } from 'react';
import {
  defaultMapLabelStyle, mapLabelFontScaleMax, mapLabelFontScaleMin, mapLabelSplitZoomMax, mapLabelSplitZoomMin,
  type MapCellLabelStyle, type MapLabelStyle,
} from '../domain/map-label-style.ts';
import type { BoothCell } from '../domain/types.ts';
import { operationId } from '../lib/id.ts';

const displayModes = [
  ['auto', '自动切换'],
  ['merged', '始终合并'],
  ['split', '始终分开'],
] as const;

function percent(value: number) {
  return String(Number((value * 100).toPrecision(12)));
}

function PercentField({ label, value, minimum, maximum, placeholder, onChange }: {
  label: string; value?: number; minimum: number; maximum: number; placeholder?: string;
  onChange: (value: number, historyGroup: string) => void;
}) {
  const [draft, setDraft] = useState<{ text: string; value?: number }>();
  const historyGroup = useRef<string>(undefined);
  const formatted = value === undefined ? '' : percent(value);
  const pending = draft && draft.value === value ? draft.text : undefined;
  const min = percent(minimum), max = percent(maximum);

  function parse(text: string) {
    if (!/^\d+(?:\.\d+)?$/u.test(text)) return;
    const multiplier = Number(text) / 100;
    return multiplier >= minimum && multiplier <= maximum ? multiplier : undefined;
  }

  return <label>{label}
    <span className="map-label-style-percent">
      <input inputMode="decimal" value={pending ?? formatted} placeholder={placeholder}
        aria-invalid={pending !== undefined && parse(pending) === undefined || undefined}
        title={`${min}%–${max}%`}
        onChange={event => {
          const next = event.currentTarget.value.normalize('NFKC').replace(',', '.');
          if (!/^\d*(?:\.\d*)?$/u.test(next)) return;
          const multiplier = parse(next);
          setDraft({ text: next, value: multiplier ?? value });
          if (multiplier !== undefined && multiplier !== value) {
            historyGroup.current ??= operationId();
            onChange(multiplier, historyGroup.current);
          }
        }}
        onBlur={() => { setDraft(undefined); historyGroup.current = undefined; }}
        onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
        }} />
      <span aria-hidden="true">%</span>
    </span>
  </label>;
}

export function TemplateMapLabelStyleControls({ value = defaultMapLabelStyle, disabled, onChange }: {
  value?: MapLabelStyle; disabled: boolean; onChange: (patch: Partial<MapLabelStyle>, historyGroup?: string) => void;
}) {
  return <fieldset className="map-label-style-fields" disabled={disabled}>
    <legend>地图编号显示</legend>
    <label>编号前缀<select value={value.showPrefix ? 'show' : 'hide'} onChange={event => onChange({ showPrefix: event.currentTarget.value === 'show' })}>
      <option value="show">显示</option><option value="hide">隐藏</option>
    </select></label>
    <PercentField label="编号字号倍率" value={value.fontScale} minimum={mapLabelFontScaleMin} maximum={mapLabelFontScaleMax}
      onChange={(fontScale, historyGroup) => onChange({ fontScale }, historyGroup)} />
    <label>分格编号显示模式<select value={value.mode} onChange={event => onChange({ mode: event.currentTarget.value as MapLabelStyle['mode'] })}>
      {displayModes.map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}
    </select></label>
    <PercentField label="自动切换的缩放阈值" value={value.splitZoom} minimum={mapLabelSplitZoomMin} maximum={mapLabelSplitZoomMax}
      onChange={(splitZoom, historyGroup) => onChange({ splitZoom }, historyGroup)} />
    <small>字号自动适配格子。达到缩放阈值且分格有足够空间时，自动显示完整分格编号。</small>
  </fieldset>;
}

function commonValue<Key extends keyof MapCellLabelStyle>(cells: readonly BoothCell[], key: Key) {
  const first = cells[0]?.labelStyle?.[key];
  return cells.every(cell => cell.labelStyle?.[key] === first) ? first : 'mixed' as const;
}

export function CellMapLabelStyleControls({ cells, template = defaultMapLabelStyle, disabled, onChange, onReset, collapsible = true }: {
  cells: readonly BoothCell[]; template?: MapLabelStyle; disabled: boolean;
  onChange: (patch: MapCellLabelStyle, historyGroup?: string) => void; onReset: () => void;
  /** When false, render only the fields so a parent can host them in its own collapsible section. */
  collapsible?: boolean;
}) {
  const showPrefix = commonValue(cells, 'showPrefix');
  const fontScale = commonValue(cells, 'fontScale');
  const mode = commonValue(cells, 'mode');
  const templateMode = displayModes.find(([option]) => option === template.mode)?.[1];

  const fields = <fieldset className="map-label-style-fields" aria-label="所选格子的编号显示" disabled={disabled}>
      <label>编号前缀<select value={typeof showPrefix === 'boolean' ? (showPrefix ? 'show' : 'hide') : showPrefix ?? 'inherit'}
        onChange={event => {
          const next = event.currentTarget.value;
          onChange({ showPrefix: next === 'inherit' ? undefined : next === 'show' });
        }}>
        {showPrefix === 'mixed' && <option value="mixed" disabled>各格不同</option>}
        <option value="inherit">跟随模板（{template.showPrefix ? '显示' : '隐藏'}）</option>
        <option value="show">显示</option><option value="hide">隐藏</option>
      </select></label>
      <div className="map-label-style-font">
        <PercentField label="编号字号倍率" value={typeof fontScale === 'number' ? fontScale : undefined}
          minimum={mapLabelFontScaleMin} maximum={mapLabelFontScaleMax}
          placeholder={fontScale === 'mixed' ? '各格不同' : `跟随模板（${percent(template.fontScale)}%）`}
          onChange={(fontScale, historyGroup) => onChange({ fontScale }, historyGroup)} />
        {fontScale !== undefined && <button type="button" className="text-button" aria-label="字号跟随模板"
          onClick={() => onChange({ fontScale: undefined })}>跟随模板</button>}
      </div>
      <label>分格编号显示模式<select value={mode ?? 'inherit'} onChange={event => {
        const next = event.currentTarget.value;
        onChange({ mode: next === 'inherit' ? undefined : next as MapLabelStyle['mode'] });
      }}>
        {mode === 'mixed' && <option value="mixed" disabled>各格不同</option>}
        <option value="inherit">跟随模板（{templateMode}）</option>
        {displayModes.map(([option, label]) => <option key={option} value={option}>{label}</option>)}
      </select></label>
      <button type="button" className="text-button map-label-style-reset" disabled={!cells.some(cell => cell.labelStyle && Object.keys(cell.labelStyle).length)}
        onClick={onReset}>恢复跟随模板</button>
    </fieldset>;
  if (!collapsible) return fields;
  return <details className="map-label-style-overrides">
    <summary>编号显示</summary>
    {fields}
  </details>;
}

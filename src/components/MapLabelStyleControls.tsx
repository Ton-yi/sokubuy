import { useRef, useState } from 'react';
import {
  defaultMapLabelStyle, mapLabelFontScaleMax, mapLabelFontScaleMin, mapLabelSplitZoomMax, mapLabelSplitZoomMin,
  type MapCellLabelStyle, type MapLabelStyle,
} from '../domain/map-label-style.ts';
import type { BoothCell } from '../domain/types.ts';
import { operationId } from '../lib/id.ts';
import { useMapsMessages } from '../i18n/maps.ts';

const displayModeKeys = [
  ['auto', 'labelModeAuto'],
  ['merged', 'labelModeMerged'],
  ['split', 'labelModeSplit'],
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
  const { t } = useMapsMessages();
  return <fieldset className="map-label-style-fields" disabled={disabled}>
    <legend>{t('labelLegendTemplate')}</legend>
    <label>{t('labelPrefixField')}<select value={value.showPrefix ? 'show' : 'hide'} onChange={event => onChange({ showPrefix: event.currentTarget.value === 'show' })}>
      <option value="show">{t('labelShow')}</option><option value="hide">{t('labelHide')}</option>
    </select></label>
    <PercentField label={t('labelFontScaleField')} value={value.fontScale} minimum={mapLabelFontScaleMin} maximum={mapLabelFontScaleMax}
      onChange={(fontScale, historyGroup) => onChange({ fontScale }, historyGroup)} />
    <label>{t('labelSplitModeField')}<select value={value.mode} onChange={event => onChange({ mode: event.currentTarget.value as MapLabelStyle['mode'] })}>
      {displayModeKeys.map(([mode, key]) => <option key={mode} value={mode}>{t(key)}</option>)}
    </select></label>
    <PercentField label={t('labelSplitZoomField')} value={value.splitZoom} minimum={mapLabelSplitZoomMin} maximum={mapLabelSplitZoomMax}
      onChange={(splitZoom, historyGroup) => onChange({ splitZoom }, historyGroup)} />
    <small>{t('labelTemplateHint')}</small>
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
  const { t } = useMapsMessages();
  const showPrefix = commonValue(cells, 'showPrefix');
  const fontScale = commonValue(cells, 'fontScale');
  const mode = commonValue(cells, 'mode');
  const templateModeKey = displayModeKeys.find(([option]) => option === template.mode)?.[1];
  const templateMode = templateModeKey ? t(templateModeKey) : '';

  const fields = <fieldset className="map-label-style-fields" aria-label={t('labelSelectedAria')} disabled={disabled}>
      <label>{t('labelPrefixField')}<select value={typeof showPrefix === 'boolean' ? (showPrefix ? 'show' : 'hide') : showPrefix ?? 'inherit'}
        onChange={event => {
          const next = event.currentTarget.value;
          onChange({ showPrefix: next === 'inherit' ? undefined : next === 'show' });
        }}>
        {showPrefix === 'mixed' && <option value="mixed" disabled>{t('labelMixedOption')}</option>}
        <option value="inherit">{t('labelInheritValue', { value: template.showPrefix ? t('labelShow') : t('labelHide') })}</option>
        <option value="show">{t('labelShow')}</option><option value="hide">{t('labelHide')}</option>
      </select></label>
      <div className="map-label-style-font">
        <PercentField label={t('labelFontScaleField')} value={typeof fontScale === 'number' ? fontScale : undefined}
          minimum={mapLabelFontScaleMin} maximum={mapLabelFontScaleMax}
          placeholder={fontScale === 'mixed' ? t('labelMixedOption') : t('labelInheritValue', { value: `${percent(template.fontScale)}%` })}
          onChange={(fontScale, historyGroup) => onChange({ fontScale }, historyGroup)} />
        {fontScale !== undefined && <button type="button" className="text-button" aria-label={t('labelFontFollowAria')}
          onClick={() => onChange({ fontScale: undefined })}>{t('labelFollowTemplate')}</button>}
      </div>
      <label>{t('labelSplitModeField')}<select value={mode ?? 'inherit'} onChange={event => {
        const next = event.currentTarget.value;
        onChange({ mode: next === 'inherit' ? undefined : next as MapLabelStyle['mode'] });
      }}>
        {mode === 'mixed' && <option value="mixed" disabled>{t('labelMixedOption')}</option>}
        <option value="inherit">{t('labelInheritValue', { value: templateMode })}</option>
        {displayModeKeys.map(([option, key]) => <option key={option} value={option}>{t(key)}</option>)}
      </select></label>
      <button type="button" className="text-button map-label-style-reset" disabled={!cells.some(cell => cell.labelStyle && Object.keys(cell.labelStyle).length)}
        onClick={onReset}>{t('labelResetToTemplate')}</button>
    </fieldset>;
  if (!collapsible) return fields;
  return <details className="map-label-style-overrides">
    <summary>{t('labelSummary')}</summary>
    {fields}
  </details>;
}

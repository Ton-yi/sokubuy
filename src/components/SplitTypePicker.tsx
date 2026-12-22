import { boothHitPolygon, boothLabelPoint, buildBoothCode, generateBoothUnits } from '../domain/booths.ts';
import { cellShapes, type CellShape } from '../domain/map-batch.ts';
import type { NumberingRule, SplitNumbering } from '../domain/types.ts';
import { mapsCellShapeLabel, useMapsMessages } from '../i18n/maps.ts';
import './split-type-picker.css';

type Props = {
  value: CellShape | '';
  onChange: (value: CellShape | '') => void;
  disabled?: boolean;
  allowUnchanged?: boolean;
  label?: string;
  splitNumbering?: SplitNumbering;
};

type ShapeFamily = 'single' | 'vertical' | 'horizontal' | 'diagonal' | 'anti-diagonal';
const families: readonly ShapeFamily[] = ['single', 'vertical', 'horizontal', 'diagonal', 'anti-diagonal'];
const previews = new Map((Object.entries(cellShapes) as [CellShape, typeof cellShapes[CellShape]][]).map(([shape, value]) => {
  const { label: _label, ...split } = value;
  const units = generateBoothUnits([{ id: shape, prefix: 'A', number: 1, ...split,
    geometry: { x: 0, y: 0, width: 1, height: 1 } }], { format: 'hyphenated', numberWidth: 2 });
  return [shape, units];
}));

function belongsToFamily(value: CellShape | '', family: ShapeFamily): boolean {
  return value === family || value === `${family}-reversed`;
}

export function SplitNumberingSelect({ numbering, disabled, onChange }: {
  numbering: NumberingRule; disabled?: boolean; onChange: (mode: SplitNumbering) => void;
}) {
  const { t } = useMapsMessages();
  const first = buildBoothCode({ prefix: 'A', number: 1 }, numbering);
  const second = buildBoothCode({ prefix: 'A', number: 2 }, numbering);
  return <label>{t('splitNumberingLabel')}<select value={numbering.splitNumbering ?? 'suffix'} disabled={disabled}
    onChange={event => onChange(event.currentTarget.value === 'increment' ? 'increment' : 'suffix')}>
    <option value="suffix">{t('splitOptionSuffix', { first })}</option>
    <option value="increment">{t('splitOptionIncrement', { first, second })}</option>
  </select></label>;
}

export default function SplitTypePicker({ value, onChange, disabled, allowUnchanged = false, label, splitNumbering = 'suffix' }: Props) {
  const { t } = useMapsMessages();
  const resolvedLabel = label ?? t('splitDefaultLabel');
  return <div className="split-type-picker" role="group" aria-label={resolvedLabel}>
    <div className="split-type-options">
      {families.map(family => {
        const active = belongsToFamily(value, family);
        const shape: CellShape = active ? value as CellShape : family;
        const units = previews.get(shape)!;
        const shapeLabel = mapsCellShapeLabel(t, shape, splitNumbering);
        const next: CellShape = family === 'single' ? 'single' : active && value === family ? `${family}-reversed` : family;
        const hint = family === 'single' ? shapeLabel
          : t(splitNumbering === 'increment' ? 'splitFlipHintIncrement' : 'splitFlipHintSuffix', { shapeLabel });
        return <button key={family} type="button" className="split-type-option" aria-label={shapeLabel} title={hint}
          data-shape={shape} aria-pressed={active} disabled={disabled} onClick={() => onChange(next)}>
          <svg viewBox="-1 -1 42 30" aria-hidden="true" focusable="false">
            {units.map((unit, index) => {
              const polygon = boothHitPolygon(unit.hitArea);
              const point = boothLabelPoint(unit.hitArea);
              return <g key={unit.id} data-part={unit.suffix}>
                {polygon ? <polygon points={polygon.map(point => `${point.x * 40},${point.y * 28}`).join(' ')} /> :
                  <rect x={unit.hitArea.x * 40} y={unit.hitArea.y * 28} width={unit.hitArea.width * 40} height={unit.hitArea.height * 28} />}
                {unit.suffix && <text x={point.x * 40} y={point.y * 28} textAnchor="middle" dominantBaseline="central">{splitNumbering === 'increment' ? index + 1 : unit.suffix}</text>}
              </g>;
            })}
          </svg>
        </button>;
      })}
    </div>
    {allowUnchanged && <button type="button" className="split-type-clear" title={t('splitClearTitle')}
      aria-label={t('splitClearAria', { label: resolvedLabel })} disabled={disabled || value === ''} onClick={() => onChange('')}>{t('batchClearShort')}</button>}
  </div>;
}

import { boothHitPolygon, boothLabelPoint, generateBoothUnits } from '../domain/booths.ts';
import { cellShapes, type CellShape } from '../domain/map-batch.ts';
import './split-type-picker.css';

type Props = {
  value: CellShape | '';
  onChange: (value: CellShape | '') => void;
  disabled?: boolean;
  allowUnchanged?: boolean;
};

const compactLabels: Record<CellShape, string> = {
  single: '单格',
  vertical: '横向',
  'vertical-reversed': '横向反转',
  horizontal: '纵向',
  'horizontal-reversed': '纵向反转',
  diagonal: '斜向',
  'diagonal-reversed': '斜向反转',
  'anti-diagonal': '反斜向',
  'anti-diagonal-reversed': '反斜反转',
};

const choices = (Object.entries(cellShapes) as [CellShape, typeof cellShapes[CellShape]][]).map(([shape, value]) => {
  const { label, ...split } = value;
  const units = generateBoothUnits([{ id: shape, prefix: 'A', number: 1, ...split,
    geometry: { x: 0, y: 0, width: 1, height: 1 } }], { format: 'hyphenated', numberWidth: 2 });
  return { shape, label, units };
});

export default function SplitTypePicker({ value, onChange, disabled, allowUnchanged = false }: Props) {
  return <div className="split-type-picker" role="group" aria-label="分割类型">
    {allowUnchanged && <button type="button" className="split-type-preserve" aria-pressed={value === ''}
      disabled={disabled} onClick={() => onChange('')}>保留原类型</button>}
    {choices.map(({ shape, label, units }) => <button key={shape} type="button" aria-label={label} title={label}
      aria-pressed={value === shape} disabled={disabled} onClick={() => onChange(shape)}>
      <svg viewBox="0 0 40 28" aria-hidden="true" focusable="false">
        {units.map(unit => {
          const polygon = boothHitPolygon(unit.hitArea);
          const point = boothLabelPoint(unit.hitArea);
          return <g key={unit.id} data-part={unit.suffix}>
            {polygon ? <polygon points={polygon.map(point => `${point.x * 40},${point.y * 28}`).join(' ')} /> :
              <rect x={unit.hitArea.x * 40} y={unit.hitArea.y * 28} width={unit.hitArea.width * 40} height={unit.hitArea.height * 28} />}
            <text x={point.x * 40} y={point.y * 28} textAnchor="middle" dominantBaseline="central">{unit.suffix || '1'}</text>
          </g>;
        })}
      </svg>
      <span>{compactLabels[shape]}</span>
    </button>)}
  </div>;
}

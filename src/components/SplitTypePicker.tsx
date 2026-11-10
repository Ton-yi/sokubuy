import { boothHitPolygon, boothLabelPoint, generateBoothUnits } from '../domain/booths.ts';
import { cellShapes, type CellShape } from '../domain/map-batch.ts';
import './split-type-picker.css';

type Props = {
  value: CellShape | '';
  onChange: (value: CellShape | '') => void;
  disabled?: boolean;
  allowUnchanged?: boolean;
  label?: string;
};

type ShapeFamily = 'single' | 'vertical' | 'horizontal' | 'diagonal' | 'anti-diagonal';
const families: readonly ShapeFamily[] = ['single', 'vertical', 'horizontal', 'diagonal', 'anti-diagonal'];
const previews = new Map((Object.entries(cellShapes) as [CellShape, typeof cellShapes[CellShape]][]).map(([shape, value]) => {
  const { label, ...split } = value;
  const units = generateBoothUnits([{ id: shape, prefix: 'A', number: 1, ...split,
    geometry: { x: 0, y: 0, width: 1, height: 1 } }], { format: 'hyphenated', numberWidth: 2 });
  return [shape, { label, units }];
}));

function belongsToFamily(value: CellShape | '', family: ShapeFamily): boolean {
  return value === family || value === `${family}-reversed`;
}

export default function SplitTypePicker({ value, onChange, disabled, allowUnchanged = false, label = '分割类型' }: Props) {
  return <div className="split-type-picker" role="group" aria-label={label}>
    <div className="split-type-options">
      {families.map(family => {
        const active = belongsToFamily(value, family);
        const shape: CellShape = active ? value as CellShape : family;
        const { label: shapeLabel, units } = previews.get(shape)!;
        const next: CellShape = family === 'single' ? 'single' : active && value === family ? `${family}-reversed` : family;
        const hint = family === 'single' ? shapeLabel : `${shapeLabel}；再次点击切换 a／b 方向`;
        return <button key={family} type="button" className="split-type-option" aria-label={shapeLabel} title={hint}
          data-shape={shape} aria-pressed={active} disabled={disabled} onClick={() => onChange(next)}>
          <svg viewBox="-1 -1 42 30" aria-hidden="true" focusable="false">
            {units.map(unit => {
              const polygon = boothHitPolygon(unit.hitArea);
              const point = boothLabelPoint(unit.hitArea);
              return <g key={unit.id} data-part={unit.suffix}>
                {polygon ? <polygon points={polygon.map(point => `${point.x * 40},${point.y * 28}`).join(' ')} /> :
                  <rect x={unit.hitArea.x * 40} y={unit.hitArea.y * 28} width={unit.hitArea.width * 40} height={unit.hitArea.height * 28} />}
                {unit.suffix && <text x={point.x * 40} y={point.y * 28} textAnchor="middle" dominantBaseline="central">{unit.suffix}</text>}
              </g>;
            })}
          </svg>
        </button>;
      })}
    </div>
    {allowUnchanged && <button type="button" className="split-type-clear" title="清空统一设置，保留各格子原类型"
      aria-label={`清空${label}`} disabled={disabled || value === ''} onClick={() => onChange('')}>清空</button>}
  </div>;
}

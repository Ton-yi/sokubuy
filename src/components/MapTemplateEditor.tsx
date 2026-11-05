import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { generateBoothUnits } from '../domain/booths.ts';
import { validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import type { BoothCell, Rect } from '../domain/types.ts';
import { operationId } from '../lib/id.ts';
import './map-template-editor.css';

type CellShape = 'single' | 'vertical' | 'horizontal';
type CellDraft = {
  id: string;
  prefix: string;
  number: string;
  shape: CellShape;
  percentages: Record<keyof Rect, string>;
};

const geometryFields: readonly [keyof Rect, string][] = [
  ['x', '距左（%）'], ['y', '距上（%）'], ['width', '宽度（%）'], ['height', '高度（%）'],
];

function percent(value: number): string {
  return String(Number((value * 100).toPrecision(15)));
}

function editCell(cell: BoothCell): CellDraft {
  const { x, y, width, height } = cell.geometry;
  return {
    id: cell.id, prefix: cell.prefix, number: String(cell.number),
    shape: cell.splitDirection ?? 'single',
    percentages: { x: percent(x), y: percent(y), width: percent(width), height: percent(height) },
  };
}

function makeCell(draft: CellDraft, original?: BoothCell): BoothCell {
  function coordinate(key: keyof Rect) {
    const previous = original?.geometry[key];
    const input = draft.percentages[key];
    // Preserve imported precision when only the booth label or split was edited.
    if (previous !== undefined && input === percent(previous)) return previous;
    return Number(input) / 100;
  }
  return {
    id: draft.id, prefix: draft.prefix.trim(), number: Number(draft.number),
    ...(draft.shape === 'single' ? { split: 'single' as const } : { split: 'double' as const, splitDirection: draft.shape }),
    geometry: { x: coordinate('x'), y: coordinate('y'), width: coordinate('width'), height: coordinate('height') },
  };
}

export default function MapTemplateEditor({ value, onChange, onCellEditChange }: {
  value: MapTemplateFile;
  onChange: (value: MapTemplateFile) => void;
  onCellEditChange: (editing: boolean) => void;
}) {
  const [draft, setDraft] = useState<CellDraft | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const editingCell = draft !== null;
  useEffect(() => {
    onCellEditChange(editingCell);
    return () => onCellEditChange(false);
  }, [editingCell, onCellEditChange]);
  const original = value.cells.find(cell => cell.id === draft?.id);
  const preview = useMemo(() => {
    const units = generateBoothUnits(value.cells, value.numbering);
    const labels = new Map<string, string>();
    for (const unit of units) {
      const label = labels.get(unit.cellId);
      labels.set(unit.cellId, label ? `${label} / ${unit.code}` : unit.code);
    }
    return { units, labels };
  }, [value.cells, value.numbering]);

  function open(cell: CellDraft) {
    setDraft(cell);
    setError('');
    setNotice('');
    setConfirmDelete(false);
  }

  function addCell() {
    const last = value.cells.at(-1);
    open({
      id: operationId(), prefix: last?.prefix ?? '', number: String(last && last.number < Number.MAX_SAFE_INTEGER ? last.number + 1 : 1),
      shape: 'single', percentages: { x: '0', y: '0', width: '10', height: '10' },
    });
  }

  function commit(cells: readonly BoothCell[], message: string) {
    const next = { ...value, cells };
    try {
      validateMapTemplateFile(next);
      onChange(next);
      setDraft(null);
      setNotice(message);
      setError('');
      setConfirmDelete(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '暂时无法保存摊位。');
    }
  }

  function saveCell(event: FormEvent) {
    event.preventDefault();
    if (!draft || confirmDelete) return;
    const updated = makeCell(draft, original);
    const cells = original ? value.cells.map(cell => cell.id === updated.id ? updated : cell) : [...value.cells, updated];
    commit(cells, '已保存摊位。');
  }

  return <div className="map-template-editor">
    <div className="map-editor-settings">
      <label>地图名称<input value={value.name} maxLength={200} onChange={event => onChange({ ...value, name: event.currentTarget.value })} /></label>
      <label>摊位号格式<select value={value.numbering.format} onChange={event => onChange({
        ...value, numbering: { ...value.numbering, format: event.currentTarget.value === 'compact' ? 'compact' : 'hyphenated' },
      })}><option value="hyphenated">带连字符（A-01）</option><option value="compact">直接拼接（A01）</option></select></label>
      <label>数字最少位数<select value={value.numbering.numberWidth} onChange={event => onChange({
        ...value, numbering: { ...value.numbering, numberWidth: Number(event.currentTarget.value) },
      })}>
        {value.numbering.numberWidth > 3 && <option value={value.numbering.numberWidth} disabled>旧模板 · {value.numbering.numberWidth} 位</option>}
        {[1, 2, 3].map(width => <option key={width} value={width}>{width}</option>)}
      </select></label>
    </div>
    <div className="map-editor-layout">
      {preview.units.length ? <svg className="map-editor-preview" viewBox="0 0 1 1" role="img" aria-label="摊位格子预览">
        {preview.units.map(unit => {
          const { x, y, width, height } = unit.hitArea;
          return <g key={unit.id} data-selected={unit.cellId === draft?.id} data-clickable={!draft} onClick={() => {
            const cell = value.cells.find(item => item.id === unit.cellId);
            if (cell && !draft) open(editCell(cell));
          }}>
            <rect x={x} y={y} width={width} height={height} vectorEffect="non-scaling-stroke" />
            <text x={x + width / 2} y={y + height / 2} fontSize={Math.min(.026, width / (unit.code.length + 1), height * .45)}
              textAnchor="middle" dominantBaseline="central">{unit.code}</text>
          </g>;
        })}
      </svg> : <p className="map-editor-empty">添加摊位后可在这里查看格子位置。</p>}
      <div>
        <div className="map-editor-picker">
          <label>选择摊位<select value={original?.id ?? ''} disabled={Boolean(draft) || !value.cells.length} onChange={event => {
            const cell = value.cells.find(item => item.id === event.currentTarget.value);
            if (cell) open(editCell(cell));
          }}>
            <option value="">{value.cells.length ? '选择要修改的摊位' : '暂无摊位'}</option>
            {value.cells.map(cell => <option key={cell.id} value={cell.id}>{preview.labels.get(cell.id)}</option>)}
          </select></label>
          <button type="button" className="secondary" disabled={Boolean(draft)} onClick={addCell}><Plus size={16} />添加摊位</button>
        </div>
        {notice && <p className="map-editor-note" role="status">{notice}</p>}
        {draft && <form className="map-editor-cell" aria-label={original ? '修改摊位' : '添加摊位'} onSubmit={saveCell}>
          <h3>{original ? '修改摊位' : '添加摊位'}</h3>
          <div className="map-editor-fields">
            <label>编号前缀<input required maxLength={80} value={draft.prefix} onChange={event => setDraft({ ...draft, prefix: event.currentTarget.value })} /></label>
            <label>编号数字<input type="number" inputMode="numeric" required min={0} step={1} max={Number.MAX_SAFE_INTEGER}
              value={draft.number} onChange={event => setDraft({ ...draft, number: event.currentTarget.value })} /></label>
            <label className="map-editor-wide">格子类型<select value={draft.shape} onChange={event => setDraft({ ...draft, shape: event.currentTarget.value as CellShape })}>
              <option value="single">单格</option><option value="vertical">双格 · 左 a 右 b</option><option value="horizontal">双格 · 上 a 下 b</option>
            </select></label>
            {geometryFields.map(([key, label]) => <label key={key}>{label}<input type="number" inputMode="decimal" required min={0} max={100} step="any"
              value={draft.percentages[key]} onChange={event => setDraft({ ...draft, percentages: { ...draft.percentages, [key]: event.currentTarget.value } })} /></label>)}
          </div>
          {error && <p className="environment-error" role="alert">{error}</p>}
          {confirmDelete ? <>
            <p className="map-editor-note">从当前地图移除 {preview.labels.get(draft.id)}？</p>
            <div className="map-editor-actions">
              <button type="button" className="secondary map-editor-remove" onClick={() => commit(value.cells.filter(cell => cell.id !== draft.id), '已移除摊位。')}>确认删除</button>
              <button type="button" className="text-button" onClick={() => setConfirmDelete(false)}>取消删除</button>
            </div>
          </> : <div className="map-editor-actions">
            <button className="primary" type="submit">保存摊位</button>
            <button type="button" className="text-button" onClick={() => setDraft(null)}>收起</button>
            {original && <button type="button" className="text-button map-editor-remove" onClick={() => setConfirmDelete(true)}>删除摊位</button>}
          </div>}
        </form>}
      </div>
    </div>
  </div>;
}

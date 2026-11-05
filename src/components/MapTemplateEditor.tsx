import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { Plus } from 'lucide-react';
import { boothHitPolygon, boothLabelPoint, generateBoothUnits } from '../domain/booths.ts';
import { validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import type { BoothCell, BoothUnit, Rect } from '../domain/types.ts';
import { operationId } from '../lib/id.ts';
import './map-template-editor.css';

const cellShapes = {
  single: { label: '单格', split: 'single' },
  vertical: { label: '横向 · 左 a，右 b', split: 'double', splitDirection: 'vertical' },
  'vertical-reversed': { label: '横向 · 右 a，左 b', split: 'double', splitDirection: 'vertical', splitReversed: true },
  horizontal: { label: '纵向 · 上 a，下 b', split: 'double', splitDirection: 'horizontal' },
  'horizontal-reversed': { label: '纵向 · 下 a，上 b', split: 'double', splitDirection: 'horizontal', splitReversed: true },
  diagonal: { label: '斜向 · 左下 a，右上 b', split: 'double', splitDirection: 'diagonal' },
  'diagonal-reversed': { label: '斜向 · 右上 a，左下 b', split: 'double', splitDirection: 'diagonal', splitReversed: true },
  'anti-diagonal': { label: '反转斜向 · 右下 a，左上 b', split: 'double', splitDirection: 'anti-diagonal' },
  'anti-diagonal-reversed': { label: '反转斜向 · 左上 a，右下 b', split: 'double', splitDirection: 'anti-diagonal', splitReversed: true },
} as const;

type CellShape = keyof typeof cellShapes;
type CanvasSize = { width: number; height: number };
type Background = CanvasSize & { url?: string; opacity: number };
type Point = Pick<Rect, 'x' | 'y'>;
type Gesture = { pointerId: number; start: Point } & (
  { kind: 'draw' } | { kind: 'move' | 'resize'; geometry: Rect }
);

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

function percentages({ x, y, width, height }: Rect): CellDraft['percentages'] {
  return { x: percent(x), y: percent(y), width: percent(width), height: percent(height) };
}

function editCell(cell: BoothCell): CellDraft {
  return {
    id: cell.id, prefix: cell.prefix, number: String(cell.number),
    shape: cell.splitDirection ? `${cell.splitDirection}${cell.splitReversed ? '-reversed' : ''}` : 'single',
    percentages: percentages(cell.geometry),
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
  const { label: _label, ...shape } = cellShapes[draft.shape];
  return {
    id: draft.id, prefix: draft.prefix.trim(), number: Number(draft.number),
    ...shape,
    geometry: { x: coordinate('x'), y: coordinate('y'), width: coordinate('width'), height: coordinate('height') },
  };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function moveRect(rect: Rect, dx: number, dy: number): Rect {
  return { ...rect, x: clamp(rect.x + dx, 0, 1 - rect.width), y: clamp(rect.y + dy, 0, 1 - rect.height) };
}

const nudgeDirection: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

function position(event: PointerEvent<SVGSVGElement>, canvas: CanvasSize, clampToCanvas = false): Point | null {
  const matrix = event.currentTarget.getScreenCTM();
  if (!matrix) return null;
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
  const x = point.x / canvas.width, y = point.y / canvas.height;
  if (!clampToCanvas && (x < 0 || x > 1 || y < 0 || y > 1)) return null;
  return { x: clamp(x, 0, 1), y: clamp(y, 0, 1) };
}

function gestureBounds(gesture: Gesture, point: Point): Rect {
  const dx = point.x - gesture.start.x, dy = point.y - gesture.start.y;
  if (gesture.kind === 'draw') return {
    x: Math.min(gesture.start.x, point.x), y: Math.min(gesture.start.y, point.y),
    width: Math.abs(dx), height: Math.abs(dy),
  };
  const { x, y, width, height } = gesture.geometry;
  if (gesture.kind === 'move') return moveRect(gesture.geometry, dx, dy);
  return {
    x, y, width: clamp(width + dx, Math.min(width, .005), 1 - x),
    height: clamp(height + dy, Math.min(height, .005), 1 - y),
  };
}

function canvasRect(rect: Rect, canvas: CanvasSize): Rect {
  return { x: rect.x * canvas.width, y: rect.y * canvas.height, width: rect.width * canvas.width, height: rect.height * canvas.height };
}

function BoothDrawing({ unit, canvas }: { unit: BoothUnit; canvas: CanvasSize }) {
  const rect = canvasRect(unit.hitArea, canvas);
  const polygon = boothHitPolygon(unit.hitArea);
  const labelPoint = boothLabelPoint(unit.hitArea);
  const fontSize = Math.min(.026 * Math.min(canvas.width, canvas.height), rect.width * (polygon ? .7 : 1) / (unit.code.length + 1), rect.height * .45);
  return <>
    {polygon
      ? <polygon className="map-editor-unit" points={polygon.map(point => `${point.x * canvas.width},${point.y * canvas.height}`).join(' ')} vectorEffect="non-scaling-stroke" />
      : <rect className="map-editor-unit" {...rect} vectorEffect="non-scaling-stroke" />}
    <text x={labelPoint.x * canvas.width} y={labelPoint.y * canvas.height} fontSize={fontSize} textAnchor="middle" dominantBaseline="central">{unit.code}</text>
  </>;
}

export default function MapTemplateEditor({ value, onChange, onCellEditChange, background, disabled = false }: {
  value: MapTemplateFile;
  onChange: (value: MapTemplateFile) => void;
  onCellEditChange: (editing: boolean) => void;
  background?: Background;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<CellDraft | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [gestureGeometry, setGestureGeometry] = useState<Rect | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const canvasRef = useRef<SVGSVGElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const prefixRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const editingCell = draft !== null || drawing;
  const prefixSuggestions = useId();
  const canvasHelp = useId();
  const cellId = draft?.id;
  useEffect(() => {
    onCellEditChange(editingCell);
    return () => onCellEditChange(false);
  }, [editingCell, onCellEditChange]);
  useEffect(() => {
    if (!cellId) return;
    const target = window.matchMedia('(pointer: fine)').matches ? prefixRef.current : formRef.current;
    target?.focus({ preventScroll: true });
  }, [cellId]);
  const original = value.cells.find(cell => cell.id === draft?.id);
  const canvas = background ?? { width: 1000, height: 1000 };
  const draftCell = draft ? makeCell(draft, original) : null;
  const activeGeometry = gestureGeometry ?? draftCell?.geometry;
  const activeRect = activeGeometry && Object.values(activeGeometry).every(Number.isFinite) &&
    activeGeometry.width > 0 && activeGeometry.height > 0 ? canvasRect(activeGeometry, canvas) : null;
  const handleRadius = Math.min(canvas.width, canvas.height) * .017;
  let draftUnits: readonly BoothUnit[] = [];
  if (draftCell && activeGeometry && draft?.number.trim()) {
    try {
      draftUnits = generateBoothUnits([{ ...draftCell, geometry: activeGeometry }], value.numbering);
    } catch { /* The outline remains usable while the form contains incomplete values. */ }
  }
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
    setDrawing(false);
    setDraft(cell);
    setError('');
    setNotice('');
    setConfirmDelete(false);
  }

  function addCell(geometry: Rect = { x: 0, y: 0, width: .1, height: .1 }) {
    const last = value.cells.at(-1);
    open({
      id: operationId(), prefix: last?.prefix ?? '', number: String(last && last.number < Number.MAX_SAFE_INTEGER ? last.number + 1 : 1),
      shape: 'single', percentages: percentages(geometry),
    });
  }

  function toggleDrawing() {
    setDrawing(value => !value);
    setError('');
    setNotice('');
    canvasRef.current?.focus({ preventScroll: true });
  }

  function closeCell() {
    setDraft(null);
    setError('');
    setConfirmDelete(false);
    canvasRef.current?.focus({ preventScroll: true });
  }

  function cancelEditing() {
    const pointerId = gesture.current?.pointerId;
    if (pointerId !== undefined) {
      gesture.current = null;
      setGestureGeometry(null);
      if (canvasRef.current?.hasPointerCapture(pointerId)) canvasRef.current.releasePointerCapture(pointerId);
    } else if (confirmDelete) setConfirmDelete(false);
    else if (draft) closeCell();
    else if (drawing) setDrawing(false);
  }

  function canvasKeys(event: KeyboardEvent<SVGSVGElement>) {
    if (disabled || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Escape' && editingCell) {
      event.preventDefault(); cancelEditing(); return;
    }
    if (event.key.toLowerCase() === 'd' && !draft && !gesture.current && !event.repeat) {
      event.preventDefault(); toggleDrawing(); return;
    }
    if (!draftCell || confirmDelete || gesture.current) return;
    if (event.key === 'Enter') {
      event.preventDefault(); formRef.current?.requestSubmit(); return;
    }
    const direction = nudgeDirection[event.key];
    if (!direction || !activeRect) return;
    event.preventDefault();
    const step = event.shiftKey ? .02 : .005;
    const geometry = moveRect(draftCell.geometry, direction[0] * step, direction[1] * step);
    setDraft(value => value && { ...value, percentages: percentages(geometry) });
    setError('');
  }

  function formKeys(event: KeyboardEvent<HTMLFormElement>) {
    if (disabled) return;
    if (event.key === 'Escape' && !(event.target instanceof HTMLSelectElement)) {
      event.preventDefault(); cancelEditing();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !confirmDelete) {
      event.preventDefault(); event.currentTarget.requestSubmit();
    }
  }

  function beginGesture(event: PointerEvent<SVGSVGElement>) {
    if (disabled || confirmDelete || gesture.current || !event.isPrimary || event.button !== 0) return;
    const kind = (event.target as Element).closest('[data-gesture]')?.getAttribute('data-gesture');
    if (!drawing && (!draftCell || !activeRect || (kind !== 'move' && kind !== 'resize'))) return;
    const start = position(event, canvas);
    if (!start) return;
    if (drawing) gesture.current = { pointerId: event.pointerId, kind: 'draw', start };
    else if (draftCell && (kind === 'move' || kind === 'resize')) {
      gesture.current = { pointerId: event.pointerId, kind, start, geometry: draftCell.geometry };
    }
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveGesture(event: PointerEvent<SVGSVGElement>) {
    const current = gesture.current;
    if (current?.pointerId !== event.pointerId) return;
    const point = position(event, canvas, true);
    if (point) setGestureGeometry(gestureBounds(current, point));
  }

  function cancelGesture(event: PointerEvent<SVGSVGElement>) {
    if (gesture.current?.pointerId !== event.pointerId) return;
    gesture.current = null;
    setGestureGeometry(null);
  }

  function finishGesture(event: PointerEvent<SVGSVGElement>) {
    const current = gesture.current;
    if (current?.pointerId !== event.pointerId) return;
    const point = position(event, canvas, true);
    cancelGesture(event);
    if (!point || disabled) return;
    const geometry = gestureBounds(current, point);
    if (current.kind === 'draw') {
      const matrix = event.currentTarget.getScreenCTM();
      if (matrix && geometry.width * canvas.width * Math.hypot(matrix.a, matrix.b) >= 5 &&
        geometry.height * canvas.height * Math.hypot(matrix.c, matrix.d) >= 5) addCell(geometry);
    } else {
      setDraft(value => value && { ...value, percentages: percentages(geometry) });
      setError('');
    }
  }

  function commit(cells: readonly BoothCell[], message: string) {
    const next = { ...value, cells };
    try {
      validateMapTemplateFile(next);
      onChange(next);
      closeCell();
      setNotice(message);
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
    <div className="map-editor-layout">
      <div className="map-editor-canvas">
        <div className="map-editor-actions">
          <button type="button" className="secondary" disabled={disabled || Boolean(draft)} aria-pressed={drawing} onClick={toggleDrawing}>{drawing ? '取消绘制' : '在图上绘制'}</button>
        </div>
        <svg className="map-editor-preview" viewBox={`0 0 ${canvas.width} ${canvas.height}`} role="img" aria-label="摊位格子预览"
          aria-describedby={canvasHelp} aria-keyshortcuts="D Escape ArrowLeft ArrowRight ArrowUp ArrowDown Enter"
          ref={canvasRef} tabIndex={disabled ? -1 : 0} onKeyDown={canvasKeys}
          data-drawing={drawing} data-editing={Boolean(draft)} data-background={Boolean(background?.url)}
          onPointerDown={beginGesture} onPointerMove={moveGesture} onPointerUp={finishGesture}
          onPointerCancel={cancelGesture} onLostPointerCapture={cancelGesture}>
          {background?.url && <image href={background.url} width={canvas.width} height={canvas.height} opacity={background.opacity} pointerEvents="none" />}
          {preview.units.filter(unit => unit.cellId !== draft?.id).map(unit => <g key={unit.id} data-clickable={!draft && !drawing && !disabled} onClick={() => {
            const cell = value.cells.find(item => item.id === unit.cellId);
            if (cell && !draft && !drawing && !disabled) open(editCell(cell));
          }}><BoothDrawing unit={unit} canvas={canvas} /></g>)}
          <g data-selected="true" pointerEvents="none">{draftUnits.map(unit => <BoothDrawing key={unit.id} unit={unit} canvas={canvas} />)}</g>
          {activeRect && <rect className="map-editor-selection" {...activeRect} data-gesture={draft ? 'move' : undefined} vectorEffect="non-scaling-stroke" />}
          {draft && activeRect && <circle className="map-editor-resize-handle" data-gesture="resize"
            cx={activeRect.x + Math.max(activeRect.width - handleRadius, 0)}
            cy={activeRect.y + Math.max(activeRect.height - handleRadius, 0)} r={handleRadius} vectorEffect="non-scaling-stroke" />}
        </svg>
        <p id={canvasHelp} className="map-editor-note">{drawing ? '拖出摊位范围，按 Esc 取消。' : draft ? '拖动格子或右下角可移动和调整大小。画布聚焦时可用方向键微调，Shift 加快。' : '点击格子编辑，或让画布聚焦后按 D 开始绘制。'}</p>
      </div>
      <aside className="map-editor-tools" aria-label="摊位和模板设置">
        <h3>摊位工具</h3>
        <div className="map-editor-picker">
          <label>选择摊位<select value={original?.id ?? ''} disabled={disabled || editingCell || !value.cells.length} onChange={event => {
            const cell = value.cells.find(item => item.id === event.currentTarget.value);
            if (cell) open(editCell(cell));
          }}>
            <option value="">{value.cells.length ? '选择要修改的摊位' : '暂无摊位'}</option>
            {value.cells.map(cell => <option key={cell.id} value={cell.id}>{preview.labels.get(cell.id)}</option>)}
          </select></label>
          <button type="button" className="secondary" disabled={disabled || editingCell} onClick={() => addCell()}><Plus size={16} />添加摊位</button>
        </div>
        {notice && <p className="map-editor-note" role="status">{notice}</p>}
        {draft && <form className="map-editor-cell" aria-label={original ? '修改摊位' : '添加摊位'} ref={formRef} tabIndex={-1} onSubmit={saveCell} onKeyDown={formKeys}>
          <h3>{original ? '修改摊位' : '添加摊位'}</h3>
          <div className="map-editor-fields">
            <label>编号前缀<input ref={prefixRef} required maxLength={80} list={prefixSuggestions} value={draft.prefix} onChange={event => setDraft({ ...draft, prefix: event.currentTarget.value })} /></label>
            <datalist id={prefixSuggestions}>{[...new Set(value.cells.map(cell => cell.prefix))].map(prefix => <option value={prefix} key={prefix} />)}</datalist>
            <label>编号数字<input type="number" inputMode="numeric" required min={0} step={1} max={Number.MAX_SAFE_INTEGER}
              value={draft.number} onChange={event => setDraft({ ...draft, number: event.currentTarget.value })} /></label>
            <label className="map-editor-wide">格子类型<select value={draft.shape} onChange={event => setDraft({ ...draft, shape: event.currentTarget.value as CellShape })}>
              <option value="single">单格</option>
              <optgroup label="双格">{Object.entries(cellShapes).filter(([shape]) => shape !== 'single').map(([shape, choice]) => <option value={shape} key={shape}>{choice.label}</option>)}</optgroup>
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
            <button className="primary" type="submit" aria-keyshortcuts="Control+Enter Meta+Enter">保存摊位</button>
            <button type="button" className="text-button" onClick={closeCell} aria-keyshortcuts="Escape">收起</button>
            {original && <button type="button" className="text-button map-editor-remove" onClick={() => setConfirmDelete(true)}>删除摊位</button>}
          </div>}
          {!confirmDelete && <p className="map-editor-shortcuts">Ctrl / ⌘ + Enter 保存 · Esc 收起</p>}
        </form>}
        <section className="map-editor-template-settings" aria-label="模板设置">
          <h3>模板设置</h3>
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
        </section>
      </aside>
    </div>
  </div>;
}

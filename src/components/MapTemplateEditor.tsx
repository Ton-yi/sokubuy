import { useEffect, useEffectEvent, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import { boothHitPolygon, boothLabelPoint, generateBoothUnits } from '../domain/booths.ts';
import { cellShapes, type CellShape } from '../domain/map-batch.ts';
import { validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import { selectMapBooth, selectMapBoothsInRect } from '../domain/map-selection.ts';
import type { BoothCell, BoothUnit, Rect } from '../domain/types.ts';
import { operationId } from '../lib/id.ts';
import BoothEditForm from './BoothEditForm.tsx';
import MapBatchPanel from './MapBatchPanel.tsx';
import './map-template-editor.css';

export type MapEditorTool = 'select' | 'draw' | 'add' | 'batch' | 'pan' | 'settings';
export type MapEditorChange = { kind: 'booth'; historyGroup?: string };
export const mapEditorToolShortcuts = {
  select: 'V',
  draw: 'D',
  add: 'A',
  batch: 'B',
  pan: 'H',
  settings: 'S',
} as const satisfies Record<MapEditorTool, string>;
const shortcutEntries = Object.entries(mapEditorToolShortcuts) as [MapEditorTool, string][];
const toolByShortcut = new Map(shortcutEntries.map(([tool, shortcut]) => [shortcut, tool]));

type CanvasSize = { width: number; height: number };
type Background = CanvasSize & { url?: string; opacity: number };
type Point = Pick<Rect, 'x' | 'y'>;
type Camera = Point & { fitKey?: number };
type PanGesture = { pointerId: number; start: Point; camera: Point; scale: number; spaceRequired: boolean; zoom?: number };
type Gesture = { pointerId: number; start: Point } & (
  { kind: 'draw' | 'marquee'; screenStart: Point } | { kind: 'move' | 'resize'; geometry: Rect }
);
type Selection = { ids: readonly string[]; anchor?: string };
const noSelection: Selection = { ids: [] };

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

function newCellDraft(cells: readonly BoothCell[], geometry: Rect = { x: 0, y: 0, width: .1, height: .1 }): CellDraft {
  const last = cells.at(-1);
  return {
    id: operationId(), prefix: last?.prefix ?? '',
    number: String(last && last.number < Number.MAX_SAFE_INTEGER ? last.number + 1 : 1),
    shape: 'single', percentages: percentages(geometry),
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

function nearbyCopyLocation(rect: Rect, cells: readonly BoothCell[]): Rect | undefined {
  const gap = .008;
  const { x, y, width, height } = rect;
  const candidates = [
    { x: x + width + gap, y }, { x, y: y + height + gap },
    { x: x - width - gap, y }, { x, y: y - height - gap },
    { x: x + width, y }, { x, y: y + height }, { x: x - width, y }, { x, y: y - height },
  ];
  return candidates.map(point => ({ ...point, width, height })).find(candidate =>
    candidate.x >= 0 && candidate.y >= 0 && candidate.x + width <= 1 && candidate.y + height <= 1 &&
    !cells.some(({ geometry: other }) => Math.max(candidate.x, other.x) < Math.min(candidate.x + width, other.x + other.width) - 1e-9 &&
      Math.max(candidate.y, other.y) < Math.min(candidate.y + height, other.y + other.height) - 1e-9));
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
  if ('screenStart' in gesture) return {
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

export default function MapTemplateEditor({
  value, onChange, onCellEditChange, background, disabled = false, workspace = false, zoom = 1, fitKey,
  tool: controlledTool, onToolChange, onZoomChange, historyRevision, backgroundControls,
}: {
  value: MapTemplateFile;
  onChange: (value: MapTemplateFile, change?: MapEditorChange) => void;
  onCellEditChange: (editing: boolean) => void;
  background?: Background;
  disabled?: boolean;
  workspace?: boolean;
  zoom?: number;
  fitKey?: number;
  tool?: MapEditorTool;
  onToolChange?: (tool: MapEditorTool) => void;
  onZoomChange?: (zoom: number) => void;
  historyRevision?: number;
  backgroundControls?: ReactNode;
}) {
  const [draft, setDraft] = useState<CellDraft | null>(null);
  const [localTool, setLocalTool] = useState<MapEditorTool>('select');
  const tool = controlledTool ?? localTool;
  const drawing = tool === 'draw' && !draft;
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [selection, setSelection] = useState<Selection>(noSelection);
  const panMode = workspace && (tool === 'pan' || (tool === 'select' && spaceHeld));
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, fitKey });
  const cameraPosition = camera.fitKey === fitKey ? camera : { x: 0, y: 0 };
  const [panning, setPanning] = useState(false);
  const panGesture = useRef<PanGesture | null>(null);
  const [matrixOrigin, setMatrixOrigin] = useState<Point>();
  const [pickingOrigin, setPickingOrigin] = useState(false);
  const picking = pickingOrigin && tool === 'batch';
  const [batchCells, setBatchCells] = useState<readonly BoothCell[]>([]);
  const [gestureGeometry, setGestureGeometry] = useState<Rect | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const canvasRef = useRef<SVGSVGElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const prefixRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const copyDraftId = useRef<string | undefined>(undefined);
  const original = value.cells.find(cell => cell.id === draft?.id);
  const groupEdit = workspace && tool === 'select' && !draft && selection.ids.length > 0;
  const editingCell = Boolean(draft && !original) || drawing || Boolean(gestureGeometry);
  const inspectorOpen = !workspace || Boolean(draft) || groupEdit || tool === 'settings' || tool === 'batch';
  const prefixSuggestions = useId();
  const canvasHelp = useId();
  const cellId = draft?.id;
  const previousTool = useRef(tool);
  useEffect(() => {
    onCellEditChange(editingCell);
    return () => onCellEditChange(false);
  }, [editingCell, onCellEditChange]);
  useEffect(() => {
    if (!cellId) return;
    const target = original && workspace ? canvasRef.current : window.matchMedia('(pointer: fine)').matches ? prefixRef.current : formRef.current;
    target?.focus({ preventScroll: true });
  }, [cellId, Boolean(original), workspace]);
  useEffect(() => {
    if (drawing) canvasRef.current?.focus({ preventScroll: true });
  }, [drawing]);
  useEffect(() => {
    const changed = previousTool.current !== tool;
    previousTool.current = tool;
    if (changed && tool !== 'select') {
      setSelection(noSelection);
      setError('');
      setConfirmDelete(false);
      if (tool === 'add' && !disabled) setDraft(newCellDraft(value.cells));
      else setDraft(null);
      return;
    }
    if (tool === 'add' && !draft && !disabled) {
      setDraft(newCellDraft(value.cells));
      setError('');
      setNotice('');
    }
  }, [tool, draft, disabled, value.cells]);
  const syncHistory = useEffectEvent(() => {
    setSelection(previous => {
      const ids = previous.ids.filter(id => value.cells.some(cell => cell.id === id));
      return { ids, anchor: previous.anchor && ids.includes(previous.anchor) ? previous.anchor : ids.at(-1) };
    });
    setDraft(previous => {
      if (!previous) return null;
      const current = value.cells.find(cell => cell.id === previous.id);
      return current ? editCell(current) : null;
    });
    setError('');
    setConfirmDelete(false);
  });
  const lastHistoryRevision = useRef(historyRevision);
  useEffect(() => {
    if (lastHistoryRevision.current === historyRevision) return;
    lastHistoryRevision.current = historyRevision;
    syncHistory();
  }, [historyRevision]);
  useEffect(() => {
    if (tool !== 'batch') {
      setPickingOrigin(false);
      setMatrixOrigin(undefined);
    }
  }, [tool]);
  const canvas = background ?? value.background ?? { width: 1000, height: 1000 };
  const span = workspace ? 1.18 / zoom : 1;
  const viewport = {
    x: cameraPosition.x + canvas.width * (1 - span) / 2,
    y: cameraPosition.y + canvas.height * (1 - span) / 2,
    width: canvas.width * span, height: canvas.height * span,
  };
  const draftCell = draft ? makeCell(draft, original) : null;
  const activeGeometry = gestureGeometry ?? draftCell?.geometry;
  const activeRect = activeGeometry && Object.values(activeGeometry).every(Number.isFinite) &&
    activeGeometry.width > 0 && activeGeometry.height > 0 ? canvasRect(activeGeometry, canvas) : null;
  const handleLimit = Math.min(canvas.width, canvas.height) * .04;
  const resizeWidth = activeRect && Math.min(activeRect.width * .45, handleLimit);
  const resizeHeight = activeRect && Math.min(activeRect.height * .45, handleLimit);
  let draftUnits: readonly BoothUnit[] = [];
  if (draftCell && activeGeometry && draft?.number.trim()) {
    try {
      draftUnits = generateBoothUnits([{ ...draftCell, geometry: activeGeometry }], value.numbering);
    } catch { /* The outline remains usable while the form contains incomplete values. */ }
  }
  const preview = useMemo(() => {
    const units = generateBoothUnits(value.cells, value.numbering);
    const labels = new Map<string, string>();
    const cells = new Map(value.cells.map(cell => [cell.id, cell]));
    for (const unit of units) {
      const label = labels.get(unit.cellId);
      labels.set(unit.cellId, label ? `${label} / ${unit.code}` : unit.code);
    }
    return { units, labels, cells };
  }, [value.cells, value.numbering]);
  const batchPreview = useMemo(() => ({
    ids: new Set(batchCells.map(cell => cell.id)), units: generateBoothUnits(batchCells, value.numbering),
  }), [batchCells, value.numbering]);
  const batchActive = (tool === 'batch' || groupEdit) && !draft;
  const highlighted = new Set(marquee ? selectMapBoothsInRect(value.cells, marquee) : selection.ids);

  function chooseTool(next: MapEditorTool) {
    setLocalTool(next);
    onToolChange?.(next);
  }

  function open(cell: CellDraft) {
    if (tool !== 'select') chooseTool('select');
    setDraft(cell);
    setError('');
    setNotice('');
    setConfirmDelete(false);
  }

  function addCell(geometry?: Rect) {
    setSelection(noSelection);
    open(newCellDraft(value.cells, geometry));
  }

  function openBooth(cell: BoothCell) {
    setSelection({ ids: [cell.id], anchor: cell.id });
    open(editCell(cell));
  }

  function updateGroup(next: Selection) {
    setSelection(next);
    setDraft(null);
    setError('');
    setNotice('');
    setConfirmDelete(false);
  }

  function clickBooth(event: MouseEvent<SVGElement>, id: string) {
    if (disabled || panMode || drawing || tool === 'batch') return;
    const cell = preview.cells.get(id);
    if (!cell) return;
    if (workspace && (event.ctrlKey || event.metaKey || event.shiftKey)) {
      const next = selectMapBooth(value.cells, selection, id, event.shiftKey ? 'range' : 'toggle');
      if (event.shiftKey && next.ids.length === 1) openBooth(cell);
      else updateGroup(next);
    } else if (draft?.id !== id) openBooth(cell);
  }

  function doubleClickBooth(event: MouseEvent<SVGSVGElement>) {
    if (disabled || !workspace || tool !== 'pan' || spaceHeld) return;
    const target = document.elementFromPoint(event.clientX, event.clientY);
    const id = target?.closest('[data-booth-id]')?.getAttribute('data-booth-id');
    const cell = id && preview.cells.get(id);
    if (cell) openBooth(cell);
  }

  function copyCell(cell: BoothCell) {
    const geometry = nearbyCopyLocation(cell.geometry, value.cells);
    const canonicalPrefix = preview.units.find(unit => unit.cellId === cell.id)?.prefix;
    const usedNumbers = new Set(preview.units.filter(unit => unit.prefix === canonicalPrefix).map(unit => unit.number));
    let number = cell.number + 1;
    while (usedNumbers.has(number) && Number.isSafeInteger(number)) number += 1;
    if (!Number.isSafeInteger(number)) {
      number = 1;
      while (usedNumbers.has(number)) number += 1;
    }
    const copy = { ...editCell(cell), id: operationId(), number: String(number), percentages: percentages(geometry ?? cell.geometry) };
    if (geometry) {
      const updated = makeCell(copy);
      if (applyCells([...value.cells, updated], { kind: 'booth' })) {
        openBooth(updated);
        setNotice('已复制摊位。');
      }
    } else {
      copyDraftId.current = copy.id;
      setSelection(noSelection);
      open(copy);
      setError('请把复制的格子移到未占用区域，再保存。');
    }
  }

  function toggleDrawing() {
    chooseTool(drawing ? 'select' : 'draw');
    setError('');
    setNotice('');
    canvasRef.current?.focus({ preventScroll: true });
  }

  function closeCell() {
    if (tool === 'add') chooseTool('select');
    setDraft(null);
    setSelection(noSelection);
    setError('');
    setConfirmDelete(false);
    canvasRef.current?.focus({ preventScroll: true });
  }

  function cancelEditing() {
    const pointerId = gesture.current?.pointerId ?? panGesture.current?.pointerId;
    if (pointerId !== undefined) {
      gesture.current = null;
      panGesture.current = null;
      setPanning(false);
      setGestureGeometry(null);
      setMarquee(null);
      if (canvasRef.current?.hasPointerCapture(pointerId)) canvasRef.current.releasePointerCapture(pointerId);
    } else if (picking) setPickingOrigin(false);
    else if (confirmDelete) setConfirmDelete(false);
    else if (draft) closeCell();
    else if (selection.ids.length) updateGroup(noSelection);
    else if (tool !== 'select') chooseTool('select');
  }

  function releaseSpace() {
    setSpaceHeld(false);
    const pan = panGesture.current;
    if (!pan?.spaceRequired) return;
    panGesture.current = null;
    setPanning(false);
    if (canvasRef.current?.hasPointerCapture(pan.pointerId)) canvasRef.current.releasePointerCapture(pan.pointerId);
  }

  const releasePanKey = useEffectEvent(() => releaseSpace());

  const workspaceKeys = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (disabled || event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
      document.querySelector('dialog[open], [data-map-workspace-shortcuts-paused]') ||
      (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]'))) return;

    if ((event.code === 'Space' || event.key === ' ') && (tool === 'select' || tool === 'pan')) {
      if (event.target instanceof Element && event.target.closest('button:focus-visible, [role="button"]:focus-visible, a:focus-visible')) return;
      event.preventDefault();
      if (!gesture.current) setSpaceHeld(true);
      return;
    }
    if (event.repeat) return;
    if (event.key === 'Escape' && (draft || selection.ids.length || editingCell || tool !== 'select')) {
      event.preventDefault();
      cancelEditing();
      return;
    }

    const next = toolByShortcut.get(event.key.toUpperCase());
    if (!next || picking || gesture.current || panGesture.current) return;
    event.preventDefault();
    if (next === 'draw') toggleDrawing();
    else if (next === 'pan') chooseTool(tool === 'pan' ? 'select' : 'pan');
    else chooseTool(next);
  });
  useEffect(() => {
    if (!workspace) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => workspaceKeys(event);
    const onKeyUp = (event: globalThis.KeyboardEvent) => { if (event.code === 'Space' || event.key === ' ') releasePanKey(); };
    const onBlur = () => releasePanKey();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [workspace]);

  function canvasKeys(event: KeyboardEvent<SVGSVGElement>) {
    if (disabled || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Escape' && (draft || selection.ids.length || editingCell || tool !== 'select')) {
      event.preventDefault(); cancelEditing(); return;
    }
    if (!workspace && event.key.toLowerCase() === 'd' && !draft && !gesture.current && !event.repeat) {
      event.preventDefault(); toggleDrawing(); return;
    }
    if (!draftCell || confirmDelete || gesture.current) return;
    if (event.key === 'Enter' && !original) {
      event.preventDefault(); formRef.current?.requestSubmit(); return;
    }
    const direction = nudgeDirection[event.key];
    if (!direction || !activeRect) return;
    event.preventDefault();
    const step = event.shiftKey ? .02 : .005;
    const geometry = moveRect(draftCell.geometry, direction[0] * step, direction[1] * step);
    if (draft) changeDraft({ ...draft, percentages: percentages(geometry) });
  }

  function formKeys(event: KeyboardEvent<HTMLFormElement>) {
    if (disabled) return;
    if (event.key === 'Escape' && !(event.target instanceof HTMLSelectElement)) {
      event.preventDefault(); cancelEditing();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !confirmDelete && !original) {
      event.preventDefault(); event.currentTarget.requestSubmit();
    }
  }

  function beginGesture(event: PointerEvent<SVGSVGElement>) {
    if (disabled || confirmDelete || gesture.current || panGesture.current || !event.isPrimary || event.button !== 0) return;
    const target = event.target as Element;
    const booth = target.closest('[data-booth-id]');
    if (panMode) {
      const matrix = event.currentTarget.getScreenCTM();
      if (!matrix) return;
      const zooming = tool === 'pan' && spaceHeld && !booth && onZoomChange;
      panGesture.current = {
        pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY },
        camera: cameraPosition, scale: Math.hypot(matrix.a, matrix.b),
        spaceRequired: tool === 'select' || Boolean(zooming), zoom: zooming ? zoom : undefined,
      };
      setPanning(true);
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (picking) {
      const origin = position(event, canvas);
      if (origin) {
        setMatrixOrigin(origin);
        setPickingOrigin(false);
      }
      return;
    }
    const kind = target.closest('[data-gesture]')?.getAttribute('data-gesture');
    const selecting = workspace && tool === 'select' && !booth && kind !== 'move' && kind !== 'resize';
    if (!drawing && !selecting && (!draftCell || !activeRect || (kind !== 'move' && kind !== 'resize') ||
      (workspace && (event.ctrlKey || event.metaKey || event.shiftKey)))) return;
    const start = position(event, canvas, selecting);
    if (!start) return;
    const screenStart = { x: event.clientX, y: event.clientY };
    if (drawing || selecting) gesture.current = { pointerId: event.pointerId, kind: drawing ? 'draw' : 'marquee', start, screenStart };
    else if (draftCell && (kind === 'move' || kind === 'resize')) {
      gesture.current = { pointerId: event.pointerId, kind, start, geometry: draftCell.geometry };
    }
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveGesture(event: PointerEvent<SVGSVGElement>) {
    const pan = panGesture.current;
    if (pan?.pointerId === event.pointerId) {
      const dx = event.clientX - pan.start.x;
      const dy = event.clientY - pan.start.y;
      if (pan.zoom !== undefined) {
        onZoomChange?.(clamp(pan.zoom * Math.exp(dx / 560 - dy / 170), .25, 4));
        return;
      }
      const limitX = canvas.width * (.5 + span * .3);
      const limitY = canvas.height * (.5 + span * .3);
      setCamera({ fitKey,
        x: clamp(pan.camera.x - dx / pan.scale, -limitX, limitX),
        y: clamp(pan.camera.y - dy / pan.scale, -limitY, limitY),
      });
      return;
    }
    const current = gesture.current;
    if (current?.pointerId !== event.pointerId) return;
    const point = position(event, canvas, true);
    if (!point) return;
    if (current.kind === 'marquee') {
      setMarquee(Math.hypot(event.clientX - current.screenStart.x, event.clientY - current.screenStart.y) >= 4 ? gestureBounds(current, point) : null);
    } else setGestureGeometry(gestureBounds(current, point));
  }

  function cancelGesture(event: PointerEvent<SVGSVGElement>) {
    if (panGesture.current?.pointerId === event.pointerId) {
      panGesture.current = null;
      setPanning(false);
    }
    if (gesture.current?.pointerId !== event.pointerId) return;
    gesture.current = null;
    setGestureGeometry(null);
    setMarquee(null);
  }

  function finishGesture(event: PointerEvent<SVGSVGElement>) {
    if (panGesture.current?.pointerId === event.pointerId) {
      moveGesture(event);
      cancelGesture(event);
      return;
    }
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
    } else if (current.kind === 'marquee') {
      if (Math.hypot(event.clientX - current.screenStart.x, event.clientY - current.screenStart.y) < 4) return;
      const ids = selectMapBoothsInRect(value.cells, geometry);
      const first = ids.length === 1 && preview.cells.get(ids[0]);
      if (first) openBooth(first);
      else updateGroup({ ids, anchor: ids.at(-1) });
    } else if (draft) {
      changeDraft({ ...draft, percentages: percentages(geometry) });
    }
  }

  function applyCells(cells: readonly BoothCell[], change?: MapEditorChange) {
    const next = { ...value, cells };
    try {
      validateMapTemplateFile(next);
      onChange(next, change);
      setError('');
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '暂时无法保存摊位。');
      return false;
    }
  }

  function changeDraft(next: CellDraft, historyGroup?: string) {
    setDraft(next);
    if (!original) {
      setError('');
      return;
    }
    if (!next.number.trim() || Object.values(next.percentages).some(field => !field.trim())) {
      setError('请填写编号和全部位置尺寸。');
      return;
    }
    const updated = makeCell(next, original);
    if (updated.prefix === original.prefix && updated.number === original.number && next.shape === editCell(original).shape &&
      geometryFields.every(([key]) => updated.geometry[key] === original.geometry[key])) {
      setError('');
      return;
    }
    applyCells(value.cells.map(cell => cell.id === updated.id ? updated : cell), { kind: 'booth', historyGroup });
  }

  function deleteBooth() {
    if (!original || !applyCells(value.cells.filter(cell => cell.id !== original.id), { kind: 'booth' })) return;
    closeCell();
    setNotice('已移除摊位。');
  }

  function saveCell(event: FormEvent) {
    event.preventDefault();
    if (!draft || original) return;
    const updated = makeCell(draft, original);
    if (!applyCells([...value.cells, updated], copyDraftId.current === draft.id ? { kind: 'booth' } : undefined)) return;
    copyDraftId.current = undefined;
    closeCell();
    setNotice('已保存摊位。');
  }

  const canCopy = Boolean(original && draft && draft.prefix === original.prefix && draft.number === String(original.number) &&
    draft.shape === editCell(original).shape && geometryFields.every(([key]) => draft.percentages[key] === percent(original.geometry[key])));
  const clickable = !drawing && tool !== 'batch' && !panMode && !disabled && (!draft || Boolean(original));
  const canvasHint = picking ? '在画板上点选矩阵左上角，按 Esc 取消。'
    : panMode ? '拖动画布平移。平移工具下按住空格拖动空白处可缩放，双击摊位进入编辑。'
    : drawing ? '拖出摊位范围，按 Esc 取消。'
    : draft ? '拖动格子或右下角可移动和调整大小。画布聚焦时可用方向键微调，Shift 加快。'
    : batchActive ? '紫色格子是批量操作预览。'
    : workspace ? '点击格子编辑。拖动空白处框选，按 Ctrl 或 ⌘ 多选，按 Shift 连选同前缀编号。' : '点击格子编辑，或让画布聚焦后按 D 开始绘制。';

  return <div className={`map-template-editor${workspace ? ' map-template-editor--workspace' : ''}`}>
    <div className="map-editor-layout">
      <div className="map-editor-canvas">
        {!workspace && <div className="map-editor-actions">
          <button type="button" className="secondary" disabled={disabled || Boolean(draft)} aria-pressed={drawing} onClick={toggleDrawing}>{drawing ? '取消绘制' : '在图上绘制'}</button>
          <button type="button" className="secondary" disabled={disabled || editingCell} aria-pressed={batchActive} onClick={() => chooseTool(batchActive ? 'select' : 'batch')}>批量摊位</button>
        </div>}
        <svg className="map-editor-preview" viewBox={`${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`} role="img" aria-label="摊位格子预览"
          aria-describedby={canvasHelp} aria-keyshortcuts={`${workspace ? `${shortcutEntries.map(([, key]) => key).join(' ')} Space` : 'D'} Escape ArrowLeft ArrowRight ArrowUp ArrowDown Enter`}
          ref={canvasRef} tabIndex={disabled ? -1 : 0} onKeyDown={canvasKeys}
          data-drawing={drawing} data-editing={Boolean(draft)} data-background={Boolean(background?.url)}
          data-picking={picking} data-pan={panMode} data-panning={panning} data-select={workspace && tool === 'select'}
          onPointerDown={beginGesture} onPointerMove={moveGesture} onPointerUp={finishGesture}
          onPointerCancel={cancelGesture} onLostPointerCapture={cancelGesture} onDoubleClick={doubleClickBooth}>
          {workspace && <rect className="map-editor-artboard" width={canvas.width} height={canvas.height} vectorEffect="non-scaling-stroke" />}
          {background?.url && <image href={background.url} width={canvas.width} height={canvas.height} opacity={background.opacity} pointerEvents="none" />}
          {preview.units.filter(unit => unit.cellId !== draft?.id && (!batchActive || groupEdit || !batchPreview.ids.has(unit.cellId))).map(unit => <g key={unit.id}
            data-booth-id={unit.cellId} data-clickable={clickable} data-selected={highlighted.has(unit.cellId)}
            data-covered={groupEdit && batchPreview.ids.has(unit.cellId)}
            onClick={event => { if (clickable) clickBooth(event, unit.cellId); }}><BoothDrawing unit={unit} canvas={canvas} /></g>)}
          {batchActive && <g data-batch-preview="true" pointerEvents="none">{batchPreview.units.map(unit => <BoothDrawing key={unit.id} unit={unit} canvas={canvas} />)}</g>}
          <g data-selected="true" pointerEvents="none">{draftUnits.map(unit => <BoothDrawing key={unit.id} unit={unit} canvas={canvas} />)}</g>
          {activeRect && <rect className="map-editor-selection" {...activeRect} data-gesture={draft ? 'move' : undefined} data-booth-id={draft?.id}
            onClick={event => { if (draft && original && clickable) clickBooth(event, draft.id); }} vectorEffect="non-scaling-stroke" />}
          {draft && activeRect && resizeWidth && resizeHeight && <rect className="map-editor-resize-handle" data-gesture="resize" data-booth-id={draft.id}
            x={activeRect.x + activeRect.width - resizeWidth} y={activeRect.y + activeRect.height - resizeHeight} width={resizeWidth} height={resizeHeight}
            onClick={event => { if (original && clickable) clickBooth(event, draft.id); }} />}
          {marquee && <rect className="map-editor-marquee" {...canvasRect(marquee, canvas)} vectorEffect="non-scaling-stroke" />}
        </svg>
        <p id={canvasHelp} className={workspace ? 'map-editor-sr-only' : 'map-editor-note'}>{canvasHint}</p>
        {workspace && <span className="map-editor-sr-only" role="status">{notice}</span>}
        {workspace && picking && <button type="button" className="secondary map-editor-cancel-origin" aria-keyshortcuts="Escape"
          onClick={() => setPickingOrigin(false)}><X size={15} />取消选取起点</button>}
      </div>
      {inspectorOpen && <aside className="map-editor-tools" data-picking={workspace && picking} aria-label="摊位和模板设置"
        data-live-booth-editor={draft && original ? (error ? 'invalid' : 'valid') : undefined}>
        <div className="map-editor-inspector-header">
          <h3>{groupEdit ? `已选 ${selection.ids.length} 个格子` : batchActive ? '批量摊位' : draft ? (original ? '修改摊位' : '添加摊位') : '摊位和模板设置'}</h3>
          {workspace && <button type="button" className="map-editor-inspector-close" aria-label="关闭设置面板" onClick={() => {
            if (draft) closeCell();
            else if (groupEdit) updateGroup(noSelection);
            else chooseTool('select');
          }}><X size={17} /></button>}
        </div>
        {batchActive && <MapBatchPanel key={groupEdit ? 'canvas-selection' : 'batch-tool'} value={value} disabled={disabled}
          onChange={next => onChange(next, groupEdit ? { kind: 'booth' } : undefined)} onPreviewChange={setBatchCells}
          selectedCellIds={groupEdit ? selection.ids : undefined}
          onSelectedCellIdsChange={groupEdit ? ids => setSelection(current => ({ ids, anchor: current.anchor && ids.includes(current.anchor) ? current.anchor : ids.at(-1) })) : undefined}
          matrixOrigin={matrixOrigin} onRequestMatrixOrigin={() => {
            setPickingOrigin(true);
            canvasRef.current?.focus({ preventScroll: true });
          }} />}
        {!batchActive && !draft && <div className="map-editor-picker">
          <label>选择摊位<select value={original?.id ?? ''} disabled={disabled || editingCell || !value.cells.length} onChange={event => {
            const cell = preview.cells.get(event.currentTarget.value);
            if (cell) openBooth(cell);
          }}>
            <option value="">{value.cells.length ? '选择要修改的摊位' : '暂无摊位'}</option>
            {value.cells.map(cell => <option key={cell.id} value={cell.id}>{preview.labels.get(cell.id)}</option>)}
          </select></label>
          <button type="button" className="secondary" disabled={disabled || editingCell} onClick={() => addCell()}><Plus size={16} />添加摊位</button>
        </div>}
        {!workspace && notice && <p className="map-editor-note" role="status">{notice}</p>}
        {draft && original && <BoothEditForm key={draft.id} draft={draft} disabled={disabled} error={error}
          confirmDelete={confirmDelete} canCopy={canCopy} boothLabel={preview.labels.get(draft.id)}
          prefixSuggestions={[...new Set(value.cells.map(cell => cell.prefix))]} formRef={formRef} prefixRef={prefixRef}
          onChange={changeDraft} onCopy={() => copyCell(original)} onAskDelete={() => setConfirmDelete(true)}
          onCancelDelete={() => setConfirmDelete(false)} onDelete={deleteBooth} onKeyDown={formKeys} />}
        {draft && !original && <form className="map-editor-cell" aria-label="添加摊位" ref={formRef} tabIndex={-1} onSubmit={saveCell} onKeyDown={formKeys}>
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
          <div className="map-editor-actions">
            <button className="primary" type="submit" aria-keyshortcuts="Control+Enter Meta+Enter">保存摊位</button>
            <button type="button" className="text-button" onClick={closeCell} aria-keyshortcuts="Escape">收起</button>
          </div>
          <p className="map-editor-shortcuts">Ctrl / ⌘ + Enter 保存 · Esc 收起</p>
        </form>}
        {!batchActive && !draft && <section className="map-editor-template-settings" aria-label="模板设置">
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
          {backgroundControls}
          <details className="map-editor-validation">
            <summary>校验和预览 · {preview.units.length} 个摊位号</summary>
            {preview.units.length ? <ul aria-label="生成的摊位号">{preview.units.map(unit => <li key={unit.id}>{unit.code}</li>)}</ul>
              : <p className="map-editor-note">添加格子后，可在这里核对生成的摊位号。</p>}
          </details>
        </section>}
      </aside>}
    </div>
  </div>;
}

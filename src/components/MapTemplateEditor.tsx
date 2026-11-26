import { NOTICE_DURATION_MS } from './useNoticeTimeout.ts';
import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { ClipboardPaste, Copy, Group, Ungroup, Plus, X } from 'lucide-react';
import { boothHitPolygon, generateBoothUnits, occupiedBoothNumbers } from '../domain/booths.ts';
import { cellShapes, type CellShape } from '../domain/map-batch.ts';
import { validateMapTemplateFile, type MapTemplateFile, type MapTemplateGroup } from '../domain/map-template-file.ts';
import { pasteMapBoothCells, pasteMapBoothGroup, rotateMapBoothCellClockwise } from '../domain/map-cell-transforms.ts';
import { selectMapBooth, selectMapBoothsInRect } from '../domain/map-selection.ts';
import { SplitNumberingSelect } from './SplitTypePicker.tsx';
import type { BoothCell, BoothUnit, Rect, SplitNumbering } from '../domain/types.ts';
import { operationId } from '../lib/id.ts';
import { fieldMapTitleOrderHint } from '../lib/field-event-menu.ts';
import { mapEditorCanvasSize, mapEditorFraming, mapEditorMaxZoom, mapEditorMinZoom, mapFitScale, type MapEditorSize } from '../lib/map-editor-zoom.ts';
import BoothEditForm from './BoothEditForm.tsx';
import MapBatchPanel from './MapBatchPanel.tsx';
import DockPanels from './DockPanels.tsx';
import GroupEditorPanel from './GroupEditorPanel.tsx';
import GroupMembersPanel from './GroupMembersPanel.tsx';
import MapObjectsPanel from './MapObjectsPanel.tsx';
import MapNormalizeDialog from './MapNormalizeDialog.tsx';
import MapGroupNormalizeDialog from './MapGroupNormalizeDialog.tsx';
import { validDrawPreset, type DrawPreset } from './MapDrawPreset.tsx';
import { compareMapBoothCells, compareMapPrefixes, normalizeMapPrefix, selectOrderedMapBoothRange } from '../domain/map-order.ts';
import { duplicateMapGroup, mapGroupBounds, pruneMapGroups, removeMapGroupMembers, scaleMapCells, translateMapCells } from '../domain/map-groups.ts';
import { planMapGroupNormalization } from '../domain/map-group-normalization.ts';
import { analyzeMapPattern, inferMapPattern, extrapolateMapPattern, nearestFreePatternCell, type MapPatternIssue } from '../domain/map-pattern.ts';
import { planMapPatternFill } from '../domain/map-pattern-fill.ts';
import { analyzeMapGroupPattern, planMapGroupPatternFill, type MapGroupPatternFill } from '../domain/map-group-pattern-fill.ts';
import { mapGroupSnapReferences, resizeRectFromHandle, snapMapRect, type MapSnapGuide } from '../domain/map-snapping.ts';
import { defaultMapLabelStyle, type MapCellLabelStyle, type MapLabelStyle } from '../domain/map-label-style.ts';
import MapBoothLabels from './MapBoothLabels.tsx';
import { CellMapLabelStyleControls, TemplateMapLabelStyleControls } from './MapLabelStyleControls.tsx';
import './map-template-editor.css';

export type MapEditorTool = 'select' | 'range' | 'draw' | 'matrix' | 'pan' | 'settings' | 'browse';
export type MapEditorChange = { kind: 'booth'; historyGroup?: string };
export const mapEditorToolShortcuts = {
  select: 'V',
  range: 'R',
  draw: 'D',
  pan: 'H',
  settings: 'S',
} as const satisfies Record<Exclude<MapEditorTool, 'matrix' | 'browse'>, string>;
const shortcutEntries = Object.entries(mapEditorToolShortcuts) as [MapEditorTool, string][];
const toolByShortcut = new Map(shortcutEntries.map(([tool, shortcut]) => [shortcut, tool]));
const patternIssueMessage: Record<MapPatternIssue, string> = {
  'too-few': '请先选中至少三个有规律的格子，再按住右键拖动续绘。',
  identity: '所选格子有重复或无效 ID，请重新选取。',
  numbering: '所选摊位编号数字需要连续；请补齐中间格子或缩小选区。',
  prefix: '所选格子需要使用相同的摊位编号前缀。',
  bounds: '所选格子超出画布或尺寸无效，请先调整。',
  size: '所选格子尺寸差异较大，可先统一组内尺寸。',
  alignment: '所选格子需要排在同一横行或纵列。',
  spacing: '所选格子的间距不一致，可使用等间距吸附先调整。',
  overlap: '所选格子有重叠，请先调整间距。',
};

type Background = MapEditorSize & { url?: string; opacity: number };
type Point = Pick<Rect, 'x' | 'y'>;
type Camera = Point & { fitKey?: number };
type CellCopy = { ids: readonly string[]; groupId?: string };
type CellClipboard = { cells: readonly BoothCell[]; group?: MapTemplateGroup };
type CellMenu = { position: Point; center?: Point; copy?: CellCopy };

function clipboardSelectionLabel(count: number, group?: string | MapTemplateGroup) {
  return group ? '分组' : count === 1 ? '格子' : ` ${count} 个格子`;
}
type PanGesture = { pointerId: number; start: Point; camera: Point; scale: number; spaceRequired: boolean; zoom?: number };
type Selection = { ids: readonly string[]; anchor?: string };
const noSelection: Selection = { ids: [] };

type CellDraft = {
  id: string;
  prefix: string;
  number: string;
  shape: CellShape;
  percentages: Record<keyof Rect, string>;
};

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
    id: draft.id, prefix: normalizeMapPrefix(draft.prefix), number: Number(draft.number),
    ...shape,
    geometry: { x: coordinate('x'), y: coordinate('y'), width: coordinate('width'), height: coordinate('height') },
    ...(original?.labelStyle && { labelStyle: original.labelStyle }),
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

function position(event: Pick<PointerEvent<SVGSVGElement>, 'currentTarget' | 'clientX' | 'clientY'>, canvas: MapEditorSize, clampToCanvas = false): Point | null {
  const matrix = event.currentTarget.getScreenCTM();
  if (!matrix) return null;
  const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
  const x = point.x / canvas.width, y = point.y / canvas.height;
  if (!clampToCanvas && (x < 0 || x > 1 || y < 0 || y > 1)) return null;
  return { x: clamp(x, 0, 1), y: clamp(y, 0, 1) };
}

function canvasRect(rect: Rect, canvas: MapEditorSize): Rect {
  return { x: rect.x * canvas.width, y: rect.y * canvas.height, width: rect.width * canvas.width, height: rect.height * canvas.height };
}

function BoothDrawing({ unit, canvas }: { unit: BoothUnit; canvas: MapEditorSize }) {
  const rect = canvasRect(unit.hitArea, canvas);
  const polygon = boothHitPolygon(unit.hitArea);
  return polygon
    ? <polygon className="map-editor-unit" points={polygon.map(point => `${point.x * canvas.width},${point.y * canvas.height}`).join(' ')} vectorEffect="non-scaling-stroke" />
    : <rect className="map-editor-unit" {...rect} vectorEffect="non-scaling-stroke" />;
}

const noCells: readonly BoothCell[] = [];

function labelStylesFor(cells: readonly BoothCell[]): Readonly<Record<string, MapCellLabelStyle>> {
  return Object.fromEntries(cells.flatMap(cell => cell.labelStyle ? [[cell.id, cell.labelStyle]] : []));
}

function updateCellLabelStyle(cell: BoothCell, patch?: MapCellLabelStyle): BoothCell {
  const { labelStyle, ...rest } = cell;
  if (!patch) return labelStyle ? rest : cell;
  const style = { ...labelStyle, ...patch };
  if (style.showPrefix === labelStyle?.showPrefix && style.fontScale === labelStyle?.fontScale && style.mode === labelStyle?.mode) return cell;
  if (style.showPrefix === undefined) delete style.showPrefix;
  if (style.fontScale === undefined) delete style.fontScale;
  if (style.mode === undefined) delete style.mode;
  return Object.keys(style).length ? { ...rest, labelStyle: style } : rest;
}

type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
type EditorGesture = {
  pointerId: number; start: Point; screenStart: Point;
  kind: 'draw' | 'marquee' | 'move' | 'resize' | 'fill' | 'right' | 'group-pick';
  geometry?: Rect; cells?: readonly BoothCell[]; ids?: readonly string[]; handle?: ResizeEdge;
  spacingGroups?: readonly Rect[];
  toggleId?: string; moved?: boolean; fillChecked?: boolean; fillIssue?: MapPatternIssue; clearSelectionOnClick?: boolean;
  groupIds?: readonly string[]; groups?: readonly MapTemplateGroup[]; groupClick?: { id: string; toggle: boolean };
};
type FillPreview = { cells: readonly BoothCell[]; groups: readonly MapTemplateGroup[]; stop?: MapGroupPatternFill['stop'] };

export default function MapTemplateEditor({
  value, onChange, onCellEditChange, background, disabled = false, workspace = false, zoom = 1, maxZoom = mapEditorMaxZoom, fitKey,
  tool: controlledTool, onToolChange, onZoomChange, historyRevision, backgroundControls, viewportSize,
  drawPreset = { prefix: 'A', shape: 'single', width: .08, height: .06 }, drawRequest = 0, matrixRequest = 0, registerActionGuard,
}: {
  value: MapTemplateFile; onChange: (value: MapTemplateFile, change?: MapEditorChange) => void;
  onCellEditChange: (editing: boolean) => void; background?: Background; disabled?: boolean; workspace?: boolean;
  zoom?: number; maxZoom?: number; fitKey?: number; tool?: MapEditorTool; onToolChange?: (tool: MapEditorTool) => void;
  onZoomChange?: (zoom: number) => void; historyRevision?: number; backgroundControls?: ReactNode; viewportSize?: MapEditorSize;
  drawPreset?: DrawPreset; drawRequest?: number; matrixRequest?: number;
  registerActionGuard?: (guard: ((action: () => void) => void) | null) => void;
}) {
  const titleOrderHintId = useId();
  const [draft, setDraft] = useState<CellDraft | null>(null);
  const [selectedUnitId, setSelectedUnitId] = useState<string>();
  const [createdId, setCreatedId] = useState<string>();
  const [localTool, setLocalTool] = useState<MapEditorTool>('select');
  const tool = controlledTool ?? localTool;
  const [matrixOpen, setMatrixOpen] = useState(false);
  const [matrixOrigin, setMatrixOrigin] = useState<Point>();
  const [pickingMatrixOrigin, setPickingMatrixOrigin] = useState(false);
  const [matrixCells, setMatrixCells] = useState<readonly BoothCell[]>([]);
  const [panelActivation, setPanelActivation] = useState({ id: 'editor', revision: 0 });
  function activatePanel(id: string) { setPanelActivation(previous => ({ id, revision: previous.revision + 1 })); }
  const pointer = tool === 'select' || tool === 'range' || tool === 'browse';
  const drawing = tool === 'draw' && !matrixOpen;
  const canTemporarilyPan = pointer || drawing;
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [selection, setSelection] = useState<Selection>(noSelection);
  const [selectedGroupIds, setSelectedGroupIds] = useState<readonly string[]>([]);
  function setSelectedGroupId(id?: string) { setSelectedGroupIds(id ? [id] : []); }
  const [contextGroupId, setContextGroupId] = useState<string>();
  const [membersOpen, setMembersOpen] = useState(true);
  const [pendingGroup, setPendingGroup] = useState(false);
  const [groupNormalization, setGroupNormalization] = useState<{ groupId: string; referenceCellId: string; file: MapTemplateFile } | null>(null);
  const groupDoubleClick = useRef<{ groupId: string; cellId: string } | null>(null);
  const groupGuard = useRef<((action: () => void) => void) | null>(null);
  const rangeAnchor = useRef<{ id: string; remove: boolean } | null>(null);
  const panMode = workspace && (tool === 'pan' || (canTemporarilyPan && spaceHeld));
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, fitKey });
  const cameraPosition = camera.fitKey === fitKey ? camera : { x: 0, y: 0 };
  const [panning, setPanning] = useState(false);
  const panGesture = useRef<PanGesture | null>(null);
  const gesture = useRef<EditorGesture | null>(null);
  const gesturePreview = useRef<{ cells?: readonly BoothCell[]; fill?: FillPreview }>({});
  const [gestureCells, setGestureCells] = useState<readonly BoothCell[] | null>(null);
  const [gestureGeometry, setGestureGeometry] = useState<Rect | null>(null);
  const [fillPreview, setFillPreview] = useState<FillPreview>();
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [guides, setGuides] = useState<readonly MapSnapGuide[]>([]);
  const suppressClick = useRef(false);
  const canvasRef = useRef<SVGSVGElement>(null);
  const canvasPointer = useRef<Point | null>(null);
  const cellClipboard = useRef<CellClipboard | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [cellMenu, setCellMenu] = useState<CellMenu>();
  const formRef = useRef<HTMLFormElement>(null);
  const prefixRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [noticeKey, setNoticeKey] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [validationPreviewOpen, setValidationPreviewOpen] = useState(false);
  const [actionPosition, setActionPosition] = useState<Point | null>(null);
  const groups = value.groups ?? [];
  const latestValue = useRef(value);
  latestValue.current = value;
  const latestOnChange = useRef(onChange);
  latestOnChange.current = onChange;
  const selectedGroup = selectedGroupIds.length === 1 ? groups.find(group => group.id === selectedGroupIds[0]) : undefined;
  const selectedGroupId = selectedGroup?.id;
  const contextGroup = groups.find(group => group.id === contextGroupId);
  const original = value.cells.find(cell => cell.id === draft?.id);
  const canvas = background ?? value.background ?? mapEditorCanvasSize;
  const canvasWidth = canvas.width, canvasHeight = canvas.height;
  const canvasSize = useMemo(() => ({ width: canvasWidth, height: canvasHeight }), [canvasWidth, canvasHeight]);
  const span = workspace ? mapEditorFraming / zoom : 1;
  const viewport = {
    x: cameraPosition.x + canvas.width * (1 - span) / 2,
    y: cameraPosition.y + canvas.height * (1 - span) / 2,
    width: canvas.width * span, height: canvas.height * span,
  };
  const displayedCells = gestureCells ?? value.cells;
  const activeIds = draft ? [draft.id] : selection.ids;
  const cellActionsAvailable = !disabled && !matrixOpen && !groupNormalization && !pickingMatrixOrigin && !spaceHeld;
  const activeBounds = selectedGroup || (!draft && selection.ids.length > 1)
    ? mapGroupBounds(displayedCells, activeIds) : gestureGeometry ?? original?.geometry;
  const activeRect = activeBounds && canvasRect(activeBounds, canvas);
  const selectedIds = useMemo(() => new Set(marquee ? selectMapBoothsInRect(value.cells, marquee) : selection.ids), [marquee, value.cells, selection.ids]);
  const editingCell = Boolean(gestureCells || gestureGeometry || pendingGroup || groupNormalization);
  const zoomAtPointer = useEffectEvent((delta: number, clientX: number, clientY: number) => {
    const svg = canvasRef.current, matrix = svg?.getScreenCTM();
    if (!matrix || !onZoomChange || gesture.current || panGesture.current || groupNormalization) return;
    const next = clamp(zoom * Math.exp(-delta * .0016), mapEditorMinZoom, maxZoom);
    if (next === zoom) return;
    const anchor = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
    const ratio = 1 - zoom / next;
    setCamera({
      fitKey,
      x: clamp(cameraPosition.x + (anchor.x - canvas.width / 2 - cameraPosition.x) * ratio, -canvas.width, canvas.width),
      y: clamp(cameraPosition.y + (anchor.y - canvas.height / 2 - cameraPosition.y) * ratio, -canvas.height, canvas.height),
    });
    onZoomChange(next);
  });
  const wheelZoomAvailable = workspace && Boolean(onZoomChange);
  useEffect(() => {
    const svg = canvasRef.current;
    if (!wheelZoomAvailable || !svg) return;
    let frame = 0, delta = 0, clientX = 0, clientY = 0;
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? svg.clientHeight : 1;
      delta += event.deltaY * unit;
      clientX = event.clientX; clientY = event.clientY;
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        zoomAtPointer(delta, clientX, clientY);
        delta = 0;
      });
    };
    svg.addEventListener('wheel', wheel, { passive: false });
    return () => { svg.removeEventListener('wheel', wheel); window.cancelAnimationFrame(frame); };
  }, [wheelZoomAvailable]);
  function notify(message: string) { setNotice(message); setNoticeKey(key => key + 1); }
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), NOTICE_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [notice, noticeKey]);
  useEffect(() => {
    if (!cellMenu) return;
    menuRef.current?.querySelector('button')?.focus({ preventScroll: true });
    const close = () => setCellMenu(undefined);
    const dismissOutside = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) close();
    };
    window.addEventListener('pointerdown', dismissOutside, true);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', dismissOutside, true);
      window.removeEventListener('blur', close);
    };
  }, [cellMenu]);

  const callGuard = useEffectEvent((action: () => void) => groupGuard.current ? groupGuard.current(action) : action());
  useEffect(() => { registerActionGuard?.(action => callGuard(action)); return () => registerActionGuard?.(null); }, [registerActionGuard]);
  useEffect(() => { onCellEditChange(editingCell); return () => onCellEditChange(false); }, [editingCell, onCellEditChange]);
  useEffect(() => {
    if (!draft) return;
    canvasRef.current?.focus({ preventScroll: true });
  }, [draft?.id]);
  const previousTool = useRef(tool);
  useEffect(() => {
    if (previousTool.current === tool) return;
    previousTool.current = tool;
    setCellMenu(undefined);
    setCreatedId(undefined);
    groupDoubleClick.current = null;
    rangeAnchor.current = null;
    if (tool !== 'matrix') { setMatrixOpen(false); setPickingMatrixOrigin(false); setMatrixCells([]); }
    if (!pointer) { setDraft(null); setSelectedGroupId(undefined); setContextGroupId(undefined); setSelection(noSelection); }
    setConfirmDelete(false); setError('');
  }, [tool, pointer]);
  const syncHistory = useEffectEvent(() => {
    setDraft(previous => { const cell = value.cells.find(cell => cell.id === previous?.id); return cell ? editCell(cell) : null; });
    setSelection(previous => ({ ...previous, ids: previous.ids.filter(id => value.cells.some(cell => cell.id === id)) }));
    setSelectedGroupIds(previous => previous.filter(id => groups.some(group => group.id === id)));
    if (!groups.some(group => group.id === contextGroupId)) setContextGroupId(undefined);
    setError(''); setConfirmDelete(false);
    setGroupNormalization(null); groupDoubleClick.current = null;
  });
  const lastHistoryRevision = useRef(historyRevision);
  useEffect(() => { if (lastHistoryRevision.current !== historyRevision) { lastHistoryRevision.current = historyRevision; syncHistory(); } }, [historyRevision]);

  const preview = useMemo(() => {
    const units = displayedCells.flatMap(cell => { try { return generateBoothUnits([cell], value.numbering); } catch { return []; } });
    const labels = new Map<string, string>();
    const byCode = new Map<string, string[]>();
    for (const unit of units) {
      labels.set(unit.cellId, labels.has(unit.cellId) ? `${labels.get(unit.cellId)} / ${unit.code}` : unit.code);
      byCode.set(unit.code, [...(byCode.get(unit.code) ?? []), unit.cellId]);
    }
    return { units, labels, cells: new Map(displayedCells.map(cell => [cell.id, cell])),
      duplicateIds: new Set([...byCode.values()].filter(ids => ids.length > 1).flat()) };
  }, [displayedCells, value.numbering]);
  const unitDrawings = useMemo(() => preview.units.map(unit => <g key={unit.id} data-booth-id={unit.cellId} data-booth-unit={unit.id}
    data-clickable={!panMode && !disabled} data-selected={selectedIds.has(unit.cellId)} data-duplicate={preview.duplicateIds.has(unit.cellId)}>
    <title>{unit.code}</title><BoothDrawing unit={unit} canvas={canvasSize} />
  </g>), [preview, panMode, disabled, selectedIds, canvasSize]);
  const cellLabelStyles = useMemo(() => labelStylesFor(value.cells), [value.cells]);
  const fillCells = fillPreview?.cells ?? noCells;
  const fillLabelStyles = useMemo(() => labelStylesFor(fillCells), [fillCells]);
  const fillUnits = useMemo(() => fillCells.flatMap(cell => { try { return generateBoothUnits([cell], value.numbering); } catch { return []; } }), [fillCells, value.numbering]);
  const matrixUnits = useMemo(() => matrixCells.flatMap(cell => { try { return generateBoothUnits([cell], value.numbering); } catch { return []; } }), [matrixCells, value.numbering]);
  const validationError = useMemo(() => {
    try { validateMapTemplateFile(value); return ''; }
    catch (failure) { return failure instanceof Error ? failure.message : '地图需要修正后才能保存。'; }
  }, [value]);

  useLayoutEffect(() => {
    if (!activeBounds || activeIds.length < 2 || draft || selectedGroupIds.length > 1) {
      setActionPosition(null);
      return;
    }
    const bounds = activeBounds;
    function locate() {
      const svg = canvasRef.current, matrix = svg?.getScreenCTM();
      if (!svg || !matrix) { setActionPosition(null); return; }
      const parent = svg.parentElement!.getBoundingClientRect();
      const screen = new DOMPoint((bounds.x + bounds.width / 2) * canvas.width, bounds.y * canvas.height).matrixTransform(matrix);
      setActionPosition({ x: clamp(screen.x - parent.left, 30, parent.width - 30), y: Math.max(65, screen.y - parent.top - 38) });
    }
    locate(); const observer = new ResizeObserver(locate); if (canvasRef.current) observer.observe(canvasRef.current);
    return () => observer.disconnect();
  }, [activeBounds?.x, activeBounds?.y, activeBounds?.width, activeBounds?.height, activeIds.length, selectedGroupIds.length, draft?.id, viewport.x, viewport.y, zoom,
    canvas.width, canvas.height]);

  function chooseTool(next: MapEditorTool) {
    callGuard(() => { setLocalTool(next); onToolChange?.(next); });
  }
  function applyFile(next: MapTemplateFile, historyGroup?: string): boolean {
    try {
      // A temporary duplicate or overlap is editable; persistence validates the complete map.
      for (const cell of next.cells) validateMapTemplateFile({ ...next, cells: [cell], groups: undefined });
      const clean = { ...next, groups: pruneMapGroups(next.groups ?? [], next.cells) };
      latestOnChange.current(clean, { kind: 'booth', historyGroup });
      latestValue.current = clean;
      setError(''); return true;
    } catch (failure) { setError(failure instanceof Error ? failure.message : '请检查摊位输入。'); return false; }
  }
  function applyCells(cells: readonly BoothCell[], historyGroup?: string) { return applyFile({ ...latestValue.current, cells }, historyGroup); }
  function changeSplitNumbering(splitNumbering: SplitNumbering) {
    const file = latestValue.current;
    const next = { ...file, numbering: { ...file.numbering, splitNumbering } };
    try {
      validateMapTemplateFile(next);
      changeLabelSettings(next);
      setError('');
    } catch (failure) { setError(failure instanceof Error ? failure.message : '无法应用双格编号方式。'); }
  }
  function changeLabelSettings(file: MapTemplateFile, historyGroup?: string) {
    latestValue.current = file;
    latestOnChange.current(file, { kind: 'booth', historyGroup });
  }
  function changeTemplateLabelStyle(patch: Partial<MapLabelStyle>, historyGroup?: string) {
    const file = latestValue.current;
    changeLabelSettings({ ...file, labelStyle: { ...(file.labelStyle ?? defaultMapLabelStyle), ...patch } }, historyGroup);
  }
  function changeCellLabelStyles(ids: readonly string[], patch?: MapCellLabelStyle, historyGroup?: string) {
    const selected = new Set(ids);
    const file = latestValue.current;
    const cells = file.cells.map(cell => selected.has(cell.id) ? updateCellLabelStyle(cell, patch) : cell);
    if (cells.some((cell, index) => cell !== file.cells[index])) changeLabelSettings({ ...file, cells }, historyGroup);
  }
  function showBoothInspector(cell: BoothCell, unitId?: string) {
    if (!pointer) { setLocalTool('select'); onToolChange?.('select'); }
    setDraft(editCell(cell)); setSelectedUnitId(unitId); setSelection({ ids: [cell.id], anchor: cell.id });
    setMatrixOpen(false); setPickingMatrixOrigin(false); setMatrixCells([]); activatePanel('editor');
    setCreatedId(undefined);
    rangeAnchor.current = null;
    setSelectedGroupId(undefined); setContextGroupId(latestValue.current.groups?.find(group => group.cellIds.includes(cell.id))?.id);
    setConfirmDelete(false); setError('');
  }
  function openBooth(cell: BoothCell, afterSelect?: () => void, unitId?: string) {
    callGuard(() => {
      showBoothInspector(latestValue.current.cells.find(item => item.id === cell.id) ?? cell, unitId);
      afterSelect?.();
    });
  }
  function showGroupInspector(group: MapTemplateGroup) {
    if (!pointer) { setLocalTool('select'); onToolChange?.('select'); }
    setDraft(null); setCreatedId(undefined); setMatrixOpen(false); setPickingMatrixOrigin(false);
    setSelectedGroupId(group.id); setContextGroupId(group.id); setMembersOpen(true); activatePanel('editor');
    setSelection({ ids: group.cellIds, anchor: group.cellIds[0] }); rangeAnchor.current = null;
    setConfirmDelete(false); setError('');
  }
  function selectGroup(id: string, afterSelect?: () => void) {
    callGuard(() => {
      const group = latestValue.current.groups?.find(item => item.id === id);
      if (!group) return;
      showGroupInspector(group);
      afterSelect?.();
    });
  }
  function showGroupSelection(next: readonly MapTemplateGroup[]) {
    if (next.length === 1) { showGroupInspector(next[0]); return; }
    updateSelection(next.flatMap(group => group.cellIds), undefined, false);
    setSelectedGroupIds(next.map(group => group.id));
    setContextGroupId(undefined);
    rangeAnchor.current = null;
    groupDoubleClick.current = null;
    if (next.length > 1) {
      if (!pointer) { setLocalTool('select'); onToolChange?.('select'); }
      activatePanel('editor');
    }
  }
  function toggleGroupSelection(id: string) {
    callGuard(() => {
      const ids = new Set(selectedGroupIds);
      if (ids.has(id)) ids.delete(id); else ids.add(id);
      showGroupSelection((latestValue.current.groups ?? []).filter(group => ids.has(group.id)));
    });
  }
  function beginGroupLabelGesture(event: PointerEvent<HTMLButtonElement>, id: string) {
    if (event.button === 2 && selectedGroupIds.includes(id)) return;
    event.stopPropagation();
    if (disabled || event.button !== 0 || !event.isPrimary || gesture.current || panGesture.current) return;
    const svg = canvasRef.current;
    if (!svg) return;
    const start = position({ currentTarget: svg, clientX: event.clientX, clientY: event.clientY }, canvas, true);
    if (!start) return;
    event.preventDefault();
    const pointerId = event.pointerId, screenStart = { x: event.clientX, y: event.clientY };
    if (panMode && spaceHeld) {
      const matrix = svg.getScreenCTM(); if (!matrix) return;
      panGesture.current = { pointerId, start: screenStart, camera: cameraPosition, scale: Math.hypot(matrix.a, matrix.b), spaceRequired: true };
      setPanning(true); svg.focus({ preventScroll: true }); svg.setPointerCapture(pointerId);
      return;
    }
    const toggle = event.ctrlKey || event.metaKey;
    const alreadySelected = selectedGroupIds.includes(id);
    const groupClick = toggle || (alreadySelected && selectedGroupIds.length > 1) ? { id, toggle } : undefined;
    // A deferred confirmation can retain a click, but the pointer is already released.
    let immediate = true;
    callGuard(() => {
      const current = latestValue.current;
      const group = current.groups?.find(item => item.id === id);
      if (!group) return;
      if (!immediate) {
        if (toggle) toggleGroupSelection(id); else showGroupInspector(group);
        return;
      }
      if (toggle && !alreadySelected) gesture.current = { pointerId, kind: 'group-pick', start, screenStart, groupClick };
      else {
        const ids = alreadySelected && selectedGroupIds.length > 1 ? activeIds : group.cellIds;
        const bounds = mapGroupBounds(current.cells, ids);
        if (!bounds) return;
        if (!groupClick) showGroupInspector(group);
        gesture.current = { pointerId, kind: 'move', start, screenStart, geometry: bounds, cells: current.cells, ids, groupClick,
          spacingGroups: mapGroupSnapReferences(current.cells, current.groups ?? [], ids) };
      }
      suppressClick.current = false;
      svg.focus({ preventScroll: true }); svg.setPointerCapture(pointerId);
    });
    immediate = false;
  }
  function updateSelection(ids: readonly string[], anchor = ids.at(-1), activateEditor = true) {
    setMatrixOpen(false); setPickingMatrixOrigin(false); setMatrixCells([]);
    setDraft(null); setCreatedId(undefined); setSelectedGroupId(undefined); setSelection({ ids, anchor }); setConfirmDelete(false); setError('');
    if (activateEditor && ids.length > 1) activatePanel('editor');
  }
  function clickBooth(event: MouseEvent<SVGElement>, id: string, unitId?: string) {
    if (suppressClick.current) { suppressClick.current = false; return; }
    if (disabled || panMode || tool === 'pan') return;
    const cell = preview.cells.get(id); if (!cell) return;
    if (event.detail === 1) {
      const group = groups.find(item => item.cellIds.includes(id));
      // The first click opens the member editor; retain the prior group selection for dblclick.
      groupDoubleClick.current = pointer && group && selectedGroupId === group.id && !event.ctrlKey && !event.metaKey && !event.shiftKey
        ? { groupId: group.id, cellId: id } : null;
    }
    const ordered = tool === 'range' || ((event.ctrlKey || event.metaKey) && event.shiftKey);
    if (ordered) {
      callGuard(() => {
        const anchor = rangeAnchor.current;
        if (!anchor) {
          const remove = selection.ids.includes(id);
          updateSelection(remove ? selection.ids.filter(item => item !== id) : [...new Set([...selection.ids, id])], id);
          rangeAnchor.current = { id, remove };
        } else {
          const range = new Set(selectOrderedMapBoothRange(latestValue.current.cells, anchor.id, id));
          updateSelection(anchor.remove ? selection.ids.filter(item => !range.has(item)) : [...new Set([...selection.ids, ...range])], id);
          rangeAnchor.current = null;
        }
      }); return;
    }
    if (event.ctrlKey || event.metaKey || event.shiftKey) {
      callGuard(() => {
        const next = selectMapBooth(latestValue.current.cells, selection, id, event.shiftKey ? 'range' : 'toggle');
        updateSelection(next.ids, next.anchor); rangeAnchor.current = null;
      }); return;
    }
    const group = groups.find(item => item.cellIds.includes(id));
    if (group && selectedGroupId !== group.id && !(draft && contextGroupId === group.id)) selectGroup(group.id);
    else if (draft?.id !== id) openBooth(cell, undefined, unitId);
    else if (unitId) setSelectedUnitId(unitId);
  }
  function closeInspector() {
    callGuard(() => { setDraft(null); setCreatedId(undefined); setMatrixOpen(false); setPickingMatrixOrigin(false); setMatrixCells([]); setSelection(noSelection); setSelectedGroupId(undefined); setContextGroupId(undefined);
      setConfirmDelete(false); setError(''); if (tool === 'settings') chooseTool('select'); else if (tool === 'matrix') chooseTool('draw'); });
  }
  function clearSelection() {
    setDraft(null); setCreatedId(undefined); setSelectedGroupId(undefined); setContextGroupId(undefined);
    setSelection(noSelection); rangeAnchor.current = null; groupDoubleClick.current = null;
    setConfirmDelete(false); setError('');
  }
  function removeGroupCells(ids: readonly string[]) {
    const groupId = contextGroup?.id;
    if (disabled || !groupId || !ids.length) return;
    callGuard(() => {
      const current = latestValue.current;
      const target = current.groups?.find(group => group.id === groupId);
      const selected = ids.filter(id => target?.cellIds.includes(id) && current.cells.some(cell => cell.id === id));
      if (!selected.length) return;
      const nextGroups = removeMapGroupMembers(current.groups ?? [], current.cells, groupId, selected);
      if (!applyFile({ ...current, groups: nextGroups })) return;
      const retained = nextGroups.find(group => group.id === groupId);
      setSelectedGroupId(undefined); setContextGroupId(retained?.id);
      setSelection({ ids: selected, anchor: selected.at(-1) });
      const single = selected.length === 1 && current.cells.find(cell => cell.id === selected[0]);
      setDraft(single ? editCell(single) : null); setCreatedId(undefined); rangeAnchor.current = null;
      activatePanel('editor'); notify(`已将 ${selected.length} 个格子移出分组，格子仍保留在地图上。${retained ? '' : '原分组不足两个格子，已自动解散。'}`);
    });
  }
  function deleteSelection() {
    if (disabled || gesture.current || panGesture.current) return;
    const ids = new Set(activeIds);
    if (!ids.size) return;
    const current = latestValue.current;
    if (applyCells(current.cells.filter(cell => !ids.has(cell.id)))) {
      clearSelection(); setMatrixOpen(false); setPickingMatrixOrigin(false); setMatrixCells([]);
      notify(`已删除 ${ids.size} 个格子，可使用 Ctrl／⌘+Z 撤回。`);
    }
  }
  function changeDraft(next: CellDraft, historyGroup?: string) {
    setDraft(next);
    if (!original || !next.number.trim() || Object.values(next.percentages).some(field => !field.trim())) {
      setError('请填写摊位号和全部位置尺寸。'); return;
    }
    const cell = makeCell(next, original);
    applyCells(value.cells.map(item => item.id === cell.id ? cell : item), historyGroup);
  }
  function createCell(geometry?: Rect, automatic = false) {
    if (!validDrawPreset(drawPreset)) { setError('请先在绘制预设中填写有效的摊位编号前缀和尺寸。'); return; }
    const prefix = normalizeMapPrefix(drawPreset.prefix) || 'A';
    const same = value.cells.filter(cell => normalizeMapPrefix(cell.prefix) === prefix).sort(compareMapBoothCells);
    const { label: _label, ...shape } = cellShapes[drawPreset.shape];
    const number = Math.max(0, ...same.flatMap(cell => occupiedBoothNumbers(cell, value.numbering))) + 1;
    let cell: BoothCell = { id: operationId(), prefix, number, ...shape,
      geometry: geometry ?? { x: .5 - drawPreset.width / 2, y: .5 - drawPreset.height / 2, width: drawPreset.width, height: drawPreset.height } };
    if (automatic) {
      const pattern = inferMapPattern(same.slice(-3), value.numbering);
      const inferred = pattern && extrapolateMapPattern(pattern, cell.id, value.cells, value.numbering);
      if (inferred) {
        const candidate = { ...cell, number: inferred.number, geometry: { ...inferred.geometry, width: drawPreset.width, height: drawPreset.height } };
        const free = nearestFreePatternCell(value.cells, candidate, cell.id,
          { x: candidate.geometry.x + drawPreset.width / 2, y: candidate.geometry.y + drawPreset.height / 2 }, value.numbering);
        if (free) cell = free;
        else { setError('画布没有足够空位，请缩小预设尺寸或拖动画出一个格子。'); return; }
      }
      else { const free = nearestFreePatternCell(value.cells, cell, cell.id, undefined, value.numbering); if (free) cell = free; else { setError('画布没有足够空位，请拖动画出一个格子。'); return; } }
    }
    if (!applyCells([...value.cells, cell])) return;
    setMatrixOpen(false); setPickingMatrixOrigin(false); activatePanel('editor');
    setCreatedId(cell.id); setDraft(editCell(cell)); setSelection({ ids: [cell.id], anchor: cell.id });
    setSelectedGroupId(undefined); setContextGroupId(undefined); setConfirmDelete(false);
    notify('已添加摊位，修改会实时保存。');
  }
  const createRequested = useEffectEvent(() => createCell(undefined, true));
  const previousDrawRequest = useRef(drawRequest);
  useEffect(() => {
    if (previousDrawRequest.current === drawRequest) return;
    previousDrawRequest.current = drawRequest; if (!disabled) createRequested();
  }, [drawRequest]);
  const openMatrixRequested = useEffectEvent(() => {
    setLocalTool('matrix'); onToolChange?.('matrix');
    setMatrixOpen(true); setMatrixOrigin(undefined); setPickingMatrixOrigin(false);
    setDraft(null); setCreatedId(undefined); setSelection(noSelection); setSelectedGroupId(undefined); setContextGroupId(undefined);
    setConfirmDelete(false); setError(''); activatePanel('editor');
    canvasRef.current?.focus({ preventScroll: true });
  });
  const previousMatrixRequest = useRef(matrixRequest);
  useEffect(() => {
    if (previousMatrixRequest.current === matrixRequest) return;
    previousMatrixRequest.current = matrixRequest;
    if (!disabled) openMatrixRequested();
  }, [matrixRequest]);

  function makeGroup() {
    if (selection.ids.length < 2 || selectedGroupIds.length > 1) return;
    callGuard(() => {
      const current = latestValue.current, currentGroups = current.groups ?? [];
      const ids = [...new Set(selection.ids)]; const id = operationId();
      const remaining = currentGroups.map(group => ({ ...group, cellIds: group.cellIds.filter(item => !ids.includes(item)) }));
      const group = { id, name: `分组 ${currentGroups.length + 1}`, cellIds: ids };
      if (applyFile({ ...current, groups: [...pruneMapGroups(remaining, current.cells), group] })) {
        setDraft(null); setSelectedGroupId(id); setContextGroupId(id); setMembersOpen(true);
        setMatrixOpen(false); setPickingMatrixOrigin(false); activatePanel('editor');
      }
    });
  }
  function ungroup() {
    if (!selectedGroup) return;
    callGuard(() => { const current = latestValue.current; applyFile({ ...current, groups: current.groups?.filter(group => group.id !== selectedGroup.id) });
      setSelectedGroupId(undefined); setContextGroupId(undefined); setDraft(null); });
  }
  function copyGroup() {
    if (!selectedGroup) return;
    try {
      const current = latestValue.current;
      const result = duplicateMapGroup(current.cells, current.groups ?? [], selectedGroup.id, operationId);
      if (applyFile({ ...current, cells: result.cells, groups: result.groups })) {
        setSelectedGroupId(result.group.id); setContextGroupId(result.group.id); setSelection({ ids: result.group.cellIds });
      }
    } catch (failure) { setError(failure instanceof Error ? failure.message : '暂时无法复制分组。'); }
  }
  function copyCell() {
    if (!original) return;
    const same = value.cells.filter(cell => normalizeMapPrefix(cell.prefix) === normalizeMapPrefix(original.prefix));
    const prototype = { ...original, id: operationId(), number: Math.max(...same.flatMap(cell => occupiedBoothNumbers(cell, value.numbering))) + 1 };
    const copy = nearestFreePatternCell(value.cells, prototype, prototype.id, { x: original.geometry.x + original.geometry.width, y: original.geometry.y }, value.numbering);
    if (copy && applyCells([...value.cells, copy])) openBooth(copy); else setError('画布没有足够空位可以复制。');
  }
  function copyCellsToClipboard({ ids, groupId }: CellCopy) {
    if (!cellActionsAvailable) return;
    const current = latestValue.current;
    const group = groupId ? current.groups?.find(item => item.id === groupId) : undefined;
    if (groupId && !group) return;
    const selected = new Set(group?.cellIds ?? ids);
    const cells = current.cells.filter(cell => selected.has(cell.id));
    if (!cells.length || cells.length !== selected.size) return;
    cellClipboard.current = {
      cells: cells.map(cell => ({ ...cell, geometry: { ...cell.geometry } })),
      group: group && { ...group, cellIds: [...group.cellIds] },
    };
    notify(`已复制${clipboardSelectionLabel(cells.length, group)}。将鼠标移到地图上粘贴。`);
  }
  function pasteCells(center: Point) {
    const clipboard = cellClipboard.current;
    if (!cellActionsAvailable || !clipboard) return;
    callGuard(() => {
      try {
        const current = latestValue.current;
        if (clipboard.group) {
          const groups = current.groups ?? [];
          const { copiedCells, group } = pasteMapBoothGroup(current.cells, groups, clipboard.cells, clipboard.group, operationId, center);
          if (applyFile({ ...current, cells: [...current.cells, ...copiedCells], groups: [...groups, group] })) {
            showGroupInspector(group);
            groupDoubleClick.current = null;
            notify('已粘贴分组。');
          }
          return;
        }
        const cells = pasteMapBoothCells(current.cells, clipboard.cells, operationId, center, current.numbering);
        if (applyCells([...current.cells, ...cells])) {
          if (cells.length === 1) {
            showBoothInspector(cells[0]);
            setCreatedId(cells[0].id);
          } else {
            if (!pointer) { setLocalTool('select'); onToolChange?.('select'); }
            updateSelection(cells.map(cell => cell.id));
            setContextGroupId(undefined);
            rangeAnchor.current = null;
            groupDoubleClick.current = null;
          }
          notify(`已粘贴${clipboardSelectionLabel(cells.length)}。`);
        }
      } catch (failure) { notify(failure instanceof Error ? failure.message : '暂时无法粘贴格子。'); }
    });
  }
  function rotateSelectedCell() {
    const id = original?.id;
    if (!id || !cellActionsAvailable || panMode || gesture.current || panGesture.current) return;
    callGuard(() => {
      const current = latestValue.current;
      const cell = current.cells.find(item => item.id === id);
      if (!cell) return;
      try {
        const rotated = rotateMapBoothCellClockwise(cell, canvas);
        if (applyCells(current.cells.map(item => item.id === id ? rotated : item)) && draft?.id === id) setDraft(editCell(rotated));
      } catch (failure) { notify(failure instanceof Error ? failure.message : '暂时无法旋转格子。'); }
    });
  }
  function openCellMenu(event: PointerEvent<SVGSVGElement>, boothId?: string): boolean {
    if (!cellActionsAvailable || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
    const copy = !error && activeIds.length > 0 && (!boothId || activeIds.includes(boothId))
      ? { ids: [...activeIds], groupId: selectedGroup?.id } : undefined;
    const center = cellClipboard.current ? position(event, canvas) ?? undefined : undefined;
    const parent = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!parent || (!copy && !center)) return false;
    setCellMenu({ copy, center, position: {
      x: clamp(event.clientX - parent.left, 8, Math.max(8, parent.width - 176)),
      y: clamp(event.clientY - parent.top, 8, Math.max(8, parent.height - 106)),
    } });
    return true;
  }
  function closeCellMenu() {
    setCellMenu(undefined);
    canvasRef.current?.focus({ preventScroll: true });
  }
  function clipboardKeys(event: globalThis.KeyboardEvent): boolean {
    const target = event.target instanceof Element ? event.target : null;
    const selectionCheckbox = target?.matches('input[data-map-selection-checkbox], input[data-map-clipboard-selection]');
    if (!cellActionsAvailable || event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
      (!event.ctrlKey && !event.metaKey) || gesture.current || panGesture.current ||
      document.querySelector('dialog[open], [data-map-workspace-shortcuts-paused]') ||
      (!selectionCheckbox && target?.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])'))) return false;
    const key = event.key.toLowerCase();
    if (key === 'c' && activeIds.length > 0 && !error && window.getSelection()?.isCollapsed !== false) {
      event.preventDefault();
      if (!event.repeat) { if (cellMenu) closeCellMenu(); copyCellsToClipboard({ ids: activeIds, groupId: selectedGroup?.id }); }
      return true;
    }
    if (key !== 'v' || !cellClipboard.current) return false;
    event.preventDefault();
    if (event.repeat) return true;
    const cursor = canvasPointer.current, svg = canvasRef.current;
    const center = cursor && svg ? position({ currentTarget: svg, clientX: cursor.x, clientY: cursor.y }, canvas) : cellMenu?.center;
    if (cellMenu) closeCellMenu();
    if (center) pasteCells(center); else notify('请将鼠标移到地图上再粘贴。');
    return true;
  }
  function deleteBooth() {
    if (original && applyCells(value.cells.filter(cell => cell.id !== original.id))) { setDraft(null); setConfirmDelete(false); setSelection(noSelection); }
  }
  function releaseSpace(windowBlur: boolean) {
    setSpaceHeld(false);
    const pan = panGesture.current;
    if (!pan?.spaceRequired) return;
    panGesture.current = null;
    setPanning(false);
    // Keep the pan's pointer-up on the canvas when Space is released mid-drag.
    if (windowBlur && canvasRef.current?.hasPointerCapture(pan.pointerId)) canvasRef.current.releasePointerCapture(pan.pointerId);
  }
  function cancelEditing() {
    if (cellMenu) { closeCellMenu(); return; }
    if (pickingMatrixOrigin) { setPickingMatrixOrigin(false); notify('已取消选取矩阵起点。'); return; }
    const capturedId = gesture.current?.pointerId ?? panGesture.current?.pointerId;
    resetGesture(); panGesture.current = null; setPanning(false);
    if (capturedId !== undefined && canvasRef.current?.hasPointerCapture(capturedId)) canvasRef.current.releasePointerCapture(capturedId);
    if (capturedId !== undefined) { notify('已取消当前拖动，选区保留。'); return; }
    if (confirmDelete) setConfirmDelete(false); else closeInspector();
  }
  const workspaceKeys = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (disabled || event.defaultPrevented || event.isComposing || document.querySelector('dialog[open], [data-map-workspace-shortcuts-paused]')) return;
    if (clipboardKeys(event)) return;
    const selectionDelete = event.key === 'Delete' && event.target instanceof Element && event.target.matches('input[data-map-selection-checkbox]');
    if (!selectionDelete && event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return;
    if ((event.key === ' ' || event.key === 'Enter') && event.target instanceof Element &&
      event.target.closest('.map-editor-cell-context-menu, .booth-edit-rotate')) return;
    if (event.key === 'Delete' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      if (!event.repeat && activeIds.length && !gesture.current && !panGesture.current) { event.preventDefault(); deleteSelection(); }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'g') {
      event.preventDefault(); if (event.shiftKey) ungroup(); else if (selection.ids.length >= 2) makeGroup(); return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if ((event.code === 'Space' || event.key === ' ') && (canTemporarilyPan || tool === 'pan')) {
      event.preventDefault(); if (!gesture.current) setSpaceHeld(true); return;
    }
    if (event.repeat) return;
    if (event.key === 'Escape') { event.preventDefault(); cancelEditing(); return; }
    const next = toolByShortcut.get(event.key.toUpperCase());
    if (next && !gesture.current && !panGesture.current) { event.preventDefault(); chooseTool(tool === next && !pointer ? 'select' : next); }
  });
  const releasePanKey = useEffectEvent((windowBlur: boolean) => releaseSpace(windowBlur));
  useEffect(() => {
    if (!workspace) return;
    const keydown = (event: globalThis.KeyboardEvent) => workspaceKeys(event);
    const keyup = (event: globalThis.KeyboardEvent) => { if (event.code === 'Space' || event.key === ' ') releasePanKey(false); };
    const blur = () => { canvasPointer.current = null; releasePanKey(true); };
    window.addEventListener('keydown', keydown); window.addEventListener('keyup', keyup); window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', keydown); window.removeEventListener('keyup', keyup); window.removeEventListener('blur', blur); };
  }, [workspace]);
  function canvasKeys(event: KeyboardEvent<SVGSVGElement>) {
    if (!workspace && clipboardKeys(event.nativeEvent)) return;
    if (disabled || event.altKey || event.metaKey || event.ctrlKey || gesture.current || panGesture.current) return;
    if (event.key === 'Delete' && !event.shiftKey && !event.repeat && !event.nativeEvent.isComposing && !document.querySelector('dialog[open], [data-map-workspace-shortcuts-paused]')) {
      if (activeIds.length) { event.preventDefault(); deleteSelection(); }
      return;
    }
    const direction = nudgeDirection[event.key]; if (!direction || !activeBounds || !activeIds.length) return;
    event.preventDefault(); const step = event.shiftKey ? .02 : .001;
    const next = translateMapCells(value.cells, activeIds, direction[0] * step, direction[1] * step);
    if (applyCells(next)) { const current = next.find(cell => cell.id === draft?.id); if (current) setDraft(editCell(current)); }
  }
  function beginGesture(event: PointerEvent<SVGSVGElement>) {
    if (event.pointerType === 'mouse') canvasPointer.current = { x: event.clientX, y: event.clientY };
    if (disabled || gesture.current || panGesture.current || !event.isPrimary) return;
    const target = event.target as Element, booth = target.closest<SVGGElement>('[data-booth-id]'), boothId = booth?.dataset.boothId;
    const start = position(event, canvas, true); if (!start) return;
    if (pickingMatrixOrigin && matrixOpen && event.button === 0) {
      setMatrixOrigin(start); setPickingMatrixOrigin(false);
      event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (matrixOpen && !boothId) return;
    const kind = target.closest('[data-gesture]')?.getAttribute('data-gesture');
    const clearOnBlank = pointer && !boothId && !kind && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
      Boolean(activeIds.length || contextGroup || rangeAnchor.current);
    if (selectedGroup && !panMode && (event.button === 0 || event.button === 2)) {
      let immediate = true, accepted = false;
      callGuard(() => {
        if (immediate) accepted = true;
        else if (event.button === 0 && clearOnBlank) clearSelection();
        else if (event.button === 0 && boothId && !activeIds.includes(boothId)) clickBooth(event, boothId, booth?.dataset.boothUnit);
      });
      immediate = false;
      if (!accepted) { event.preventDefault(); return; }
    }
    const current = latestValue.current;
    if (event.button === 2 && pointer && !panMode) {
      gesture.current = { pointerId: event.pointerId, kind: 'right', start, screenStart: { x: event.clientX, y: event.clientY },
        ids: activeIds, cells: current.cells, toggleId: boothId ?? undefined,
        groupIds: selectedGroupIds, groups: current.groups };
    } else if (event.button !== 0) return;
    else if (panMode) {
      const matrix = event.currentTarget.getScreenCTM(); if (!matrix) return;
      const zooming = tool === 'pan' && spaceHeld && !boothId && onZoomChange;
      panGesture.current = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, camera: cameraPosition,
        scale: Math.hypot(matrix.a, matrix.b), spaceRequired: tool !== 'pan' || Boolean(zooming), zoom: zooming ? zoom : undefined };
      setPanning(true);
    } else {
      if (pendingGroup && !selectedGroup) { if (!boothId) callGuard(clearOnBlank ? clearSelection : () => undefined); return; }
      const dragBounds = kind || (boothId && activeIds.includes(boothId))
        ? activeIds.length === 1 ? current.cells.find(cell => cell.id === activeIds[0])?.geometry : mapGroupBounds(current.cells, activeIds)
        : null;
      if (drawing && !boothId) gesture.current = { pointerId: event.pointerId, kind: 'draw', start, screenStart: { x: event.clientX, y: event.clientY } };
      else if ((pointer || (drawing && draft)) && !event.shiftKey && dragBounds) {
        const handle = target.closest('[data-handle]')?.getAttribute('data-handle') as ResizeEdge | null;
        gesture.current = { pointerId: event.pointerId, kind: handle ? 'resize' : 'move', start, screenStart: { x: event.clientX, y: event.clientY },
          geometry: dragBounds, cells: current.cells, ids: activeIds, handle: handle ?? undefined,
          spacingGroups: !handle && selectedGroupIds.length ? mapGroupSnapReferences(current.cells, current.groups ?? [], activeIds) : undefined };
      } else if (pointer && !boothId) gesture.current = { pointerId: event.pointerId, kind: 'marquee', start, screenStart: { x: event.clientX, y: event.clientY },
        clearSelectionOnClick: clearOnBlank };
      else return;
    }
    event.preventDefault(); event.currentTarget.focus({ preventScroll: true });
    if (panGesture.current || (gesture.current && gesture.current.kind !== 'move' && gesture.current.kind !== 'resize')) event.currentTarget.setPointerCapture(event.pointerId);
  }
  function rectangle(start: Point, point: Point): Rect { return { x: Math.min(start.x, point.x), y: Math.min(start.y, point.y), width: Math.abs(point.x - start.x), height: Math.abs(point.y - start.y) }; }
  function fillFor(current: EditorGesture, point: Point): FillPreview {
    const cells = current.cells ?? value.cells;
    const delta = { x: point.x - current.start.x, y: point.y - current.start.y };
    const makeId = (index: number) => `fill-${index}`;
    if (current.groupIds?.length) return planMapGroupPatternFill({ cells, groups: current.groups ?? [], selectedGroupIds: current.groupIds, delta, makeId, numbering: value.numbering });
    return { cells: planMapPatternFill({ cells, selectedIds: current.ids ?? [], delta, makeId, numbering: value.numbering }), groups: [] };
  }
  function finishFill(current: EditorGesture, preview?: FillPreview) {
    const stop = preview?.stop;
    const stopped = stop?.reason === 'prefix-in-use' ? `前缀「${stop.prefix}」已被使用，续绘到此停止。`
      : stop?.reason === 'prefix-boundary' ? '这个方向已到前缀顺序的起点。' : '';
    if (!preview?.cells.length) {
      notify(stopped || (current.groupIds?.length ? '未生成新分组。请沿原排列方向拖动至少一个间距，并避开已有格子和边界。'
        : '未生成新格子。请沿原排列方向拖动至少一个间距，并避开已有编号和格子。'));
      return;
    }
    const ids = new Map(preview.cells.map(cell => [cell.id, operationId()]));
    const cells = preview.cells.map(cell => ({ ...cell, id: ids.get(cell.id)! }));
    const file = latestValue.current;
    if (preview.groups.length) {
      const groups = file.groups ?? [];
      const next = preview.groups.map(group => ({ ...group, id: operationId(), cellIds: group.cellIds.map(id => ids.get(id)!) }));
      if (applyFile({ ...file, cells: [...file.cells, ...cells], groups: [...groups, ...next] })) {
        showGroupSelection([...groups.filter(group => current.groupIds?.includes(group.id)), ...next]);
        notify(`已续绘 ${next.length} 个分组。${stopped}`);
      }
    } else if (applyCells([...file.cells, ...cells])) {
      updateSelection([...selection.ids, ...cells.map(cell => cell.id)]);
      notify(`已续绘 ${cells.length} 个格子。遇到已有编号、重叠或边界时会停止。`);
    }
  }
  function moveGesture(event: PointerEvent<SVGSVGElement>) {
    if (event.pointerType === 'mouse') canvasPointer.current = { x: event.clientX, y: event.clientY };
    const pan = panGesture.current;
    if (pan?.pointerId === event.pointerId) {
      const dx = event.clientX - pan.start.x, dy = event.clientY - pan.start.y;
      if (pan.zoom !== undefined) { onZoomChange?.(clamp(pan.zoom * Math.exp(dx / 560 - dy / 170), mapEditorMinZoom, maxZoom)); return; }
      setCamera({ fitKey, x: clamp(pan.camera.x - dx / pan.scale, -canvas.width, canvas.width), y: clamp(pan.camera.y - dy / pan.scale, -canvas.height, canvas.height) }); return;
    }
    const current = gesture.current; if (current?.pointerId !== event.pointerId) return;
    const point = position(event, canvas, true); if (!point) return;
    const moved = Math.hypot(event.clientX - current.screenStart.x, event.clientY - current.screenStart.y) >= 4;
    if (!moved && !current.moved) return;
    current.moved = true;
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
    if (current.kind === 'right') {
      if (pendingGroup && !selectedGroup) { if (!current.fillChecked) notify('请先确认或放弃待应用的设置，再拖动续绘。'); current.fillChecked = true; return; }
      if (!current.fillChecked) {
        current.fillChecked = true;
        const groupFill = current.groupIds?.length;
        const analysis = groupFill ? analyzeMapGroupPattern(current.cells ?? [], current.groups ?? [], current.groupIds!, value.numbering)
          : analyzeMapPattern((current.cells ?? []).filter(cell => current.ids?.includes(cell.id)).sort(compareMapBoothCells), value.numbering);
        if (!analysis.pattern) {
          current.fillIssue = analysis.issue ?? 'too-few';
          notify(groupFill ? (current.fillIssue === 'too-few' ? '请先选中至少三个分组，再按住右键拖动续绘。'
            : current.fillIssue === 'prefix' ? '每组需要使用一个前缀，且前缀须沿排列方向连续。'
            : '请选中尺寸接近、沿横向或纵向近似等距排列的分组。') : patternIssueMessage[current.fillIssue]);
        }
        else { current.kind = 'fill'; setNotice(''); }
      }
      if (current.kind === 'right') return;
    }
    if (current.kind === 'marquee') setMarquee(rectangle(current.start, point));
    else if (current.kind === 'draw') setGestureGeometry(rectangle(current.start, point));
    else if (current.kind === 'fill') { const fill = fillFor(current, point); gesturePreview.current.fill = fill; setFillPreview(fill); }
    else if ((current.kind === 'move' || current.kind === 'resize') && current.geometry && current.cells && current.ids) {
      const dx = point.x - current.start.x, dy = point.y - current.start.y;
      const raw = current.kind === 'move' ? moveRect(current.geometry, dx, dy) : resizeRectFromHandle(current.geometry, dx, dy, current.handle ?? 'se');
      const matrix = event.currentTarget.getScreenCTM(), scale = matrix ? Math.hypot(matrix.a, matrix.b) : 1;
      const result = event.ctrlKey || event.metaKey ? { rect: raw, guides: [] }
        : snapMapRect(raw, current.cells.filter(cell => !current.ids!.includes(cell.id)).map(cell => cell.geometry), {
          mode: current.kind, handle: current.handle, thresholdX: 6 / (canvas.width * scale), thresholdY: 6 / (canvas.height * scale),
          spacingGroups: current.spacingGroups,
        });
      setGuides(result.guides); setGestureGeometry(result.rect);
      const cells = current.kind === 'move' ? translateMapCells(current.cells, current.ids, result.rect.x - current.geometry.x, result.rect.y - current.geometry.y)
        : scaleMapCells(current.cells, current.ids, result.rect);
      gesturePreview.current.cells = cells;
      setGestureCells(cells);
    }
  }
  function resetGesture() { gesture.current = null; gesturePreview.current = {}; setGestureCells(null); setGestureGeometry(null); setFillPreview(undefined); setGuides([]); setMarquee(null); }
  function cancelGesture(event: PointerEvent<SVGSVGElement>) { if (panGesture.current?.pointerId === event.pointerId) { panGesture.current = null; setPanning(false); } if (gesture.current?.pointerId === event.pointerId) resetGesture(); }
  function finishGesture(event: PointerEvent<SVGSVGElement>) {
    if (panGesture.current?.pointerId === event.pointerId) { moveGesture(event); cancelGesture(event); return; }
    const current = gesture.current; if (current?.pointerId !== event.pointerId) return;
    const point = position(event, canvas, true), moved = Boolean(current.moved || Math.hypot(event.clientX - current.screenStart.x, event.clientY - current.screenStart.y) >= 4);
    moveGesture(event);
    const pendingCells = gesturePreview.current.cells; const pendingFill = gesturePreview.current.fill; resetGesture();
    if (!point || disabled) return;
    suppressClick.current = moved;
    if (moved) window.setTimeout(() => { suppressClick.current = false; }, 0);
    if (current.groupClick && !moved) {
      if (current.groupClick.toggle) toggleGroupSelection(current.groupClick.id); else selectGroup(current.groupClick.id);
    } else if (current.kind === 'right' && !moved) {
      const boothId = current.toggleId;
      if (!openCellMenu(event, boothId) && boothId) callGuard(() => {
        const next = selectMapBooth(latestValue.current.cells, selection, boothId, 'toggle');
        updateSelection(next.ids, next.anchor); rangeAnchor.current = null; groupDoubleClick.current = null;
      });
    } else if (current.kind === 'draw') {
      const geometry = moved ? rectangle(current.start, point) : { x: clamp(point.x - drawPreset.width / 2, 0, 1 - drawPreset.width),
        y: clamp(point.y - drawPreset.height / 2, 0, 1 - drawPreset.height), width: drawPreset.width, height: drawPreset.height };
      if (geometry.width >= .001 && geometry.height >= .001) createCell(geometry);
    } else if (current.kind === 'marquee' && !moved && current.clearSelectionOnClick) {
      callGuard(clearSelection);
    } else if (current.kind === 'marquee' && moved) {
      const ids = selectMapBoothsInRect(value.cells, rectangle(current.start, point));
      callGuard(() => { if (event.ctrlKey || event.metaKey) updateSelection([...new Set([...selection.ids, ...ids])]); else updateSelection(ids); rangeAnchor.current = null; });
    } else if (current.kind === 'fill' && moved) finishFill(current, pendingFill);
    else if (moved && pendingCells && applyCells(pendingCells)) {
      const cell = pendingCells.find(item => item.id === draft?.id); if (cell) setDraft(editCell(cell));
    }
  }
  function doubleClickBooth(event: MouseEvent<SVGSVGElement>) {
    if (disabled || spaceHeld) return;
    const booth = document.elementFromPoint(event.clientX, event.clientY)?.closest<SVGGElement>('[data-booth-id]');
    const id = booth?.dataset.boothId;
    const cell = id && preview.cells.get(id); if (!cell) return;
    if (tool === 'pan') { openBooth(cell, undefined, booth?.dataset.boothUnit); return; }
    const candidate = groupDoubleClick.current;
    groupDoubleClick.current = null;
    if (!pointer || !candidate || candidate.cellId !== cell.id || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    callGuard(() => {
      const current = latestValue.current;
      try {
        const plan = planMapGroupNormalization(current, candidate.groupId, cell.id);
        if (!plan.changed) { notify('组内格子已经是相同尺寸。'); return; }
        setDraft(null); setCreatedId(undefined); setSelectedGroupId(candidate.groupId); setContextGroupId(candidate.groupId);
        setSelection({ ids: plan.group.cellIds }); setError('');
        setGroupNormalization({ groupId: candidate.groupId, referenceCellId: cell.id, file: current });
      } catch (cause) { setError(cause instanceof Error ? cause.message : '无法统一组内格子尺寸。'); }
    });
  }

  function cellLabelControls(ids: readonly string[]) {
    const selected = new Set(ids);
    return <CellMapLabelStyleControls key={JSON.stringify(ids)} cells={value.cells.filter(cell => selected.has(cell.id))}
      template={value.labelStyle} disabled={disabled} onChange={(patch, historyGroup) => changeCellLabelStyles(ids, patch, historyGroup)}
      onReset={() => changeCellLabelStyles(ids)} />;
  }

  const selectedUnit = original && selectedUnitId ? preview.units.find(unit => unit.id === selectedUnitId && unit.cellId === original.id) : undefined;
  const boothPanel = draft && original ? <div data-live-booth-editor={error ? 'invalid' : 'valid'}>
    <div className="map-editor-complete-booth-code">
      <strong>{preview.labels.get(draft.id)}</strong>
      {original.split === 'double' && selectedUnit && <small>当前分格 {selectedUnit.code}</small>}
    </div>
    <BoothEditForm splitNumbering={value.numbering.splitNumbering} key={draft.id} draft={draft} mode={createdId === draft.id ? 'create' : 'edit'} disabled={disabled} error={error}
      confirmDelete={confirmDelete} canCopy={!error} boothLabel={preview.labels.get(draft.id)}
      prefixSuggestions={[...new Set(value.cells.map(cell => cell.prefix))].sort(compareMapPrefixes)} formRef={formRef} prefixRef={prefixRef}
      onChange={changeDraft} onCopy={copyCell} onRotate={rotateSelectedCell} onAskDelete={() => setConfirmDelete(true)} onCancelDelete={() => setConfirmDelete(false)} onDelete={deleteBooth}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); closeInspector(); } }} />
    {cellLabelControls([draft.id])}
  </div> : null;
  const templatePanel = (tool === 'settings' || !workspace) && <section className="map-editor-template-settings" aria-label="摊位模板首选项">
    <div className="map-editor-settings">
      <label>地图名称<input value={value.name} maxLength={200} aria-label="地图名称" aria-describedby={titleOrderHintId}
        onChange={event => onChange({ ...value, name: event.currentTarget.value })} />
        <small id={titleOrderHintId} className="map-editor-title-order-hint">{fieldMapTitleOrderHint}</small>
      </label>
      <div className="map-editor-format-setting">
        <span>摊位号格式</span>
        <div className="map-editor-format-row">
          <button type="button" role="switch" aria-label="摊位号格式，使用连字符" aria-checked={value.numbering.format === 'hyphenated'}
            className="map-editor-format-switch" disabled={disabled} onClick={() => onChange({ ...value,
              numbering: { ...value.numbering, format: value.numbering.format === 'hyphenated' ? 'compact' : 'hyphenated' },
            })}><span aria-hidden="true" /></button>
          <output className="map-editor-format-example" aria-live="polite" aria-atomic="true">
            <code>{value.numbering.format === 'hyphenated' ? 'A-01' : 'A01'}</code>
            <small>{value.numbering.format === 'hyphenated' ? '带连字符' : '直接拼接'}</small>
          </output>
        </div>
      </div>
      <SplitNumberingSelect numbering={value.numbering} onChange={changeSplitNumbering} disabled={disabled} />
      <label>摊位编号数字最少位数<select value={value.numbering.numberWidth} onChange={event => onChange({ ...value, numbering: { ...value.numbering, numberWidth: Number(event.currentTarget.value) } })}>
        {[1, 2, 3, ...(value.numbering.numberWidth > 3 ? [value.numbering.numberWidth] : [])].map(width => <option key={width} value={width}>{width}</option>)}</select></label>
    </div>
    <TemplateMapLabelStyleControls value={value.labelStyle} disabled={disabled} onChange={changeTemplateLabelStyle} />
    <div className="map-template-standardize"><MapNormalizeDialog value={value} disabled={disabled} onChange={next => applyFile(next)} /></div>
    {backgroundControls}
    <details className="map-editor-validation" open={validationPreviewOpen} onToggle={event => setValidationPreviewOpen(event.currentTarget.open)}>
      <summary>校验和预览 · {preview.units.length} 个摊位号</summary>
      {validationError && <p className="environment-error" role="alert">{validationError}</p>}
      {validationPreviewOpen && <ul aria-label="生成的摊位号">{preview.units.map(unit => <li key={unit.id}><button type="button" onClick={() => {
        const cell = preview.cells.get(unit.cellId); if (cell) openBooth(cell, undefined, unit.id);
      }}>{unit.code}</button></li>)}</ul>}
    </details>
  </section>;
  const editorContent = matrixOpen ? <MapBatchPanel key="matrix-create" value={value} disabled={disabled} matrixOnly matrixPreset={drawPreset}
    onChange={next => applyFile(next)} onPreviewChange={setMatrixCells} matrixOrigin={matrixOrigin}
    onRequestMatrixOrigin={() => { setPickingMatrixOrigin(true); notify('在画布上点击矩阵左上角，按 Esc 取消。'); canvasRef.current?.focus({ preventScroll: true }); }}
    onPendingChange={setPendingGroup} registerBeforeLeave={guard => { groupGuard.current = guard; }} />
    : selectedGroup ? <GroupEditorPanel value={value} group={selectedGroup} disabled={disabled}
    onChange={next => applyFile(next)} onNameChange={name => applyFile({ ...value, groups: groups.map(group => group.id === selectedGroup.id ? { ...group, name } : group) }, `group-name-${selectedGroup.id}`)}
    onUngroup={ungroup} onDuplicate={copyGroup} onDelete={() => {
      const ids = new Set(selectedGroup.cellIds); if (applyCells(latestValue.current.cells.filter(cell => !ids.has(cell.id)))) closeInspector();
    }} onViewMembers={() => { setMembersOpen(true); activatePanel('members'); }} onPendingChange={setPendingGroup} registerBeforeLeave={guard => { groupGuard.current = guard; }} />
    : selectedGroupIds.length > 1 ? <p className="map-editor-note">{selectedGroupIds.length >= 3
      ? '分组前缀连续且近似等距时，沿排列方向按住右键拖动续绘。'
      : '选中至少三个前缀连续、近似等距的分组后，可右键拖动续绘。'}</p>
    : boothPanel ?? (selection.ids.length > 1 ? <>
      <button type="button" className="secondary" onClick={makeGroup}><Group size={16} />组成分组</button>
      {cellLabelControls(selection.ids)}
      <MapBatchPanel key="selection-edit" value={value} disabled={disabled} onChange={next => applyFile(next)} onPreviewChange={() => undefined} selectedCellIds={selection.ids}
        onSelectedCellIdsChange={ids => updateSelection(ids)} onRequestMatrixOrigin={() => undefined}
        onPendingChange={setPendingGroup} registerBeforeLeave={guard => { groupGuard.current = guard; }} />
    </> : templatePanel);
  const inspectorOpen = Boolean(matrixOpen || selectedGroup || draft || selection.ids.length > 1 || tool === 'settings' || !workspace);
  const panels = [
    ...(inspectorOpen ? [{ id: 'editor', title: matrixOpen ? '矩阵生成' : selectedGroup ? '编辑分组'
      : selectedGroupIds.length > 1 ? `已选 ${selectedGroupIds.length} 个分组`
      : draft ? (createdId === draft.id ? '添加摊位' : '修改摊位') : selection.ids.length > 1 ? `已选 ${selection.ids.length} 个格子` : '摊位模板首选项', defaultSlot: 'right-full' as const, children: editorContent }] : []),
    ...(contextGroup && membersOpen ? [{ id: 'members', title: `${contextGroup.name} · 摊位`, defaultSlot: 'left-full' as const,
      children: <GroupMembersPanel key={contextGroup.id} value={value} group={contextGroup} selectedCellIds={selection.ids} disabled={disabled}
        onSelectedCellIdsChange={ids => callGuard(() => updateSelection(ids, ids.at(-1), false))} onLocateCell={id => { const cell = preview.cells.get(id); if (cell) openBooth(cell); }}
        onRemoveCells={removeGroupCells} /> }] : []),
    ...(tool === 'browse' ? [{ id: 'objects', title: '摊位查看工具', defaultSlot: 'left-full' as const,
      children: <MapObjectsPanel value={value} selectedCellIds={selection.ids} selectedGroupIds={selectedGroupIds} disabled={disabled}
        onSelectedCellIdsChange={ids => callGuard(() => {
          updateSelection(ids, ids.at(-1)); setContextGroupId(undefined); rangeAnchor.current = null; groupDoubleClick.current = null; activatePanel('objects');
        })}
        onSelectCell={id => { const cell = latestValue.current.cells.find(cell => cell.id === id); if (cell) openBooth(cell, () => activatePanel('objects')); }}
        onSelectGroup={(id, additive) => {
          if (additive) { toggleGroupSelection(id); activatePanel('objects'); }
          else selectGroup(id, () => activatePanel('objects'));
        }} /> }] : []),
  ];
  const handles: readonly ResizeEdge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
  const previewSize = viewportSize ?? canvasRef.current?.getBoundingClientRect();
  const labelScale = previewSize ? Math.max(.001, mapFitScale(previewSize, viewport)) : 1;
  const handleSize = 8 / labelScale;
  const clipboard = cellClipboard.current;

  return <div className={`map-template-editor${workspace ? ' map-template-editor--workspace' : ''}`}>
    <div className="map-editor-layout"><div className="map-editor-canvas">
      {!workspace && <div className="map-editor-actions"><button type="button" onClick={() => chooseTool(drawing ? 'select' : 'draw')}>绘制格子</button><button type="button" onClick={() => createCell(undefined, true)}>添加摊位</button></div>}
      <svg className="map-editor-preview" viewBox={`${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`} role="img" aria-label="摊位格子预览" ref={canvasRef} tabIndex={disabled ? -1 : 0}
        data-drawing={drawing && !panMode} data-editing={Boolean(draft || selectedGroupIds.length)} data-select={pointer} data-picking={pickingMatrixOrigin} data-background={Boolean(background?.url)} data-pan={panMode} data-panning={panning}
        onKeyDown={canvasKeys} onPointerDown={beginGesture} onPointerMove={moveGesture} onPointerUp={finishGesture} onPointerCancel={cancelGesture} onLostPointerCapture={cancelGesture}
        onPointerEnter={event => { if (event.pointerType === 'mouse') canvasPointer.current = { x: event.clientX, y: event.clientY }; }}
        onPointerLeave={() => { canvasPointer.current = null; }}
        onContextMenu={event => { if (pointer) event.preventDefault(); }} onDoubleClick={doubleClickBooth}>
        <rect className="map-editor-artboard" width={canvas.width} height={canvas.height} vectorEffect="non-scaling-stroke" />
        {background?.url && <image href={background.url} width={canvas.width} height={canvas.height} opacity={background.opacity} pointerEvents="none" />}
        <g onClick={event => {
          const booth = (event.target as Element).closest<SVGGElement>('[data-booth-unit]');
          if (booth?.dataset.boothId) clickBooth(event, booth.dataset.boothId, booth.dataset.boothUnit);
        }}>{unitDrawings}</g>
        <MapBoothLabels units={preview.units} numbering={value.numbering} labelStyle={value.labelStyle} cellLabelStyles={cellLabelStyles}
          canvas={canvasSize} zoom={zoom} pixelsPerUnit={labelScale} />
        {groups.map(group => {
          const bounds = mapGroupBounds(displayedCells, group.cellIds);
          if (!bounds) return null;
          const rect = canvasRect(bounds, canvas);
          const selected = selectedGroupIds.includes(group.id);
          return <g key={group.id} data-map-group={group.id} data-selected={selected} pointerEvents="none">
            {group.id !== selectedGroupId && <rect className="map-editor-group-boundary" {...rect} vectorEffect="non-scaling-stroke" />}
            <g className="map-editor-group-tag" transform={`translate(${rect.x} ${Math.max(0, rect.y - 19 / labelScale)}) scale(${1 / labelScale})`}>
              <foreignObject width={180} height={18} pointerEvents="none">
                <button type="button" className="map-editor-group-name" title={`${group.name} · Ctrl / ⌘ 点击可多选`}
                  aria-label={`选中分组 ${group.name}`} aria-pressed={selected} disabled={disabled}
                  onPointerDown={event => beginGroupLabelGesture(event, group.id)}
                  onKeyDown={event => { if (event.key === ' ' || event.key === 'Enter') event.stopPropagation(); }}
                  onClick={event => {
                    event.stopPropagation();
                    if (disabled || event.detail !== 0) return;
                    if (event.ctrlKey || event.metaKey) toggleGroupSelection(group.id); else selectGroup(group.id);
                  }}>{group.name}</button>
              </foreignObject>
            </g>
          </g>;
        })}
        {fillUnits.map(unit => <g key={unit.id} data-batch-preview="true" pointerEvents="none"><BoothDrawing unit={unit} canvas={canvasSize} /></g>)}
        {!!fillUnits.length && <MapBoothLabels units={fillUnits} numbering={value.numbering} labelStyle={value.labelStyle} cellLabelStyles={fillLabelStyles}
          canvas={canvasSize} zoom={zoom} pixelsPerUnit={labelScale} className="map-editor-batch-labels" />}
        {fillPreview?.groups.map(group => {
          const bounds = mapGroupBounds(fillPreview.cells, group.cellIds);
          return bounds && <rect key={group.id} className="map-editor-fill-group" {...canvasRect(bounds, canvas)}
            data-batch-group-preview="true" vectorEffect="non-scaling-stroke" pointerEvents="none" />;
        })}
        {matrixUnits.map(unit => <g key={`matrix-${unit.id}`} data-batch-preview="true" pointerEvents="none"><BoothDrawing unit={unit} canvas={canvasSize} /></g>)}
        {!!matrixUnits.length && <MapBoothLabels units={matrixUnits} numbering={value.numbering} labelStyle={value.labelStyle} cellLabelStyles={cellLabelStyles}
          canvas={canvasSize} zoom={zoom} pixelsPerUnit={labelScale} className="map-editor-batch-labels" />}
        {activeRect && (!drawing || draft) && <rect className={`map-editor-selection${selectedGroupIds.length ? ' map-editor-selection--group' : ''}`} {...activeRect} data-gesture="move" data-booth-id={draft?.id}
          onClick={event => { if (draft) clickBooth(event, draft.id); }} vectorEffect="non-scaling-stroke" pointerEvents="stroke" />}
        {activeRect && !panMode && (!drawing || draft) && ['n', 's', 'e', 'w'].map(edge => {
          const horizontal = edge === 'n' || edge === 's';
          const rect = horizontal
            ? { x: activeRect.x + handleSize / 2, y: (edge === 'n' ? activeRect.y : activeRect.y + activeRect.height) - handleSize / 2, width: Math.max(0, activeRect.width - handleSize), height: handleSize }
            : { x: (edge === 'w' ? activeRect.x : activeRect.x + activeRect.width) - handleSize / 2, y: activeRect.y + handleSize / 2, width: handleSize, height: Math.max(0, activeRect.height - handleSize) };
          return <rect key={`edge-${edge}`} className={`map-editor-edge map-editor-resize-${edge}`} {...rect} data-gesture="resize" data-handle={edge} data-booth-id={draft?.id} />;
        })}
        {activeRect && !panMode && (!drawing || draft) && handles.map(handle => {
          const left = handle.includes('w') ? activeRect.x : handle.includes('e') ? activeRect.x + activeRect.width : activeRect.x + activeRect.width / 2;
          const top = handle.includes('n') ? activeRect.y : handle.includes('s') ? activeRect.y + activeRect.height : activeRect.y + activeRect.height / 2;
          return <rect key={handle} className={`map-editor-resize-handle map-editor-resize-${handle}`} data-gesture="resize" data-handle={handle} data-booth-id={draft?.id}
            x={left - handleSize / 2} y={top - handleSize / 2} width={handleSize} height={handleSize} vectorEffect="non-scaling-stroke" />;
        })}
        {drawing && gestureGeometry && <rect className="map-editor-marquee" {...canvasRect(gestureGeometry, canvas)} />}
        {marquee && <rect className="map-editor-marquee" {...canvasRect(marquee, canvas)} vectorEffect="non-scaling-stroke" />}
        {guides.map((guide, index) => <line key={index} className="map-editor-snap-guide" data-kind={guide.kind} x1={(guide.axis === 'x' ? guide.value : guide.start) * canvas.width}
          x2={(guide.axis === 'x' ? guide.value : guide.end) * canvas.width} y1={(guide.axis === 'y' ? guide.value : guide.start) * canvas.height}
          y2={(guide.axis === 'y' ? guide.value : guide.end) * canvas.height} vectorEffect="non-scaling-stroke" pointerEvents="none" />)}
      </svg>
      {cellMenu && cellActionsAvailable && <div ref={menuRef} className="map-editor-cell-context-menu" role="group" aria-label="格子操作"
        style={{ left: cellMenu.position.x, top: cellMenu.position.y }}
        onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); closeCellMenu(); } }}>
        {cellMenu.copy && <button type="button" aria-keyshortcuts="Control+C Meta+C" onClick={() => {
          copyCellsToClipboard(cellMenu.copy!); closeCellMenu();
        }}><Copy size={15} aria-hidden="true" />复制{clipboardSelectionLabel(cellMenu.copy.ids.length, cellMenu.copy.groupId)}<kbd>Ctrl+C</kbd></button>}
        {cellMenu.center && clipboard && <button type="button" aria-keyshortcuts="Control+V Meta+V" onClick={() => {
          pasteCells(cellMenu.center!); closeCellMenu();
        }}><ClipboardPaste size={15} aria-hidden="true" />粘贴{clipboardSelectionLabel(clipboard.cells.length, clipboard.group)}<kbd>Ctrl+V</kbd></button>}
      </div>}
      {actionPosition && pointer && !disabled && !draft && <div className="map-editor-floating-actions" style={{ left: actionPosition.x, top: actionPosition.y }}>
        {selectedGroup ? <button type="button" aria-label="解除分组" title="解除分组 · Ctrl+Shift+G" onClick={ungroup}><Ungroup size={20} /></button>
          : <button type="button" aria-label="组成分组" title="组成分组 · Ctrl+G" onClick={makeGroup}><Group size={20} /></button>}
      </div>}
      {preview.duplicateIds.size > 0 && <div className="map-editor-conflict" role="alert">{preview.duplicateIds.size} 个格子的摊位号重复，修正后恢复保存。</div>}
      {error && !draft && <div className="map-editor-conflict map-editor-local-error" role="alert">{error}</div>}
      {pickingMatrixOrigin && <button type="button" className="secondary map-editor-cancel-origin" onClick={() => setPickingMatrixOrigin(false)}>取消选取矩阵起点 · Esc</button>}
      {gesture.current?.kind === 'fill' ? <div className="map-editor-local-notice" role="status">续绘预览 · {gesture.current.groupIds?.length
        ? `${fillPreview?.groups.length ?? 0} 个分组` : `${fillPreview?.cells.length ?? 0} 个格子`} · 松开右键生成，Esc 取消</div>
        : notice && !error && <div className="map-editor-local-notice" role="status">{notice}</div>}
    </div>
    {workspace ? <DockPanels panels={panels} activation={panelActivation} onClose={id => id === 'members' ? setMembersOpen(false) : id === 'objects' ? chooseTool('select') : closeInspector()} />
      : <aside className="map-editor-tools">{editorContent}</aside>}
    </div>
    {groupNormalization && <MapGroupNormalizeDialog value={groupNormalization.file} groupId={groupNormalization.groupId}
      referenceCellId={groupNormalization.referenceCellId} disabled={disabled} onClose={() => setGroupNormalization(null)}
      onApply={next => {
        if (latestValue.current !== groupNormalization.file || disabled) return false;
        if (!applyFile(next)) return false;
        setGroupNormalization(null); notify('已按基准格子统一组内尺寸，可一次撤回。'); return true;
      }} />}
  </div>;
}

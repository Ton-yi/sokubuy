import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpDown, ChevronDown, Crosshair, Grid2X2, Group, ListChecks, X } from 'lucide-react';
import { buildBoothCode, generateBoothUnits, normalizeBoothText, occupiedBoothNumbers } from '../domain/booths.ts';
import { MAX_BOOTH_MATRIX_CELLS, planBoothEdits, planBoothMatrix, planBoothNumberReverse, previewBoothMatrix, type BoothMatrix, type CellShape, type MatrixOrder } from '../domain/map-batch.ts';
import { validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import { compareMapPrefixes, normalizeMapPrefix } from '../domain/map-order.ts';
import type { BoothCell, Rect } from '../domain/types.ts';
import { operationId } from '../lib/id.ts';
import SplitTypePicker from './SplitTypePicker.tsx';
import './map-batch.css';

const noCells: readonly BoothCell[] = [];
const matrixFields = [
  ['rows', '行数', '1', '1'], ['columns', '列数', '1', '1'],
  ['x', '距左（%）', '0', 'any'], ['y', '距上（%）', '0', 'any'],
  ['width', '格子宽（%）', '0', 'any'], ['height', '格子高（%）', '0', 'any'],
  ['gapX', '横向间距（%）', '0', 'any'], ['gapY', '纵向间距（%）', '0', 'any'],
] as const;

type MatrixFields = Record<typeof matrixFields[number][0] | 'prefix' | 'startNumber', string> & { shape: CellShape; order: MatrixOrder };
type MatrixPreset = { prefix: string; shape: CellShape; width: number; height: number };

function matrixDefaults(value: MapTemplateFile, preset?: MatrixPreset): MatrixFields {
  const last = value.cells.at(-1);
  const prefix = preset?.prefix ?? last?.prefix ?? 'A';
  const samePrefix = value.cells.filter(cell => normalizeMapPrefix(cell.prefix) === normalizeMapPrefix(prefix));
  const maximum = samePrefix.length ? Math.max(...samePrefix.flatMap(cell => occupiedBoothNumbers(cell, value.numbering))) : 0;
  return {
    rows: '2', columns: '4', x: '5', y: '5', width: String(Number(((preset?.width ?? .07) * 100).toPrecision(12))), height: String(Number(((preset?.height ?? .08) * 100).toPrecision(12))), gapX: '2', gapY: '2',
    prefix, startNumber: String(maximum < Number.MAX_SAFE_INTEGER ? maximum + 1 : maximum), shape: preset?.shape ?? 'single', order: 'rows',
  };
}

function number(text: string): number {
  return text.trim() ? Number(text) : Number.NaN;
}

function matrixOptions(fields: MatrixFields): BoothMatrix {
  return {
    rows: number(fields.rows), columns: number(fields.columns), x: number(fields.x) / 100, y: number(fields.y) / 100,
    width: number(fields.width) / 100, height: number(fields.height) / 100, gapX: number(fields.gapX) / 100, gapY: number(fields.gapY) / 100,
    prefix: fields.prefix, startNumber: number(fields.startNumber), shape: fields.shape, order: fields.order,
  };
}

function previewIds(cells: readonly BoothCell[]): (index: number) => string {
  const occupied = new Set(cells.map(cell => /^matrix-preview-(\d+)-/u.exec(cell.id)?.[1]));
  let nonce = 0;
  while (occupied.has(String(nonce))) nonce += 1;
  return index => `matrix-preview-${nonce}-${index}`;
}

export default function MapBatchPanel({ value, onChange, disabled = false, onPreviewChange, matrixOrigin, onRequestMatrixOrigin,
  selectedCellIds, onSelectedCellIdsChange, registerBeforeLeave, onPendingChange, matrixOnly = false, matrixPreset,
  initialMode = 'matrix', onMakeGroup, labelControls }: {
  value: MapTemplateFile;
  onChange: (value: MapTemplateFile) => boolean | void;
  disabled?: boolean;
  onPreviewChange?: (cells: readonly BoothCell[]) => void;
  matrixOrigin?: Pick<Rect, 'x' | 'y'>;
  onRequestMatrixOrigin?: () => void;
  selectedCellIds?: readonly string[];
  onSelectedCellIdsChange?: (ids: readonly string[]) => void;
  registerBeforeLeave?: (guard: ((action: () => void) => void) | null) => void;
  onPendingChange?: (pending: boolean) => void;
  matrixOnly?: boolean;
  matrixPreset?: MatrixPreset;
  /** Starting tab of the standalone list panel (no canvas selection, not matrix-only). */
  initialMode?: 'matrix' | 'edit';
  /** Canvas selection only: groups the selected cells (the editor guards pending edits itself). */
  onMakeGroup?: () => void;
  /** Canvas selection only: per-cell label overrides hosted in the bottom collapsible section. */
  labelControls?: ReactNode;
}) {
  const [localMode, setMode] = useState<'matrix' | 'edit'>(initialMode);
  const [matrix, setMatrix] = useState(() => matrixDefaults(value, matrixPreset));
  const [matrixPaused, setMatrixPaused] = useState(false);
  const [matrixDirty, setMatrixDirty] = useState(false);
  const [localSelection, setLocalSelection] = useState<ReadonlySet<string>>(() => new Set());
  const canvasSelection = selectedCellIds !== undefined;
  const mode = matrixOnly ? 'matrix' : canvasSelection ? 'edit' : localMode;
  const selection = useMemo(() => selectedCellIds ? new Set(selectedCellIds) : localSelection, [localSelection, selectedCellIds]);
  const [query, setQuery] = useState('');
  const [visibleCount, setVisibleCount] = useState(60);
  const [visibleCodes, setVisibleCodes] = useState(100);
  const [editPrefix, setEditPrefix] = useState('');
  const [editShape, setEditShape] = useState<CellShape | ''>('');
  const [editNumber, setEditNumber] = useState('');
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const [confirming, setConfirming] = useState(false);
  const leaveAction = useRef<((current: MapTemplateFile) => void) | null>(null);
  const leaveDialog = useRef<HTMLDialogElement>(null);
  const prefixList = useId();

  useEffect(() => {
    if (!matrixOrigin) return;
    setMatrix(fields => ({ ...fields, x: String(Number((matrixOrigin.x * 100).toPrecision(12))), y: String(Number((matrixOrigin.y * 100).toPrecision(12))) }));
    setMatrixPaused(false);
    setMatrixDirty(true);
  }, [matrixOrigin]);

  const choices = useMemo(() => {
    if (mode !== 'edit') return [];
    // Conflicts between cells are valid transient editor state. Keep the list usable
    // so a duplicate label or an overlap can be selected and corrected.
    return value.cells.map(cell => {
      try {
        return { id: cell.id, label: generateBoothUnits([cell], value.numbering).map(unit => unit.code).join(' / ') };
      } catch {
        return { id: cell.id, label: cell.id };
      }
    });
  }, [mode, value.cells, value.numbering]);
  const selectedIds = useMemo(() => choices.filter(cell => selection.has(cell.id)).map(cell => cell.id), [choices, selection]);
  const normalizedQuery = normalizeBoothText(query).trim().toLowerCase();
  const filteredChoices = useMemo(() => {
    const selected: typeof choices = [];
    const unselected: typeof choices = [];
    for (const cell of choices) {
      if (cell.label.toLowerCase().includes(normalizedQuery)) (selection.has(cell.id) ? selected : unselected).push(cell);
    }
    return [...selected, ...unselected];
  }, [choices, normalizedQuery, selection]);
  const editChanges = useMemo(() => ({
    prefix: editPrefix.trim() || undefined, shape: editShape || undefined, startNumber: editNumber.trim() ? number(editNumber) : undefined,
  }), [editPrefix, editShape, editNumber]);
  const preview = useMemo<{ plan?: ReturnType<typeof planBoothMatrix>; error?: string } | null>(() => {
    if (disabled || (mode === 'matrix' ? matrixPaused : !selectedIds.length || Object.values(editChanges).every(change => change === undefined))) return null;
    let plan: ReturnType<typeof planBoothMatrix> | undefined;
    try {
      if (mode === 'edit') return { plan: planBoothEdits(value, selectedIds, editChanges) };
      plan = previewBoothMatrix(value, matrixOptions(matrix), previewIds(value.cells));
      validateMapTemplateFile(plan.value);
      return { plan };
    } catch (error) {
      return { plan, error: error instanceof Error ? error.message : '暂时无法预览摊位。' };
    }
  }, [disabled, editChanges, matrix, matrixPaused, mode, selectedIds, value]);

  const pending = mode === 'matrix' ? matrixDirty && !matrixPaused : editPrefix !== '' || editNumber !== '' || editShape !== '';
  useEffect(() => {
    onPendingChange?.(pending);
    return () => onPendingChange?.(false);
  }, [pending, onPendingChange]);
  useEffect(() => {
    registerBeforeLeave?.(action => {
      if (!pending) { action(); return; }
      leaveAction.current = action;
      setConfirming(true);
    });
    return () => registerBeforeLeave?.(null);
  }, [pending, registerBeforeLeave]);
  useEffect(() => { if (confirming) leaveDialog.current?.showModal(); }, [confirming]);

  useEffect(() => { onPreviewChange?.(preview?.plan?.previewCells ?? noCells); }, [onPreviewChange, preview]);
  useEffect(() => () => { onPreviewChange?.(noCells); }, [onPreviewChange]);

  function changeMode(next: typeof mode) {
    beforeLeave(() => { setMode(next); setNotice(''); setFailure(''); });
  }

  function changeMatrix(next: MatrixFields) {
    setMatrix(next);
    setMatrixPaused(false);
    setMatrixDirty(true);
  }

  function setSelectionDirect(next: ReadonlySet<string>) {
    if (canvasSelection) onSelectedCellIdsChange?.([...next]);
    else setLocalSelection(next);
  }

  function beforeLeave(action: (current: MapTemplateFile) => void) {
    if (!pending) { action(value); return; }
    leaveAction.current = action;
    setConfirming(true);
  }

  function changeSelection(next: ReadonlySet<string>) {
    beforeLeave(() => setSelectionDirect(next));
  }

  function resetEdits() {
    setEditPrefix(''); setEditNumber(''); setEditShape('');
    setConfirming(false);
  }

  function continueAction(current: MapTemplateFile) {
    const action = leaveAction.current;
    leaveAction.current = null;
    if (action) window.setTimeout(() => action(current), 0);
  }

  function discardAndLeave() {
    if (mode === 'matrix') { setMatrixPaused(true); setMatrixDirty(false); }
    resetEdits(); setFailure('');
    setNotice(mode === 'matrix' ? '已放弃尚未添加的矩阵。' : '已放弃尚未应用的批量修改。');
    continueAction(value);
  }

  function stayHere() {
    leaveAction.current = null;
    setConfirming(false);
  }

  function applyBatch(event: FormEvent) {
    event.preventDefault();
    commitBatch(true);
  }

  function commitBatch(clearSelection: boolean): MapTemplateFile | undefined {
    if (disabled || !preview?.plan || preview.error) return;
    try {
      const result = mode === 'matrix' ? planBoothMatrix(value, matrixOptions(matrix), operationId) : preview.plan;
      if (onChange(result.value) === false) {
        setFailure('批量修改尚未应用，请检查错误后重试。');
        return;
      }
      setNotice(mode === 'matrix'
        ? `已添加 ${result.previewCells.length} 个格子，生成 ${result.previewUnits.length} 个摊位。`
        : `已更新 ${result.previewCells.length} 个格子。`);
      setFailure('');
      setConfirming(false);
      if (mode === 'matrix') {
        const next = number(matrix.startNumber) + (value.numbering.splitNumbering === 'increment' ? result.previewUnits.length : result.previewCells.length);
        if (Number.isSafeInteger(next)) setMatrix(fields => ({ ...fields, startNumber: String(next) }));
        setMatrixPaused(true);
        setMatrixDirty(false);
      } else {
        resetEdits();
        if (clearSelection) window.setTimeout(() => setSelectionDirect(new Set()), 0);
      }
      return result.value;
    } catch (error) {
      setFailure(error instanceof Error ? error.message : '暂时无法应用这批摊位。');
    }
  }

  function reverseNumbers() {
    beforeLeave(current => {
      setNotice('');
      setFailure('');
      try {
        const result = planBoothNumberReverse(current, selectedIds);
        if (!result.previewCells.length) {
          setNotice('所选格子中没有可互换的同前缀序号。');
          return;
        }
        if (onChange(result.value) === false) {
          setFailure('序号尚未倒转，请检查错误后重试。');
          return;
        }
        setNotice(`已倒转 ${result.previewCells.length} 个格子的序号。`);
      } catch (error) {
        setFailure(error instanceof Error ? error.message : '暂时无法倒转序号。');
      }
    });
  }

  function selectCell(id: string, checked: boolean) {
    const next = new Set(selection);
    if (checked) next.add(id);
    else next.delete(id);
    changeSelection(next);
  }

  const prefixExamples = [...new Set(value.cells.map(cell => cell.prefix))].sort(compareMapPrefixes);
  const numberExample = buildBoothCode({ prefix: 'A', number: 1 }, value.numbering);
  const overriddenCount = canvasSelection
    ? value.cells.filter(cell => selection.has(cell.id) && cell.labelStyle && Object.keys(cell.labelStyle).length).length : 0;
  const editHelp = value.numbering.splitNumbering === 'increment' ? '按原有前缀和编号顺序重新编号，每个双格占用两个连号。' : '填写起始摊位编号数字后，按格子位置从上到下、同一水平线上从左到右重新编号。';
  const editFields = <>
    <label>摊位编号前缀<input value={editPrefix} list={prefixList} maxLength={80} placeholder="保留" onChange={event => setEditPrefix(event.currentTarget.value)} /></label>
    <label>起始摊位编号数字<input value={editNumber} type="number" inputMode="numeric" min={0} step={1} max={Number.MAX_SAFE_INTEGER} placeholder="保留" onChange={event => setEditNumber(event.currentTarget.value)} /></label>
    <div className="map-batch-wide"><span>格子类型</span><SplitTypePicker splitNumbering={value.numbering.splitNumbering} value={editShape} onChange={setEditShape} disabled={disabled || !selectedIds.length} allowUnchanged /></div>
    <p className="map-batch-help map-batch-wide">{editHelp}</p>
  </>;
  const previewBlock = <div className={`map-batch-preview${preview ? '' : ' is-empty'}`}>
    <h4>{canvasSelection ? '变更后编号预览' : '编号预览'}{preview?.plan && <span>{preview.plan.previewCells.length} 格 · {preview.plan.previewUnits.length} 个摊位</span>}</h4>
    {preview?.error && <p className="map-batch-error" role="status">{preview.error}</p>}
    {preview?.plan ? <>
      <ul aria-label="将生成的摊位编号">
        {preview.plan.previewUnits.slice(0, visibleCodes).map(unit => <li key={unit.id}><code>{unit.code}</code></li>)}
      </ul>
      {preview.plan.previewUnits.length > visibleCodes && <button type="button" className="text-button" onClick={() => setVisibleCodes(count => count + 100)}>再显示 100 个编号</button>}
    </> : !preview?.error && <p className="map-batch-help">{mode === 'matrix' ? '调整设置后可预览下一批。' : canvasSelection ? '填写前缀、起始数字或格子类型后，可核对新编号。' : '选取格子并填写要修改的设置后，可核对新编号。'}</p>}
  </div>;
  const submitButton = <button className="primary" type="submit" disabled={disabled || !preview?.plan || Boolean(preview.error)}>{mode === 'matrix' ? '批量添加到模板' : '应用批量修改'}</button>;
  const feedback = <>
    {notice && <p className="map-batch-notice" role="status">{notice}</p>}
    {failure && <p className="map-batch-error" role="alert">{failure}</p>}
  </>;
  return <section className={canvasSelection ? 'map-batch map-batch--canvas' : 'map-batch'} aria-label="批量摊位">
    {!canvasSelection && !matrixOnly && <div className="map-batch-modes" aria-label="批量模式" role="group">
      <button type="button" className="secondary" aria-pressed={mode === 'matrix'} onClick={() => changeMode('matrix')}><Grid2X2 size={15} />矩阵生成</button>
      <button type="button" className="secondary" aria-pressed={mode === 'edit'} onClick={() => changeMode('edit')}><ListChecks size={15} />批量修改</button>
    </div>}
    {canvasSelection && <div className="map-batch-quick" role="toolbar" aria-label="选区快捷操作">
      {onMakeGroup && <button type="button" className="secondary" disabled={disabled || selectedIds.length < 2} title="组成分组 · Ctrl+G" aria-keyshortcuts="Control+G"
        onClick={onMakeGroup}><Group size={15} aria-hidden="true" />组成分组<kbd>Ctrl+G</kbd></button>}
      <button type="button" className="secondary" disabled={disabled || selectedIds.length < 2}
        title="同一前缀内倒转已有的数字编号" onClick={reverseNumbers}><ArrowUpDown size={15} aria-hidden="true" />倒转序号</button>
      <button type="button" className="secondary" disabled={!selectedIds.length} onClick={() => changeSelection(new Set())}><X size={15} aria-hidden="true" />清空选区</button>
    </div>}
    <datalist id={prefixList}>{prefixExamples.map(prefix => <option key={prefix} value={prefix} />)}</datalist>
    <form className="map-batch-form" aria-label={mode === 'matrix' ? '生成矩阵摊位' : '修改选中的摊位'} onSubmit={applyBatch}>
      {mode === 'matrix' ? <>
        <p className="map-batch-help">按底图宽高的百分比摆放格子。每批最多 {MAX_BOOTH_MATRIX_CELLS} 格。</p>
        <fieldset className="map-batch-fields" disabled={disabled}>
          <legend>尺寸与位置</legend>
          {matrixFields.map(([field, label, min, step]) => <label key={field}>{label}
            <input type="number" required min={min} max={step === 'any' ? 100 : MAX_BOOTH_MATRIX_CELLS} step={step} inputMode={step === 'any' ? 'decimal' : 'numeric'}
              value={matrix[field]} onChange={event => changeMatrix({ ...matrix, [field]: event.currentTarget.value })} />
          </label>)}
          {onRequestMatrixOrigin && <button type="button" className="text-button map-batch-wide" onClick={onRequestMatrixOrigin}><Crosshair size={15} />在画布上选取左上角</button>}
        </fieldset>
        <fieldset className="map-batch-fields" disabled={disabled}>
          <legend>编号与分割</legend>
          <label>摊位编号前缀<input value={matrix.prefix} list={prefixList} required maxLength={80} onChange={event => changeMatrix({ ...matrix, prefix: event.currentTarget.value })} /></label>
          <label>起始摊位编号数字<input type="number" inputMode="numeric" min={0} step={1} max={Number.MAX_SAFE_INTEGER} required value={matrix.startNumber}
            onChange={event => changeMatrix({ ...matrix, startNumber: event.currentTarget.value })} /></label>
          <label className="map-batch-wide">编号顺序<select value={matrix.order} onChange={event => changeMatrix({ ...matrix, order: event.currentTarget.value as MatrixOrder })}>
            <option value="rows">按行 · 每行从左到右</option>
            <option value="columns">按列 · 每列从上到下</option>
            <option value="snake-rows">横向蛇形 · 从左上角开始</option>
            <option value="snake-columns">纵向蛇形 · 从左上角开始</option>
          </select></label>
          <div className="map-batch-wide"><span>格子类型</span><SplitTypePicker splitNumbering={value.numbering.splitNumbering} value={matrix.shape} disabled={disabled} onChange={shape => {
            if (shape) changeMatrix({ ...matrix, shape });
          }} /></div>
        </fieldset>
      </> : canvasSelection ? <fieldset className="map-batch-fields map-batch-core" disabled={disabled || !selectedIds.length}>
        <legend>修改所选格子</legend>
        {editFields}
      </fieldset> : <>
        <fieldset className="map-batch-fields" disabled={disabled || !choices.length}>
          <legend>选取已有格子</legend>
          <label className="map-batch-wide">筛选摊位号<input type="search" value={query} placeholder={`例如 ${numberExample}`} onChange={event => {
            setQuery(event.currentTarget.value); setVisibleCount(60);
          }} /></label>
          <div className="map-batch-selection-actions map-batch-wide">
            <span>已选 {selectedIds.length} 格</span>
            <button type="button" className="text-button" disabled={!filteredChoices.length} onClick={() => changeSelection(new Set([...selection, ...filteredChoices.map(cell => cell.id)]))}>选取筛选结果</button>
            <button type="button" className="text-button" disabled={!selectedIds.length} onClick={() => changeSelection(new Set())}>清空</button>
          </div>
          {filteredChoices.length ? <div className="map-batch-selection map-batch-wide">
            {filteredChoices.slice(0, visibleCount).map(cell => <label key={cell.id}>
              <input type="checkbox" data-map-clipboard-selection checked={selection.has(cell.id)} onChange={event => selectCell(cell.id, event.currentTarget.checked)} />
              <code>{cell.label}</code>
            </label>)}
            {filteredChoices.length > visibleCount && <button type="button" className="text-button" onClick={() => setVisibleCount(count => count + 60)}>再显示 60 格</button>}
          </div> : <p className="map-batch-help map-batch-wide">{choices.length ? '没有符合筛选条件的格子。' : '先添加要修改的摊位格子。'}</p>}
        </fieldset>
        <fieldset className="map-batch-fields" disabled={disabled || !selectedIds.length}>
          <legend>修改所选格子</legend>
          <button type="button" className="text-button map-batch-wide" disabled={selectedIds.length < 2}
            title="同一前缀内倒转已有的数字编号" onClick={reverseNumbers}><ArrowUpDown size={15} />倒转序号</button>
          {editFields}
        </fieldset>
      </>}
      {canvasSelection ? <>{submitButton}{feedback}{previewBlock}</> : <>{previewBlock}{submitButton}{feedback}</>}
    </form>
    {canvasSelection && labelControls && <details className="map-batch-collapsible">
      <summary>
        <ChevronDown size={14} aria-hidden="true" className="map-batch-collapsible-chevron" />
        <span>编号显示覆写（前缀／字号／合并模式）</span>
        {overriddenCount > 0 && <span className="map-batch-badge" title={`所选格子中有 ${overriddenCount} 格自定义了编号显示`}>{overriddenCount} 格已覆写</span>}
      </summary>
      <div className="map-batch-collapsible-body">{labelControls}</div>
    </details>}
    {confirming && createPortal(<dialog ref={leaveDialog} className="group-editor-confirm" aria-labelledby={`${prefixList}-leave-title`}
      onCancel={event => { event.preventDefault(); stayHere(); }}>
      <h3 id={`${prefixList}-leave-title`}>{mode === 'matrix' ? '尚有未添加的矩阵' : '尚有未应用的批量修改'}</h3>
      <p>{mode === 'matrix' ? `离开前可将预览中的 ${preview?.plan?.previewCells.length ?? 0} 个格子添加到地图，或放弃这次创建。` : `离开前可应用到当前选中的 ${selectedIds.length} 个格子，或放弃这次修改。`}</p>
      {preview?.error && <p className="environment-error" role="alert">{preview.error}</p>}
      {failure && <p className="environment-error" role="alert">{failure}</p>}
      {!preview?.plan && !preview?.error && <p className="environment-error" role="alert">请填写有效的摊位编号或格子类型设置。</p>}
      {preview?.plan && <ul aria-label="批量修改后的摊位号">{preview.plan.previewUnits.slice(0, 100).map(unit => <li key={unit.id}>{unit.code}</li>)}</ul>}
      <div className="group-editor-stage-actions">
        <button type="button" className="primary" disabled={disabled || !preview?.plan || Boolean(preview.error)}
          onClick={() => { const current = commitBatch(false); if (current) continueAction(current); }}>{mode === 'matrix' ? '添加并继续' : '应用并继续'}</button>
        <button type="button" className="secondary" disabled={disabled} onClick={discardAndLeave}>放弃修改</button>
        <button type="button" className="text-button" onClick={stayHere}>继续编辑</button>
      </div>
    </dialog>, document.body)}
  </section>;
}

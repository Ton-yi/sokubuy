import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy, List, Trash2, Ungroup } from 'lucide-react';
import { generateBoothUnits } from '../domain/booths.ts';
import { cellShapes, type CellShape } from '../domain/map-batch.ts';
import { duplicateMapBoothCodes, mergeMapPrefixes, type MapBoothGroup } from '../domain/map-groups.ts';
import { planMapGroupDimensions } from '../domain/map-group-normalization.ts';
import { mapNormalizationFromInputs } from '../domain/map-normalization.ts';
import { normalizeMapPrefix } from '../domain/map-order.ts';
import { validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import type { BoothCell } from '../domain/types.ts';
import SplitTypePicker from './SplitTypePicker.tsx';
import './group-editor-panel.css';

export type GroupBeforeLeave = (action: () => void) => void;
type Props = {
  value: MapTemplateFile;
  group: MapBoothGroup;
  onChange: (value: MapTemplateFile) => boolean | void;
  onNameChange: (name: string) => void;
  disabled?: boolean;
  onViewMembers?: () => void;
  onUngroup?: () => void;
  onDuplicate?: () => void;
  onDelete?: () => void;
  onPendingChange?: (pending: boolean) => void;
  registerBeforeLeave?: (guard: GroupBeforeLeave | null) => void;
};

function cellLabel(cell: BoothCell, value: MapTemplateFile): string {
  return generateBoothUnits([cell], value.numbering).map(unit => unit.code).join(' / ');
}

function cellShape(cell: BoothCell): CellShape {
  if (cell.split === 'single') return 'single';
  return `${cell.splitDirection}${cell.splitReversed ? '-reversed' : ''}` as CellShape;
}

function dimensionsLabel(cell: BoothCell): string {
  const percent = (value: number) => `${Number((value * 100).toFixed(3))}%`;
  return `${percent(cell.geometry.width)} × ${percent(cell.geometry.height)}`;
}

export default function GroupEditorPanel({ value, group, onChange, onNameChange, disabled = false,
  onViewMembers, onUngroup, onDuplicate, onDelete, onPendingChange, registerBeforeLeave }: Props) {
  const [prefix, setPrefix] = useState<string | null>(null);
  const [shape, setShape] = useState<CellShape | ''>('');
  const [width, setWidth] = useState(''), [height, setHeight] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [confirmPrefixEdit, setConfirmPrefixEdit] = useState(false);
  const [confirmationTarget, setConfirmationTarget] = useState<string>();
  const [notice, setNotice] = useState('');
  const [applyError, setApplyError] = useState('');
  const queuedAction = useRef<(() => void) | undefined>(undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const prefixList = useId();
  const groupIds = useMemo(() => new Set(group.cellIds), [group.cellIds]);
  const members = value.cells.filter(cell => groupIds.has(cell.id));
  const currentPrefixes = [...new Set(members.map(cell => normalizeMapPrefix(cell.prefix)))];
  const currentShapes = [...new Set(members.map(cellShape))];
  const uniformShape = currentShapes.length === 1 ? currentShapes[0] : '';
  const numbers = members.map(cell => cell.number);
  const numberRange = currentPrefixes.length === 1 && numbers.length
    ? `${Math.min(...numbers)}${Math.min(...numbers) === Math.max(...numbers) ? '' : ` ～ ${Math.max(...numbers)}`}` : '';
  const prefixChanged = prefix !== null && members.some(cell => normalizeMapPrefix(cell.prefix) !== normalizeMapPrefix(prefix));
  const prefixChoices = [...new Set([...currentPrefixes, ...(prefix?.trim() ? [prefix] : []), ...(confirmationTarget ? [confirmationTarget] : [])].map(normalizeMapPrefix))]
    .filter(target => currentPrefixes.some(source => source !== target));
  const plan = useMemo(() => {
    try {
      let cells = value.cells;
      if (prefix !== null) {
        if (!prefix.trim()) throw new Error('请填写要统一使用的编号前缀。');
        cells = mergeMapPrefixes(cells, group.cellIds, prefix);
      }
      if (shape) {
        const { label: _label, ...split } = cellShapes[shape];
        cells = cells.map(cell => groupIds.has(cell.id) ? {
          id: cell.id, prefix: cell.prefix, number: cell.number, geometry: cell.geometry, ...split,
        } : cell);
      }
      const dimensions = mapNormalizationFromInputs({ width, height, shape: '' });
      if (dimensions.width !== undefined || dimensions.height !== undefined) {
        const sizePlan = planMapGroupDimensions({ ...value, cells }, group.id, dimensions);
        if (sizePlan.blockedReason) throw new Error(sizePlan.blockedReason);
        cells = sizePlan.file.cells;
      }
      const original = new Map(value.cells.map(cell => [cell.id, cell]));
      for (const cell of cells) validateMapTemplateFile({ ...value, cells: [cell], groups: undefined });
      const changes = cells.filter(cell => groupIds.has(cell.id)).flatMap(cell => {
        const before = original.get(cell.id);
        if (!before || (before.prefix === cell.prefix && before.number === cell.number && before.split === cell.split &&
          before.splitDirection === cell.splitDirection && before.splitReversed === cell.splitReversed &&
          before.geometry.width === cell.geometry.width && before.geometry.height === cell.geometry.height)) return [];
        return [{ id: cell.id, before: cellLabel(before, value), after: cellLabel(cell, value),
          beforeType: cellShapes[cellShape(before)].label, afterType: cellShapes[cellShape(cell)].label,
          beforeSize: dimensionsLabel(before), afterSize: dimensionsLabel(cell) }];
      });
      return { value: { ...value, cells }, changes, duplicates: duplicateMapBoothCodes(cells, value.numbering) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : '暂时无法预览这次分组修改。' };
    }
  }, [value, group.id, group.cellIds, groupIds, prefix, shape, width, height]);
  const pending = Boolean(plan.error || plan.changes?.length);
  useEffect(() => { setApplyError(''); }, [prefix, shape, width, height]);

  useEffect(() => {
    setPrefix(null);
    setShape('');
    setWidth(''); setHeight('');
    setConfirming(false);
    setConfirmPrefixEdit(false);
    setConfirmationTarget(undefined);
    setNotice('');
    queuedAction.current = undefined;
  }, [group.id]);
  useEffect(() => {
    onPendingChange?.(pending);
    return () => onPendingChange?.(false);
  }, [pending, onPendingChange]);
  useEffect(() => {
    registerBeforeLeave?.(action => {
      if (!pending) { action(); return; }
      queuedAction.current = action;
      setConfirmPrefixEdit(prefixChanged);
      setConfirmationTarget(prefixChanged && prefix?.trim() ? normalizeMapPrefix(prefix) : undefined);
      setConfirming(true);
    });
    return () => registerBeforeLeave?.(null);
  }, [pending, prefixChanged, prefix, registerBeforeLeave]);
  useEffect(() => {
    if (confirming) dialog.current?.showModal();
  }, [confirming]);

  function resetPending() {
    setPrefix(null);
    setShape('');
    setWidth(''); setHeight('');
    setConfirming(false);
    setConfirmPrefixEdit(false);
    setConfirmationTarget(undefined);
  }
  function finishQueuedAction() {
    const action = queuedAction.current;
    queuedAction.current = undefined;
    if (action) window.setTimeout(action, 0);
  }
  function applyChanges() {
    if (disabled || !plan.value || plan.error) return;
    if (plan.changes.length && onChange(plan.value) === false) {
      setApplyError('修改尚未应用，请检查输入或继续编辑。');
      return;
    }
    resetPending();
    setNotice(plan.changes.length ? `已更新 ${plan.changes.length} 个格子。` : '当前设定与已有摊位一致。');
    finishQueuedAction();
  }
  function discardChanges() {
    resetPending();
    setNotice('已放弃尚未应用的统一设置。');
    finishQueuedAction();
  }
  function stayHere() {
    queuedAction.current = undefined;
    setConfirming(false);
  }
  function withPendingCheck(action: () => void) {
    if (!pending) { action(); return; }
    queuedAction.current = action;
    setConfirmPrefixEdit(prefixChanged);
    setConfirmationTarget(prefixChanged && prefix?.trim() ? normalizeMapPrefix(prefix) : undefined);
    setConfirming(true);
  }

  const preview = <>
    {applyError && <p className="environment-error" role="alert">{applyError}</p>}
    {plan.error && <p className="environment-error" role="alert">{plan.error}</p>}
    {plan.changes && <>
      <p className="group-editor-help">{plan.changes.length ? `这次将修改 ${plan.changes.length} 个格子。` : '当前设定与已有摊位一致。'}{prefixChanged && '迁入已有前缀的摊位会接在该前缀的最大数字之后。'}</p>
      {Boolean(plan.changes.length) && <div className="group-editor-preview-scroll"><table className="group-editor-preview"><thead><tr><th>原摊位号</th><th>新摊位号</th></tr></thead><tbody>
        {plan.changes.map(change => <tr key={change.id}><td>{change.before}{change.beforeType !== change.afterType && <small>{change.beforeType}</small>}{change.beforeSize !== change.afterSize && <small>{change.beforeSize}</small>}</td>
          <td>{change.after}{change.beforeType !== change.afterType && <small>{change.afterType}</small>}{change.beforeSize !== change.afterSize && <small>{change.afterSize}</small>}</td></tr>)}
      </tbody></table></div>}
      {Boolean(plan.duplicates?.length) && <p className="group-editor-warning" role="status">地图中有重复摊位号，修正后才能保存和发布。{plan.duplicates?.slice(0, 4).map(item => item.code).join('、')}</p>}
    </>}
  </>;

  return <section className="group-editor-panel" aria-label="编辑摊位组">
    <label className="group-editor-name">分组名称<input maxLength={200} value={group.name} disabled={disabled} onChange={event => onNameChange(event.currentTarget.value)} /></label>
    <div className="group-editor-member-line"><span>{members.length} 个格子</span>{onViewMembers && <button type="button" className="text-button" onClick={onViewMembers}><List size={14} />查看组内摊位</button>}</div>
    <fieldset className="group-editor-fields" disabled={disabled}>
      <legend>统一设置</legend>
      <label>分组编号前缀<input maxLength={80} list={prefixList} value={prefix ?? (currentPrefixes.length === 1 ? currentPrefixes[0] : '')}
        placeholder={currentPrefixes.length > 1 ? '多个前缀，留用现有设置' : '例如 A、あ、ア'}
        onChange={event => { setPrefix(event.currentTarget.value); setNotice(''); }} /></label>
      <datalist id={prefixList}>{[...new Set(value.cells.map(cell => cell.prefix))].map(option => <option key={option} value={option} />)}</datalist>
      <label>分组编号数字<input readOnly value={numberRange} placeholder={currentPrefixes.length > 1 ? '多个前缀' : '暂无编号'} /></label>
      <label className="group-editor-type-label">分组格子类型</label>
      <SplitTypePicker value={shape || uniformShape} onChange={next => { setShape(next === uniformShape ? '' : next); setNotice(''); }} disabled={disabled} allowUnchanged />
      <div className="group-editor-dimensions">
        <label>统一宽度（%）<input inputMode="decimal" value={width} placeholder="留空不变" onChange={event => { setWidth(event.currentTarget.value); setNotice(''); }} /></label>
        <label>统一高度（%）<input inputMode="decimal" value={height} placeholder="留空不变" onChange={event => { setHeight(event.currentTarget.value); setNotice(''); }} /></label>
      </div>
      <p className="group-editor-help">宽高相对地图画布，留空不统一；保持格子位置，越界或重叠时不能应用。统一设置先预览，再确认。</p>
    </fieldset>
    {pending && <div className="group-editor-staged">{preview}<div className="group-editor-stage-actions">
      <button type="button" className="primary" disabled={disabled || Boolean(plan.error)} onClick={() => {
        queuedAction.current = undefined;
        setConfirmPrefixEdit(prefixChanged);
        setConfirmationTarget(prefixChanged && prefix?.trim() ? normalizeMapPrefix(prefix) : undefined);
        setConfirming(true);
      }}>确认修改</button>
      <button type="button" className="text-button" disabled={disabled} onClick={discardChanges}>放弃修改</button>
    </div></div>}
    {notice && <p className="group-editor-help" role="status">{notice}</p>}
    <div className="group-editor-actions">
      {onDuplicate && <button type="button" className="text-button" disabled={disabled} onClick={() => withPendingCheck(onDuplicate)}><Copy size={15} />就近复制分组</button>}
      {onUngroup && <button type="button" className="text-button" disabled={disabled} onClick={() => withPendingCheck(onUngroup)}><Ungroup size={15} />解除分组</button>}
      {onDelete && <button type="button" className="group-editor-delete" disabled={disabled} title="删除分组和摊位" aria-label="删除分组和摊位" onClick={() => withPendingCheck(onDelete)}><Trash2 size={16} /></button>}
    </div>
    {confirming && createPortal(<dialog ref={dialog} className="group-editor-confirm" aria-labelledby={`${prefixList}-confirm-title`} onCancel={event => { event.preventDefault(); stayHere(); }}>
      <h3 id={`${prefixList}-confirm-title`}>确认分组修改</h3>
      {confirmPrefixEdit && <fieldset className="group-editor-prefix-targets" disabled={disabled}>
        <legend>统一后的编号前缀</legend>
        <label><input type="radio" name={`${prefixList}-target`} checked={prefix === null} onChange={() => setPrefix(null)} />保留各自的前缀</label>
        {prefixChoices.map(target => {
          const sources = currentPrefixes.filter(source => source !== target);
          const mapping = sources.length ? sources.map(source => `${source} ⇒ ${target}`).join('，') : `保留前缀 ${target}`;
          return <label key={target}><input type="radio" name={`${prefixList}-target`} checked={prefix !== null && normalizeMapPrefix(prefix) === target}
            onChange={() => setPrefix(target)} />{mapping}</label>;
        })}
      </fieldset>}
      {preview}
      <div className="group-editor-stage-actions">
        <button type="button" className="primary" disabled={disabled || Boolean(plan.error)} onClick={applyChanges}>应用修改</button>
        <button type="button" className="secondary" disabled={disabled} onClick={discardChanges}>放弃修改</button>
        <button type="button" className="text-button" onClick={stayHere}>继续编辑</button>
      </div>
    </dialog>, document.body)}
  </section>;
}

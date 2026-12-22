import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy, List, Trash2, Ungroup } from 'lucide-react';
import { generateBoothUnits, occupiedBoothNumbers } from '../domain/booths.ts';
import { cellShapes, type CellShape } from '../domain/map-batch.ts';
import { duplicateMapBoothCodes, mergeMapPrefixes, type MapBoothGroup } from '../domain/map-groups.ts';
import { planMapGroupDimensions } from '../domain/map-group-normalization.ts';
import { mapNormalizationFromInputs } from '../domain/map-normalization.ts';
import { compareMapPrefixes, normalizeMapPrefix } from '../domain/map-order.ts';
import { validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import type { BoothCell } from '../domain/types.ts';
import { useWorkspaceMessages, workspaceCellShapeLabel } from '../i18n/workspace.ts';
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
  const { t, locale } = useWorkspaceMessages();
  const [prefix, setPrefix] = useState<string | null>(null);
  const [shape, setShape] = useState<CellShape | ''>('');
  const [width, setWidth] = useState(''), [height, setHeight] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [confirmPrefixEdit, setConfirmPrefixEdit] = useState(false);
  const [confirmationTarget, setConfirmationTarget] = useState<string>();
  const [notice, setNotice] = useState('');
  const [applyError, setApplyError] = useState('');
  const queuedAction = useRef<(() => void) | undefined>(undefined);
  const panel = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const prefixList = useId();
  const groupIds = useMemo(() => new Set(group.cellIds), [group.cellIds]);
  const members = value.cells.filter(cell => groupIds.has(cell.id));
  const currentPrefixes = [...new Set(members.map(cell => normalizeMapPrefix(cell.prefix)))];
  const currentShapes = [...new Set(members.map(cellShape))];
  const uniformShape = currentShapes.length === 1 ? currentShapes[0] : '';
  const numbers = members.flatMap(cell => occupiedBoothNumbers(cell, value.numbering));
  const numberRange = currentPrefixes.length === 1 && numbers.length
    ? `${Math.min(...numbers)}${Math.min(...numbers) === Math.max(...numbers) ? '' : ` ～ ${Math.max(...numbers)}`}` : '';
  const prefixChanged = prefix !== null && members.some(cell => normalizeMapPrefix(cell.prefix) !== normalizeMapPrefix(prefix));
  const targetPrefixInUse = prefixChanged && value.cells.some(cell => normalizeMapPrefix(cell.prefix) === normalizeMapPrefix(prefix));
  const needsPrefixChoice = prefixChanged && (currentPrefixes.length > 1 || targetPrefixInUse);
  const prefixChoices = [...new Set([...currentPrefixes, ...(prefix?.trim() ? [prefix] : []), ...(confirmationTarget ? [confirmationTarget] : [])].map(normalizeMapPrefix))]
    .filter(target => currentPrefixes.some(source => source !== target));
  const plan = useMemo(() => {
    try {
      let cells = value.cells;
      if (shape) {
        const { label: _label, ...split } = cellShapes[shape];
        cells = cells.map(cell => {
          if (!groupIds.has(cell.id)) return cell;
          const { splitDirection: _direction, splitReversed: _reversed, ...rest } = cell;
          return { ...rest, ...split };
        });
      }
      if (prefix !== null) {
        if (!prefix.trim()) throw new Error(t('grpPrefixRequiredErr'));
        cells = mergeMapPrefixes(cells, group.cellIds, prefix, value.numbering);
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
          beforeType: workspaceCellShapeLabel(cellShape(before), value.numbering.splitNumbering, locale),
          afterType: workspaceCellShapeLabel(cellShape(cell), value.numbering.splitNumbering, locale),
          beforeSize: dimensionsLabel(before), afterSize: dimensionsLabel(cell) }];
      });
      const duplicates = duplicateMapBoothCodes(cells, value.numbering);
      const previousDuplicates = duplicates.length
        ? new Map(duplicateMapBoothCodes(value.cells, value.numbering).map(item => [item.code, new Set(item.cellIds)])) : undefined;
      const createsDuplicates = duplicates.some(item => item.cellIds.some(id => !previousDuplicates?.get(item.code)?.has(id)));
      return { value: { ...value, cells }, changes, duplicates, createsDuplicates };
    } catch (error) {
      return { error: error instanceof Error ? error.message : t('grpPreviewErr') };
    }
  }, [value, group.id, group.cellIds, groupIds, prefix, shape, width, height, t, locale]);
  const pending = Boolean(plan.error || plan.changes?.length);
  const appliedPlan = useRef<typeof plan | undefined>(undefined);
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
  const handleRegisteredLeave = useEffectEvent((action: () => void) => beforeLeave(action));
  useLayoutEffect(() => {
    registerBeforeLeave?.(action => handleRegisteredLeave(action));
    return () => registerBeforeLeave?.(null);
  }, [registerBeforeLeave]);
  const handleOutsidePointer = useEffectEvent((event: PointerEvent) => {
    const section = panel.current;
    if (event.button !== 0 || !section?.contains(document.activeElement) || !(event.target instanceof Node) ||
      section.contains(event.target) || dialog.current?.contains(event.target)) return;
    beforeLeave();
  });
  useEffect(() => {
    const pointerDown = (event: PointerEvent) => handleOutsidePointer(event);
    document.addEventListener('pointerdown', pointerDown, true);
    return () => document.removeEventListener('pointerdown', pointerDown, true);
  }, []);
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
  function saveChanges() {
    if (appliedPlan.current === plan) return true;
    if (disabled || !plan.value || plan.error) return false;
    if (plan.changes.length && onChange(plan.value) === false) {
      setApplyError(t('grpApplyErr'));
      return false;
    }
    appliedPlan.current = plan;
    resetPending();
    setNotice(plan.changes.length ? t('grpUpdatedCellsNotice', { count: plan.changes.length }) : t('grpUnchangedNotice'));
    return true;
  }
  function applyChanges() {
    if (saveChanges()) finishQueuedAction();
  }
  function discardChanges() {
    resetPending();
    setNotice(t('grpDiscardedNotice'));
    finishQueuedAction();
  }
  function stayHere() {
    queuedAction.current = undefined;
    setConfirming(false);
  }
  function beforeLeave(action?: () => void) {
    // A canvas gesture can call the guard before moving focus out of this panel.
    if (!pending || appliedPlan.current === plan) { action?.(); return; }
    if (disabled) return;
    if (!confirming && !needsPrefixChoice && !plan.createsDuplicates && saveChanges()) { action?.(); return; }
    if (action) queuedAction.current = action;
    if (confirming) return;
    setConfirmPrefixEdit(prefixChanged);
    setConfirmationTarget(prefixChanged && prefix?.trim() ? normalizeMapPrefix(prefix) : undefined);
    setConfirming(true);
  }

  const preview = <>
    {applyError && <p className="environment-error" role="alert">{applyError}</p>}
    {plan.error && <p className="environment-error" role="alert">{plan.error}</p>}
    {plan.changes && <>
      <p className="group-editor-help">{plan.changes.length ? t('grpWillChangeCount', { count: plan.changes.length }) : t('grpUnchangedNotice')}{targetPrefixInUse && t('grpAppendExistingPrefixHint')}</p>
      {Boolean(plan.changes.length) && <div className="group-editor-preview-scroll"><table className="group-editor-preview"><thead><tr><th>{t('grpColOldCode')}</th><th>{t('grpColNewCode')}</th></tr></thead><tbody>
        {plan.changes.map(change => <tr key={change.id}><td>{change.before}{change.beforeType !== change.afterType && <small>{change.beforeType}</small>}{change.beforeSize !== change.afterSize && <small>{change.beforeSize}</small>}</td>
          <td>{change.after}{change.beforeType !== change.afterType && <small>{change.afterType}</small>}{change.beforeSize !== change.afterSize && <small>{change.afterSize}</small>}</td></tr>)}
      </tbody></table></div>}
      {Boolean(plan.duplicates?.length) && <p className="group-editor-warning" role="status">{t('grpDuplicateWarn', { codes: plan.duplicates?.slice(0, 4).map(item => item.code).join('、') ?? '' })}</p>}
    </>}
  </>;

  return <section ref={panel} className="group-editor-panel" aria-label={t('grpEditorAria')} onBlur={event => {
    const next = event.relatedTarget;
    if (!event.currentTarget.contains(event.target) || !next || event.currentTarget.contains(next) || dialog.current?.contains(next)) return;
    beforeLeave();
  }}>
    <label className="group-editor-name">{t('grpNameLabel')}<input maxLength={200} value={group.name} disabled={disabled} onChange={event => onNameChange(event.currentTarget.value)} /></label>
    <div className="group-editor-member-line"><span>{t('grpCellCount', { count: members.length })}</span>{onViewMembers && <button type="button" className="text-button" onClick={() => beforeLeave(onViewMembers)}><List size={14} />{t('grpViewMembersBtn')}</button>}</div>
    <fieldset className="group-editor-fields" disabled={disabled}>
      <legend>{t('grpUnifiedLegend')}</legend>
      <label>{t('grpPrefixLabel')}<input maxLength={80} list={prefixList} value={prefix ?? (currentPrefixes.length === 1 ? currentPrefixes[0] : '')}
        placeholder={currentPrefixes.length > 1 ? t('grpPrefixPlaceholderMulti') : t('grpPrefixPlaceholderExample')}
        onChange={event => { setPrefix(event.currentTarget.value); setNotice(''); }} /></label>
      <datalist id={prefixList}>{[...new Set(value.cells.map(cell => cell.prefix))].sort(compareMapPrefixes).map(option => <option key={option} value={option} />)}</datalist>
      <label>{t('grpNumberLabel')}<input readOnly value={numberRange} placeholder={currentPrefixes.length > 1 ? t('grpNumberPlaceholderMulti') : t('grpNumberPlaceholderNone')} /></label>
      <label className="group-editor-type-label">{t('grpCellTypeLabel')}</label>
      <SplitTypePicker splitNumbering={value.numbering.splitNumbering} value={shape || uniformShape} onChange={next => { setShape(next === uniformShape ? '' : next); setNotice(''); }} disabled={disabled} allowUnchanged />
      <div className="group-editor-dimensions">
        <label>{t('grpWidthLabel')}<input inputMode="decimal" value={width} placeholder={t('grpKeepUnchangedPlaceholder')} onChange={event => { setWidth(event.currentTarget.value); setNotice(''); }} /></label>
        <label>{t('grpHeightLabel')}<input inputMode="decimal" value={height} placeholder={t('grpKeepUnchangedPlaceholder')} onChange={event => { setHeight(event.currentTarget.value); setNotice(''); }} /></label>
      </div>
      <p className="group-editor-help">{t('grpGeometryHelp')}</p>
    </fieldset>
    {pending && <div className="group-editor-staged">{preview}<div className="group-editor-stage-actions">
      <button type="button" className="primary" disabled={disabled || Boolean(plan.error)} onClick={() => beforeLeave()}>{t('grpConfirmChangesBtn')}</button>
      <button type="button" className="text-button" disabled={disabled} onClick={discardChanges}>{t('grpDiscardChangesBtn')}</button>
    </div></div>}
    {notice && <p className="group-editor-help" role="status">{notice}</p>}
    <div className="group-editor-actions">
      {onDuplicate && <button type="button" className="text-button" disabled={disabled} onClick={() => beforeLeave(onDuplicate)}><Copy size={15} />{t('grpDuplicateGroupBtn')}</button>}
      {onUngroup && <button type="button" className="text-button" disabled={disabled} onClick={() => beforeLeave(onUngroup)}><Ungroup size={15} />{t('grpUngroupBtn')}</button>}
      {onDelete && <button type="button" className="group-editor-delete" disabled={disabled} title={t('grpDeleteGroupTitle')} aria-label={t('grpDeleteGroupTitle')} onClick={() => beforeLeave(onDelete)}><Trash2 size={16} /></button>}
    </div>
    {confirming && createPortal(<dialog ref={dialog} className="group-editor-confirm" aria-labelledby={`${prefixList}-confirm-title`} onCancel={event => { event.preventDefault(); stayHere(); }}>
      <h3 id={`${prefixList}-confirm-title`}>{t('grpConfirmModalTitle')}</h3>
      {confirmPrefixEdit && <fieldset className="group-editor-prefix-targets" disabled={disabled}>
        <legend>{t('grpUnifiedPrefixLegend')}</legend>
        <label><input type="radio" name={`${prefixList}-target`} checked={prefix === null} onChange={() => setPrefix(null)} />{t('grpKeepOwnPrefix')}</label>
        {prefixChoices.map(target => {
          const sources = currentPrefixes.filter(source => source !== target);
          const mapping = sources.length ? sources.map(source => `${source} ⇒ ${target}`).join(locale === 'ja' ? '、' : locale === 'en' ? ', ' : '，') : t('grpKeepTargetPrefix', { target });
          return <label key={target}><input type="radio" name={`${prefixList}-target`} checked={prefix !== null && normalizeMapPrefix(prefix) === target}
            onChange={() => setPrefix(target)} />{mapping}</label>;
        })}
      </fieldset>}
      {preview}
      <div className="group-editor-stage-actions">
        <button type="button" className="primary" disabled={disabled || Boolean(plan.error)} onClick={applyChanges}>{t('grpApplyChangesBtn')}</button>
        <button type="button" className="secondary" disabled={disabled} onClick={discardChanges}>{t('grpDiscardChangesBtn')}</button>
        <button type="button" className="text-button" onClick={stayHere}>{t('teamEditorKeepEditing')}</button>
      </div>
    </dialog>, document.body)}
  </section>;
}

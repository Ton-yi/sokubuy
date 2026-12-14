import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowLeft, ArrowRight, BookOpen, Check, Lightbulb, MapPin, MoreHorizontal, Pencil, Pointer, RotateCcw, Save, Store, X,
} from 'lucide-react';
import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { SegmentedControl, SegmentedControlItem } from '../ui/SegmentedControl.tsx';
import {
  defaultFieldPreferences,
  FIELD_ACTION_LABELS,
  FIELD_BODY_ACTIONS,
  FIELD_CHECKBOX_ACTIONS,
  FIELD_IMAGE_ACTIONS,
  FIELD_PURCHASE_CHECKBOX_ACTIONS,
  FIELD_SHORTCUT_ACTIONS,
  FIELD_TASK_CONTROLS,
  FIELD_TASK_DENSITIES,
  FIELD_TASK_DENSITY_HEIGHTS,
  FIELD_TASK_DENSITY_LABELS,
  FIELD_THUMBNAILS,
  type FieldAction,
  type FieldImageAction,
  type FieldSide,
  type FieldTaskDensity,
  type FieldTaskPreferences,
} from '../lib/field-preferences.ts';
import {
  cloneFieldTaskPreferences,
  detectFieldTaskPreset,
  effectiveSwipePreviewLabel,
  FIELD_TASK_PRESET_NAME_MAX,
  FIELD_TASK_PRESETS,
  isEffectiveSwipeActive,
  isSameFieldTaskPreferences,
  overwriteFieldTaskPresetSlot,
  readStoredFieldTaskPresetSlots,
  renameFieldTaskPresetSlot,
  resetFieldTaskPresetSlot,
  writeStoredFieldTaskPresetSlots,
  type FieldTaskPresetId,
  type FieldTaskPresetSlot,
} from '../lib/field-settings-presets.ts';
import {
  ChoiceSelect,
  controlLabels,
  gestureNames,
  imageActionLabels,
  PillToggle,
  ResetFooter,
  SegmentedRow,
  sideLabels,
  swipeModeLabels,
  thumbnailLabels,
  type ChoiceGroup,
  type FieldSettingsProps,
} from './FieldSettingsPrimitives.tsx';

type TaskRegion = 'layout' | 'checkbox' | 'image' | 'body' | 'swipe';

const regionLabels: Record<TaskRegion, string> = {
  layout: '布局', checkbox: '勾选框', image: '缩略图', body: '主体', swipe: '滑动',
};
const thumbnailIcons = { map: MapPin, booth: Store, catalog: BookOpen } as const;
const swipeSideNames: Record<FieldSide, string> = { left: '左滑', right: '右滑' };
const densityLayouts: Record<FieldTaskDensity, string> = {
  standard: '三行：标题、商品、合计',
  medium: '三行收紧，缩略图缩小',
  compact: '两行：标题＋商品与合计',
  minimal: '单行：摊位、社团与合计，隐藏商品明细',
};

type SlotFeedback = { kind: 'saved' | 'reset'; key: number };

export function TaskCardSubpage({ preferences, onChange, userId }: FieldSettingsProps) {
  const [list, setList] = useState<'normal' | 'deferred'>('normal');
  const task = preferences[list];
  const [region, setRegion] = useState<TaskRegion>('layout');

  // Per-account custom preset slots, refreshed whenever the signed-in account changes.
  const slotScope = `stallrun:${userId}`;
  const [slotState, setSlotState] = useState(() => ({ scope: slotScope, slots: readStoredFieldTaskPresetSlots(slotScope) }));
  const [selectedSlotId, setSelectedSlotId] = useState<FieldTaskPresetId>(
    () => detectFieldTaskPreset(task, slotState.slots) ?? 'standard');
  let slots = slotState.slots;
  if (slotState.scope !== slotScope) {
    slots = readStoredFieldTaskPresetSlots(slotScope);
    setSlotState({ scope: slotScope, slots });
    setSelectedSlotId(detectFieldTaskPreset(task, slots) ?? 'standard');
  }
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [feedback, setFeedback] = useState<SlotFeedback | null>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 2200);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  useEffect(() => {
    if (renaming) renameInputRef.current?.select();
  }, [renaming]);

  function updateSlots(next: FieldTaskPresetSlot[]) {
    setSlotState({ scope: slotScope, slots: next });
    writeStoredFieldTaskPresetSlots(slotScope, next);
  }

  function changeList(next: 'normal' | 'deferred') {
    setList(next);
    const matched = detectFieldTaskPreset(preferences[next], slots);
    if (matched) setSelectedSlotId(matched);
    setFeedback(null);
  }

  const selectedSlot = slots.find(slot => slot.id === selectedSlotId) ?? slots[0];
  const factoryTask = (FIELD_TASK_PRESETS.find(preset => preset.id === selectedSlot.id) ?? FIELD_TASK_PRESETS[0]).task;
  const slotInSync = isSameFieldTaskPreferences(task, selectedSlot.task);
  const canRestoreSlot = selectedSlot.customized || !isSameFieldTaskPreferences(task, factoryTask);

  function selectSlot(slot: FieldTaskPresetSlot) {
    setSelectedSlotId(slot.id);
    setRenaming(false);
    setFeedback(null);
    applyTask(cloneFieldTaskPreferences(slot.task));
  }
  function overwriteSlot() {
    if (slotInSync) return;
    updateSlots(overwriteFieldTaskPresetSlot(slots, selectedSlot.id, task));
    setFeedback({ kind: 'saved', key: Date.now() });
  }
  function startRename() {
    setRenameDraft(selectedSlot.label);
    setRenaming(true);
    setFeedback(null);
  }
  function commitRename() {
    updateSlots(renameFieldTaskPresetSlot(slots, selectedSlot.id, renameDraft));
    setRenaming(false);
  }
  function restoreSlot() {
    if (!canRestoreSlot) return;
    updateSlots(resetFieldTaskPresetSlot(slots, selectedSlot.id));
    applyTask(cloneFieldTaskPreferences(factoryTask));
    setRenaming(false);
    setFeedback({ kind: 'reset', key: Date.now() });
  }
  function handleRenameKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitRename();
    } else if (event.key === 'Escape') {
      // Keep Escape from also closing the settings sheet.
      event.preventDefault();
      event.stopPropagation();
      setRenaming(false);
    }
  }

  const regions = useMemo(() => {
    const items: TaskRegion[] = ['layout'];
    if (task.controls === 'both' || task.controls === 'checkbox') items.push('checkbox');
    if (task.controls === 'both' || task.controls === 'image') items.push('image');
    items.push('body', 'swipe');
    return items;
  }, [task.controls]);

  useEffect(() => {
    if (!regions.includes(region)) setRegion('layout');
  }, [regions, region]);

  const defaults = useMemo(() => defaultFieldPreferences()[list], [list]);
  const isDefault = JSON.stringify(task) === JSON.stringify(defaults);
  function applyTask(next: FieldTaskPreferences) {
    onChange(v => ({ ...v, [list]: next }));
  }
  function resetTask() { applyTask(defaults); }

  const activePreset = detectFieldTaskPreset(task, slots);
  const activePresetLabel = slots.find(slot => slot.id === activePreset)?.label;
  const slotStatus = feedback && slotInSync
    ? { tone: 'accent' as const, text: feedback.kind === 'saved' ? '已覆盖保存' : '已恢复预设' }
    : slotInSync ? { tone: undefined, text: '已同步' } : { tone: 'warning' as const, text: '有未保存修改' };
  const tabIdPrefix = useId();
  const tablistRef = useRef<HTMLDivElement>(null);

  function handleRegionKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % regions.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + regions.length) % regions.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = regions.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const target = regions[nextIndex];
    setRegion(target);
    tablistRef.current?.querySelector<HTMLButtonElement>(`#${CSS.escape(`${tabIdPrefix}-tab-${target}`)}`)?.focus();
  }

  return <div className="field-settings-subpage field-settings-task-subpage">
    <div className="field-settings-list-toggle">
      <SegmentedControl<'normal' | 'deferred'> aria-label="任务列表" value={list} onValueChange={changeList} fullWidth size="sm" scene="expressive">
        <SegmentedControlItem value="normal">待办</SegmentedControlItem>
        <SegmentedControlItem value="deferred">滞后</SegmentedControlItem>
      </SegmentedControl>
    </div>

    <div className="field-settings-presets">
      <div className="field-settings-group-head">
        <span className="field-settings-label" aria-hidden="true">快捷方案</span>
        <span className="field-settings-status-pill" data-tone={activePresetLabel ? 'accent' : undefined} aria-live="polite">
          {activePresetLabel
            ? <><Check size={12} strokeWidth={2.75} aria-hidden="true" />{activePresetLabel}</>
            : '自定义'}
        </span>
      </div>
      <div className="field-settings-preset-strip" role="group" aria-label="一键方案">
        {slots.map(slot => {
          const matched = activePreset === slot.id;
          return <button key={slot.id} type="button" className="field-settings-preset" aria-pressed={matched}
            data-selected={selectedSlotId === slot.id ? '' : undefined}
            data-customized={slot.customized ? '' : undefined}
            aria-label={`${slot.label}${slot.customized ? '（自订）' : ''}：${slot.caption}`}
            onClick={() => selectSlot(slot)}>
            <span className="field-settings-preset-mark" aria-hidden="true">
              {matched && <Check size={11} strokeWidth={3} />}
            </span>
            <strong>
              {slot.label}
              {slot.customized && <span className="field-settings-preset-custom-dot" title="已自订" aria-hidden="true">自订</span>}
            </strong>
            <small>{slot.caption}</small>
          </button>;
        })}
      </div>
      <div className="field-settings-slot-bar" role="group" aria-label={`槽位管理：${selectedSlot.label}`}>
        {renaming
          ? <div className="field-settings-slot-rename">
            <input ref={renameInputRef} type="text" className="field-settings-slot-input"
              aria-label="槽位名称" maxLength={FIELD_TASK_PRESET_NAME_MAX} value={renameDraft}
              placeholder={FIELD_TASK_PRESETS.find(preset => preset.id === selectedSlot.id)?.label}
              onChange={event => setRenameDraft(event.currentTarget.value)}
              onKeyDown={handleRenameKeyDown} />
            <button type="button" className="secondary field-settings-slot-action" data-tone="accent"
              aria-label="确定改名" onClick={commitRename}>
              <Check size={15} strokeWidth={2.5} aria-hidden="true" /><span>确定</span>
            </button>
            <button type="button" className="secondary field-settings-slot-action"
              aria-label="取消改名" onClick={() => setRenaming(false)}>
              <X size={15} strokeWidth={2.5} aria-hidden="true" /><span>取消</span>
            </button>
          </div>
          : <>
            <div className="field-settings-slot-head">
              <span className="field-settings-slot-name">槽位：<strong>{selectedSlot.label}</strong></span>
              <span className="field-settings-status-pill" data-tone={slotStatus.tone} role="status" aria-live="polite">
                {slotStatus.text}
              </span>
            </div>
            <div className="field-settings-slot-actions">
              <button type="button" className="secondary field-settings-slot-action" disabled={slotInSync}
                title={slotInSync ? '当前设置已与此槽位一致' : `将当前设置覆盖保存到「${selectedSlot.label}」`}
                onClick={overwriteSlot}>
                <Save size={15} strokeWidth={2.25} aria-hidden="true" /><span>覆盖保存</span>
              </button>
              <button type="button" className="secondary field-settings-slot-action"
                title={`重命名「${selectedSlot.label}」`} onClick={startRename}>
                <Pencil size={15} strokeWidth={2.25} aria-hidden="true" /><span>改名</span>
              </button>
              <button type="button" className="secondary field-settings-slot-action" disabled={!canRestoreSlot}
                title="恢复出厂名称与配置并应用到当前列表" onClick={restoreSlot}>
                <RotateCcw size={15} strokeWidth={2.25} aria-hidden="true" /><span>恢复预设</span>
              </button>
            </div>
          </>}
      </div>
    </div>

    <TaskCardPreview task={task} deferralEnabled={preferences.deferral.enabled} region={region} onRegion={setRegion} />

    <div ref={tablistRef} className="field-settings-chip-tabs" role="tablist" aria-label="卡片区域">
      {regions.map((id, index) => <button key={id} id={`${tabIdPrefix}-tab-${id}`} type="button" role="tab"
        aria-selected={region === id} aria-controls={`${tabIdPrefix}-panel`}
        tabIndex={region === id ? 0 : -1}
        className="field-settings-chip"
        onClick={() => setRegion(id)}
        onKeyDown={event => handleRegionKeyDown(event, index)}>{regionLabels[id]}</button>)}
    </div>

    <div id={`${tabIdPrefix}-panel`} role="tabpanel" aria-labelledby={`${tabIdPrefix}-tab-${region}`}
      className="field-settings-card field-settings-region-panel">
      <div className="field-settings-card-body">
        {region === 'layout' && <TaskLayoutRegion task={task} onChange={applyTask} />}
        {region === 'checkbox' && <TaskGestureRegion task={task} field="checkbox" options={FIELD_CHECKBOX_ACTIONS}
          labels={FIELD_ACTION_LABELS} onChange={applyTask} />}
        {region === 'image' && <TaskImageRegion task={task} onChange={applyTask} />}
        {region === 'body' && <TaskBodyRegion task={task} onChange={applyTask} />}
        {region === 'swipe' && <TaskSwipeRegion task={task} onChange={applyTask} deferralEnabled={preferences.deferral.enabled} />}
      </div>
    </div>

    <ResetFooter disabled={isDefault} onClick={resetTask} />
  </div>;
}

function TaskCardPreview({ task, deferralEnabled, region, onRegion }: {
  task: FieldTaskPreferences; deferralEnabled: boolean; region: TaskRegion; onRegion: (r: TaskRegion) => void;
}) {
  const showCheckbox = task.controls === 'both' || task.controls === 'checkbox';
  const showThumb = task.controls === 'both' || task.controls === 'image';
  const checkbox = showCheckbox && <PreviewCheckbox active={region === 'checkbox'} side={task.checkSide}
    onClick={() => onRegion('checkbox')} />;
  const thumb = showThumb && <PreviewThumb active={region === 'image'} thumbnail={task.thumbnail}
    onClick={() => onRegion('image')} />;

  return <div className="field-settings-card-preview" role="group" aria-label="任务卡片预览">
    <div className="field-settings-preview-bar">
      <span className="field-settings-preview-helper">
        <Pointer size={13} aria-hidden="true" />点击下方卡片区域切换编辑
      </span>
      <span className="field-settings-status-pill" data-tone="accent">正在编辑：{regionLabels[region]}</span>
    </div>

    <div className="field-settings-preview-row" data-density={task.density} data-active={region === 'layout' ? '' : undefined}>
      {task.checkSide === 'left' && checkbox}
      {task.imageSide === 'left' && thumb}
      <button type="button" className="field-settings-preview-body" aria-pressed={region === 'body'}
        aria-label="卡片主体" onClick={() => onRegion('body')}>
        <span className="field-settings-preview-title">
          <span className="field-settings-preview-code">东A-12a</span>
          <strong>样本社团</strong>
          <span className="field-settings-preview-shortage">少货</span>
        </span>
        <span className="field-settings-preview-items">新刊套装 ×2 · 徽章 ×1</span>
        <span className="field-settings-preview-total"><small>合计</small>¥2,500</span>
      </button>
      {task.imageSide === 'right' && thumb}
      {task.showMoreActions && <span className="field-settings-preview-more" aria-hidden="true"><MoreHorizontal size={16} /></span>}
      {task.checkSide === 'right' && checkbox}
    </div>

    <div className="field-settings-preview-swipes">
      {(['left', 'right'] as const).map(side => {
        const label = effectiveSwipePreviewLabel(task.swipe[side], deferralEnabled);
        return <button key={side} type="button" className={`field-settings-preview-swipe ${side}`}
          aria-pressed={region === 'swipe'} aria-label={`${swipeSideNames[side]}：${label}`}
          data-inactive={!isEffectiveSwipeActive(task.swipe[side], deferralEnabled) || undefined}
          onClick={() => onRegion('swipe')}>
          {side === 'left' && <ArrowLeft size={14} aria-hidden="true" />}
          <span>{label}</span>
          {side === 'right' && <ArrowRight size={14} aria-hidden="true" />}
        </button>;
      })}
    </div>
  </div>;
}

function PreviewCheckbox({ active, onClick, side }: { active: boolean; onClick: () => void; side: FieldSide }) {
  return <button type="button" className="field-settings-preview-check" data-side={side}
    aria-pressed={active} aria-label={`勾选框（${sideLabels[side]}）`} onClick={onClick}>
    <span />
  </button>;
}

function PreviewThumb({ active, onClick, thumbnail }: { active: boolean; onClick: () => void; thumbnail: FieldTaskPreferences['thumbnail'] }) {
  const Icon = thumbnailIcons[thumbnail];
  return <button type="button" className="field-settings-preview-thumb" data-thumbnail={thumbnail} aria-pressed={active}
    aria-label={`缩略图：${thumbnailLabels[thumbnail]}`} onClick={onClick}>
    <Icon size={16} aria-hidden="true" />
    <small>{thumbnailLabels[thumbnail]}</small>
  </button>;
}

function TaskLayoutRegion({ task, onChange }: { task: FieldTaskPreferences; onChange: (next: FieldTaskPreferences) => void }) {
  const controlsLabelId = useId();
  const showCheckbox = task.controls === 'both' || task.controls === 'checkbox';
  const showThumb = task.controls === 'both' || task.controls === 'image';
  return <>
    <SegmentedRow<FieldTaskDensity> label="卡片高度" value={task.density}
      options={FIELD_TASK_DENSITIES} labels={FIELD_TASK_DENSITY_LABELS}
      onChange={density => onChange({ ...task, density })}
      hint={<>最低 {FIELD_TASK_DENSITY_HEIGHTS[task.density]}px · {densityLayouts[task.density]}。
        有滞后、待同步等标记时卡片自动增高，文字不裁切；待办与滞后列表可分别设置。</>} />
    <div className="field-settings-segmented-row">
      <span id={controlsLabelId} className="field-settings-label">卡片显示</span>
      <RadioGroup<FieldTaskPreferences['controls']>
        aria-labelledby={controlsLabelId}
        value={task.controls}
        onValueChange={next => {
          if (FIELD_TASK_CONTROLS.includes(next)) onChange({ ...task, controls: next });
        }}
        className="field-settings-chip-grid field-settings-control-grid"
      >
        {FIELD_TASK_CONTROLS.map(option => <Radio.Root<FieldTaskPreferences['controls']>
          key={option} value={option} className="field-settings-chip">
          {controlLabels[option]}
        </Radio.Root>)}
      </RadioGroup>
    </div>
    <PillToggle label="显示更多操作按钮（⋯）" checked={task.showMoreActions}
      onChange={showMoreActions => onChange({ ...task, showMoreActions })} />
    {showCheckbox && <SegmentedRow<FieldSide> label="勾选框位置" value={task.checkSide}
      options={['left', 'right']} labels={sideLabels}
      onChange={checkSide => onChange({ ...task, checkSide })} />}
    {showThumb && <>
      <SegmentedRow<FieldSide> label="缩略图位置" value={task.imageSide}
        options={['left', 'right']} labels={sideLabels}
        onChange={imageSide => onChange({ ...task, imageSide })} />
      <SegmentedRow<FieldTaskPreferences['thumbnail']> label="默认缩略图" value={task.thumbnail}
        options={FIELD_THUMBNAILS} labels={thumbnailLabels}
        onChange={thumbnail => onChange({ ...task, thumbnail })} />
    </>}
  </>;
}

function TaskGestureRegion<Action extends string>({ task, field, options, labels, group, onChange }: {
  task: FieldTaskPreferences;
  field: 'checkbox';
  options: readonly Action[];
  labels: Record<Action, string>;
  group?: ChoiceGroup<Action>;
  onChange: (next: FieldTaskPreferences) => void;
}) {
  return <div className="field-settings-choice-grid">
    {(['single', 'double', 'hold'] as const).map(gesture => <ChoiceSelect<Action>
      key={gesture} label={gestureNames[gesture]}
      value={task[field][gesture] as Action}
      options={options} labels={labels} group={group}
      onChange={action => onChange({ ...task, [field]: { ...task[field], [gesture]: action } } as FieldTaskPreferences)} />)}
  </div>;
}

function TaskImageRegion({ task, onChange }: { task: FieldTaskPreferences; onChange: (next: FieldTaskPreferences) => void }) {
  return <div className="field-settings-choice-grid">
    {(['single', 'double', 'hold'] as const).map(gesture => <ChoiceSelect<FieldImageAction>
      key={gesture} label={gestureNames[gesture]} value={task.image[gesture]}
      options={FIELD_IMAGE_ACTIONS} labels={imageActionLabels}
      group={{ label: '勾选操作', choices: FIELD_PURCHASE_CHECKBOX_ACTIONS }}
      onChange={action => onChange({ ...task, image: { ...task.image, [gesture]: action } })} />)}
  </div>;
}

function TaskBodyRegion({ task, onChange }: { task: FieldTaskPreferences; onChange: (next: FieldTaskPreferences) => void }) {
  return <div className="field-settings-choice-grid">
    <div className="field-settings-choice field-settings-choice-fixed">
      <span className="field-settings-choice-label">{gestureNames.single}</span>
      <span className="field-settings-choice-static">打开任务详情</span>
    </div>
    {(['double', 'hold'] as const).map(gesture => <ChoiceSelect<FieldTaskPreferences['body']['double']>
      key={gesture} label={gestureNames[gesture]} value={task.body[gesture]}
      options={FIELD_BODY_ACTIONS} labels={FIELD_ACTION_LABELS}
      group={{ label: '勾选操作', choices: FIELD_PURCHASE_CHECKBOX_ACTIONS }}
      onChange={action => onChange({ ...task, body: { ...task.body, [gesture]: action } })} />)}
  </div>;
}

function TaskSwipeRegion({ task, onChange, deferralEnabled }: {
  task: FieldTaskPreferences; onChange: (next: FieldTaskPreferences) => void; deferralEnabled: boolean;
}) {
  function changeMode(side: FieldSide, mode: FieldTaskPreferences['swipe'][FieldSide]['mode']) {
    const other: FieldSide = side === 'left' ? 'right' : 'left';
    const swipe = { ...task.swipe, [side]: { ...task.swipe[side], mode } };
    if (mode === 'defer' && swipe[other].mode === 'defer') swipe[other] = { ...swipe[other], mode: 'icons' };
    onChange({ ...task, swipe });
  }
  function toggleShortcut(side: FieldSide, action: FieldAction, enabled: boolean) {
    const current = task.swipe[side];
    if (enabled && current.actions.length >= 3) return;
    const actions = enabled ? [...current.actions, action] : current.actions.filter(a => a !== action);
    onChange({ ...task, swipe: { ...task.swipe, [side]: { ...current, actions } } });
  }
  return <>
    {(['left', 'right'] as const).map(side => {
      const swipe = task.swipe[side];
      const count = swipe.actions.length;
      const modeOptions = deferralEnabled || swipe.mode === 'defer'
        ? ['icons', 'defer', 'none'] as const : ['icons', 'none'] as const;
      return <div key={side} className="field-settings-swipe-card" data-side={side}>
        <div className="field-settings-swipe-head">
          <strong className="field-settings-swipe-badge">
            {side === 'left'
              ? <><ArrowLeft size={14} aria-hidden="true" />左滑操作</>
              : <>右滑操作<ArrowRight size={14} aria-hidden="true" /></>}
          </strong>
          <span className="field-settings-status-pill" data-tone={isEffectiveSwipeActive(swipe, deferralEnabled) ? 'accent' : undefined}>
            {effectiveSwipePreviewLabel(swipe, deferralEnabled)}
          </span>
        </div>
        <SegmentedRow<typeof swipe.mode> label="滑动后显示" value={swipe.mode}
          options={modeOptions as readonly typeof swipe.mode[]} labels={swipeModeLabels}
          onChange={mode => changeMode(side, mode)} />
        {swipe.mode === 'icons' && <>
          <div className="field-settings-group-head">
            <span className="field-settings-label">快捷操作<small>按选取顺序显示</small></span>
            <span className="field-settings-status-pill" data-tone={count > 0 ? 'accent' : undefined}>已选 {count}/3</span>
          </div>
          <div className="field-settings-chip-grid field-settings-shortcut-grid" role="group"
            aria-label={`${swipeSideNames[side]}快捷操作（已选 ${count}/3，按选取顺序显示）`}>
            {FIELD_SHORTCUT_ACTIONS.map(action => {
              const order = swipe.actions.indexOf(action);
              const selected = order >= 0;
              return <button key={action} type="button" className="field-settings-chip"
                aria-pressed={selected} disabled={!selected && count >= 3}
                onClick={() => toggleShortcut(side, action, !selected)}>
                <span className="field-settings-chip-badge" data-empty={selected ? undefined : ''} aria-hidden="true">
                  {selected ? order + 1 : null}
                </span>
                {FIELD_ACTION_LABELS[action]}
              </button>;
            })}
          </div>
          <p className="field-settings-tip" data-active={count === 1 ? '' : undefined}>
            <Lightbulb size={15} aria-hidden="true" />
            <span>提示：若单侧仅保留 1 个快捷操作，滑动松手后将直接执行该操作，无需额外点击按钮。</span>
          </p>
        </>}
        {swipe.mode === 'defer' && <p className="field-settings-hint">
          {deferralEnabled ? '提醒和购买勾选框可在「滞后设置」中调整。' : '启用滞后后，此滑动方向将显示时间轮。'}
        </p>}
      </div>;
    })}
  </>;
}

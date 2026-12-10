import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, Check, Lightbulb, MapPin, MoreHorizontal, Pointer, Store } from 'lucide-react';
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
  detectFieldTaskPreset,
  effectiveSwipePreviewLabel,
  FIELD_TASK_PRESETS,
  isEffectiveSwipeActive,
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

export function TaskCardSubpage({ preferences, onChange }: FieldSettingsProps) {
  const [list, setList] = useState<'normal' | 'deferred'>('normal');
  const task = preferences[list];
  const [region, setRegion] = useState<TaskRegion>('layout');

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

  const activePreset = detectFieldTaskPreset(task);
  const activePresetLabel = FIELD_TASK_PRESETS.find(preset => preset.id === activePreset)?.label;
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
      <SegmentedControl<'normal' | 'deferred'> aria-label="任务列表" value={list} onValueChange={setList} fullWidth size="sm" scene="expressive">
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
        {FIELD_TASK_PRESETS.map(preset => {
          const active = activePreset === preset.id;
          return <button key={preset.id} type="button" className="field-settings-preset" aria-pressed={active}
            onClick={() => applyTask(preset.task)}>
            <span className="field-settings-preset-mark" aria-hidden="true">
              {active && <Check size={11} strokeWidth={3} />}
            </span>
            <strong>{preset.label}</strong>
            <small>{preset.caption}</small>
          </button>;
        })}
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

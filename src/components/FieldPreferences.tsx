import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { version as appVersion } from '../../package.json';
import {
  alignFieldClock,
  FIELD_ACTION_LABELS,
  FIELD_BODY_ACTIONS,
  FIELD_CHECKBOX_ACTIONS,
  FIELD_IMAGE_ACTIONS,
  FIELD_PURCHASE_CHECKBOX_ACTIONS,
  FIELD_PURCHASE_SYNC_SECONDS,
  FIELD_REMINDER_MINUTES,
  FIELD_SHORTCUT_ACTIONS,
  FIELD_TAB_LABELS,
  FIELD_TASK_CONTROLS,
  FIELD_THUMBNAILS,
  requiredFieldTab,
  type FieldAction,
  type FieldGesture,
  type FieldGestures,
  type FieldPreferencesValue,
  type FieldSide,
  type FieldTaskPreferences,
  type FieldTimeStep,
} from '../lib/field-preferences.ts';
import {
  FIELD_MAP_ACTION_LABELS,
  FIELD_MAP_BOOTH_ACTIONS,
  FIELD_MAP_BOOTH_PREFIX_OPTIONS,
  FIELD_MAP_COLORS,
  FIELD_MAP_HIGHLIGHT_LABELS,
  FIELD_MAP_MARK_ACTIONS,
  FIELD_MAP_SHEET_MIDDLE_PERCENT,
  type FieldMapColor,
  type FieldMapHighlightSetting,
  type FieldMapPreferences,
} from '../lib/field-map-preferences.ts';
import './field-preferences.css';
import { DetailOrderSetting } from './FieldDetailSections.tsx';
import { AppearanceSwitcher } from '../ui/AppearanceSwitcher.tsx';

const gestureNames = { single: '单击', double: '双击', hold: '长按' } as const;
const gestures: FieldGesture[] = ['single', 'double', 'hold'];
const sideLabels = { left: '左侧', right: '右侧' } as const;
const imageActionLabels = { ...FIELD_ACTION_LABELS, view: '查看缩略图', switch: '切换品书图与摊位图' } as const;
const thumbnailLabels = { map: '地图定位', booth: '摊位图', catalog: '品书图' } as const;
const controlLabels = { both: '同时显示', checkbox: '只显示勾选框', image: '只显示缩略图', none: '均不显示' } as const;
const purchaseChoices = { label: '勾选操作', choices: FIELD_PURCHASE_CHECKBOX_ACTIONS } as const;
const markChoices = { label: '标记', choices: FIELD_MAP_MARK_ACTIONS } as const;
const mapColors = Object.keys(FIELD_MAP_COLORS) as FieldMapColor[];
const mapBoothPrefixLabels = { template: '跟随地图模板', show: '显示前缀', hide: '隐藏前缀' } as const;
const swipeLabels = { icons: '快捷操作', defer: '滞后时间', none: '无动作' } as const;
const timeStepLabels = { 5: '5 分钟', 10: '10 分钟', 15: '15 分钟' } as const;
const purchaseSyncLabels = { 15: '15 秒', 30: '30 秒', 60: '1 分钟', 120: '2 分钟', 300: '5 分钟' } as const;
const hours = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0'));

function Wheel({ items, index, compact = false, label, onChange, disabled }: {
  items: readonly string[];
  index: number;
  compact?: boolean;
  label: string;
  onChange: (index: number) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const scrolledIndex = useRef<number | null>(null);
  const itemCount = useRef(items.length);
  const itemHeight = compact ? 28 : 36;
  const first = compact ? items.length : 0;
  // Keep one turn on either side so crossing midnight doesn't interrupt native momentum.
  const displayItems = compact ? [...items, ...items, ...items] : items;
  function logicalIndex(row: number) {
    return compact ? ((row % items.length) + items.length) % items.length
      : Math.max(0, Math.min(row, items.length - 1));
  }

  useLayoutEffect(() => {
    const scrolled = scrolledIndex.current === index && itemCount.current === items.length;
    scrolledIndex.current = null;
    itemCount.current = items.length;
    if (!scrolled && viewport.current) viewport.current.scrollTop = (first + index) * itemHeight;
  }, [index, items.length, itemHeight, first]);

  function select(index: number) {
    if (disabled) return;
    const next = logicalIndex(index);
    if (viewport.current) viewport.current.scrollTop = (first + next) * itemHeight;
    onChange(next);
  }

  return <div className="field-wheel" data-no-swipe style={{ '--field-wheel-row-height': `${itemHeight}px` } as CSSProperties}>
    <span className="field-wheel-label">{label}</span>
    <div
      ref={viewport}
      role="listbox"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-disabled={disabled || undefined}
      aria-activedescendant={`${id}-${index}`}
      className="field-wheel-options"
      onScroll={event => {
        if (disabled) return;
        const element = event.currentTarget;
        const row = Math.max(0, Math.min(displayItems.length - 1, Math.round(element.scrollTop / itemHeight)));
        const nearest = logicalIndex(row);
        if (compact && (row === 0 || row === displayItems.length - 1)) {
          element.scrollTop = (first + nearest) * itemHeight;
        }
        if (nearest !== index) {
          scrolledIndex.current = nearest;
          onChange(nearest);
        }
      }}
      onScrollEnd={event => {
        if (!compact) return;
        const element = event.currentTarget;
        const row = Math.round(element.scrollTop / itemHeight);
        if (row < first || row >= first + items.length) element.scrollTop = (first + logicalIndex(row)) * itemHeight;
      }}
      onKeyDown={event => {
        let next: number;
        switch (event.key) {
          case 'ArrowUp': next = index - 1; break;
          case 'ArrowDown': next = index + 1; break;
          case 'Home': next = 0; break;
          case 'End': next = items.length - 1; break;
          default: return;
        }
        event.preventDefault();
        select(next);
      }}
    >
      {displayItems.map((text, row) => {
        const item = logicalIndex(row);
        const copy = row < first || row >= first + items.length;
        return <div key={row} id={copy ? undefined : `${id}-${item}`}
          className="field-wheel-option" role={copy ? undefined : 'option'} aria-hidden={copy || undefined}
          aria-selected={copy ? undefined : index === item} data-selected={index === item || undefined}
          onClick={() => select(item)}>{text}</div>;
      })}
    </div>
  </div>;
}

export function FieldTimeWheel({ value, step, onChange, disabled, compact = false }: {
  value: string;
  step: FieldTimeStep;
  onChange: (value: string) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const [hour, minute] = alignFieldClock(value, step).split(':');
  const minutes = Array.from({ length: 60 / step }, (_, index) => String(index * step).padStart(2, '0'));
  return <div className="field-time-wheels" role="group" aria-label="滞后时间">
    <Wheel items={hours} index={Number(hour)} compact={compact} label="小时" onChange={index => onChange(`${hours[index]}:${minute}`)} disabled={disabled} />
    <Wheel items={minutes} index={Number(minute) / step} compact={compact} label="分钟" onChange={index => onChange(`${hour}:${minutes[index]}`)} disabled={disabled} />
  </div>;
}

type ChoiceGroup<Value> = { label: string; choices: readonly Value[] };

function Select<Value extends string | number>({ label, value, labels, choices, group, onChange }: {
  label: string;
  value: Value;
  labels: Record<Value, string>;
  choices: readonly Value[];
  group?: ChoiceGroup<Value>;
  onChange: (value: Value) => void;
}) {
  const option = (choice: Value) => <option key={choice} value={choice}>{labels[choice]}</option>;
  return <label className="field-preference-select"><span>{label}</span><select value={value} onChange={event => {
    const next = choices.find(choice => String(choice) === event.currentTarget.value);
    if (next !== undefined) onChange(next);
  }}>
    {group ? <>
      {choices.filter(choice => !group.choices.includes(choice)).map(option)}
      <optgroup label={group.label}>{group.choices.map(option)}</optgroup>
    </> : choices.map(option)}
  </select></label>;
}

function Toggle({ label, checked, disabled, onChange }: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return <label className="field-preference-toggle"><input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.currentTarget.checked)} /><span>{label}</span></label>;
}

function GestureChoices<Action extends string>({ value, actions, labels, group, onChange }: {
  value: FieldGestures<Action>;
  actions: readonly Action[];
  labels: Record<Action, string>;
  group?: ChoiceGroup<Action>;
  onChange: (value: FieldGestures<Action>) => void;
}) {
  return <div className="field-preference-choices">
    {gestures.map(gesture => <Select key={gesture} label={gestureNames[gesture]} value={value[gesture]} choices={actions}
      labels={labels} group={group} onChange={action => onChange({ ...value, [gesture]: action })} />)}
  </div>;
}

function PreferenceGroup({ label, children }: { label: string; children: ReactNode }) {
  return <details className="field-preference-group"><summary>{label}</summary><div>{children}</div></details>;
}

function TaskSettings({ value, onChange, deferralEnabled }: {
  value: FieldTaskPreferences;
  onChange: (value: FieldTaskPreferences) => void;
  deferralEnabled: boolean;
}) {
  function update(partial: Partial<FieldTaskPreferences>) { onChange({ ...value, ...partial }); }

  function changeSwipe(side: FieldSide, mode: FieldTaskPreferences['swipe'][FieldSide]['mode']) {
    const other = side === 'left' ? 'right' : 'left';
    const swipe = { ...value.swipe, [side]: { ...value.swipe[side], mode } };
    if (mode === 'defer' && swipe[other].mode === 'defer') swipe[other] = { ...swipe[other], mode: 'icons' };
    update({ swipe });
  }

  function chooseShortcut(side: FieldSide, action: FieldAction, enabled: boolean) {
    const current = value.swipe[side];
    if (enabled && current.actions.length >= 3) return;
    const actions = enabled ? [...current.actions, action] : current.actions.filter(entry => entry !== action);
    update({ swipe: { ...value.swipe, [side]: { ...current, actions } } });
  }

  return <>
    <Select label="卡片显示" value={value.controls} choices={FIELD_TASK_CONTROLS} labels={controlLabels} onChange={controls => update({ controls })} />
    <Toggle label="显示更多操作按钮（⋯）" checked={value.showMoreActions} onChange={showMoreActions => update({ showMoreActions })} />
    {(value.controls === 'both' || value.controls === 'checkbox') && <PreferenceGroup label="勾选框操作">
      <Select label="勾选框位置" value={value.checkSide} choices={['left', 'right']} labels={sideLabels} onChange={checkSide => update({ checkSide })} />
      <GestureChoices value={value.checkbox} actions={FIELD_CHECKBOX_ACTIONS} labels={FIELD_ACTION_LABELS} onChange={checkbox => update({ checkbox })} />
    </PreferenceGroup>}
    {(value.controls === 'both' || value.controls === 'image') && <PreferenceGroup label="缩略图操作">
      <Select label="默认缩略图" value={value.thumbnail} choices={FIELD_THUMBNAILS} labels={thumbnailLabels} onChange={thumbnail => update({ thumbnail })} />
      <Select label="缩略图位置" value={value.imageSide} choices={['left', 'right']} labels={sideLabels} onChange={imageSide => update({ imageSide })} />
      <GestureChoices value={value.image} actions={FIELD_IMAGE_ACTIONS} labels={imageActionLabels} group={purchaseChoices}
        onChange={image => update({ image })} />
    </PreferenceGroup>}
    <PreferenceGroup label="任务主体操作">
      <p className="field-preference-hint">单击打开任务详情。</p>
      {(['double', 'hold'] as const).map(gesture => <Select key={gesture} label={gestureNames[gesture]} value={value.body[gesture]}
        choices={FIELD_BODY_ACTIONS} labels={FIELD_ACTION_LABELS} group={purchaseChoices}
        onChange={action => update({ body: { ...value.body, [gesture]: action } })} />)}
    </PreferenceGroup>
    {(['left', 'right'] as const).map(side => {
      const swipe = value.swipe[side];
      const modeChoices = deferralEnabled || swipe.mode === 'defer' ? ['icons', 'defer', 'none'] as const : ['icons', 'none'] as const;
      return <PreferenceGroup key={side} label={side === 'left' ? '左滑操作' : '右滑操作'}>
        <Select label="滑动后显示" value={swipe.mode} choices={modeChoices} labels={swipeLabels} onChange={mode => changeSwipe(side, mode)} />
        {swipe.mode === 'icons' && <div className="field-preference-shortcuts">
          <p>按选取顺序显示，最多 3 个</p>
          {FIELD_SHORTCUT_ACTIONS.map(action => {
            const order = swipe.actions.indexOf(action);
            return <Toggle key={action} label={order < 0 ? FIELD_ACTION_LABELS[action] : `${order + 1}. ${FIELD_ACTION_LABELS[action]}`}
              checked={order >= 0} disabled={order < 0 && swipe.actions.length >= 3} onChange={enabled => chooseShortcut(side, action, enabled)} />;
          })}
        </div>}
        {swipe.mode === 'defer' && <p className="field-preference-hint">{deferralEnabled ? '提醒和购买勾选框可在「滞后设置」中调整。' : '启用滞后后，此滑动方向将显示时间轮。'}</p>}
      </PreferenceGroup>;
    })}
  </>;
}

function MapPercentage({ label, value, min = 0, max = 100, defaultValue, onChange }: {
  label: string; value: number; min?: number; max?: number; defaultValue?: number; onChange: (value: number) => void;
}) {
  const id = useId();
  return <div className="field-map-preference-percentage">
    <label htmlFor={id}>{label}</label><span aria-hidden="true">{value}%</span>
    <input id={id} type="range" aria-label={label} aria-valuetext={`${value}%`} min={min} max={max} step={1} value={value}
      onChange={event => onChange(Number(event.currentTarget.value))} />
    {defaultValue !== undefined && <button type="button" className="text-button" disabled={value === defaultValue}
      aria-label={`恢复默认（${label} ${defaultValue}%）`} onClick={() => onChange(defaultValue)}>恢复默认</button>}
  </div>;
}

function MapHighlightSettings({ value, onChange }: {
  value: FieldMapHighlightSetting;
  onChange: (value: FieldMapHighlightSetting) => void;
}) {
  const colorGroup = useId();
  const label = FIELD_MAP_HIGHLIGHT_LABELS[value.rule];
  const color = FIELD_MAP_COLORS[value.color];
  return <details className="field-map-preference-rule">
    <summary>
      <span className="field-map-preference-swatch" aria-hidden="true"><i style={{ backgroundColor: color.hex, opacity: value.opacity / 100 }} /></span>
      <span>{label}</span>
      <small>{value.opacity}%</small>
    </summary>
    <div className="field-map-preference-rule-controls">
      <fieldset className="field-map-preference-colors">
        <legend>高亮色 · {color.label}</legend>
        {mapColors.map(option => <label key={option} title={FIELD_MAP_COLORS[option].label}>
          <input type="radio" name={colorGroup} aria-label={FIELD_MAP_COLORS[option].label} checked={option === value.color}
            onChange={() => onChange({ ...value, color: option })} />
          <i style={{ backgroundColor: FIELD_MAP_COLORS[option].hex }} aria-hidden="true" />
        </label>)}
      </fieldset>
      <MapPercentage label="高亮不透明度" value={value.opacity} onChange={opacity => onChange({ ...value, opacity })} />
    </div>
  </details>;
}

function MapSettings({ value, onChange }: { value: FieldMapPreferences; onChange: (value: FieldMapPreferences) => void }) {
  function moveHighlight(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= value.highlights.length) return;
    const highlights = [...value.highlights];
    [highlights[index], highlights[target]] = [highlights[target], highlights[index]];
    onChange({ ...value, highlights });
  }

  return <>
    <MapPercentage label="详情抽屉中档高度" value={value.mapSheetMiddlePercent} min={FIELD_MAP_SHEET_MIDDLE_PERCENT.min}
      max={FIELD_MAP_SHEET_MIDDLE_PERCENT.max} defaultValue={FIELD_MAP_SHEET_MIDDLE_PERCENT.default}
      onChange={mapSheetMiddlePercent => onChange({ ...value, mapSheetMiddlePercent })} />
    <Toggle label="显示地图缩放按钮（＋／－）" checked={value.showZoomButtons}
      onChange={showZoomButtons => onChange({ ...value, showZoomButtons })} />
    <Select label="摊位编号前缀" value={value.boothPrefix} choices={FIELD_MAP_BOOTH_PREFIX_OPTIONS} labels={mapBoothPrefixLabels}
      onChange={boothPrefix => onChange({ ...value, boothPrefix })} />
    <PreferenceGroup label="摊位格子操作">
      <p className="field-preference-hint">单击打开任务详情。</p>
      {(['double', 'hold'] as const).map(gesture => <Select key={gesture} label={gestureNames[gesture]} value={value.gestures[gesture]}
        choices={FIELD_MAP_BOOTH_ACTIONS} labels={FIELD_MAP_ACTION_LABELS} group={markChoices}
        onChange={action => onChange({ ...value, gestures: { ...value.gestures, [gesture]: action } })} />)}
    </PreferenceGroup>
    <PreferenceGroup label="高亮颜色与优先级">
      <p className="field-preference-hint">越靠上优先级越高。将某项设为 0% 可关闭该项高亮。</p>
      <ol className="field-map-preference-highlights">
        {value.highlights.map((highlight, index) => <li key={highlight.rule}>
          <MapHighlightSettings value={highlight} onChange={next => onChange({ ...value,
            highlights: value.highlights.map(entry => entry.rule === next.rule ? next : entry),
          })} />
          <button type="button" className="field-icon-button" aria-label={`${FIELD_MAP_HIGHLIGHT_LABELS[highlight.rule]}上移`}
            disabled={index === 0} onClick={() => moveHighlight(index, -1)}><ArrowUp size={16} /></button>
          <button type="button" className="field-icon-button" aria-label={`${FIELD_MAP_HIGHLIGHT_LABELS[highlight.rule]}下移`}
            disabled={index === value.highlights.length - 1} onClick={() => moveHighlight(index, 1)}><ArrowDown size={16} /></button>
        </li>)}
      </ol>
    </PreferenceGroup>
    <MapPercentage label="地图底图不透明度" value={value.backgroundOpacity} onChange={backgroundOpacity => onChange({ ...value, backgroundOpacity })} />
  </>;
}

export default function FieldPreferences({ value, onChange }: {
  value: FieldPreferencesValue;
  onChange: (value: FieldPreferencesValue) => void;
}) {
  const [list, setList] = useState<'normal' | 'deferred'>('normal');
  const { deferral } = value;
  const visibleTabs = value.nav.filter(row => row.visible).map(row => row.tab);

  function update(partial: Partial<FieldPreferencesValue>) { onChange({ ...value, ...partial }); }
  function updateDeferral(partial: Partial<FieldPreferencesValue['deferral']>) { update({ deferral: { ...deferral, ...partial } }); }

  function moveNav(index: number, direction: -1 | 1) {
    const nav = [...value.nav];
    const target = index + direction;
    if (target < 0 || target >= nav.length) return;
    [nav[index], nav[target]] = [nav[target], nav[index]];
    update({ nav });
  }

  return <div className="field-preferences">
    <details className="field-preference-group" open>
      <summary>外观与主题</summary>
      <div><AppearanceSwitcher variant="panel" scene="expressive" /></div>
    </details>
    <PreferenceGroup label="购买记录同步">
      <Select label="待同步记录重试间隔" value={value.purchaseSyncSeconds} choices={FIELD_PURCHASE_SYNC_SECONDS}
        labels={purchaseSyncLabels} onChange={purchaseSyncSeconds => update({ purchaseSyncSeconds })} />
      <p className="field-preference-hint">保存时立即尝试同步。页面在前台且有待同步记录时，按此间隔重试。恢复联网或返回页面时也会尝试。</p>
    </PreferenceGroup>
    <PreferenceGroup label="底部菜单">
      <ol className="field-preference-nav">
        {value.nav.map(({ tab, visible }, index) => <li key={tab}>
          <Toggle label={FIELD_TAB_LABELS[tab]} checked={visible} disabled={requiredFieldTab(tab)} onChange={checked => update({
            nav: value.nav.map(row => row.tab === tab ? { ...row, visible: checked } : row),
            deferral: !checked && deferral.trigger.tab === tab ? { ...deferral, trigger: { ...deferral.trigger, tab: 'tasks' } } : deferral,
          })} />
          <button type="button" className="field-icon-button" aria-label={`${FIELD_TAB_LABELS[tab]}上移`} disabled={index === 0} onClick={() => moveNav(index, -1)}><ArrowUp size={18} /></button>
          <button type="button" className="field-icon-button" aria-label={`${FIELD_TAB_LABELS[tab]}下移`} disabled={index === value.nav.length - 1} onClick={() => moveNav(index, 1)}><ArrowDown size={18} /></button>
        </li>)}
      </ol>
    </PreferenceGroup>
    <PreferenceGroup label="设备操作">
      <Toggle label="旋转设备时切换地图和待办" checked={value.rotate} onChange={rotate => update({ rotate })} />
      <Toggle label="启用摇动设备" checked={value.shake} onChange={shake => update({ shake })} />
      <p className="field-preference-hint">摇动快捷操作待设置。</p>
    </PreferenceGroup>
    <PreferenceGroup label="任务操作">
      <div className="field-preference-list-switch" aria-label="任务列表">
        <button type="button" aria-pressed={list === 'normal'} onClick={() => setList('normal')}>待办</button>
        <button type="button" aria-pressed={list === 'deferred'} onClick={() => setList('deferred')}>滞后</button>
      </div>
      <TaskSettings key={list} value={value[list]} deferralEnabled={deferral.enabled} onChange={task => update({ [list]: task })} />
    </PreferenceGroup>
    <PreferenceGroup label="任务详情区块顺序">
      <DetailOrderSetting value={value.detailOrder} hidden={value.hiddenDetailSections} onChange={detailOrder => update({ detailOrder })}
        onVisibilityChange={(id, visible) => update({ hiddenDetailSections: visible
          ? value.hiddenDetailSections.filter(section => section !== id) : [...value.hiddenDetailSections, id] })} />
    </PreferenceGroup>
    <PreferenceGroup label="地图面板">
      <MapSettings value={value.map} onChange={map => update({ map })} />
    </PreferenceGroup>
    <PreferenceGroup label="滞后设置">
      <Toggle label="启用滞后" checked={deferral.enabled} onChange={enabled => updateDeferral({ enabled })} />
      {deferral.enabled && <>
        <Select label="打开与退出滞后列表的按钮" value={deferral.trigger.tab} choices={visibleTabs} labels={FIELD_TAB_LABELS}
          onChange={tab => updateDeferral({ trigger: { tab, gesture: tab === 'map' ? 'hold' : deferral.trigger.gesture } })} />
        <Select label="打开与退出方式" value={deferral.trigger.gesture} choices={deferral.trigger.tab === 'map' ? ['hold'] : ['hold', 'double']} labels={gestureNames}
          onChange={gesture => updateDeferral({ trigger: { ...deferral.trigger, gesture } })} />
        <Select label="时间刻度" value={deferral.timeStep} choices={[5, 10, 15]} labels={timeStepLabels}
          onChange={timeStep => updateDeferral({ timeStep, defaultTime: alignFieldClock(deferral.defaultTime, timeStep) })} />
        <div className="field-preference-wheel-group">
          <span>默认时间</span>
          <FieldTimeWheel value={deferral.defaultTime} step={deferral.timeStep} onChange={defaultTime => updateDeferral({ defaultTime })} />
        </div>
        <div className="field-preference-wheel-group">
          <Wheel label="提前提醒" items={FIELD_REMINDER_MINUTES.map(minute => minute === 0 ? '准时' : `${minute} 分钟`)}
            index={FIELD_REMINDER_MINUTES.findIndex(minute => minute === deferral.leadMinutes)}
            onChange={index => updateDeferral({ leadMinutes: FIELD_REMINDER_MINUTES[index] })} />
        </div>
        <label className="field-preference-select"><span>提醒文案</span>
          <textarea rows={2} maxLength={240} value={deferral.reminderTemplate} onChange={event => updateDeferral({ reminderTemplate: event.currentTarget.value })} />
        </label>
        <div className="field-preference-variables" aria-label="插入提醒变量">
          {([['{booth}', '摊位'], ['{time}', '滞后时间'], ['{lead}', '提前分钟数']] as const).map(([variable, label]) => <button type="button" key={variable}
            disabled={deferral.reminderTemplate.length + variable.length > 240}
            onClick={() => updateDeferral({ reminderTemplate: deferral.reminderTemplate + variable })}>{label}</button>)}
        </div>
      </>}
    </PreferenceGroup>
    <p className="field-preference-version">ソクバイ v{appVersion}</p>
  </div>;
}

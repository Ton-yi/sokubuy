import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MutableRefObject, type ReactNode, type RefObject } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ArrowDown, ArrowUp, Check, ChevronRight, GripVertical, Image as ImageIcon, MapPin, MoreHorizontal,
} from 'lucide-react';
import { version as appVersion } from '../../package.json';
import {
  APPEARANCE_THEMES, APPEARANCE_THEME_META, APPEARANCE_MODE_META, isAppearanceTheme,
  type AppearanceMode, type AppearanceTheme,
} from '../lib/appearance.ts';
import { useAppearance } from '../lib/use-appearance.ts';
import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { SegmentedControl, SegmentedControlItem } from '../ui/SegmentedControl.tsx';
import {
  alignFieldClock,
  defaultFieldPreferences,
  DEFAULT_FIELD_REMINDER,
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
  type FieldImageAction,
  type FieldPreferencesValue,
  type FieldSide,
  type FieldTab,
  type FieldTaskPreferences,
  type FieldTimeStep,
} from '../lib/field-preferences.ts';
import {
  defaultFieldMapPreferences,
  FIELD_MAP_ACTION_LABELS,
  FIELD_MAP_BOOTH_ACTIONS,
  FIELD_MAP_BOOTH_PREFIX_OPTIONS,
  FIELD_MAP_COLORS,
  FIELD_MAP_CORNERS,
  FIELD_MAP_CORNER_LABELS,
  FIELD_MAP_HIGHLIGHT_LABELS,
  FIELD_MAP_MARK_ACTIONS,
  FIELD_MAP_SHEET_MIDDLE_PERCENT,
  type FieldMapColor,
  type FieldMapCorner,
  type FieldMapHighlightSetting,
  type FieldMapPreferences,
} from '../lib/field-map-preferences.ts';
import {
  detectFieldTaskPreset,
  effectiveSwipePreviewLabel,
  FIELD_SETTINGS_SUBPAGE_TITLES,
  FIELD_TASK_PRESETS,
  isEffectiveSwipeActive,
  summarizeDeferral,
  summarizeDetailSections,
  summarizeMapDisplay,
  summarizeMapHighlights,
  summarizeMarkCommands,
  summarizeNavDevice,
  summarizeRouteArrowStyle,
  summarizeTaskCard,
  type FieldSettingsSubpage,
} from '../lib/field-settings-presets.ts';
import {
  defaultFieldRouteArrowStyle,
  fieldRouteArrowColorLabel,
  isFieldRouteArrowStyleEqual,
  type FieldRouteArrowStyle,
} from '../lib/field-route-arrow-style.ts';
import { FieldRouteArrowPreview, FieldRouteArrowStyleEditor } from './FieldRouteArrowSettings.tsx';
import FieldPushSettings, { useFieldPushSettings, type FieldPushController } from './FieldPushSettings.tsx';
import FieldMarkCommandSettings, { clearRetainedMarkCommandDrafts } from './FieldMarkCommandSettings.tsx';
import { FieldImagePreload, type useFieldImagePreload } from './FieldImagePreload.tsx';
import { FieldTimeWheel, Wheel } from './FieldPreferences.tsx';
import { DetailOrderSetting } from './FieldDetailSections.tsx';
import { FieldReorderList } from './FieldReorderList.tsx';
import { FieldSheet } from './FieldPage.tsx';
import type { FieldMarkCommandController } from './useFieldMarkCommands.ts';
import './field-settings-panel.css';

const sideLabels: Record<FieldSide, string> = { left: '左侧', right: '右侧' };
const thumbnailLabels = { map: '地图定位', booth: '摊位图', catalog: '品书图' } as const;
const controlLabels = { both: '同时显示', checkbox: '只显示勾选框', image: '只显示缩略图', none: '均不显示' } as const;
const imageActionLabels = { ...FIELD_ACTION_LABELS, view: '查看缩略图', switch: '切换品书图与摊位图' } as const;
const mapBoothPrefixLabels = { template: '跟随地图模板', show: '显示前缀', hide: '隐藏前缀' } as const;
const swipeModeLabels = { icons: '快捷操作', defer: '滞后时间', none: '无动作' } as const;
const timeStepLabels: Record<FieldTimeStep, string> = { 5: '5 分钟', 10: '10 分钟', 15: '15 分钟' };
const purchaseSyncLabels = { 15: '15 秒', 30: '30 秒', 60: '1 分钟', 120: '2 分钟', 300: '5 分钟' } as const;
const gestureNames = { single: '单击', double: '双击', hold: '长按' } as const;
const mapColorKeys = Object.keys(FIELD_MAP_COLORS) as FieldMapColor[];

export type SettingsExitKind = 'back' | 'close' | 'navigate';
export type SettingsExitGuard = (continueExit: () => void, kind: SettingsExitKind) => boolean;

type Props = {
  preferences: FieldPreferencesValue;
  onChange: (next: FieldPreferencesValue | ((prev: FieldPreferencesValue) => FieldPreferencesValue)) => void;
  routeArrowStyle: FieldRouteArrowStyle;
  onRouteArrowStyleChange: (next: FieldRouteArrowStyle) => void;
  client: SupabaseClient;
  userId: string;
  markDraftScopeKey?: string;
  markCommands: FieldMarkCommandController;
  imagePreload: ReturnType<typeof useFieldImagePreload>;
  subpage: FieldSettingsSubpage | null;
  onSubpageChange: (next: FieldSettingsSubpage | null) => void;
  onMarkDirtyChange?: (dirty: boolean) => void;
  onMarkSavingChange?: (saving: boolean) => void;
  markExitGuardRef: MutableRefObject<SettingsExitGuard | null>;
  navigation?: RefObject<HTMLElement | null>;
};

export default function FieldSettingsPanel(props: Props) {
  const { subpage, onSubpageChange, markExitGuardRef } = props;
  const pushController = useFieldPushSettings(props.client, props.userId);
  const root = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);

  function openSubpage(next: FieldSettingsSubpage, opener: HTMLButtonElement | null) {
    openerRef.current = opener;
    onSubpageChange(next);
  }

  function closeSubpage() {
    onSubpageChange(null);
    return true;
  }

  const stackedBeforeClose = subpage === 'mark-commands'
    ? () => markExitGuardRef.current?.(() => onSubpageChange(null), 'close') ?? true
    : undefined;

  return (
    <div ref={root} className="field-settings-root" data-settings-subpage={subpage ?? 'overview'}>
      <OverviewPanel {...props} pushController={pushController} onOpenSubpage={openSubpage} />
      {subpage !== null && <FieldSheet stacked settingsList
        title={FIELD_SETTINGS_SUBPAGE_TITLES[subpage]}
        label="现场设置"
        closeLabel={`关闭${FIELD_SETTINGS_SUBPAGE_TITLES[subpage]}，返回现场设置`}
        restoreTo={openerRef.current}
        navigation={props.navigation}
        dragBody
        beforeClose={stackedBeforeClose}
        close={closeSubpage}>
        {subpage === 'nav-device' && <NavDeviceSubpage {...props} />}
        {subpage === 'task-card' && <TaskCardSubpage {...props} />}
        {subpage === 'detail-order' && <DetailOrderSubpage {...props} />}
        {subpage === 'deferral' && <DeferralSubpage {...props} />}
        {subpage === 'map-display' && <MapDisplaySubpage {...props} />}
        {subpage === 'map-highlights' && <MapHighlightsSubpage {...props} />}
        {subpage === 'route-style' && <RouteStyleSubpage {...props} />}
        {subpage === 'mark-commands' && <MarkCommandsSubpage {...props} />}
      </FieldSheet>}
    </div>
  );
}

// ---------- Shared helpers ----------

function SectionCard({ title, children }: { title: string; children: ReactNode }) {
  return <section className="field-settings-card" aria-label={title}>
    <header className="field-settings-card-title">{title}</header>
    <div className="field-settings-card-body">{children}</div>
  </section>;
}

function DrillRow({ id, title, summary, extra, onClick }: {
  id: FieldSettingsSubpage; title: string; summary: string; extra?: ReactNode;
  onClick: (opener: HTMLButtonElement) => void;
}) {
  return <button type="button" className="field-settings-drill" data-settings-drill={id}
    onClick={event => onClick(event.currentTarget)}>
    <span className="field-settings-drill-title">{title}</span>
    <span className="field-settings-drill-summary">{extra}{summary}</span>
    <ChevronRight size={18} aria-hidden="true" />
  </button>;
}

function PillToggle({ label, checked, disabled, onChange }: {
  label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void;
}) {
  return <label className="field-settings-toggle">
    <span>{label}</span>
    <input type="checkbox" role="switch" checked={checked} disabled={disabled}
      onChange={event => onChange(event.currentTarget.checked)} />
  </label>;
}

function SegmentedRow<Value extends string>({ label, value, options, labels, onChange, disabled }: {
  label: string;
  value: Value;
  options: readonly Value[];
  labels: Record<Value, string>;
  onChange: (next: Value) => void;
  disabled?: boolean;
}) {
  return <div className="field-settings-segmented-row">
    <span className="field-settings-label">{label}</span>
    <SegmentedControl<Value> aria-label={label} value={value} onValueChange={onChange}
      fullWidth size="sm" scene="expressive" disabled={disabled}>
      {options.map(option => <SegmentedControlItem key={option} value={option}>{labels[option]}</SegmentedControlItem>)}
    </SegmentedControl>
  </div>;
}

type ChoiceGroup<V> = { label: string; choices: readonly V[] };

function ChoiceSelect<V extends string>({ label, value, options, labels, group, onChange }: {
  label: string; value: V; options: readonly V[]; labels: Record<V, string>;
  group?: ChoiceGroup<V>; onChange: (next: V) => void;
}) {
  return <label className="field-settings-choice">
    <span>{label}</span>
    <select value={value} onChange={event => {
      const next = options.find(opt => opt === event.currentTarget.value);
      if (next !== undefined) onChange(next);
    }}>
      {group ? <>
        {options.filter(opt => !group.choices.includes(opt)).map(opt =>
          <option key={opt} value={opt}>{labels[opt]}</option>)}
        <optgroup label={group.label}>
          {group.choices.map(opt => <option key={opt} value={opt}>{labels[opt]}</option>)}
        </optgroup>
      </> : options.map(opt => <option key={opt} value={opt}>{labels[opt]}</option>)}
    </select>
  </label>;
}

function ResetFooter({ label = '恢复默认', disabled, onClick }: {
  label?: string; disabled?: boolean; onClick: () => void;
}) {
  return <div className="field-settings-reset-footer">
    <button type="button" className="secondary" disabled={disabled} onClick={onClick}>{label}</button>
  </div>;
}

// ---------- L1 Overview ----------

function OverviewPanel({ preferences, onChange, routeArrowStyle, client, userId, markCommands, imagePreload, pushController, onOpenSubpage }: Props & {
  pushController: FieldPushController;
  onOpenSubpage: (next: FieldSettingsSubpage, opener: HTMLButtonElement) => void;
}) {
  const navSummary = summarizeNavDevice(preferences);
  const taskSummary = summarizeTaskCard(preferences.normal, preferences.deferral.enabled);
  const detailSummary = summarizeDetailSections(preferences);
  const deferralSummary = summarizeDeferral(preferences);
  const mapDisplaySummary = summarizeMapDisplay(preferences.map);
  const mapHighlightsSummary = summarizeMapHighlights(preferences.map);
  const routeStyleSummary = summarizeRouteArrowStyle(routeArrowStyle);
  const personalCount = markCommands.snapshot ? markCommands.snapshot.personal.items.length : null;
  const sharedCount = markCommands.snapshot?.canManage ? markCommands.snapshot.shared.items.length : null;
  const markSummary = summarizeMarkCommands(personalCount, sharedCount, Boolean(markCommands.error));

  return <div className="field-settings-overview">
    <SectionCard title="外观与导航">
      <AppearanceQuickStrip />
      <DrillRow id="nav-device" title="底部菜单与设备操作" summary={navSummary} onClick={opener => onOpenSubpage('nav-device', opener)} />
    </SectionCard>
    <SectionCard title="任务与列表">
      <PillToggle label="启用滞后" checked={preferences.deferral.enabled}
        onChange={enabled => onChange(v => ({ ...v, deferral: { ...v.deferral, enabled } }))} />
      <PillToggle label="显示对照「展示 / 编辑」切换按钮" checked={preferences.showComparisonLayoutToggle}
        onChange={showComparisonLayoutToggle => onChange(v => ({ ...v, showComparisonLayoutToggle }))} />
      <p className="field-settings-hint">关闭后仍可长按对照摘要列，或在「对照」页长按底部已选中的「对照」按钮（约 0.4 秒），在展示态与编辑态之间切换。</p>
      <DrillRow id="task-card" title="任务卡片与手势" summary={taskSummary} onClick={opener => onOpenSubpage('task-card', opener)} />
      <DrillRow id="detail-order" title="详情区块顺序" summary={detailSummary} onClick={opener => onOpenSubpage('detail-order', opener)} />
      <DrillRow id="deferral" title="滞后提醒设置" summary={deferralSummary} onClick={opener => onOpenSubpage('deferral', opener)} />
    </SectionCard>
    <SectionCard title="地图与标记">
      <PillToggle label="显示地图缩放按钮（＋／－）" checked={preferences.map.showZoomButtons}
        onChange={showZoomButtons => onChange(v => ({ ...v, map: { ...v.map, showZoomButtons } }))} />
      <DrillRow id="map-display" title="地图显示与手势" summary={mapDisplaySummary} onClick={opener => onOpenSubpage('map-display', opener)} />
      <DrillRow id="map-highlights" title="高亮颜色与优先级" summary={`${mapHighlightsSummary.count} 项启用`}
        extra={<span className="field-settings-swatch-row" aria-hidden="true">{mapHighlightsSummary.swatches.map((s, idx) =>
          <i key={idx} style={{ backgroundColor: s.color }} title={s.label} />)}</span>}
        onClick={opener => onOpenSubpage('map-highlights', opener)} />
      <DrillRow id="route-style" title="默认路线样式" summary={routeStyleSummary}
        extra={<span className="field-settings-swatch-row" aria-hidden="true">
          {routeArrowStyle.startCap !== 'none' && routeArrowStyle.startCapColor &&
            <i style={{ backgroundColor: routeArrowStyle.startCapColor }}
              title={`起点颜色：${fieldRouteArrowColorLabel(routeArrowStyle.startCapColor)}`} />}
          <i style={{ backgroundColor: routeArrowStyle.color }}
            title={`路线颜色：${fieldRouteArrowColorLabel(routeArrowStyle.color)}`} />
          {routeArrowStyle.arrowHead !== 'none' && routeArrowStyle.arrowHeadColor &&
            <i style={{ backgroundColor: routeArrowStyle.arrowHeadColor }}
              title={`终点颜色：${fieldRouteArrowColorLabel(routeArrowStyle.arrowHeadColor)}`} />}
        </span>}
        onClick={opener => onOpenSubpage('route-style', opener)} />
      <DrillRow id="mark-commands" title="标记快捷指令" summary={markSummary} onClick={opener => onOpenSubpage('mark-commands', opener)} />
    </SectionCard>
    <SectionCard title="通知与数据">
      <div className="field-settings-embedded"><FieldPushSettings client={client} userId={userId} controller={pushController} /></div>
      <SegmentedRow<string>
        label="购买记录同步间隔"
        value={String(preferences.purchaseSyncSeconds)}
        options={FIELD_PURCHASE_SYNC_SECONDS.map(String)}
        labels={Object.fromEntries(FIELD_PURCHASE_SYNC_SECONDS.map(s => [String(s), purchaseSyncLabels[s]]))}
        onChange={value => {
          const next = FIELD_PURCHASE_SYNC_SECONDS.find(s => String(s) === value);
          if (next !== undefined) onChange(v => ({ ...v, purchaseSyncSeconds: next }));
        }}
      />
      <p className="field-settings-hint">保存时立即尝试同步。页面在前台且有待同步记录时，按此间隔重试。</p>
      <div className="field-settings-embedded"><FieldImagePreload {...imagePreload} /></div>
    </SectionCard>
    <p className="field-settings-version">ソクバイ v{appVersion}</p>
  </div>;
}

function AppearanceQuickStrip() {
  const { theme, mode, resolvedMode, setTheme, setMode } = useAppearance();
  return <div className="field-settings-appearance">
    <RadioGroup<AppearanceTheme>
      aria-label="动态主题色"
      value={theme}
      onValueChange={next => { if (isAppearanceTheme(next)) setTheme(next); }}
      className="field-settings-themes"
    >
      {APPEARANCE_THEMES.map(option => {
        const meta = APPEARANCE_THEME_META[option];
        return <Radio.Root<AppearanceTheme> key={option} value={option} aria-label={`${meta.label}（${meta.note}）`}
          className="field-settings-theme">
          <span className="field-settings-theme-swatch" style={{ backgroundColor: `var(${meta.swatchVar})` }} aria-hidden="true" />
          <span className="field-settings-theme-label">{meta.label}</span>
          <Radio.Indicator className="field-settings-theme-check"><Check size={13} aria-hidden="true" /></Radio.Indicator>
        </Radio.Root>;
      })}
    </RadioGroup>
    <div className="field-settings-mode-row">
      <SegmentedControl<AppearanceMode> aria-label="色彩模式" value={mode} onValueChange={setMode}
        fullWidth size="sm" scene="expressive">
        {(['light', 'dark', 'system'] as const).map(option =>
          <SegmentedControlItem key={option} value={option}>{APPEARANCE_MODE_META[option].shortLabel}</SegmentedControlItem>)}
      </SegmentedControl>
      {mode === 'system' && <span className="field-settings-hint">当前：{resolvedMode === 'dark' ? '深色' : '浅色'}</span>}
    </div>
  </div>;
}

// ---------- Subpage: Nav + Device ----------

function NavDeviceSubpage({ preferences, onChange }: Props) {
  const defaults = useMemo(() => defaultFieldPreferences(), []);
  const isDefault = JSON.stringify([preferences.nav, preferences.rotate, preferences.shake])
    === JSON.stringify([defaults.nav, defaults.rotate, defaults.shake]);
  function resetToDefault() {
    onChange(v => ({ ...v, nav: defaults.nav.map(entry => ({ ...entry })), rotate: defaults.rotate, shake: defaults.shake }));
  }
  function setNav(next: FieldPreferencesValue['nav']) {
    onChange(v => ({ ...v, nav: next,
      deferral: next.some(row => row.tab === v.deferral.trigger.tab && row.visible) ? v.deferral
        : { ...v.deferral, trigger: { ...v.deferral.trigger, tab: 'tasks' } } }));
  }
  return <div className="field-settings-subpage">
    <SectionCard title="底部菜单">
      <p className="field-settings-hint">拖动左侧手柄调整顺序，右侧开关控制该选项卡是否显示。</p>
      <FieldReorderList<{ tab: FieldTab; visible: boolean }>
        items={preferences.nav}
        ariaLabel="底部菜单"
        getKey={item => item.tab}
        getLabel={item => FIELD_TAB_LABELS[item.tab]}
        onReorder={setNav}
        renderRow={(item, _index, { gripProps, moveUp, moveDown, isFirst, isLast }) => <>
          <button {...gripProps} className="field-reorder-grip">
            <GripVertical size={16} aria-hidden="true" />
          </button>
          <span className="field-reorder-label">{FIELD_TAB_LABELS[item.tab]}</span>
          <label className="field-reorder-visibility">
            <input type="checkbox" role="switch" aria-label={'显示' + FIELD_TAB_LABELS[item.tab]}
              checked={item.visible} disabled={requiredFieldTab(item.tab)}
              onChange={event => {
                const visible = event.currentTarget.checked;
                setNav(preferences.nav.map(row => row.tab === item.tab ? { ...row, visible } : row));
              }} />
          </label>
          <button type="button" className="field-icon-button" aria-label={`${FIELD_TAB_LABELS[item.tab]}上移`}
            disabled={isFirst} onClick={moveUp}><ArrowUp size={16} /></button>
          <button type="button" className="field-icon-button" aria-label={`${FIELD_TAB_LABELS[item.tab]}下移`}
            disabled={isLast} onClick={moveDown}><ArrowDown size={16} /></button>
        </>}
      />
    </SectionCard>
    <SectionCard title="设备操作">
      <PillToggle label="旋转设备时切换地图和待办" checked={preferences.rotate}
        onChange={rotate => onChange(v => ({ ...v, rotate }))} />
      <PillToggle label="启用摇动设备" checked={preferences.shake}
        onChange={shake => onChange(v => ({ ...v, shake }))} />
      <p className="field-settings-hint">摇动快捷操作待设置。</p>
    </SectionCard>
    <ResetFooter disabled={isDefault} onClick={resetToDefault} />
  </div>;
}

// ---------- Subpage: Task Card ----------

type TaskRegion = 'layout' | 'checkbox' | 'image' | 'body' | 'swipe';

function TaskCardSubpage({ preferences, onChange }: Props) {
  const [list, setList] = useState<'normal' | 'deferred'>('normal');
  const task = preferences[list];
  const [region, setRegion] = useState<TaskRegion>('layout');

  const regions: { id: TaskRegion; label: string }[] = useMemo(() => {
    const items: { id: TaskRegion; label: string }[] = [{ id: 'layout', label: '布局' }];
    if (task.controls === 'both' || task.controls === 'checkbox') items.push({ id: 'checkbox', label: '勾选框' });
    if (task.controls === 'both' || task.controls === 'image') items.push({ id: 'image', label: '缩略图' });
    items.push({ id: 'body', label: '主体' }, { id: 'swipe', label: '滑动' });
    return items;
  }, [task.controls]);

  useEffect(() => {
    if (!regions.some(r => r.id === region)) setRegion('layout');
  }, [regions, region]);

  const defaults = useMemo(() => defaultFieldPreferences()[list], [list]);
  const isDefault = JSON.stringify(task) === JSON.stringify(defaults);
  function applyTask(next: FieldTaskPreferences) {
    onChange(v => ({ ...v, [list]: next }));
  }
  function resetTask() { applyTask(defaults); }

  const activePreset = detectFieldTaskPreset(task);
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
    setRegion(target.id);
    tablistRef.current?.querySelector<HTMLButtonElement>(`#${CSS.escape(`${tabIdPrefix}-tab-${target.id}`)}`)?.focus();
  }

  return <div className="field-settings-subpage field-settings-task-subpage">
    <div className="field-settings-list-toggle">
      <SegmentedControl<'normal' | 'deferred'> aria-label="任务列表" value={list} onValueChange={setList} fullWidth size="sm" scene="expressive">
        <SegmentedControlItem value="normal">待办</SegmentedControlItem>
        <SegmentedControlItem value="deferred">滞后</SegmentedControlItem>
      </SegmentedControl>
    </div>
    <div className="field-settings-preset-strip" role="group" aria-label="一键方案">
      {FIELD_TASK_PRESETS.map(preset => <button key={preset.id} type="button"
        className="field-settings-preset" aria-pressed={activePreset === preset.id}
        onClick={() => applyTask(preset.task)}>
        <strong>{preset.label}</strong>
        <small>{preset.caption}</small>
      </button>)}
    </div>

    <TaskCardPreview task={task} deferralEnabled={preferences.deferral.enabled} region={region} onRegion={setRegion} />

    <div ref={tablistRef} className="field-settings-chip-tabs" role="tablist" aria-label="卡片区域">
      {regions.map((r, index) => <button key={r.id} id={`${tabIdPrefix}-tab-${r.id}`} type="button" role="tab"
        aria-selected={region === r.id} aria-controls={`${tabIdPrefix}-panel`}
        tabIndex={region === r.id ? 0 : -1}
        className="field-settings-chip"
        onClick={() => setRegion(r.id)}
        onKeyDown={event => handleRegionKeyDown(event, index)}>{r.label}</button>)}
    </div>

    <div id={`${tabIdPrefix}-panel`} role="tabpanel" aria-labelledby={`${tabIdPrefix}-tab-${region}`} className="field-settings-card">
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
  const checkboxLeft = showCheckbox && task.checkSide === 'left';
  const checkboxRight = showCheckbox && task.checkSide === 'right';
  const thumbLeft = showThumb && task.imageSide === 'left';
  const thumbRight = showThumb && task.imageSide === 'right';

  function focusRegion(target: TaskRegion) {
    onRegion(target);
  }

  const swipeLabel = (side: FieldSide) => effectiveSwipePreviewLabel(task.swipe[side], deferralEnabled);
  const swipeActive = (side: FieldSide) => isEffectiveSwipeActive(task.swipe[side], deferralEnabled);

  return <div className="field-settings-card-preview" aria-label="任务卡片预览">
    <div className="field-settings-preview-row">
      {checkboxLeft && <PreviewCheckbox active={region === 'checkbox'} onClick={() => focusRegion('checkbox')} side="left" />}
      {thumbLeft && <PreviewThumb active={region === 'image'} onClick={() => focusRegion('image')} thumbnail={task.thumbnail} />}
      <button type="button" className="field-settings-preview-body" aria-pressed={region === 'body'}
        onClick={() => focusRegion('body')}>
        <strong>东A-12a · 样本社团</strong>
        <span>新刊套装 ×2 · 徽章 ×1</span>
        <em>合计 ¥2,500</em>
      </button>
      {thumbRight && <PreviewThumb active={region === 'image'} onClick={() => focusRegion('image')} thumbnail={task.thumbnail} />}
      {checkboxRight && <PreviewCheckbox active={region === 'checkbox'} onClick={() => focusRegion('checkbox')} side="right" />}
      {task.showMoreActions && <span className="field-settings-preview-more" aria-hidden="true"><MoreHorizontal size={14} /></span>}
    </div>
    <div className="field-settings-preview-swipes">
      <button type="button" className="field-settings-preview-swipe left" aria-pressed={region === 'swipe'}
        data-inactive={!swipeActive('left') || undefined}
        onClick={() => focusRegion('swipe')}>← {swipeLabel('left')}</button>
      <button type="button" className="field-settings-preview-swipe right" aria-pressed={region === 'swipe'}
        data-inactive={!swipeActive('right') || undefined}
        onClick={() => focusRegion('swipe')}>{swipeLabel('right')} →</button>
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
  const Icon = thumbnail === 'map' ? MapPin : ImageIcon;
  return <button type="button" className="field-settings-preview-thumb" aria-pressed={active}
    aria-label={`缩略图：${thumbnailLabels[thumbnail]}`} onClick={onClick}>
    <Icon size={14} aria-hidden="true" />
    <small>{thumbnailLabels[thumbnail]}</small>
  </button>;
}

function TaskLayoutRegion({ task, onChange }: { task: FieldTaskPreferences; onChange: (next: FieldTaskPreferences) => void }) {
  const showCheckbox = task.controls === 'both' || task.controls === 'checkbox';
  const showThumb = task.controls === 'both' || task.controls === 'image';
  return <>
    <RadioGroup<FieldTaskPreferences['controls']>
      aria-label="卡片显示"
      value={task.controls}
      onValueChange={next => {
        if (FIELD_TASK_CONTROLS.includes(next)) onChange({ ...task, controls: next });
      }}
      className="field-settings-chip-grid"
    >
      {FIELD_TASK_CONTROLS.map(option => <Radio.Root<FieldTaskPreferences['controls']>
        key={option} value={option} className="field-settings-chip">
        {controlLabels[option]}
      </Radio.Root>)}
    </RadioGroup>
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
  return <>
    <p className="field-settings-hint">单击打开任务详情。</p>
    <div className="field-settings-choice-grid">
      {(['double', 'hold'] as const).map(gesture => <ChoiceSelect<FieldTaskPreferences['body']['double']>
        key={gesture} label={gestureNames[gesture]} value={task.body[gesture]}
        options={FIELD_BODY_ACTIONS} labels={FIELD_ACTION_LABELS}
        group={{ label: '勾选操作', choices: FIELD_PURCHASE_CHECKBOX_ACTIONS }}
        onChange={action => onChange({ ...task, body: { ...task.body, [gesture]: action } })} />)}
    </div>
  </>;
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
      const modeOptions = deferralEnabled || swipe.mode === 'defer'
        ? ['icons', 'defer', 'none'] as const : ['icons', 'none'] as const;
      return <div key={side} className="field-settings-swipe-card">
        <strong>{side === 'left' ? '左滑操作' : '右滑操作'}</strong>
        <SegmentedRow<typeof swipe.mode> label="滑动后显示" value={swipe.mode}
          options={modeOptions as readonly typeof swipe.mode[]} labels={swipeModeLabels}
          onChange={mode => changeMode(side, mode)} />
        {swipe.mode === 'icons' && <>
          <p className="field-settings-hint">快捷操作（已选 {swipe.actions.length}/3，按选取顺序显示）</p>
          <div className="field-settings-chip-grid">
            {FIELD_SHORTCUT_ACTIONS.map(action => {
              const order = swipe.actions.indexOf(action);
              const selected = order >= 0;
              return <button key={action} type="button" className="field-settings-chip"
                aria-pressed={selected} disabled={!selected && swipe.actions.length >= 3}
                onClick={() => toggleShortcut(side, action, !selected)}>
                {selected && <span className="field-settings-chip-badge" aria-hidden="true">{order + 1}</span>}
                {FIELD_ACTION_LABELS[action]}
              </button>;
            })}
          </div>
          <p className="field-settings-hint">提示：若单侧仅保留 1 个快捷操作，滑动松手后将直接执行该操作，无需额外点击按钮。</p>
        </>}
        {swipe.mode === 'defer' && <p className="field-settings-hint">
          {deferralEnabled ? '提醒和购买勾选框可在「滞后设置」中调整。' : '启用滞后后，此滑动方向将显示时间轮。'}
        </p>}
      </div>;
    })}
  </>;
}

// ---------- Subpage: Detail Order ----------

function DetailOrderSubpage({ preferences, onChange }: Props) {
  const defaults = useMemo(() => defaultFieldPreferences(), []);
  const isDefault = JSON.stringify([preferences.detailOrder, preferences.hiddenDetailSections])
    === JSON.stringify([defaults.detailOrder, defaults.hiddenDetailSections]);
  return <div className="field-settings-subpage">
    <SectionCard title="任务详情区块顺序">
      <p className="field-settings-hint">拖动左侧手柄调整顺序，右侧开关控制该区块是否显示。</p>
      <DetailOrderSetting value={preferences.detailOrder} hidden={preferences.hiddenDetailSections}
        onChange={detailOrder => onChange(v => ({ ...v, detailOrder }))}
        onVisibilityChange={(id, visible) => onChange(v => ({ ...v,
          hiddenDetailSections: visible ? v.hiddenDetailSections.filter(s => s !== id) : [...v.hiddenDetailSections, id] }))} />
    </SectionCard>
    <ResetFooter disabled={isDefault}
      onClick={() => onChange(v => ({ ...v, detailOrder: [...defaults.detailOrder], hiddenDetailSections: [...defaults.hiddenDetailSections] }))} />
  </div>;
}

// ---------- Subpage: Deferral ----------

function DeferralSubpage({ preferences, onChange }: Props) {
  const defaults = useMemo(() => defaultFieldPreferences().deferral, []);
  const { deferral } = preferences;
  const visibleTabs = preferences.nav.filter(row => row.visible).map(row => row.tab);
  const isDefault = JSON.stringify(deferral) === JSON.stringify(defaults);

  function update(partial: Partial<typeof deferral>) {
    onChange(v => ({ ...v, deferral: { ...v.deferral, ...partial } }));
  }

  return <div className="field-settings-subpage">
    <SectionCard title="滞后提醒">
      <PillToggle label="启用滞后" checked={deferral.enabled} onChange={enabled => update({ enabled })} />
      {deferral.enabled && <>
        <SegmentedRow<FieldTab>
          label="打开与退出滞后列表的按钮"
          value={deferral.trigger.tab}
          options={visibleTabs}
          labels={FIELD_TAB_LABELS}
          onChange={tab => update({ trigger: { tab, gesture: tab === 'map' ? 'hold' : deferral.trigger.gesture } })}
        />
        <SegmentedRow<'double' | 'hold'>
          label="打开与退出方式"
          value={deferral.trigger.gesture}
          options={deferral.trigger.tab === 'map' ? ['hold'] : ['hold', 'double']}
          labels={{ hold: '长按', double: '双击' }}
          disabled={deferral.trigger.tab === 'map'}
          onChange={gesture => update({ trigger: { ...deferral.trigger, gesture } })}
        />
        {deferral.trigger.tab === 'map' && <p className="field-settings-hint">地图标签页仅支持长按触发。</p>}
        <SegmentedRow<string>
          label="时间刻度"
          value={String(deferral.timeStep)}
          options={['5', '10', '15']}
          labels={{ 5: '5 分钟', 10: '10 分钟', 15: '15 分钟' } as Record<string, string>}
          onChange={value => {
            const next = Number(value) as FieldTimeStep;
            update({ timeStep: next, defaultTime: alignFieldClock(deferral.defaultTime, next) });
          }}
        />
        <div className="field-settings-wheel-card">
          <div>
            <span className="field-settings-label">默认时间</span>
            <FieldTimeWheel value={deferral.defaultTime} step={deferral.timeStep} onChange={defaultTime => update({ defaultTime })} />
          </div>
          <div>
            <Wheel label="提前提醒" items={FIELD_REMINDER_MINUTES.map(minute => minute === 0 ? '准时' : `${minute} 分钟`)}
              index={FIELD_REMINDER_MINUTES.findIndex(minute => minute === deferral.leadMinutes)}
              onChange={index => update({ leadMinutes: FIELD_REMINDER_MINUTES[index] })} />
          </div>
        </div>
        <label className="field-settings-choice field-settings-reminder">
          <span>提醒文案</span>
          <textarea rows={2} maxLength={240} value={deferral.reminderTemplate}
            onChange={event => update({ reminderTemplate: event.currentTarget.value })} />
        </label>
        <div className="field-settings-variables" aria-label="插入提醒变量">
          {([['{booth}', '摊位'], ['{time}', '滞后时间'], ['{lead}', '提前分钟数']] as const).map(([variable, label]) =>
            <button type="button" key={variable} className="field-settings-variable"
              disabled={deferral.reminderTemplate.length + variable.length > 240}
              onClick={() => update({ reminderTemplate: deferral.reminderTemplate + variable })}>{label}</button>)}
        </div>
      </>}
    </SectionCard>
    <ResetFooter disabled={isDefault} onClick={() => onChange(v => ({ ...v,
      deferral: { ...defaults, reminderTemplate: DEFAULT_FIELD_REMINDER } }))} />
  </div>;
}

// ---------- Subpage: Map Display ----------

function PercentageSlider({ label, value, min = 0, max = 100, defaultValue, onChange }: {
  label: string; value: number; min?: number; max?: number; defaultValue?: number; onChange: (next: number) => void;
}) {
  const id = useId();
  return <div className="field-settings-percentage">
    <label htmlFor={id}>{label}</label>
    <span aria-hidden="true">{value}%</span>
    <input id={id} type="range" aria-label={label} aria-valuetext={`${value}%`}
      min={min} max={max} step={1} value={value}
      onChange={event => onChange(Number(event.currentTarget.value))} />
    {defaultValue !== undefined && <button type="button" className="text-button" disabled={value === defaultValue}
      aria-label={`恢复默认（${label} ${defaultValue}%）`} onClick={() => onChange(defaultValue)}>恢复默认</button>}
  </div>;
}

function MapDisplaySubpage({ preferences, onChange }: Props) {
  const defaults = useMemo(() => defaultFieldMapPreferences(), []);
  const map = preferences.map;
  const isDefault = map.mapSheetMiddlePercent === defaults.mapSheetMiddlePercent
    && map.backgroundOpacity === defaults.backgroundOpacity
    && map.showZoomButtons === defaults.showZoomButtons
    && map.boothPrefix === defaults.boothPrefix
    && map.mapControlsCorner === defaults.mapControlsCorner
    && map.routeNavLowCorner === defaults.routeNavLowCorner
    && map.routeNavMiddlePlacement === defaults.routeNavMiddlePlacement
    && map.gestures.double === defaults.gestures.double && map.gestures.hold === defaults.gestures.hold;

  function updateMap(partial: Partial<FieldMapPreferences>) {
    onChange(v => ({ ...v, map: { ...v.map, ...partial } }));
  }

  return <div className="field-settings-subpage">
    <SectionCard title="地图显示">
      <PercentageSlider label="详情抽屉中档高度" value={map.mapSheetMiddlePercent}
        min={FIELD_MAP_SHEET_MIDDLE_PERCENT.min} max={FIELD_MAP_SHEET_MIDDLE_PERCENT.max}
        defaultValue={FIELD_MAP_SHEET_MIDDLE_PERCENT.default}
        onChange={mapSheetMiddlePercent => updateMap({ mapSheetMiddlePercent })} />
      <div className="field-settings-sheet-preview" aria-hidden="true" style={{ '--map-middle': `${map.mapSheetMiddlePercent}%` } as CSSProperties}>
        <span className="map-area" />
        <span className="drawer-area" />
      </div>
      <PercentageSlider label="地图底图不透明度" value={map.backgroundOpacity}
        onChange={backgroundOpacity => updateMap({ backgroundOpacity })} />
      <PillToggle label="显示地图缩放按钮（＋／－）" checked={map.showZoomButtons}
        onChange={showZoomButtons => updateMap({ showZoomButtons })} />
      <SegmentedRow<FieldMapPreferences['boothPrefix']>
        label="摊位编号前缀"
        value={map.boothPrefix}
        options={FIELD_MAP_BOOTH_PREFIX_OPTIONS}
        labels={mapBoothPrefixLabels}
        onChange={boothPrefix => updateMap({ boothPrefix })}
      />
    </SectionCard>
    <SectionCard title="浮动按钮位置">
      <SegmentedRow<FieldMapCorner>
        label="＋／－／定位 按钮组位置"
        value={map.mapControlsCorner}
        options={FIELD_MAP_CORNERS}
        labels={FIELD_MAP_CORNER_LABELS}
        onChange={mapControlsCorner => updateMap({ mapControlsCorner })}
      />
      <div className="field-settings-subblock">
        <strong>摊位切换按钮组</strong>
        <SegmentedRow<FieldMapCorner>
          label="低档"
          value={map.routeNavLowCorner}
          options={FIELD_MAP_CORNERS}
          labels={FIELD_MAP_CORNER_LABELS}
          onChange={routeNavLowCorner => updateMap({ routeNavLowCorner })}
        />
        <p className="field-settings-hint">低档与收起抽屉时于地图角落以纯箭头显示，与定位组同角时紧贴其侧并排。</p>
        <div className="field-settings-subblock-divider">
          <span className="field-settings-label">中档</span>
          <PillToggle
            label="在任务详情抽屉中显示"
            checked={map.routeNavMiddlePlacement === 'sheet'}
            onChange={next => updateMap({ routeNavMiddlePlacement: next ? 'sheet' : map.routeNavLowCorner })}
          />
          {map.routeNavMiddlePlacement !== 'sheet' && <SegmentedRow<FieldMapCorner>
            label="中档地图角落"
            value={map.routeNavMiddlePlacement}
            options={FIELD_MAP_CORNERS}
            labels={FIELD_MAP_CORNER_LABELS}
            onChange={routeNavMiddlePlacement => updateMap({ routeNavMiddlePlacement })}
          />}
          <p className="field-settings-hint">{map.routeNavMiddlePlacement === 'sheet'
            ? '随详情抽屉顶部显示；关闭后移至地图角落并隐藏抽屉顶部路线操作行。'
            : '移出抽屉后以纯箭头浮于地图角落，同步隐藏抽屉顶部路线操作行以释放高度。'}</p>
        </div>
      </div>
    </SectionCard>
    <SectionCard title="摊位格子操作">
      <p className="field-settings-hint">单击打开任务详情。</p>
      <div className="field-settings-choice-grid">
        {(['double', 'hold'] as const).map(gesture => <ChoiceSelect
          key={gesture} label={gestureNames[gesture]} value={map.gestures[gesture]}
          options={FIELD_MAP_BOOTH_ACTIONS} labels={FIELD_MAP_ACTION_LABELS}
          group={{ label: '标记', choices: FIELD_MAP_MARK_ACTIONS }}
          onChange={action => updateMap({ gestures: { ...map.gestures, [gesture]: action } })} />)}
      </div>
    </SectionCard>
    <ResetFooter disabled={isDefault} onClick={() => onChange(v => ({ ...v, map: { ...v.map,
      mapSheetMiddlePercent: defaults.mapSheetMiddlePercent, backgroundOpacity: defaults.backgroundOpacity,
      showZoomButtons: defaults.showZoomButtons, boothPrefix: defaults.boothPrefix,
      mapControlsCorner: defaults.mapControlsCorner,
      routeNavLowCorner: defaults.routeNavLowCorner,
      routeNavMiddlePlacement: defaults.routeNavMiddlePlacement,
      gestures: { ...defaults.gestures } } }))} />
  </div>;
}

// ---------- Subpage: Map Highlights ----------

function MapHighlightsSubpage({ preferences, onChange }: Props) {
  const defaults = useMemo(() => defaultFieldMapPreferences(), []);
  const [openRule, setOpenRule] = useState<string | null>(null);
  const highlights = preferences.map.highlights;
  const isDefault = JSON.stringify(highlights) === JSON.stringify(defaults.highlights);

  function updateHighlights(next: FieldMapHighlightSetting[]) {
    onChange(v => ({ ...v, map: { ...v.map, highlights: next } }));
  }
  function updateHighlight(rule: FieldMapHighlightSetting['rule'], partial: Partial<FieldMapHighlightSetting>) {
    updateHighlights(highlights.map(entry => entry.rule === rule ? { ...entry, ...partial } : entry));
  }

  return <div className="field-settings-subpage">
    <SectionCard title="高亮颜色与优先级">
      <p className="field-settings-hint">越靠上优先级越高。点击条目可调整高亮色与不透明度，设为 0% 即关闭。</p>
      <FieldReorderList<FieldMapHighlightSetting>
        items={highlights}
        ariaLabel="高亮优先级"
        className="field-settings-highlights-list"
        getKey={item => item.rule}
        getLabel={item => FIELD_MAP_HIGHLIGHT_LABELS[item.rule]}
        onDragStart={() => setOpenRule(null)}
        onReorder={updateHighlights}
        renderRow={(item, _index, { gripProps, moveUp, moveDown, isFirst, isLast }) => <>
          <button {...gripProps} className="field-reorder-grip">
            <GripVertical size={16} aria-hidden="true" />
          </button>
          <button type="button" className="field-settings-highlight-main"
            aria-expanded={openRule === item.rule}
            onClick={() => setOpenRule(openRule === item.rule ? null : item.rule)}>
            <span className="field-settings-highlight-swatch" aria-hidden="true">
              <i style={{ backgroundColor: FIELD_MAP_COLORS[item.color].hex, opacity: item.opacity / 100 }} />
            </span>
            <span className="field-settings-highlight-label">{FIELD_MAP_HIGHLIGHT_LABELS[item.rule]}</span>
            <small>{item.opacity === 0 ? '已关闭' : `${item.opacity}%`}</small>
            <ChevronRight size={16} aria-hidden="true" />
          </button>
          <button type="button" className="field-icon-button" aria-label={`${FIELD_MAP_HIGHLIGHT_LABELS[item.rule]}上移`}
            disabled={isFirst} onClick={moveUp}><ArrowUp size={14} /></button>
          <button type="button" className="field-icon-button" aria-label={`${FIELD_MAP_HIGHLIGHT_LABELS[item.rule]}下移`}
            disabled={isLast} onClick={moveDown}><ArrowDown size={14} /></button>
          {openRule === item.rule && <HighlightEditor highlight={item}
            defaultHighlight={defaults.highlights.find(entry => entry.rule === item.rule) ?? item}
            onChange={partial => updateHighlight(item.rule, partial)} />}
        </>}
      />
    </SectionCard>
    <ResetFooter disabled={isDefault} onClick={() => updateHighlights(defaults.highlights.map(h => ({ ...h })))} />
  </div>;
}

function HighlightEditor({ highlight, defaultHighlight, onChange }: {
  highlight: FieldMapHighlightSetting;
  defaultHighlight: FieldMapHighlightSetting;
  onChange: (partial: Partial<FieldMapHighlightSetting>) => void;
}) {
  const colorGroup = useId();
  const color = FIELD_MAP_COLORS[highlight.color];
  return <div className="field-settings-highlight-editor">
    <div className="field-highlight-preview" aria-hidden="true">
      <span className="field-highlight-preview-cell">
        <span className="field-highlight-preview-fill" style={{ backgroundColor: color.hex, opacity: highlight.opacity / 100 }} />
        <span className="field-highlight-preview-label">东A-12</span>
      </span>
    </div>
    <fieldset className="field-settings-colors">
      <legend>高亮色 · {color.label}</legend>
      {mapColorKeys.map(option => <label key={option} title={FIELD_MAP_COLORS[option].label}>
        <input type="radio" name={colorGroup} aria-label={FIELD_MAP_COLORS[option].label}
          checked={option === highlight.color}
          onChange={() => onChange({ color: option })} />
        <i style={{ backgroundColor: FIELD_MAP_COLORS[option].hex }} aria-hidden="true" />
      </label>)}
    </fieldset>
    <div className="field-settings-opacity-row">
      <PercentageSlider label="高亮不透明度" value={highlight.opacity}
        onChange={opacity => onChange({ opacity })} />
      {highlight.opacity > 0 ? <button type="button" className="text-button"
        onClick={() => onChange({ opacity: 0 })}>关闭 (0%)</button>
        : <button type="button" className="text-button"
          onClick={() => onChange({ opacity: defaultHighlight.opacity })}>恢复默认 ({defaultHighlight.opacity}%)</button>}
    </div>
  </div>;
}

// ---------- Subpage: Route Style ----------

function RouteStyleSubpage({ routeArrowStyle, onRouteArrowStyleChange }: Props) {
  const isDefault = isFieldRouteArrowStyleEqual(routeArrowStyle, defaultFieldRouteArrowStyle);

  return <div className="field-settings-subpage field-settings-route-style-subpage">
    <div className="field-route-style-preview-sticky">
      <FieldRouteArrowPreview style={routeArrowStyle} />
    </div>
    <SectionCard title="默认路线样式">
      <p className="field-settings-hint">跟随当前账号跨设备同步。新建路线时会自动复制为该路线的初始固有样式；在单条路线中开启「使用个人路线设置」时，地图将实时按此处样式显示。</p>
      <FieldRouteArrowStyleEditor
        value={routeArrowStyle}
        onChange={patch => onRouteArrowStyleChange({ ...routeArrowStyle, ...patch })}
      />
    </SectionCard>
    <ResetFooter disabled={isDefault} onClick={() => onRouteArrowStyleChange({ ...defaultFieldRouteArrowStyle })} />
  </div>;
}

// ---------- Subpage: Mark Commands ----------

function MarkCommandsSubpage({ markCommands, markDraftScopeKey, onMarkDirtyChange, onMarkSavingChange, markExitGuardRef }: Props) {
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingNotice, setSavingNotice] = useState(false);
  const [pendingExit, setPendingExit] = useState<{ kind: SettingsExitKind; run: () => void } | null>(null);
  const subpageRef = useRef<HTMLDivElement>(null);
  const warningRef = useRef<HTMLDivElement>(null);
  const continueButtonRef = useRef<HTMLButtonElement>(null);
  const savedEditPosition = useRef<{ scrollTop: number; activeEl: HTMLElement | null } | null>(null);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const savingRef = useRef(saving);
  savingRef.current = saving;
  const bypassGuardRef = useRef(false);
  const refreshRef = useRef(markCommands.refresh);
  refreshRef.current = markCommands.refresh;

  useEffect(() => { void refreshRef.current(); }, []);
  useEffect(() => { onMarkDirtyChange?.(dirty); }, [dirty, onMarkDirtyChange]);
  useEffect(() => {
    onMarkSavingChange?.(saving);
    if (!saving) setSavingNotice(false);
  }, [saving, onMarkSavingChange]);
  useEffect(() => {
    if (!dirty && !saving) setPendingExit(null);
  }, [dirty, saving]);
  useEffect(() => () => {
    onMarkDirtyChange?.(false);
    onMarkSavingChange?.(false);
  }, [onMarkDirtyChange, onMarkSavingChange]);

  useLayoutEffect(() => {
    if (!pendingExit && !(savingNotice && saving)) return;
    const scroller = subpageRef.current?.closest<HTMLElement>('.field-sheet');
    if (scroller && scroller.scrollTop > 0) scroller.scrollTop = 0;
    warningRef.current?.scrollIntoView({ block: 'nearest' });
    (continueButtonRef.current ?? warningRef.current)?.focus({ preventScroll: true });
  }, [pendingExit, savingNotice, saving]);

  useEffect(() => {
    markExitGuardRef.current = (continueExit, kind) => {
      if (bypassGuardRef.current) return true;
      const scroller = subpageRef.current?.closest<HTMLElement>('.field-sheet');
      const capturePosition = () => {
        if (!savedEditPosition.current) {
          savedEditPosition.current = {
            scrollTop: scroller?.scrollTop ?? 0,
            activeEl: document.activeElement instanceof HTMLElement ? document.activeElement : null,
          };
        }
      };
      if (savingRef.current) {
        capturePosition();
        setSavingNotice(true);
        return false;
      }
      if (dirtyRef.current) {
        capturePosition();
        setPendingExit({ kind, run: continueExit });
        return false;
      }
      return true;
    };
    return () => { markExitGuardRef.current = null; };
  }, [markExitGuardRef]);

  function continueEditing() {
    setPendingExit(null);
    const saved = savedEditPosition.current;
    savedEditPosition.current = null;
    requestAnimationFrame(() => {
      const scroller = subpageRef.current?.closest<HTMLElement>('.field-sheet');
      if (scroller && saved) scroller.scrollTop = saved.scrollTop;
      if (saved?.activeEl?.isConnected) saved.activeEl.focus({ preventScroll: true });
    });
  }

  function confirmDiscard() {
    if (savingRef.current || !pendingExit) return;
    const action = pendingExit.run;
    savedEditPosition.current = null;
    setPendingExit(null);
    if (markDraftScopeKey) clearRetainedMarkCommandDrafts(markDraftScopeKey);
    bypassGuardRef.current = true;
    try {
      action();
    } finally {
      bypassGuardRef.current = false;
    }
  }

  return <div ref={subpageRef} className="field-settings-subpage field-settings-mark-subpage">
    {savingNotice && saving && <div ref={warningRef} tabIndex={-1} className="field-settings-warning field-settings-warning-info" role="status">
      <span>正在保存快捷指令，请稍候完成后再离开…</span>
    </div>}
    {!saving && pendingExit && <div ref={warningRef} tabIndex={-1} className="field-settings-warning" role="alert">
      <span>{pendingExit.kind === 'back' ? '有未保存的指令修改，确定放弃并返回？'
        : pendingExit.kind === 'close' ? '有未保存的指令修改，确定放弃并关闭？'
        : '有未保存的指令修改，确定放弃并离开？'}</span>
      <div>
        <button ref={continueButtonRef} type="button" className="secondary" onClick={continueEditing}>继续编辑</button>
        <button type="button" className="field-settings-warning-discard" onClick={confirmDiscard}>
          {pendingExit.kind === 'back' ? '放弃并返回' : pendingExit.kind === 'close' ? '放弃并关闭' : '放弃并离开'}
        </button>
      </div>
    </div>}
    <SectionCard title="标记快捷指令">
      <FieldMarkCommandSettings controller={markCommands} embedded draftScopeKey={markDraftScopeKey}
        onDirtyChange={setDirty} onSavingChange={setSaving} />
    </SectionCard>
  </div>;
}


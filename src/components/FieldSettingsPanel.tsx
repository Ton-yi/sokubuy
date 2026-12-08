import { useRef, type CSSProperties } from 'react';
import {
  BellRing, BookmarkCheck, Check, Clock, Images, LayoutList, ListOrdered, ListTodo, Map as MapIcon, MapPinned,
  Moon, Paintbrush, Palette, PanelBottom, RefreshCw, Route, Sun, Timer, ZoomIn,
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
import { FIELD_PURCHASE_SYNC_SECONDS } from '../lib/field-preferences.ts';
import {
  FIELD_SETTINGS_SUBPAGE_TITLES,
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
import { fieldRouteArrowColorLabel } from '../lib/field-route-arrow-style.ts';
import FieldPushSettings, { useFieldPushSettings, type FieldPushController } from './FieldPushSettings.tsx';
import { FieldImagePreload } from './FieldImagePreload.tsx';
import { FieldSheet } from './FieldPage.tsx';
import {
  DrillRow,
  PillToggle,
  purchaseSyncLabels,
  SectionCard,
  SegmentedRow,
  type FieldSettingsProps,
} from './FieldSettingsPrimitives.tsx';
import { TaskCardSubpage } from './FieldSettingsTaskCardSubpage.tsx';
import { MapDisplaySubpage, MapHighlightsSubpage, RouteStyleSubpage } from './FieldSettingsMapSubpages.tsx';
import { DeferralSubpage, DetailOrderSubpage, MarkCommandsSubpage, NavDeviceSubpage } from './FieldSettingsExtraSubpages.tsx';
import './field-settings-panel.css';

export type { SettingsExitKind, SettingsExitGuard } from './FieldSettingsPrimitives.tsx';

const CARD_ICON = 15;
const ROW_ICON = 17;

export default function FieldSettingsPanel(props: FieldSettingsProps) {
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

function OverviewPanel({ preferences, onChange, routeArrowStyle, client, userId, markCommands, imagePreload, pushController, onOpenSubpage }: FieldSettingsProps & {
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
    <SectionCard title="外观与导航" icon={<Paintbrush size={CARD_ICON} />}>
      <AppearanceQuickStrip />
      <DrillRow id="nav-device" icon={<PanelBottom size={ROW_ICON} />} title="底部菜单与设备操作" summary={navSummary}
        onClick={opener => onOpenSubpage('nav-device', opener)} />
    </SectionCard>
    <SectionCard title="任务与列表" icon={<ListTodo size={CARD_ICON} />}>
      <PillToggle icon={<Timer size={ROW_ICON} />} label="启用滞后" checked={preferences.deferral.enabled}
        onChange={enabled => onChange(v => ({ ...v, deferral: { ...v.deferral, enabled } }))} />
      <DrillRow id="task-card" icon={<LayoutList size={ROW_ICON} />} title="任务卡片与手势" summary={taskSummary}
        onClick={opener => onOpenSubpage('task-card', opener)} />
      <DrillRow id="detail-order" icon={<ListOrdered size={ROW_ICON} />} title="详情区块顺序" summary={detailSummary}
        onClick={opener => onOpenSubpage('detail-order', opener)} />
      <DrillRow id="deferral" icon={<Clock size={ROW_ICON} />} title="滞后提醒设置" summary={deferralSummary}
        onClick={opener => onOpenSubpage('deferral', opener)} />
    </SectionCard>
    <SectionCard title="地图与标记" icon={<MapPinned size={CARD_ICON} />}>
      <PillToggle icon={<ZoomIn size={ROW_ICON} />} label="显示地图缩放按钮（＋／－）" checked={preferences.map.showZoomButtons}
        onChange={showZoomButtons => onChange(v => ({ ...v, map: { ...v.map, showZoomButtons } }))} />
      <DrillRow id="map-display" icon={<MapIcon size={ROW_ICON} />} title="地图显示与手势" summary={mapDisplaySummary}
        onClick={opener => onOpenSubpage('map-display', opener)} />
      <DrillRow id="map-highlights" icon={<Palette size={ROW_ICON} />} title="高亮颜色与优先级"
        summary={`${mapHighlightsSummary.count} 项启用`}
        extra={mapHighlightsSummary.swatches.length > 0 && <span className="field-settings-swatch-row" aria-hidden="true">
          {mapHighlightsSummary.swatches.map((s, idx) => <i key={idx} style={{ backgroundColor: s.color }} title={s.label} />)}
        </span>}
        onClick={opener => onOpenSubpage('map-highlights', opener)} />
      <DrillRow id="route-style" icon={<Route size={ROW_ICON} />} title="默认路线样式" summary={routeStyleSummary}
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
      <DrillRow id="mark-commands" icon={<BookmarkCheck size={ROW_ICON} />} title="标记快捷指令" summary={markSummary}
        onClick={opener => onOpenSubpage('mark-commands', opener)} />
    </SectionCard>
    <SectionCard title="通知与数据" icon={<BellRing size={CARD_ICON} />}>
      <div className="field-settings-embedded"><FieldPushSettings client={client} userId={userId} controller={pushController} /></div>
      <div className="field-settings-embedded">
        <SegmentedRow<string>
          icon={<RefreshCw size={16} />}
          label="购买记录同步间隔"
          value={String(preferences.purchaseSyncSeconds)}
          options={FIELD_PURCHASE_SYNC_SECONDS.map(String)}
          labels={Object.fromEntries(FIELD_PURCHASE_SYNC_SECONDS.map(s => [String(s), purchaseSyncLabels[s]]))}
          onChange={value => {
            const next = FIELD_PURCHASE_SYNC_SECONDS.find(s => String(s) === value);
            if (next !== undefined) onChange(v => ({ ...v, purchaseSyncSeconds: next }));
          }}
          hint="保存时立即尝试同步。页面在前台且有待同步记录时，按此间隔重试。"
        />
      </div>
      <div className="field-settings-embedded">
        <strong className="field-settings-embedded-title"><Images size={16} aria-hidden="true" />活动图片预载</strong>
        <FieldImagePreload {...imagePreload} />
      </div>
    </SectionCard>
    <p className="field-settings-version">ソクバイ v{appVersion}</p>
  </div>;
}

function AppearanceQuickStrip() {
  const { theme, mode, resolvedMode, setTheme, setMode } = useAppearance();
  const ResolvedIcon = resolvedMode === 'dark' ? Moon : Sun;
  return <div className="field-settings-appearance">
    <div className="field-settings-appearance-group">
      <span className="field-settings-label" aria-hidden="true">主题色</span>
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
            <span className="field-settings-theme-swatch" aria-hidden="true"
              style={{ '--field-settings-swatch': `var(${meta.swatchVar})` } as CSSProperties} />
            <span className="field-settings-theme-text" aria-hidden="true">
              <span className="field-settings-theme-label">{meta.label}</span>
              <span className="field-settings-theme-note">{meta.note}</span>
            </span>
            <Radio.Indicator className="field-settings-theme-check">
              <Check size={11} strokeWidth={3} aria-hidden="true" />
            </Radio.Indicator>
          </Radio.Root>;
        })}
      </RadioGroup>
    </div>
    <div className="field-settings-appearance-group field-settings-mode-row">
      <div className="field-settings-group-head">
        <span className="field-settings-label" aria-hidden="true">色彩模式</span>
        {mode === 'system' && <span className="field-settings-status-pill">
          <ResolvedIcon size={12} aria-hidden="true" />当前：{resolvedMode === 'dark' ? '深色' : '浅色'}
        </span>}
      </div>
      <SegmentedControl<AppearanceMode> aria-label="色彩模式" value={mode} onValueChange={setMode}
        fullWidth size="sm" scene="expressive">
        {(['light', 'dark', 'system'] as const).map(option =>
          <SegmentedControlItem key={option} value={option}>{APPEARANCE_MODE_META[option].shortLabel}</SegmentedControlItem>)}
      </SegmentedControl>
    </div>
  </div>;
}

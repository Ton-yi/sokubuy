import { useRef } from 'react';
import {
  BellRing, BookmarkCheck, Clock, Images, LayoutList, ListOrdered, ListTodo, Map as MapIcon, MapPinned,
  MessageCircle, PanelBottom, Palette, RefreshCw, Route, SlidersHorizontal, Timer, Users, WifiOff, ZoomIn,
} from 'lucide-react';
import { version as appVersion } from '../../package.json';
import { FIELD_OFFLINE_TOAST_BODY, FIELD_OFFLINE_TOAST_TITLE } from '../lib/field-offline-notice.ts';
import {
  FIELD_PURCHASE_SYNC_SECONDS,
  FIELD_TASK_DENSITIES,
  FIELD_TASK_DENSITY_HEIGHTS,
  FIELD_TASK_DENSITY_LABELS,
  type FieldTaskDensity,
} from '../lib/field-preferences.ts';
import {
  FIELD_MAP_SHEET_DRAG_MODES,
  FIELD_MAP_SHEET_DRAG_MODE_HINTS,
  FIELD_MAP_SHEET_DRAG_MODE_LABELS,
  type FieldMapSheetDragMode,
} from '../lib/field-map-preferences.ts';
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
  summarizeTeammatePresence,
  type FieldSettingsSubpage,
} from '../lib/field-settings-presets.ts';
import { fieldRouteArrowColorLabel } from '../lib/field-route-arrow-style.ts';
import FieldPushSettings, { useFieldPushSettings, type FieldPushController } from './FieldPushSettings.tsx';
import { FieldImagePreload } from './FieldImagePreload.tsx';
import { FieldSheet } from './live-field/FieldSheet.tsx';
import {
  DrillRow,
  PercentageSlider,
  PillToggle,
  purchaseSyncLabels,
  SectionCard,
  SegmentedRow,
  type FieldSettingsProps,
} from './FieldSettingsPrimitives.tsx';
import { TaskCardSubpage } from './FieldSettingsTaskCardSubpage.tsx';
import { MapDisplaySubpage, MapHighlightsSubpage, RouteStyleSubpage } from './FieldSettingsMapSubpages.tsx';
import { DeferralSubpage, DetailOrderSubpage, MarkCommandsSubpage, NavDeviceSubpage } from './FieldSettingsExtraSubpages.tsx';
import { TeammatePresenceSubpage } from './FieldSettingsTeammatePresenceSubpage.tsx';
import './field-settings-panel.css';

export type { SettingsExitKind, SettingsExitGuard } from './FieldSettingsPrimitives.tsx';

const CARD_ICON = 15;
const ROW_ICON = 17;
/** The stacked subpage sheet portals into the page; server renders (SSR checks) have no document, so it renders inline there. */
const CAN_PORTAL = typeof document !== 'undefined';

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
      {subpage !== null && <FieldSheet stacked={CAN_PORTAL} settingsList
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
        {subpage === 'teammate-presence' && <TeammatePresenceSubpage {...props} />}
        {subpage === 'route-style' && <RouteStyleSubpage {...props} />}
        {subpage === 'mark-commands' && <MarkCommandsSubpage {...props} />}
      </FieldSheet>}
    </div>
  );
}

function OverviewPanel({ preferences, onChange, routeArrowStyle, client, userId, markCommands, imagePreload, online, pushController, onOpenSubpage }: FieldSettingsProps & {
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
    {online === false && (
      <section className="field-settings-offline-card" role="status" aria-live="polite" aria-label={FIELD_OFFLINE_TOAST_TITLE}>
        <span className="field-settings-offline-card__icon" aria-hidden="true">
          <WifiOff size={18} />
        </span>
        <div className="field-settings-offline-card__body">
          <strong>{FIELD_OFFLINE_TOAST_TITLE}</strong>
          <p>{FIELD_OFFLINE_TOAST_BODY}</p>
        </div>
      </section>
    )}
    <SectionCard title="常用与导航" icon={<SlidersHorizontal size={CARD_ICON} />}>
      <DrillRow id="nav-device" icon={<PanelBottom size={ROW_ICON} />} title="底部菜单与设备操作" summary={navSummary}
        onClick={opener => onOpenSubpage('nav-device', opener)} />
      <QuickAdjustGroup preferences={preferences} onChange={onChange} />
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
      <PillToggle
        icon={<MessageCircle size={ROW_ICON} />}
        label="切换地图时自动切换聊天室"
        description="开启后切换展厅或活动日会自动切至对应聊天室；关闭后保持当前手动选择"
        checked={preferences.autoFollowMapChatRoom}
        onChange={autoFollowMapChatRoom => onChange(v => ({ ...v, autoFollowMapChatRoom }))}
      />
      <DrillRow id="map-display" icon={<MapIcon size={ROW_ICON} />} title="地图显示与手势" summary={mapDisplaySummary}
        onClick={opener => onOpenSubpage('map-display', opener)} />
      <DrillRow id="map-highlights" icon={<Palette size={ROW_ICON} />} title="高亮颜色与优先级"
        summary={`${mapHighlightsSummary.count} 项启用`}
        extra={mapHighlightsSummary.swatches.length > 0 && <span className="field-settings-swatch-row" aria-hidden="true">
          {mapHighlightsSummary.swatches.map((s, idx) => <i key={idx} style={{ backgroundColor: s.color }} title={s.label} />)}
        </span>}
        onClick={opener => onOpenSubpage('map-highlights', opener)} />
      <DrillRow id="teammate-presence" icon={<Users size={ROW_ICON} />} title="队友位置图标"
        summary={summarizeTeammatePresence(preferences.map.teammatePresence)}
        onClick={opener => onOpenSubpage('teammate-presence', opener)} />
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

/** High-frequency controls adjusted mid-run without drilling into a subpage.
 *  They write the same preference keys as their subpages, so both stay in sync. */
function QuickAdjustGroup({ preferences, onChange }: Pick<FieldSettingsProps, 'preferences' | 'onChange'>) {
  const density = preferences.normal.density;
  return <div className="field-settings-quick-group" role="group" aria-label="快捷调整">
    <div className="field-settings-quick-item">
      <SegmentedRow<FieldMapSheetDragMode>
        label="地图抽屉模式"
        value={preferences.map.sheetDragMode}
        options={FIELD_MAP_SHEET_DRAG_MODES}
        labels={FIELD_MAP_SHEET_DRAG_MODE_LABELS}
        onChange={sheetDragMode => onChange(v => ({ ...v, map: { ...v.map, sheetDragMode } }))}
        hint={FIELD_MAP_SHEET_DRAG_MODE_HINTS[preferences.map.sheetDragMode]}
      />
    </div>
    <div className="field-settings-quick-item">
      <PercentageSlider label="地图底图不透明度" value={preferences.map.backgroundOpacity}
        onChange={backgroundOpacity => onChange(v => ({ ...v, map: { ...v.map, backgroundOpacity } }))} />
    </div>
    <div className="field-settings-quick-item">
      <SegmentedRow<FieldTaskDensity>
        label="待办任务卡片高度"
        value={density}
        options={FIELD_TASK_DENSITIES}
        labels={FIELD_TASK_DENSITY_LABELS}
        onChange={next => onChange(v => ({ ...v, normal: { ...v.normal, density: next } }))}
        hint={`最低 ${FIELD_TASK_DENSITY_HEIGHTS[density]}px · 仅影响待办列表，滞后列表可在「任务卡片与手势」单独调整。`}
      />
    </div>
  </div>;
}

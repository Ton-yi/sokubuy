import { useRef } from 'react';
import {
  BellRing, BookmarkCheck, Clock, Globe, Images, LayoutList, ListOrdered, ListTodo, Map as MapIcon, MapPinned,
  MessageCircle, PanelBottom, Palette, RefreshCw, Route, SlidersHorizontal, Timer, Users, WifiOff, ZoomIn,
} from 'lucide-react';
import { version as appVersion } from '../../package.json';
import {
  FIELD_PURCHASE_SYNC_SECONDS,
  FIELD_TASK_DENSITIES,
  FIELD_TASK_DENSITY_HEIGHTS,
  type FieldTaskDensity,
} from '../lib/field-preferences.ts';
import {
  FIELD_MAP_SHEET_DRAG_MODES,
  type FieldMapSheetDragMode,
} from '../lib/field-map-preferences.ts';
import {
  summarizeMapHighlights,
  type FieldSettingsSubpage,
} from '../lib/field-settings-presets.ts';
import { fieldRouteArrowColorLabel } from '../lib/field-route-arrow-style.ts';
import { SUPPORTED_LOCALES, type SupportedLocale } from '../i18n/index.ts';
import {
  fieldPurchaseSyncIntervalLabels,
  fieldSettingsSubpageTitle,
  fieldSheetDragModeHints,
  fieldSheetDragModeLabels,
  fieldTaskDensityLabels,
  formatFieldDeferralSummary,
  formatFieldDetailSectionsSummary,
  formatFieldMapDisplaySummary,
  formatFieldMarkCommandsSummary,
  formatFieldNavDeviceSummary,
  formatFieldRouteArrowSummary,
  formatFieldTaskCardSummary,
  formatFieldTeammatePresenceSummary,
  useFieldMessages,
} from '../i18n/field.ts';
import FieldPushSettings, { useFieldPushSettings, type FieldPushController } from './FieldPushSettings.tsx';
import { FieldImagePreload } from './FieldImagePreload.tsx';
import { FieldSheet } from './live-field/FieldSheet.tsx';
import {
  DrillRow,
  PercentageSlider,
  PillToggle,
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
  const { locale, t } = useFieldMessages();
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
  const subpageTitle = subpage !== null ? fieldSettingsSubpageTitle(subpage, locale) : '';

  return (
    <div ref={root} className="field-settings-root" data-settings-subpage={subpage ?? 'overview'}>
      <OverviewPanel {...props} pushController={pushController} onOpenSubpage={openSubpage} />
      {subpage !== null && <FieldSheet stacked={CAN_PORTAL} settingsList
        title={subpageTitle}
        label={t('sheetTitleSettings')}
        closeLabel={t('settingsCloseSubpageAria', { title: subpageTitle })}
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
  const { locale, setLocale, t } = useFieldMessages();
  const navSummary = formatFieldNavDeviceSummary(preferences, locale, t);
  const taskSummary = formatFieldTaskCardSummary(preferences.normal, preferences.deferral.enabled, locale, t);
  const detailSummary = formatFieldDetailSectionsSummary(preferences, locale, t);
  const deferralSummary = formatFieldDeferralSummary(preferences, locale, t);
  const mapDisplaySummary = formatFieldMapDisplaySummary(preferences.map, locale, t);
  const mapHighlightsSummary = summarizeMapHighlights(preferences.map);
  const routeStyleSummary = formatFieldRouteArrowSummary(routeArrowStyle, locale, t);
  const personalCount = markCommands.snapshot ? markCommands.snapshot.personal.items.length : null;
  const sharedCount = markCommands.snapshot?.canManage ? markCommands.snapshot.shared.items.length : null;
  const markSummary = formatFieldMarkCommandsSummary(personalCount, sharedCount, Boolean(markCommands.error), locale, t);
  const syncIntervalLabels = fieldPurchaseSyncIntervalLabels(locale);

  return <div className="field-settings-overview">
    {online === false && (
      <section className="field-settings-offline-card" role="status" aria-live="polite" aria-label={t('offlineToastTitle')}>
        <span className="field-settings-offline-card__icon" aria-hidden="true">
          <WifiOff size={18} />
        </span>
        <div className="field-settings-offline-card__body">
          <strong>{t('offlineToastTitle')}</strong>
          <p>{t('offlineToastBody')}</p>
        </div>
      </section>
    )}
    <SectionCard title={t('settingsSectionGeneral')} icon={<SlidersHorizontal size={CARD_ICON} />}>
      <DrillRow id="nav-device" icon={<PanelBottom size={ROW_ICON} />} title={t('settingsSubpageNavDevice')} summary={navSummary}
        onClick={opener => onOpenSubpage('nav-device', opener)} />
      <QuickAdjustGroup preferences={preferences} onChange={onChange} />
    </SectionCard>
    <SectionCard title={t('settingsSectionTasks')} icon={<ListTodo size={CARD_ICON} />}>
      <PillToggle icon={<Timer size={ROW_ICON} />} label={t('settingsEnableDeferral')} checked={preferences.deferral.enabled}
        onChange={enabled => onChange(v => ({ ...v, deferral: { ...v.deferral, enabled } }))} />
      <DrillRow id="task-card" icon={<LayoutList size={ROW_ICON} />} title={t('settingsSubpageTaskCard')} summary={taskSummary}
        onClick={opener => onOpenSubpage('task-card', opener)} />
      <DrillRow id="detail-order" icon={<ListOrdered size={ROW_ICON} />} title={t('settingsDrillDetailOrder')} summary={detailSummary}
        onClick={opener => onOpenSubpage('detail-order', opener)} />
      <DrillRow id="deferral" icon={<Clock size={ROW_ICON} />} title={t('settingsSubpageDeferral')} summary={deferralSummary}
        onClick={opener => onOpenSubpage('deferral', opener)} />
    </SectionCard>
    <SectionCard title={t('settingsSectionMap')} icon={<MapPinned size={CARD_ICON} />}>
      <PillToggle icon={<ZoomIn size={ROW_ICON} />} label={t('settingsShowZoomButtons')} checked={preferences.map.showZoomButtons}
        onChange={showZoomButtons => onChange(v => ({ ...v, map: { ...v.map, showZoomButtons } }))} />
      <PillToggle
        icon={<MessageCircle size={ROW_ICON} />}
        label={locale === 'zh-CN' ? '切换地图时自动切换聊天室' : t('settingsAutoFollowMapChatRoom')}
        description={t('settingsAutoFollowMapChatRoomDesc')}
        checked={preferences.autoFollowMapChatRoom}
        onChange={autoFollowMapChatRoom => onChange(v => ({ ...v, autoFollowMapChatRoom }))}
      />
      <DrillRow id="map-display" icon={<MapIcon size={ROW_ICON} />} title={t('settingsSubpageMapDisplay')} summary={mapDisplaySummary}
        onClick={opener => onOpenSubpage('map-display', opener)} />
      <DrillRow id="map-highlights" icon={<Palette size={ROW_ICON} />} title={t('settingsSubpageMapHighlights')}
        summary={t('settingsHighlightsEnabledCount', { count: mapHighlightsSummary.count })}
        extra={mapHighlightsSummary.swatches.length > 0 && <span className="field-settings-swatch-row" aria-hidden="true">
          {mapHighlightsSummary.swatches.map((s, idx) => <i key={idx} style={{ backgroundColor: s.color }} title={s.label} />)}
        </span>}
        onClick={opener => onOpenSubpage('map-highlights', opener)} />
      <DrillRow id="teammate-presence" icon={<Users size={ROW_ICON} />} title={t('settingsSubpageTeammatePresence')}
        summary={formatFieldTeammatePresenceSummary(preferences.map.teammatePresence, locale, t)}
        onClick={opener => onOpenSubpage('teammate-presence', opener)} />
      <DrillRow id="route-style" icon={<Route size={ROW_ICON} />} title={t('settingsSubpageRouteStyle')} summary={routeStyleSummary}
        extra={<span className="field-settings-swatch-row" aria-hidden="true">
          {routeArrowStyle.startCap !== 'none' && routeArrowStyle.startCapColor &&
            <i style={{ backgroundColor: routeArrowStyle.startCapColor }}
              title={t('settingsRouteStartColorTooltip', { color: fieldRouteArrowColorLabel(routeArrowStyle.startCapColor) })} />}
          <i style={{ backgroundColor: routeArrowStyle.color }}
            title={t('settingsRouteLineColorTooltip', { color: fieldRouteArrowColorLabel(routeArrowStyle.color) })} />
          {routeArrowStyle.arrowHead !== 'none' && routeArrowStyle.arrowHeadColor &&
            <i style={{ backgroundColor: routeArrowStyle.arrowHeadColor }}
              title={t('settingsRouteEndColorTooltip', { color: fieldRouteArrowColorLabel(routeArrowStyle.arrowHeadColor) })} />}
        </span>}
        onClick={opener => onOpenSubpage('route-style', opener)} />
      <DrillRow id="mark-commands" icon={<BookmarkCheck size={ROW_ICON} />} title={t('settingsSubpageMarkCommands')} summary={markSummary}
        onClick={opener => onOpenSubpage('mark-commands', opener)} />
    </SectionCard>
    <SectionCard title={t('settingsSectionNotifications')} icon={<BellRing size={CARD_ICON} />}>
      <div className="field-settings-embedded"><FieldPushSettings client={client} userId={userId} controller={pushController} /></div>
      <div className="field-settings-embedded">
        <SegmentedRow<string>
          icon={<RefreshCw size={16} />}
          label={t('settingsPurchaseSyncInterval')}
          value={String(preferences.purchaseSyncSeconds)}
          options={FIELD_PURCHASE_SYNC_SECONDS.map(String)}
          labels={syncIntervalLabels}
          onChange={value => {
            const next = FIELD_PURCHASE_SYNC_SECONDS.find(s => String(s) === value);
            if (next !== undefined) onChange(v => ({ ...v, purchaseSyncSeconds: next }));
          }}
          hint={t('settingsPurchaseSyncHint')}
        />
      </div>
      <div className="field-settings-embedded">
        <strong className="field-settings-embedded-title"><Images size={16} aria-hidden="true" />{t('settingsImagePreloadTitle')}</strong>
        <FieldImagePreload {...imagePreload} />
      </div>
    </SectionCard>
    <section className="field-settings-card field-settings-footer-language" aria-label={t('settingsLanguageLabel')}>
      <div className="field-settings-card-body">
        <SegmentedRow<SupportedLocale>
          icon={<Globe size={16} />}
          label={t('settingsLanguageLabel')}
          value={locale}
          options={SUPPORTED_LOCALES}
          labels={{ 'zh-CN': t('settingsLanguageZhCN'), ja: t('settingsLanguageJa'), en: 'English' }}
          onChange={next => setLocale(next)}
          hint={t('settingsLanguageHint')}
        />
      </div>
    </section>
    <p className="field-settings-version">{t('settingsVersionFooter', { version: appVersion })}</p>
  </div>;
}

/** High-frequency controls adjusted mid-run without drilling into a subpage.
 *  They write the same preference keys as their subpages, so both stay in sync. */
function QuickAdjustGroup({ preferences, onChange }: Pick<FieldSettingsProps, 'preferences' | 'onChange'>) {
  const { locale, t } = useFieldMessages();
  const density = preferences.normal.density;
  const dragLabels = fieldSheetDragModeLabels(locale);
  const dragHints = fieldSheetDragModeHints(locale);
  const densityLabels = fieldTaskDensityLabels(locale);
  return <div className="field-settings-quick-group" role="group" aria-label={t('settingsQuickAdjustAria')}>
    <div className="field-settings-quick-item">
      <SegmentedRow<FieldMapSheetDragMode>
        label={t('settingsSheetDragMode')}
        value={preferences.map.sheetDragMode}
        options={FIELD_MAP_SHEET_DRAG_MODES}
        labels={dragLabels}
        onChange={sheetDragMode => onChange(v => ({ ...v, map: { ...v.map, sheetDragMode } }))}
        hint={dragHints[preferences.map.sheetDragMode]}
      />
    </div>
    <div className="field-settings-quick-item">
      <PercentageSlider label={t('settingsBgOpacity')} value={preferences.map.backgroundOpacity}
        onChange={backgroundOpacity => onChange(v => ({ ...v, map: { ...v.map, backgroundOpacity } }))} />
    </div>
    <div className="field-settings-quick-item">
      <SegmentedRow<FieldTaskDensity>
        label={t('settingsTaskDensity')}
        value={density}
        options={FIELD_TASK_DENSITIES}
        labels={densityLabels}
        onChange={next => onChange(v => ({ ...v, normal: { ...v.normal, density: next } }))}
        hint={t('settingsDensityHint', { height: FIELD_TASK_DENSITY_HEIGHTS[density] })}
      />
    </div>
  </div>;
}

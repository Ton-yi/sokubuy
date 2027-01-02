import {
  DEFAULT_DEFERRAL_LISTS, DEFAULT_EVENT_DEFERRAL_DEFAULTS, deriveDeferralModeFromLists, resolveActiveDeferralLists,
} from '../lib/event-preferences.ts';
import { useFieldV090Wave2Messages } from '../i18n/field-v090-wave2.ts';
import { useFieldV090Wave4Messages } from '../i18n/field-v090-wave4.ts';
import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeftRight, BellRing, BookmarkCheck, Clock, Globe, Images, LayoutList, ListOrdered, ListTodo, Map as MapIcon, MapPinned,
  MessageCircle, PanelBottom, Palette, RefreshCw, Route, SlidersHorizontal, Timer, Users, WifiOff, ZoomIn,
} from 'lucide-react';
import { version as appVersion } from '../../package.json';
import { FIELD_PURCHASE_SYNC_SECONDS } from '../lib/field-preferences.ts';
import {
  summarizeMapHighlights,
  type FieldSettingsSubpage,
} from '../lib/field-settings-presets.ts';
import {
  diffFieldSettingsFromDefault,
  type FieldSettingsDiffKey,
  type FieldSettingsSectionId,
} from '../lib/field-settings-persona.ts';
import { SUPPORTED_LOCALES, type SupportedLocale } from '../i18n/index.ts';
import {
  fieldPurchaseSyncIntervalLabels,
  fieldSettingsSubpageTitle,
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
import { fieldDeepRouteColorLabel } from '../i18n/field-deep-helpers.ts';
import FieldPushSettings, { useFieldPushSettings, type FieldPushController } from './FieldPushSettings.tsx';
import { FieldImagePreload } from './FieldImagePreload.tsx';
import { FieldSettingsOutboxCard } from './FieldSettingsOutboxCard.tsx';
import { FieldSheet } from './live-field/FieldSheet.tsx';
import {
  DrillRow,
  PillToggle,
  SectionCard,
  SegmentedRow,
  type FieldSettingsProps,
} from './FieldSettingsPrimitives.tsx';
import { FieldSettingsPersonaBar } from './FieldSettingsPersonaBar.tsx';
import {
  CustomDot,
  DeferralIconPair,
  fieldSettingsBentoCopy,
  GestureMapCard,
  PresenceHaloMini,
  QuickAdjustBento,
  RouteStyleMini,
} from './FieldSettingsBentoPreviews.tsx';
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

function OverviewPanel({ eventDeferral, preferences, onChange, routeArrowStyle, client, userId, markCommands, imagePreload, online, outbox, pushController, onOpenSubpage }: FieldSettingsProps & {
  pushController: FieldPushController;
  onOpenSubpage: (next: FieldSettingsSubpage, opener: HTMLButtonElement) => void;
}) {
  const { locale, setLocale, t } = useFieldMessages();
  const copy = fieldSettingsBentoCopy(locale);
  /** Setting ids hit by the search box; `null` shows everything. */
  const [matches, setMatches] = useState<ReadonlySet<string> | null>(null);
  const diff = useMemo(() => diffFieldSettingsFromDefault(preferences), [preferences]);
  const navSummary = formatFieldNavDeviceSummary(preferences, locale, t);
  const taskSummary = formatFieldTaskCardSummary(preferences.normal, preferences.deferral.enabled, locale, t);
  const detailSummary = formatFieldDetailSectionsSummary(preferences, locale, t);
  const { t: wave2 } = useFieldV090Wave2Messages();
  const { t: wave4 } = useFieldV090Wave4Messages();
  const deferralRow = useId();
  const deferralOn = preferences.deferral.enabled;
  const lists = eventDeferral ? resolveActiveDeferralLists({ deferralMode: eventDeferral.mode, deferralLists: eventDeferral.lists }) : DEFAULT_DEFERRAL_LISTS;
  const modeLabel = wave2(({ single: 'deferralModeSingle', dual: 'deferralModeDual', multi: 'deferralModeMulti' } as const)[deriveDeferralModeFromLists(lists)]);
  // The event's shared defaults apply to everyone, so the summary never shows the copies kept on this device.
  const { defaultTime, timeStep, leadMinutes } = eventDeferral?.defaults ?? DEFAULT_EVENT_DEFERRAL_DEFAULTS;
  const deferralSummary = [modeLabel, formatFieldDeferralSummary({
    ...preferences,
    deferral: { ...preferences.deferral, enabled: true, dualEnabled: false, defaultTime, timeStep, leadMinutes },
  }, locale, t)].join(' · ');
  const mapDisplaySummary = formatFieldMapDisplaySummary(preferences.map, locale, t);
  const mapHighlightsSummary = summarizeMapHighlights(preferences.map);
  const routeStyleSummary = formatFieldRouteArrowSummary(routeArrowStyle, locale, t);
  const personalCount = markCommands.snapshot ? markCommands.snapshot.personal.items.length : null;
  const sharedCount = markCommands.snapshot?.canManage ? markCommands.snapshot.shared.items.length : null;
  const markSummary = formatFieldMarkCommandsSummary(personalCount, sharedCount, Boolean(markCommands.error), locale, t);
  const syncIntervalLabels = fieldPurchaseSyncIntervalLabels(locale);
  const routeColor = (hex: string) => ({ color: fieldDeepRouteColorLabel(locale, hex) });
  const routeColorTitle = [
    routeArrowStyle.startCap !== 'none' && routeArrowStyle.startCapColor
      && t('settingsRouteStartColorTooltip', routeColor(routeArrowStyle.startCapColor)),
    t('settingsRouteLineColorTooltip', routeColor(routeArrowStyle.color)),
    routeArrowStyle.arrowHead !== 'none' && routeArrowStyle.arrowHeadColor
      && t('settingsRouteEndColorTooltip', routeColor(routeArrowStyle.arrowHeadColor)),
  ].filter(Boolean).join(' · ');

  const shown = (...ids: string[]) => matches === null || ids.some(id => matches.has(id));
  const changed = (...keys: FieldSettingsDiffKey[]) => keys.some(key => diff.customizedKeys.includes(key));
  const cardChanged = changed('taskControls', 'taskDensity', 'taskThumbnail', 'taskLayoutSide', 'taskGestures', 'taskSwipe');
  /** Row icon carrying the customized dot on its corner. */
  const dotted = (icon: ReactNode, on: boolean) => on ? <>{icon}<CustomDot /></> : icon;
  const sectionBadge = (id: FieldSettingsSectionId) =>
    diff.customizedSections.includes(id) ? <CustomDot label={copy.customized} /> : undefined;

  return <div className="field-settings-overview" data-searching={matches !== null ? '' : undefined}>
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
    {outbox && outbox.summary.totalAttentionCount > 0 && (
      <FieldSettingsOutboxCard {...outbox} online={online} />
    )}
    <FieldSettingsPersonaBar preferences={preferences} onChange={onChange} matches={matches} onSearch={setMatches} />
    {shown('nav-device', 'quick-adjust') && <SectionCard title={t('settingsSectionGeneral')}
      icon={<SlidersHorizontal size={CARD_ICON} />} badge={sectionBadge('general')}>
      {shown('nav-device') && <DrillRow id="nav-device" title={t('settingsSubpageNavDevice')} summary={navSummary}
        icon={dotted(<PanelBottom size={ROW_ICON} />, changed('nav', 'rotate', 'shake', 'keepScreenAwake'))}
        onClick={opener => onOpenSubpage('nav-device', opener)} />}
      {shown('quick-adjust') && <QuickAdjustBento preferences={preferences} onChange={onChange}
        customized={changed('sheetDragMode', 'taskDensity')} />}
    </SectionCard>}
    {shown('task-card', 'detail-order', 'detail-product-swipe', 'deferral') && <SectionCard title={t('settingsSectionTasks')}
      icon={<ListTodo size={CARD_ICON} />} badge={sectionBadge('tasks')}>
      {shown('task-card') && <GestureMapCard lists={lists} preferences={preferences} customized={changed('taskGestures', 'taskSwipe')}
        onOpen={opener => onOpenSubpage('task-card', opener)} />}
      {shown('task-card') && <DrillRow id="task-card" title={t('settingsSubpageTaskCard')} summary={taskSummary}
        icon={dotted(<LayoutList size={ROW_ICON} />, cardChanged)}
        onClick={opener => onOpenSubpage('task-card', opener)} />}
      {shown('detail-order') && <DrillRow id="detail-order" title={t('settingsDrillDetailOrder')} summary={detailSummary}
        icon={dotted(<ListOrdered size={ROW_ICON} />, changed('detailOrder', 'hiddenDetailSections'))}
        onClick={opener => onOpenSubpage('detail-order', opener)} />}
      {shown('detail-product-swipe') && <PillToggle
        label={wave4('detailProductSwipeTitle')}
        description={wave4('detailProductSwipeHint')}
        icon={dotted(<ArrowLeftRight size={ROW_ICON} />, changed('detailProductSwipeQuantity'))}
        checked={preferences.detailProductSwipeQuantity}
        onChange={detailProductSwipeQuantity => onChange(v => ({ ...v, detailProductSwipeQuantity }))}
      />}
      {shown('deferral') && <PillToggle label={t('settingsEnableDeferral')} description={copy.hints.deferral}
        icon={dotted(<Timer size={ROW_ICON} />, !deferralOn)}
        checked={deferralOn} expanded={deferralOn} controls={deferralRow}
        onChange={enabled => onChange(v => ({ ...v, deferral: { ...v.deferral, enabled } }))} />}
      {shown('deferral') && <div id={deferralRow} className="field-settings-reveal" data-open={deferralOn ? '' : undefined}
        inert={!deferralOn}>
        <div>
          <DrillRow id="deferral" title={t('settingsSubpageDeferral')} summary={deferralSummary} icon={<Clock size={ROW_ICON} />}
            extra={<DeferralIconPair lists={lists} deferral={preferences.deferral} />}
            onClick={opener => onOpenSubpage('deferral', opener)} />
        </div>
      </div>}
    </SectionCard>}
    {shown('map-display', 'map-highlights', 'teammate-presence', 'route-style', 'mark-commands') && <SectionCard
      title={t('settingsSectionMap')} icon={<MapPinned size={CARD_ICON} />} badge={sectionBadge('map')}>
      {shown('map-display') && <PillToggle label={t('settingsShowZoomButtons')} description={copy.hints.zoomButtons}
        icon={dotted(<ZoomIn size={ROW_ICON} />, changed('mapDisplay') && !preferences.map.showZoomButtons)}
        checked={preferences.map.showZoomButtons}
        onChange={showZoomButtons => onChange(v => ({ ...v, map: { ...v.map, showZoomButtons } }))} />}
      {shown('map-display') && <PillToggle
        icon={dotted(<MessageCircle size={ROW_ICON} />, changed('autoFollowMapChatRoom'))}
        label={locale === 'zh-CN' ? '切换地图时自动切换聊天室' : t('settingsAutoFollowMapChatRoom')}
        description={copy.hints.chatRoom}
        checked={preferences.autoFollowMapChatRoom}
        onChange={autoFollowMapChatRoom => onChange(v => ({ ...v, autoFollowMapChatRoom }))}
      />}
      {shown('map-display') && <DrillRow id="map-display" title={t('settingsSubpageMapDisplay')} summary={mapDisplaySummary}
        icon={dotted(<MapIcon size={ROW_ICON} />, changed('mapDisplay', 'sheetDragMode'))}
        onClick={opener => onOpenSubpage('map-display', opener)} />}
      {shown('map-highlights') && <DrillRow id="map-highlights" title={t('settingsSubpageMapHighlights')}
        icon={dotted(<Palette size={ROW_ICON} />, changed('mapHighlights'))}
        summary={t('settingsHighlightsEnabledCount', { count: mapHighlightsSummary.count })}
        extra={mapHighlightsSummary.swatches.length > 0 && <span className="field-settings-swatch-row" aria-hidden="true">
          {mapHighlightsSummary.swatches.map((s, idx) => <i key={idx} style={{ backgroundColor: s.color }} title={s.label} />)}
        </span>}
        onClick={opener => onOpenSubpage('map-highlights', opener)} />}
      {shown('teammate-presence') && <DrillRow id="teammate-presence" title={t('settingsSubpageTeammatePresence')}
        icon={dotted(<Users size={ROW_ICON} />, changed('teammatePresence'))}
        summary={formatFieldTeammatePresenceSummary(preferences.map.teammatePresence, locale, t)}
        extra={<PresenceHaloMini presence={preferences.map.teammatePresence} />}
        onClick={opener => onOpenSubpage('teammate-presence', opener)} />}
      {shown('route-style') && <DrillRow id="route-style" title={t('settingsSubpageRouteStyle')} summary={routeStyleSummary}
        icon={<Route size={ROW_ICON} />} extra={<RouteStyleMini style={routeArrowStyle} title={routeColorTitle} />}
        onClick={opener => onOpenSubpage('route-style', opener)} />}
      {shown('mark-commands') && <DrillRow id="mark-commands" title={t('settingsSubpageMarkCommands')} summary={markSummary}
        icon={<BookmarkCheck size={ROW_ICON} />}
        onClick={opener => onOpenSubpage('mark-commands', opener)} />}
    </SectionCard>}
    {shown('notifications') && <SectionCard title={t('settingsSectionNotifications')} icon={<BellRing size={CARD_ICON} />}
      badge={sectionBadge('notifications')}>
      <div className="field-settings-embedded"><FieldPushSettings client={client} userId={userId} controller={pushController} /></div>
      <div className="field-settings-embedded">
        <SegmentedRow<string>
          icon={dotted(<RefreshCw size={16} />, changed('purchaseSyncSeconds'))}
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
        <strong className="field-settings-embedded-title"><Images size={16} aria-hidden="true" />{t('settingsOfflinePrepTitle')}</strong>
        <FieldImagePreload {...imagePreload} />
      </div>
      {outbox && outbox.summary.totalAttentionCount === 0 && (
        <div className="field-settings-embedded">
          <FieldSettingsOutboxCard {...outbox} online={online} compact />
        </div>
      )}
    </SectionCard>}
    {shown('language') && <section className="field-settings-card field-settings-footer-language" aria-label={t('settingsLanguageLabel')}>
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
    </section>}
    <p className="field-settings-version">{t('settingsVersionFooter', { version: appVersion })}</p>
  </div>;
}

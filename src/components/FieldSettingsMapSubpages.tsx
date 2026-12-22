import { useId, useMemo, useState, type CSSProperties } from 'react';
import {
  ChevronRight, Compass, GripVertical, Hand, Map as MapIcon, Navigation, Palette, Route,
} from 'lucide-react';
import {
  defaultFieldMapPreferences,
  FIELD_MAP_BOOTH_ACTIONS,
  FIELD_MAP_BOOTH_PREFIX_OPTIONS,
  FIELD_MAP_COLORS,
  FIELD_MAP_CORNERS,
  FIELD_MAP_LOCATE_DRAG_MODES,
  FIELD_MAP_MARK_ACTIONS,
  FIELD_MAP_SHEET_DRAG_MODES,
  FIELD_MAP_SHEET_MIDDLE_PERCENT,
  resolveFieldMapHighlight,
  type FieldMapCorner,
  type FieldMapHighlightRule,
  type FieldMapHighlightSetting,
  type FieldMapLocateDragMode,
  type FieldMapPreferences,
  type FieldMapSheetDragMode,
} from '../lib/field-map-preferences.ts';
import { fieldSheetDragModeHints, fieldSheetDragModeLabels } from '../i18n/field.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import {
  fieldDeepLocateDragHints,
  fieldDeepLocateDragLabels,
  fieldDeepMapActionLabels,
  fieldDeepMapColorLabels,
  fieldDeepMapCornerLabels,
  fieldDeepMapHighlightLabels,
  fieldDeepMapHighlightShortLabels,
} from '../i18n/field-deep-helpers.ts';
import { fieldMapHighlightPaint, type FieldMapHighlightPaint } from './FieldMapCanvas.tsx';
import {
  defaultFieldRouteArrowStyle,
  isFieldRouteArrowStyleEqual,
} from '../lib/field-route-arrow-style.ts';
import { FieldRouteArrowStyleEditor, FieldRouteStylePreviewSticky } from './FieldRouteArrowSettings.tsx';
import { FieldReorderList } from './FieldReorderList.tsx';
import {
  ChoiceSelect,
  mapColorKeys,
  PercentageSlider,
  PillToggle,
  ResetFooter,
  SectionCard,
  SegmentedRow,
  type FieldSettingsProps,
} from './FieldSettingsPrimitives.tsx';

const sectionIcon = { size: 15, strokeWidth: 2.25 } as const;

export function MapDisplaySubpage({ preferences, onChange }: FieldSettingsProps) {
  const { locale, t } = useFieldDeepMessages();
  const sheetDragLabels = fieldSheetDragModeLabels(locale);
  const sheetDragHints = fieldSheetDragModeHints(locale);
  const cornerLabels = fieldDeepMapCornerLabels(locale);
  const locateLabels = fieldDeepLocateDragLabels(locale);
  const locateHints = fieldDeepLocateDragHints(locale);
  const mapActionLabels = fieldDeepMapActionLabels(locale);
  const prefixLabels = { template: t('setPrefixTemplate'), show: t('setPrefixShow'), hide: t('setPrefixHide') };
  const gestures = { single: t('setGestureSingle'), double: t('setGestureDouble'), hold: t('setGestureHold') };
  const defaults = useMemo(() => defaultFieldMapPreferences(), []);
  const map = preferences.map;
  const isDefault = map.mapSheetMiddlePercent === defaults.mapSheetMiddlePercent
    && map.sheetDragMode === defaults.sheetDragMode
    && map.backgroundOpacity === defaults.backgroundOpacity
    && map.showZoomButtons === defaults.showZoomButtons
    && map.boothPrefix === defaults.boothPrefix
    && map.mapControlsCorner === defaults.mapControlsCorner
    && map.locateDragMode === defaults.locateDragMode
    && map.routeNavLowCorner === defaults.routeNavLowCorner
    && map.routeNavMiddlePlacement === defaults.routeNavMiddlePlacement
    && map.gestures.double === defaults.gestures.double && map.gestures.hold === defaults.gestures.hold;
  const middleInSheet = map.routeNavMiddlePlacement === 'sheet';
  // Free mode has no fixed middle stop; the same value sets where a fresh drawer first opens.
  const freeSheet = map.sheetDragMode === 'free';
  const tierId = useId();

  function updateMap(partial: Partial<FieldMapPreferences>) {
    onChange(v => ({ ...v, map: { ...v.map, ...partial } }));
  }

  return <div className="field-settings-subpage">
    <SectionCard title={t('setMapDisplayTitle')} icon={<MapIcon {...sectionIcon} />}>
      <SegmentedRow<FieldMapSheetDragMode>
        label={t('setMapSheetModeLabel')}
        value={map.sheetDragMode}
        options={FIELD_MAP_SHEET_DRAG_MODES}
        labels={sheetDragLabels}
        onChange={sheetDragMode => updateMap({ sheetDragMode })}
        hint={sheetDragHints[map.sheetDragMode]}
      />
      <PercentageSlider label={freeSheet ? t('setMapSheetFreeHeight') : t('setMapSheetSnapHeight')} value={map.mapSheetMiddlePercent}
        min={FIELD_MAP_SHEET_MIDDLE_PERCENT.min} max={FIELD_MAP_SHEET_MIDDLE_PERCENT.max}
        defaultValue={FIELD_MAP_SHEET_MIDDLE_PERCENT.default}
        onChange={mapSheetMiddlePercent => updateMap({ mapSheetMiddlePercent })} />
      <div className="field-settings-sheet-preview" aria-hidden="true"
        style={{ '--map-middle': `${map.mapSheetMiddlePercent}%`, '--map-opacity': `${map.backgroundOpacity / 100}` } as CSSProperties}>
        <span className="map-area">
          <span className="map-area-grid" />
          <span className="map-area-label"><MapIcon size={11} strokeWidth={2.5} />{t('setMapPreviewMap')}</span>
        </span>
        <span className="drawer-area">
          <span className="drawer-grabber" />
          <span className="drawer-badge">{freeSheet ? t('setMapPreviewInitial') : t('setMapPreviewDrawer')} · {map.mapSheetMiddlePercent}%</span>
          <span className="drawer-line" />
          <span className="drawer-line short" />
        </span>
      </div>
      {freeSheet && <p className="field-settings-hint">{t('setMapFreeHeightHint')}</p>}
      <PercentageSlider label={t('setMapBgOpacityLabel')} value={map.backgroundOpacity}
        onChange={backgroundOpacity => updateMap({ backgroundOpacity })} />
      <PillToggle label={t('setMapZoomBtnsLabel')} checked={map.showZoomButtons}
        onChange={showZoomButtons => updateMap({ showZoomButtons })} />
      <SegmentedRow<FieldMapPreferences['boothPrefix']>
        label={t('setMapPrefixLabel')}
        value={map.boothPrefix}
        options={FIELD_MAP_BOOTH_PREFIX_OPTIONS}
        labels={prefixLabels}
        onChange={boothPrefix => updateMap({ boothPrefix })}
      />
    </SectionCard>
    <SectionCard title={t('setMapFloatPosTitle')} icon={<Compass {...sectionIcon} />}>
      <SegmentedRow<FieldMapCorner>
        label={t('setMapControlsCornerLabel')}
        value={map.mapControlsCorner}
        options={FIELD_MAP_CORNERS}
        labels={cornerLabels}
        onChange={mapControlsCorner => updateMap({ mapControlsCorner })}
      />
      <SegmentedRow<FieldMapLocateDragMode>
        label={t('setMapLocateDragLabel')}
        value={map.locateDragMode}
        options={FIELD_MAP_LOCATE_DRAG_MODES}
        labels={locateLabels}
        onChange={locateDragMode => updateMap({ locateDragMode })}
        hint={locateHints[map.locateDragMode]}
      />
      <div className="field-settings-subblock">
        <div className="field-settings-subblock-head">
          <span className="field-settings-subblock-title"><Navigation size={14} strokeWidth={2.25} aria-hidden="true" />{t('setMapRouteNavGroupTitle')}</span>
        </div>
        <div className="field-settings-subblock-section" role="group" aria-labelledby={`${tierId}-low`}>
          <div className="field-settings-tier-head">
            <span id={`${tierId}-low`} className="field-settings-tier-pill">{t('setMapTierLow')}</span>
            <small>{t('setMapTierLowDesc')}</small>
          </div>
          <SegmentedRow<FieldMapCorner>
            label={t('setMapCornerLabel')}
            value={map.routeNavLowCorner}
            options={FIELD_MAP_CORNERS}
            labels={cornerLabels}
            onChange={routeNavLowCorner => updateMap({ routeNavLowCorner })}
            hint={t('setMapRouteNavLowHint')}
          />
        </div>
        <div className="field-settings-subblock-section field-settings-subblock-divider" role="group" aria-labelledby={`${tierId}-middle`}>
          <div className="field-settings-tier-head">
            <span id={`${tierId}-middle`} className="field-settings-tier-pill">{t('setMapTierMiddle')}</span>
            <small>{t('setMapTierMiddleDesc')}</small>
          </div>
          <PillToggle
            label={t('setMapShowInSheetLabel')}
            checked={middleInSheet}
            onChange={next => updateMap({ routeNavMiddlePlacement: next ? 'sheet' : map.routeNavLowCorner })}
          />
          {map.routeNavMiddlePlacement !== 'sheet' && <SegmentedRow<FieldMapCorner>
            label={t('setMapCornerLabel')}
            value={map.routeNavMiddlePlacement}
            options={FIELD_MAP_CORNERS}
            labels={cornerLabels}
            onChange={routeNavMiddlePlacement => updateMap({ routeNavMiddlePlacement })}
          />}
          <p className="field-settings-hint">{middleInSheet
            ? t('setMapInSheetHint')
            : t('setMapOutSheetHint')}</p>
        </div>
      </div>
    </SectionCard>
    <SectionCard title={t('setMapBoothGestureTitle')} icon={<Hand {...sectionIcon} />}>
      <div className="field-settings-choice-grid">
        <div className="field-settings-choice field-settings-choice-fixed">
          <span className="field-settings-choice-label">{gestures.single}</span>
          <span className="field-settings-choice-static">{t('setMapSingleOpenDetail')}</span>
        </div>
        {(['double', 'hold'] as const).map(gesture => <ChoiceSelect
          key={gesture} label={gestures[gesture]} value={map.gestures[gesture]}
          options={FIELD_MAP_BOOTH_ACTIONS} labels={mapActionLabels}
          group={{ label: t('setMapMarkOptgroup'), choices: FIELD_MAP_MARK_ACTIONS }}
          onChange={action => updateMap({ gestures: { ...map.gestures, [gesture]: action } })} />)}
      </div>
    </SectionCard>
    <ResetFooter disabled={isDefault} onClick={() => onChange(v => ({ ...v, map: { ...v.map,
      mapSheetMiddlePercent: defaults.mapSheetMiddlePercent, sheetDragMode: defaults.sheetDragMode,
      backgroundOpacity: defaults.backgroundOpacity,
      showZoomButtons: defaults.showZoomButtons, boothPrefix: defaults.boothPrefix,
      mapControlsCorner: defaults.mapControlsCorner,
      locateDragMode: defaults.locateDragMode,
      routeNavLowCorner: defaults.routeNavLowCorner,
      routeNavMiddlePlacement: defaults.routeNavMiddlePlacement,
      gestures: { ...defaults.gestures } } }))} />
  </div>;
}

export function MapHighlightsSubpage({ preferences, onChange }: FieldSettingsProps) {
  const { locale, t } = useFieldDeepMessages();
  const hlLabels = fieldDeepMapHighlightLabels(locale);
  const defaults = useMemo(() => defaultFieldMapPreferences(), []);
  const [openRule, setOpenRule] = useState<FieldMapHighlightRule | null>(null);
  const highlights = preferences.map.highlights;
  const isDefault = JSON.stringify(highlights) === JSON.stringify(defaults.highlights);
  const enabledCount = highlights.filter(entry => entry.opacity > 0).length;

  function updateHighlights(next: FieldMapHighlightSetting[]) {
    onChange(v => ({ ...v, map: { ...v.map, highlights: next } }));
  }
  function updateHighlight(rule: FieldMapHighlightSetting['rule'], partial: Partial<FieldMapHighlightSetting>) {
    updateHighlights(highlights.map(entry => entry.rule === rule ? { ...entry, ...partial } : entry));
  }

  return <div className="field-settings-subpage field-settings-highlights-subpage">
    <HighlightsLivePreview map={preferences.map} openRule={openRule} />
    <SectionCard title={t('setHighlightsTitle')} icon={<Palette {...sectionIcon} />}
      badge={<span className="field-settings-status-pill" data-tone={enabledCount > 0 ? 'accent' : undefined}>
        {t('setHighlightsEnabledBadge', { enabled: enabledCount, total: highlights.length })}
      </span>}>
      <p className="field-settings-hint">{t('setHighlightsHint')}</p>
      <FieldReorderList<FieldMapHighlightSetting>
        items={highlights}
        ariaLabel={t('setHighlightsListAria')}
        className="field-settings-highlights-list"
        getKey={item => item.rule}
        getLabel={item => hlLabels[item.rule]}
        onDragStart={() => setOpenRule(null)}
        onReorder={updateHighlights}
        renderRow={(item, index, { gripProps }) => <>
          <button {...gripProps} className="field-reorder-grip">
            <GripVertical size={16} aria-hidden="true" />
          </button>
          <button type="button" className="field-settings-highlight-main"
            aria-expanded={openRule === item.rule}
            data-off={item.opacity === 0 || undefined}
            onClick={() => setOpenRule(openRule === item.rule ? null : item.rule)}>
            <span className="field-settings-highlight-rank" aria-hidden="true">{index + 1}</span>
            <span className="field-settings-highlight-swatch" aria-hidden="true">
              <i style={highlightTileStyle(fieldMapHighlightPaint(highlightHex(FIELD_MAP_COLORS[item.color].hex, item.opacity / 100)))} />
            </span>
            <span className="field-settings-highlight-label">{hlLabels[item.rule]}</span>
            <small>{item.opacity === 0 ? t('setStatusDisabled') : `${item.opacity}%`}</small>
            <ChevronRight className="field-settings-highlight-chevron" size={16} aria-hidden="true" />
          </button>
          {openRule === item.rule && <HighlightEditor highlight={item}
            defaultHighlight={defaults.highlights.find(entry => entry.rule === item.rule) ?? item}
            onChange={partial => updateHighlight(item.rule, partial)} />}
        </>}
      />
    </SectionCard>
    <ResetFooter disabled={isDefault} onClick={() => updateHighlights(defaults.highlights.map(h => ({ ...h })))} />
  </div>;
}

type HighlightPreviewSample = { code: string; rules: readonly FieldMapHighlightRule[]; probe?: boolean };

const HIGHLIGHT_PREVIEW_SAMPLES: readonly HighlightPreviewSample[] = [
  { code: '东A-01a', rules: ['focused', 'high'] },
  { code: '东A-02a', rules: ['route-current', 'incomplete'] },
  { code: '东A-03a', rules: ['deferred', 'incomplete'] },
  { code: '东A-04a', rules: ['completed'] },
];
const HIGHLIGHT_PREVIEW_IDLE: HighlightPreviewSample = { code: '东A-05a', rules: ['teammate', 'normal'] };

/** Same `#rrggbbaa` encoding the live map feeds into FieldMapCanvas. */
function highlightHex(color: string, opacity: number) {
  return opacity > 0 ? color + Math.round(opacity * 255).toString(16).padStart(2, '0') : undefined;
}

function highlightTileStyle(paint: FieldMapHighlightPaint | undefined): CSSProperties | undefined {
  if (!paint) return undefined;
  return {
    '--field-highlight-fill': paint.fill,
    '--field-highlight-frame': `color-mix(in srgb, ${paint.stroke} ${Math.round(paint.strokeOpacity * 100)}%, transparent)`,
  } as CSSProperties;
}

function previewSample(map: FieldMapPreferences, rules: readonly FieldMapHighlightRule[]) {
  const active = new Set(rules);
  const resolved = resolveFieldMapHighlight(map, active);
  // Only used to label which tag won; the paint itself always comes from resolveFieldMapHighlight.
  const winner = resolved ? map.highlights.find(entry => entry.opacity > 0 && active.has(entry.rule))?.rule : undefined;
  return { winner, paint: fieldMapHighlightPaint(resolved && highlightHex(resolved.color, resolved.opacity)) };
}

function HighlightsLivePreview({ map, openRule }: { map: FieldMapPreferences; openRule: FieldMapHighlightRule | null }) {
  const { locale, t } = useFieldDeepMessages();
  const hlLabels = fieldDeepMapHighlightLabels(locale);
  const shortLabels = fieldDeepMapHighlightShortLabels(locale);
  const colorLabels = fieldDeepMapColorLabels(locale);
  const editing = openRule ? map.highlights.find(entry => entry.rule === openRule) : undefined;
  const samples: readonly HighlightPreviewSample[] = [
    ...HIGHLIGHT_PREVIEW_SAMPLES,
    editing ? { code: HIGHLIGHT_PREVIEW_IDLE.code, rules: [editing.rule], probe: true } : HIGHLIGHT_PREVIEW_IDLE,
  ];
  const editingOff = editing?.opacity === 0;

  return <div className="field-highlights-preview-sticky" aria-hidden="true">
    <div className="field-highlights-preview" data-editing={editing ? '' : undefined}>
      <div className="field-highlights-preview-head">
        <span className="field-highlights-preview-title">
          {editing ? <><b>{t('setHighlightsEditingBadge')}</b>{hlLabels[editing.rule]}</> : t('setHighlightsLivePreview')}
        </span>
        <span className="field-settings-status-pill" data-tone={editing && !editingOff ? 'accent' : undefined}>
          {editing ? editingOff ? t('setStatusDisabled') : `${colorLabels[editing.color]} · ${editing.opacity}%` : t('setHighlightsPriorityStack')}
        </span>
      </div>
      <div className="field-highlights-preview-board">
        {samples.map(sample => {
          const { winner, paint } = previewSample(map, sample.rules);
          const marked = Boolean(editing && (sample.probe || winner === editing.rule));
          return <span key={sample.code} className="field-highlights-preview-cell"
            data-probe={sample.probe || undefined} data-editing={marked || undefined}>
            <span className="field-highlights-preview-tile" data-highlighted={paint ? 'true' : undefined}
              data-off={sample.probe && !paint ? '' : undefined} style={highlightTileStyle(paint)}>
              <span className="field-highlights-preview-code">{sample.code}</span>
            </span>
            <span className="field-highlights-preview-tags">
              {sample.rules.map(rule => <span key={rule} data-win={rule === winner || undefined}
                data-editing={rule === openRule || undefined}>{shortLabels[rule]}</span>)}
            </span>
          </span>;
        })}
      </div>
    </div>
  </div>;
}

function HighlightEditor({ highlight, defaultHighlight, onChange }: {
  highlight: FieldMapHighlightSetting;
  defaultHighlight: FieldMapHighlightSetting;
  onChange: (partial: Partial<FieldMapHighlightSetting>) => void;
}) {
  const { locale, t } = useFieldDeepMessages();
  const colorLabels = fieldDeepMapColorLabels(locale);
  const colorGroup = useId();
  return <div className="field-settings-highlight-editor">
    <fieldset className="field-settings-colors">
      <legend>{t('setHighlightsColorLegend', { color: colorLabels[highlight.color] })}</legend>
      {mapColorKeys.map(option => <label key={option} title={colorLabels[option]}>
        <input type="radio" name={colorGroup} aria-label={colorLabels[option]}
          checked={option === highlight.color}
          onChange={() => onChange({ color: option })} />
        <i style={{ backgroundColor: FIELD_MAP_COLORS[option].hex }} aria-hidden="true" />
      </label>)}
    </fieldset>
    <div className="field-settings-opacity-row">
      <PercentageSlider label={t('setHighlightsOpacityLabel')} value={highlight.opacity}
        onChange={opacity => onChange({ opacity })} />
      {highlight.opacity > 0 ? <button type="button" className="field-settings-opacity-action"
        onClick={() => onChange({ opacity: 0 })}>{t('setHighlightsOffBtn')}</button>
        : <button type="button" className="field-settings-opacity-action" data-tone="accent"
          onClick={() => onChange({ opacity: defaultHighlight.opacity })}>{t('setHighlightsRestoreBtn', { opacity: defaultHighlight.opacity })}</button>}
    </div>
  </div>;
}

export function RouteStyleSubpage({ routeArrowStyle, onRouteArrowStyleChange }: FieldSettingsProps) {
  const { t } = useFieldDeepMessages();
  const isDefault = isFieldRouteArrowStyleEqual(routeArrowStyle, defaultFieldRouteArrowStyle);

  return <div className="field-settings-subpage field-settings-route-style-subpage">
    {/* Direct child of the subpage so it pins to the settings sheet scroller, above the editor card. */}
    <FieldRouteStylePreviewSticky style={routeArrowStyle} />
    <SectionCard title={t('setRouteStyleTitle')} icon={<Route {...sectionIcon} />}>
      <p className="field-settings-hint">{t('setRouteStyleHint')}</p>
      <FieldRouteArrowStyleEditor
        value={routeArrowStyle}
        onChange={patch => onRouteArrowStyleChange({ ...routeArrowStyle, ...patch })}
      />
    </SectionCard>
    <ResetFooter disabled={isDefault} onClick={() => onRouteArrowStyleChange({ ...defaultFieldRouteArrowStyle })} />
  </div>;
}

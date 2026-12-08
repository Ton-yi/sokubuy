import { useId, useMemo, useState, type CSSProperties } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, GripVertical } from 'lucide-react';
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
  type FieldMapCorner,
  type FieldMapHighlightSetting,
  type FieldMapPreferences,
} from '../lib/field-map-preferences.ts';
import {
  defaultFieldRouteArrowStyle,
  isFieldRouteArrowStyleEqual,
} from '../lib/field-route-arrow-style.ts';
import { FieldRouteArrowPreview, FieldRouteArrowStyleEditor } from './FieldRouteArrowSettings.tsx';
import { FieldReorderList } from './FieldReorderList.tsx';
import {
  ChoiceSelect,
  gestureNames,
  mapBoothPrefixLabels,
  mapColorKeys,
  PercentageSlider,
  PillToggle,
  ResetFooter,
  SectionCard,
  SegmentedRow,
  type FieldSettingsProps,
} from './FieldSettingsPrimitives.tsx';

export function MapDisplaySubpage({ preferences, onChange }: FieldSettingsProps) {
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

export function MapHighlightsSubpage({ preferences, onChange }: FieldSettingsProps) {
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

export function RouteStyleSubpage({ routeArrowStyle, onRouteArrowStyleChange }: FieldSettingsProps) {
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

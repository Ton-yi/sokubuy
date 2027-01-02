import type { CSSProperties } from 'react';
import { ArrowLeft, ArrowRight, ChevronRight, ChevronsUpDown, Pencil, Plus } from 'lucide-react';
import {
  FIELD_TASK_DENSITIES,
  FIELD_TASK_DENSITY_HEIGHTS,
  type FieldAction,
  type FieldGestures,
  type FieldImageAction,
  type FieldPreferencesValue,
  type FieldSide,
  type FieldTaskDensity,
  type FieldTaskPreferences,
} from '../lib/field-preferences.ts';
import {
  FIELD_MAP_SHEET_DRAG_MODES,
  type FieldMapPreferences,
  type FieldMapSheetDragMode,
  type FieldTeammatePresencePreferences,
} from '../lib/field-map-preferences.ts';
import { DEFAULT_DEFERRAL_LISTS, type EventDeferralListConfig } from '../lib/event-preferences.ts';
import { DeferralIconGlyph } from './field/DeferralListPills.tsx';
import { resolveFieldRouteSegmentOpacities, type FieldRouteArrowStyle } from '../lib/field-route-arrow-style.ts';
import { fieldRouteArrowMetrics } from '../lib/field-route-map.ts';
import { isEffectiveSwipeActive } from '../lib/field-settings-presets.ts';
import { PRESENCE_INITIAL_OPACITY, presenceMarkerSpec, presenceOutlineColor } from '../lib/field-teammate-presence.ts';
import type { SupportedLocale } from '../i18n/index.ts';
import {
  fieldSheetDragModeHints, fieldSheetDragModeLabels, fieldTaskDensityLabels, getFieldTranslator, useFieldMessages,
} from '../i18n/field.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import { fieldDeepActionLabels, fieldDeepCompactSwipeLabels, fieldDeepImageActionLabels } from '../i18n/field-deep-helpers.ts';
import { PercentageSlider, SegmentedRow, swipeActionIcons, type FieldSettingsProps } from './FieldSettingsPrimitives.tsx';

type GestureAction = FieldAction | FieldImageAction;
type GestureSurface = 'checkbox' | 'image' | 'body';
type BentoCopy = {
  preview: string;
  customized: string;
  drawer: Record<FieldMapSheetDragMode, (percent: number) => string>;
  gestures: string;
  swipe: Record<FieldSide, string>;
  surface: Record<GestureSurface, string>;
  /** Short runner wording for actions without a compact swipe caption. */
  words: Partial<Record<GestureAction, string>>;
  hints: { deferral: string; zoomButtons: string; chatRoom: string };
};

const COPY: Readonly<Record<SupportedLocale, BentoCopy>> = {
  'zh-CN': {
    preview: '即时预览',
    customized: '已自订',
    drawer: { snap: percent => `中档停在 ${percent}%`, free: percent => `初始悬停 ${percent}%` },
    gestures: '手势一览',
    swipe: { left: '左滑', right: '右滑' },
    surface: { checkbox: '点勾选框', image: '点缩略图', body: '点卡片' },
    words: {
      'complete-full': '完成', select: '多选', 'mark-partial': '标记少货', 'mark-unavailable': '标记无货',
      view: '看缩略图', switch: '换图', none: '无操作',
    },
    hints: {
      deferral: '队伍太长先跳过，到点提醒你回来买。',
      zoomButtons: '一手拎东西时，拇指点按就能缩放地图。',
      chatRoom: '换展厅或换日时自动进对应聊天室，不怕消息发错房间。',
    },
  },
  ja: {
    preview: 'プレビュー',
    customized: 'カスタム済み',
    drawer: { snap: percent => `中段 ${percent}%`, free: percent => `初期位置 ${percent}%` },
    gestures: 'ジェスチャー早見',
    swipe: { left: '左スワイプ', right: '右スワイプ' },
    surface: { checkbox: 'チェックを押すと', image: '画像を押すと', body: 'カードを押すと' },
    words: {
      'complete-full': '完了', select: '複数選択', 'mark-partial': '一部購入', 'mark-unavailable': '完売',
      view: '画像を見る', switch: '画像切替', none: '操作なし',
    },
    hints: {
      deferral: '列が長いときは後回しにして、時間になったら通知でお知らせします。',
      zoomButtons: '荷物で片手がふさがっていても、親指だけで拡大・縮小できます。',
      chatRoom: 'ホールや開催日を切り替えると対応するルームに移り、誤送信を防げます。',
    },
  },
  en: {
    preview: 'Live preview',
    customized: 'Customized',
    drawer: { snap: percent => `Mid stop at ${percent}%`, free: percent => `Starts at ${percent}%` },
    gestures: 'Gestures at a glance',
    swipe: { left: 'Swipe left', right: 'Swipe right' },
    surface: { checkbox: 'On the checkbox', image: 'On the thumbnail', body: 'On the card' },
    words: {
      'complete-full': 'Done', select: 'Multi-select', 'mark-partial': 'Partial', 'mark-unavailable': 'Sold out',
      view: 'View image', switch: 'Swap image', none: 'None',
    },
    hints: {
      deferral: 'Skip a long line now and get a reminder when it is time to go back.',
      zoomButtons: 'Zoom the map with one thumb while your other hand is full.',
      chatRoom: 'Changing hall or day opens the matching room, so messages never land in the wrong one.',
    },
  },
};

export function fieldSettingsBentoCopy(locale: SupportedLocale): BentoCopy {
  return COPY[locale];
}

/** Marks a row or section that differs from the factory defaults. Decorative unless it carries a label. */
export function CustomDot({ label }: { label?: string }) {
  return <span className="field-settings-custom-dot" data-customized="true" title={label}
    role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}

// ── Drawer & card density ───────────────────────────────────────────────────

function MiniPhone({ map }: { map: FieldMapPreferences }) {
  const style = {
    '--mini-middle': `${map.mapSheetMiddlePercent}%`,
    '--mini-map-opacity': String(map.backgroundOpacity / 100),
  } as CSSProperties;
  return <span className="field-settings-mini-phone" data-drag-mode={map.sheetDragMode} style={style} aria-hidden="true">
    <i className="field-settings-mini-map" />
    <span className="field-settings-mini-drawer"><i /><b>{map.mapSheetMiddlePercent}%</b><i /><i /></span>
    {map.sheetDragMode === 'snap'
      ? (['high', 'middle', 'low'] as const).map(stop => <i key={stop} className="field-settings-mini-stop" data-stop={stop} />)
      : <>
        <i className="field-settings-mini-track" />
        <span className="field-settings-mini-grip"><ChevronsUpDown size={12} strokeWidth={2.75} /></span>
      </>}
  </span>;
}

function MiniThumb({ kind }: { kind: FieldTaskPreferences['thumbnail'] }) {
  // Re-keyed so the pop animation confirms each thumbnail switch.
  return <svg key={kind} className="field-settings-mini-thumb" data-thumbnail={kind} viewBox="0 0 24 24" focusable="false">
    {kind === 'catalog' && <>
      <rect data-part="art" width="24" height="24" />
      <circle data-part="glyph" cx="12" cy="10.5" r="4" />
      <path data-part="glyph" d="M4.5 24c0-5.6 3.4-8 7.5-8s7.5 2.4 7.5 8z" />
      <rect data-part="glyph" x="3" y="2.5" width="9" height="2" rx="1" />
    </>}
    {kind === 'map' && <>
      <path data-part="grid" d="M0 8h24M0 16h24M8 0v24M16 0v24" />
      <rect data-part="mark" x="8.8" y="8.8" width="6.4" height="6.4" rx="1" />
    </>}
    {kind === 'booth' && <>
      <path data-part="art" d="M2 4h20v5H2z" />
      <path data-part="grid" d="M4 9v12M20 9v12" />
      <rect data-part="mark" x="5" y="14" width="14" height="6" rx="1" />
    </>}
  </svg>;
}

/** The live card at three-quarter scale; the wrapper sets the height so ghosts and card resize together. */
function miniCardStyle(density: FieldTaskDensity) {
  return { '--mini-card-h': `${Math.round(FIELD_TASK_DENSITY_HEIGHTS[density] * 0.75)}px` } as CSSProperties;
}

function MiniTaskCard({ task }: { task: FieldTaskPreferences }) {
  const check = (task.controls === 'both' || task.controls === 'checkbox') && <i className="field-settings-mini-check" />;
  const thumb = (task.controls === 'both' || task.controls === 'image') && <MiniThumb kind={task.thumbnail} />;
  return <span className="field-settings-mini-card" data-density={task.density}
    data-check-side={task.checkSide} data-image-side={task.imageSide}>
    {task.checkSide === 'left' && check}
    {task.imageSide === 'left' && thumb}
    <span className="field-settings-mini-body"><b>A-12a</b><i /><i /></span>
    {task.imageSide === 'right' && thumb}
    {task.showMoreActions && <i className="field-settings-mini-more" />}
    {task.checkSide === 'right' && check}
  </span>;
}

/** High-frequency controls adjusted mid-run without drilling into a subpage, under a preview that follows every tap.
 *  They write the same preference keys as their subpages, so both stay in sync. */
export function QuickAdjustBento({ preferences, onChange, customized }: Pick<FieldSettingsProps, 'preferences' | 'onChange'> & {
  customized: boolean;
}) {
  const { locale, t } = useFieldMessages();
  const { t: td } = useFieldDeepMessages();
  const copy = COPY[locale];
  const { map, normal } = preferences;
  const dragLabels = fieldSheetDragModeLabels(locale);
  const densityLabels = fieldTaskDensityLabels(locale);
  const thumbLabels = { map: td('cardImgMap'), booth: td('cardImgBooth'), catalog: td('cardImgCatalog') };
  const height = FIELD_TASK_DENSITY_HEIGHTS[normal.density];
  const showsThumb = normal.controls === 'both' || normal.controls === 'image';
  return <div className="field-settings-quick-group" role="group" aria-label={t('settingsQuickAdjustAria')}>
    <div className="field-settings-bento-head">
      <span className="field-settings-label">{copy.preview}</span>
      {customized && <CustomDot label={copy.customized} />}
    </div>
    <div className="field-settings-bento-stage">
      <figure>
        <MiniPhone map={map} />
        <figcaption><strong>{dragLabels[map.sheetDragMode]}</strong>{copy.drawer[map.sheetDragMode](map.mapSheetMiddlePercent)}</figcaption>
      </figure>
      <figure>
        <span className="field-settings-mini-list" style={miniCardStyle(normal.density)} aria-hidden="true">
          <MiniTaskCard task={normal} />
          <i className="field-settings-mini-ghost" /><i className="field-settings-mini-ghost" /><i className="field-settings-mini-ghost" />
        </span>
        <figcaption><strong>{densityLabels[normal.density]}</strong>{showsThumb ? `${height}px · ${thumbLabels[normal.thumbnail]}` : `${height}px`}</figcaption>
      </figure>
    </div>
    <div className="field-settings-quick-item">
      <SegmentedRow<FieldMapSheetDragMode> label={t('settingsSheetDragMode')} value={map.sheetDragMode}
        options={FIELD_MAP_SHEET_DRAG_MODES} labels={dragLabels}
        onChange={sheetDragMode => onChange(v => ({ ...v, map: { ...v.map, sheetDragMode } }))}
        hint={fieldSheetDragModeHints(locale)[map.sheetDragMode]} />
    </div>
    <div className="field-settings-quick-item">
      <PercentageSlider label={t('settingsBgOpacity')} value={map.backgroundOpacity}
        onChange={backgroundOpacity => onChange(v => ({ ...v, map: { ...v.map, backgroundOpacity } }))} />
    </div>
    <div className="field-settings-quick-item">
      <SegmentedRow<FieldTaskDensity> label={t('settingsTaskDensity')} value={normal.density}
        options={FIELD_TASK_DENSITIES} labels={densityLabels}
        onChange={density => onChange(v => ({ ...v, normal: { ...v.normal, density } }))}
        hint={t('settingsDensityHint', { height })} />
    </div>
  </div>;
}

// ── Gesture & swipe map ─────────────────────────────────────────────────────


/** The current to-do card bindings in one glance; the whole card opens the task-card subpage. */
export function GestureMapCard({ preferences, lists = DEFAULT_DEFERRAL_LISTS, customized, onOpen }: {
  lists?: readonly EventDeferralListConfig[];
  preferences: FieldPreferencesValue; customized: boolean; onOpen: (opener: HTMLButtonElement) => void;
}) {
  const { locale, t } = useFieldDeepMessages();
  const tf = getFieldTranslator(locale);
  const copy = COPY[locale];
  const { normal: task, deferral } = preferences;
  const words: Partial<Record<GestureAction, string>> = {
    ...fieldDeepImageActionLabels(locale), ...fieldDeepActionLabels(locale), ...fieldDeepCompactSwipeLabels(locale), ...copy.words,
  };
  // The strip follows the control the runner actually sees on the card.
  const surface: GestureSurface = task.controls === 'both' || task.controls === 'checkbox' ? 'checkbox'
    : task.controls === 'image' ? 'image' : 'body';
  const bindings: FieldGestures<GestureAction> = task[surface];
  const gestures = [['single', t('setGestureSingle')], ['double', t('setGestureDouble')], ['hold', t('setGestureHold')]] as const;

  function swipeChip(side: FieldSide) {
    const swipe = task.swipe[side];
    const mode = isEffectiveSwipeActive(swipe, deferral.enabled) ? swipe.mode : 'none';
    const actions = mode === 'icons' ? swipe.actions.slice(0, 3) : [];
    return <span className="field-settings-gesture-swipe" data-side={side} data-mode={mode}>
      <span className="field-settings-gesture-direction">
        {side === 'left' && <ArrowLeft size={12} strokeWidth={2.5} aria-hidden="true" />}
        {copy.swipe[side]}
        {side === 'right' && <ArrowRight size={12} strokeWidth={2.5} aria-hidden="true" />}
      </span>
      {mode !== 'none' && <span className="field-settings-gesture-icons" aria-hidden="true">
        {/* With three or more lists the card's rail shows one add button, otherwise one button per list. */}
        {mode === 'defer' ? (lists.length > 2 ? <Plus size={15} />
          : lists.map(list => <DeferralIconGlyph key={list.id} icon={list.icon} size={15} />)) : actions.map(action => {
          const Icon = swipeActionIcons[action] ?? Pencil;
          return <Icon key={action} size={14} />;
        })}
      </span>}
      <span className="field-settings-gesture-text">{mode === 'defer' ? tf('summarySwipeDefer')
        : mode === 'none' ? tf('summarySwipeNone') : actions.map(action => words[action] ?? action).join(' · ')}</span>
    </span>;
  }

  return <button type="button" className="field-settings-gesture-map" data-settings-gesture-map=""
    onClick={event => onOpen(event.currentTarget)}>
    <span className="field-settings-gesture-head">
      <span className="field-settings-label">{copy.gestures}</span>
      {customized && <CustomDot label={copy.customized} />}
      <ChevronRight className="field-settings-drill-chevron" size={16} aria-hidden="true" />
    </span>
    <span className="field-settings-gesture-stage">
      {swipeChip('left')}
      <span className="field-settings-gesture-card" style={miniCardStyle(task.density)} aria-hidden="true"><MiniTaskCard task={task} /></span>
      {swipeChip('right')}
    </span>
    <span className="field-settings-gesture-strip" data-surface={surface}>
      <small>{copy.surface[surface]}</small>
      {gestures.map(([gesture, name]) => <span key={gesture} className="field-settings-gesture-badge" data-gesture={gesture}>
        <small>{name}</small><b>{words[bindings[gesture]] ?? bindings[gesture]}</b>
      </span>)}
    </span>
  </button>;
}

// ── Inline row previews ─────────────────────────────────────────────────────

/** The current route leg with the live color, dash rhythm, arrowhead and start cap, drawn from the map's own metrics. */
export function RouteStyleMini({ style, title }: { style: FieldRouteArrowStyle; title: string }) {
  const { arrowWidthPixels: headLength, arrowHeightPixels: headHeight, capPixels } = fieldRouteArrowMetrics(style);
  const tip = 69;
  const back = tip - headLength;
  const joint = style.arrowHead === 'standard' ? back + headLength * 0.25 : back;
  const start = 3 + capPixels / 2;
  const capFill = style.startCapColor ?? style.color;
  // A fully transparent route would leave an empty swatch, so the preview keeps a faint floor.
  const opacity = Math.max(0.3, resolveFieldRouteSegmentOpacities(style, true).currentOpacity);
  return <span className="field-settings-mini-route" data-pattern={style.pattern} title={title} aria-hidden="true">
    <svg viewBox="0 0 72 30" focusable="false"><g opacity={opacity}>
      <line x1={start} y1="15" x2={joint} y2="15" stroke={style.color} strokeWidth={style.width}
        strokeDasharray={style.pattern === 'dashed' ? `${style.width * 3} ${style.width * 2.4}` : undefined} />
      {style.startCap === 'circle' && <circle cx={start} cy="15" r={capPixels / 2} fill={capFill} />}
      {style.startCap === 'square' && <rect x="3" y={15 - capPixels / 2} width={capPixels} height={capPixels} fill={capFill} />}
      {style.arrowHead !== 'none' && <path fill={style.arrowHeadColor ?? style.color}
        d={`M${back} ${15 - headHeight / 2}L${tip} 15L${back} ${15 + headHeight / 2}L${joint} 15Z`} />}
    </g></svg>
  </span>;
}

/** A teammate just seen (breathing ring) beside one that has settled at the minimum opacity. */
export function PresenceHaloMini({ presence }: { presence: FieldTeammatePresencePreferences }) {
  const outline = presenceOutlineColor(presence.outline);
  const style = {
    '--halo-size': `${Math.round(presenceMarkerSpec(presence.size).avatar * 0.72)}px`,
    '--halo-fresh': String(PRESENCE_INITIAL_OPACITY),
    '--halo-settled': String(presence.minOpacityPercent / 100),
    '--halo-breath': `${(1.2 + presence.decaySeconds / 60).toFixed(2)}s`,
    ...(outline ? { '--halo-outline': outline } : {}),
  } as CSSProperties;
  return <span className="field-settings-mini-halo" data-off={presence.enabled ? undefined : ''} style={style} aria-hidden="true">
    <i data-age="fresh" /><i data-age="settled" />
  </span>;
}

export function DeferralIconPair({ deferral, lists = DEFAULT_DEFERRAL_LISTS }: {
  deferral: FieldPreferencesValue['deferral']; lists?: readonly EventDeferralListConfig[];
}) {
  return <span className="field-settings-mini-deferral" data-off={deferral.enabled ? undefined : ''} aria-hidden="true">
    {lists.slice(0, 4).map(list => <i key={list.id} data-deferral-color={list.color} style={{ color: 'var(--dl-fg)' }}>
      <DeferralIconGlyph icon={list.icon} size={12} />
    </i>)}
  </span>;
}

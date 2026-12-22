import type { SupportedLocale } from './index.ts';
import { getFieldDeepTranslator, type FieldDeepMessageKey } from './field-deep.ts';
import { fieldRouteArrowColorLabel } from '../lib/field-route-arrow-style.ts';
import type { AppearanceMode, AppearanceTheme } from '../lib/appearance.ts';
import type {
  FieldAction,
  FieldDetailSection,
  FieldImageAction,
  FieldSide,
  FieldTaskDensity,
  FieldTimeStep,
} from '../lib/field-preferences.ts';
import type {
  FieldMapBoothAction,
  FieldMapColor,
  FieldMapCorner,
  FieldMapHighlightRule,
  FieldMapLocateDragMode,
} from '../lib/field-map-preferences.ts';
import type { FieldTaskPresetId, FieldTaskPresetSlot } from '../lib/field-settings-presets.ts';
import type { FieldDeferralKind } from '../lib/field-deferrals.ts';
import type { ViewerInput, ViewerShortcut } from '../lib/image-viewer-chrome.ts';
import type { FormalVersion } from '../lib/field-formal-settlement.ts';
import type { ReconciliationLine } from '../lib/field-reconciliation.ts';
import type { FieldChatBooth } from '../lib/field-chat-booths.ts';

export function fieldDeepActionLabels(locale: SupportedLocale): Record<FieldAction, string> {
  const t = getFieldDeepTranslator(locale);
  return {
    detail: t('enumActionDetail'),
    'focus-price': t('enumActionFocusPrice'),
    'focus-note': t('enumActionFocusNote'),
    'view-current-image': t('enumActionViewCurrentImage'),
    'catalog-images': t('enumActionCatalogImages'),
    'booth-photo': t('enumActionBoothPhoto'),
    'open-booth-url': t('enumActionOpenBoothUrl'),
    camera: t('enumActionCamera'),
    select: t('enumActionSelect'),
    'mark-partial': t('enumActionMarkPartial'),
    'edit-partial': t('enumActionEditPartial'),
    'mark-unavailable': t('enumActionMarkUnavailable'),
    'edit-unavailable': t('enumActionEditUnavailable'),
    'complete-full': t('enumActionCompleteFull'),
    'complete-partial': t('enumActionCompletePartial'),
    'complete-unavailable': t('enumActionCompleteUnavailable'),
    'complete-cancelled': t('enumActionCompleteCancelled'),
    none: t('enumActionNone'),
    locate: t('enumActionLocate'),
    share: t('enumActionShare'),
  };
}

export function fieldDeepImageActionLabels(locale: SupportedLocale): Record<FieldImageAction, string> {
  const t = getFieldDeepTranslator(locale);
  const actions = fieldDeepActionLabels(locale);
  return {
    view: t('setImgActionView'),
    'view-current-image': actions['view-current-image'],
    switch: t('setImgActionSwitch'),
    'open-booth-url': actions['open-booth-url'],
    select: actions.select,
    'complete-full': actions['complete-full'],
    'complete-partial': actions['complete-partial'],
    'edit-partial': actions['edit-partial'],
    'complete-unavailable': actions['complete-unavailable'],
    'complete-cancelled': actions['complete-cancelled'],
  };
}

export function fieldDeepCompactSwipeLabels(locale: SupportedLocale): Partial<Record<FieldAction, string>> {
  const t = getFieldDeepTranslator(locale);
  return {
    detail: t('cardCompactDetail'),
    'focus-price': t('cardCompactFocusPrice'),
    'focus-note': t('cardCompactFocusNote'),
    'view-current-image': t('cardCompactViewCurrentImage'),
    'catalog-images': t('cardCompactCatalogImages'),
    'booth-photo': t('cardCompactBoothPhoto'),
    'open-booth-url': t('cardCompactOpenBoothUrl'),
    camera: t('cardCompactCamera'),
    'edit-partial': t('cardCompactEditPartial'),
    'edit-unavailable': t('cardCompactEditUnavailable'),
    'complete-partial': t('cardCompactCompletePartial'),
    'complete-unavailable': t('cardCompactCompleteUnavailable'),
    'complete-cancelled': t('cardCompactCompleteCancelled'),
    locate: t('cardCompactLocate'),
    share: t('cardCompactShare'),
  };
}

export function fieldDeepDetailSectionLabels(locale: SupportedLocale): Record<FieldDetailSection, string> {
  const t = getFieldDeepTranslator(locale);
  return {
    goods: t('enumDetailGoods'),
    purchase: t('enumDetailPurchase'),
    notes: t('enumDetailNotes'),
    images: t('enumDetailImages'),
    comments: t('enumDetailComments'),
    deferral: t('enumDetailDeferral'),
  };
}

export function fieldDeepMapActionLabels(locale: SupportedLocale): Record<FieldMapBoothAction, string> {
  const t = getFieldDeepTranslator(locale);
  return {
    'mark-menu': t('enumMapActMarkMenu'),
    mark: t('enumMapActMark'),
    'mark-chat': t('enumMapActMarkChat'),
    'focus-todo': t('enumMapActFocusTodo'),
    'focus-comparison': t('enumMapActFocusComparison'),
    'catalog-images': t('enumMapActCatalogImages'),
    'booth-photo': t('enumMapActBoothPhoto'),
  };
}

export function fieldDeepMapColorLabels(locale: SupportedLocale): Record<FieldMapColor, string> {
  const t = getFieldDeepTranslator(locale);
  return {
    rose: t('enumMapColorRose'),
    red: t('enumMapColorRed'),
    orange: t('enumMapColorOrange'),
    amber: t('enumMapColorAmber'),
    yellow: t('enumMapColorYellow'),
    lime: t('enumMapColorLime'),
    green: t('enumMapColorGreen'),
    teal: t('enumMapColorTeal'),
    cyan: t('enumMapColorCyan'),
    blue: t('enumMapColorBlue'),
    purple: t('enumMapColorPurple'),
    gray: t('enumMapColorGray'),
  };
}

export function fieldDeepMapHighlightLabels(locale: SupportedLocale): Record<FieldMapHighlightRule, string> {
  const t = getFieldDeepTranslator(locale);
  return {
    teammate: t('enumHlTeammate'),
    focused: t('enumHlFocused'),
    'route-current': t('enumHlRouteCurrent'),
    previous: t('enumHlPrevious'),
    'route-next': t('enumHlRouteNext'),
    deferred: t('enumHlDeferred'),
    normal: t('enumHlNormal'),
    high: t('enumHlHigh'),
    low: t('enumHlLow'),
    completed: t('enumHlCompleted'),
    incomplete: t('enumHlIncomplete'),
  };
}

export function fieldDeepMapHighlightShortLabels(locale: SupportedLocale): Record<FieldMapHighlightRule, string> {
  const t = getFieldDeepTranslator(locale);
  return {
    teammate: t('enumHlShortTeammate'),
    focused: t('enumHlShortFocused'),
    'route-current': t('enumHlShortRouteCurrent'),
    previous: t('enumHlShortPrevious'),
    'route-next': t('enumHlShortRouteNext'),
    deferred: t('enumHlShortDeferred'),
    normal: t('enumHlShortNormal'),
    high: t('enumHlShortHigh'),
    low: t('enumHlShortLow'),
    completed: t('enumHlShortCompleted'),
    incomplete: t('enumHlShortIncomplete'),
  };
}

export function fieldDeepMapCornerLabels(locale: SupportedLocale): Record<FieldMapCorner, string> {
  const t = getFieldDeepTranslator(locale);
  return {
    'bottom-left': t('enumCornerBottomLeft'),
    'bottom-right': t('enumCornerBottomRight'),
    'top-left': t('enumCornerTopLeft'),
    'top-right': t('enumCornerTopRight'),
  };
}

export function fieldDeepLocateDragLabels(locale: SupportedLocale): Record<FieldMapLocateDragMode, string> {
  const t = getFieldDeepTranslator(locale);
  return { joystick: t('enumLocateDragJoystick'), zoom: t('enumLocateDragZoom') };
}

export function fieldDeepLocateDragHints(locale: SupportedLocale): Record<FieldMapLocateDragMode, string> {
  const t = getFieldDeepTranslator(locale);
  return { joystick: t('enumLocateDragJoystickHint'), zoom: t('enumLocateDragZoomHint') };
}

export function fieldDeepAppearanceModeLabels(locale: SupportedLocale): Record<AppearanceMode, string> {
  const t = getFieldDeepTranslator(locale);
  return { light: t('setAppearModeLight'), dark: t('setAppearModeDark'), system: t('setAppearModeSystem') };
}

export function fieldDeepAppearanceThemeMeta(locale: SupportedLocale): Record<AppearanceTheme, { label: string; note: string }> {
  const t = getFieldDeepTranslator(locale);
  return {
    pine: { label: t('setAppearThemePineLabel'), note: t('setAppearThemePineNote') },
    sky: { label: t('setAppearThemeSkyLabel'), note: t('setAppearThemeSkyNote') },
    terracotta: { label: t('setAppearThemeClayLabel'), note: t('setAppearThemeClayNote') },
    indigo: { label: t('setAppearThemeIndigoLabel'), note: t('setAppearThemeIndigoNote') },
  };
}

export function fieldDeepDeferralKindLongLabels(locale: SupportedLocale): Record<FieldDeferralKind, string> {
  const t = getFieldDeepTranslator(locale);
  return { general: t('deferralKindGeneralLabel'), signing: t('deferralKindSigningLabel') };
}

export function fieldDeepTimeStepLabels(locale: SupportedLocale): Record<FieldTimeStep, string> {
  const t = getFieldDeepTranslator(locale);
  return {
    5: t('setDeferralStepMinutes', { minutes: 5 }),
    10: t('setDeferralStepMinutes', { minutes: 10 }),
    15: t('setDeferralStepMinutes', { minutes: 15 }),
  };
}

export function fieldDeepSideLabels(locale: SupportedLocale): Record<FieldSide, string> {
  const t = getFieldDeepTranslator(locale);
  return { left: t('setSideLeft'), right: t('setSideRight') };
}

export function fieldDeepDensityLayoutDescs(locale: SupportedLocale): Record<FieldTaskDensity, string> {
  const t = getFieldDeepTranslator(locale);
  return {
    standard: t('setCardDensityStdDesc'),
    medium: t('setCardDensityMedDesc'),
    compact: t('setCardDensityCmpDesc'),
    minimal: t('setCardDensityMinDesc'),
  };
}

export function fieldDeepPresetCopy(locale: SupportedLocale, id: FieldTaskPresetId): { label: string; caption: string } {
  const t = getFieldDeepTranslator(locale);
  if (id === 'one-hand') return { label: t('enumPresetOneHandLabel'), caption: t('enumPresetOneHandCaption') };
  if (id === 'minimal') return { label: t('enumPresetMinimalLabel'), caption: t('enumPresetMinimalCaption') };
  return { label: t('enumPresetStandardLabel'), caption: t('enumPresetStandardCaption') };
}

export function fieldDeepPresetDisplayLabel(locale: SupportedLocale, slot: FieldTaskPresetSlot): string {
  return slot.customized ? slot.label : fieldDeepPresetCopy(locale, slot.id).label;
}

const ROUTE_COLOR_HEX_KEYS: Readonly<Record<string, FieldDeepMessageKey>> = {
  '#e52521': 'routeColorVermilion',
  '#ea580c': 'routeColorBrightOrange',
  '#ca8a04': 'routeColorAmber',
  '#16a34a': 'routeColorEmerald',
  '#0d9488': 'routeColorTeal',
  '#2563eb': 'routeColorCobalt',
  '#7c3aed': 'routeColorViolet',
  '#db2777': 'routeColorMagenta',
  '#1f2937': 'routeColorInkBlack',
};

export function fieldDeepRouteColorLabel(locale: SupportedLocale, hex: string): string {
  const key = ROUTE_COLOR_HEX_KEYS[hex.trim().toLowerCase()];
  return key ? getFieldDeepTranslator(locale)(key) : fieldRouteArrowColorLabel(hex);
}

export function fieldDeepFormalVersionLabels(locale: SupportedLocale): Record<FormalVersion['kind'], string> {
  const t = getFieldDeepTranslator(locale);
  return { freeze: t('formalKindFreeze'), correction: t('formalKindCorrection'), transfer: t('formalKindTransfer') };
}

export function fieldDeepLedgerResultLabels(locale: SupportedLocale): Record<NonNullable<ReconciliationLine['resultStatus']>, string> {
  const t = getFieldDeepTranslator(locale);
  return {
    purchased: t('formalResultPurchased'),
    partial: t('formalResultPartial'),
    unavailable: t('formalResultUnavailable'),
    cancelled: t('formalResultCancelled'),
  };
}

export function fieldDeepChatBoothStatusLabels(locale: SupportedLocale): Record<FieldChatBooth['status'], string> {
  const t = getFieldDeepTranslator(locale);
  return {
    pending: t('chatBoothStatusPending'),
    partial: t('chatBoothStatusPartial'),
    complete: t('chatBoothStatusComplete'),
    unavailable: t('chatBoothStatusUnavailable'),
    empty: t('chatBoothStatusEmpty'),
  };
}

export function fieldDeepViewerHintText(locale: SupportedLocale, input: ViewerInput, multiple = true): string[] {
  const t = getFieldDeepTranslator(locale);
  if (input === 'touch') {
    return [
      t('viewerHintTouchPinch'),
      multiple ? t('viewerHintTouchSwipeMulti') : t('viewerHintTouchSwipeSingle'),
      t('viewerHintTouchTap'),
    ];
  }
  return [
    t('viewerHintMouseWheel'),
    multiple ? t('viewerHintMouseNavMulti') : t('viewerHintMouseNavSingle'),
    t('viewerHintMouseHelp'),
  ];
}

export function fieldDeepViewerShortcuts(locale: SupportedLocale, mac = false): ViewerShortcut[] {
  const t = getFieldDeepTranslator(locale);
  return [
    { keys: ['←', '→'], label: t('viewerKeyPrevNext') },
    { keys: ['+', '-'], label: t('viewerKeyZoomInOut') },
    { keys: ['0'], label: t('viewerKeyZoomReset') },
    { keys: ['R'], label: t('viewerKeyRotate') },
    { keys: [mac ? '⌘' : 'Ctrl', 'C'], label: t('viewerKeyCopy') },
    { keys: ['?'], label: t('viewerKeyHelp') },
    { keys: ['Tab'], label: t('viewerKeyTab') },
    { keys: ['Esc'], label: t('viewerKeyEsc') },
  ];
}

export function fieldDeepViewerGestures(locale: SupportedLocale, input: ViewerInput, multiple = true): ViewerShortcut[] {
  const t = getFieldDeepTranslator(locale);
  const list: (ViewerShortcut | false)[] = input === 'touch' ? [
    { keys: [t('viewerGesturePinchKey')], label: t('viewerGesturePinchLabel') },
    { keys: [t('viewerGestureDoubleTapKey')], label: t('viewerGestureDoubleTapLabel') },
    { keys: [t('viewerGestureDoubleHoldKey')], label: t('viewerGestureDoubleHoldLabel') },
    { keys: [t('viewerGestureDragKey')], label: t('viewerGestureDragLabel') },
    multiple && { keys: [t('viewerGestureSwipeLRKey')], label: t('viewerGestureSwipeLRLabel') },
    { keys: [t('viewerGestureSwipeUDKey')], label: t('viewerGestureSwipeUDLabel') },
    { keys: [t('viewerGestureTapImgKey')], label: t('viewerGestureToggleChromeLabel') },
  ] : [
    { keys: [t('viewerGestureWheelKey')], label: t('viewerGestureWheelLabel') },
    { keys: [t('viewerGestureDoubleTapKey')], label: t('viewerGestureDoubleTapLabel') },
    { keys: [t('viewerGestureDragKey')], label: t('viewerGestureDragLabel') },
    multiple && { keys: [t('viewerGestureDragLRKey')], label: t('viewerGestureSwipeLRLabel') },
    { keys: [t('viewerGestureDragUDKey')], label: t('viewerGestureSwipeUDLabel') },
    { keys: [t('viewerGestureRightClickKey')], label: t('viewerGestureRightClickLabel') },
    { keys: [t('viewerGestureClickImgKey')], label: t('viewerGestureToggleChromeLabel') },
  ];
  return list.filter((item): item is ViewerShortcut => Boolean(item));
}

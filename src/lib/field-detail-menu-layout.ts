export type DetailMenuRect = {
  top: number;
  bottom: number;
  left: number;
  right: number;
};

export type DetailMenuViewport = {
  offsetTop: number;
  offsetLeft: number;
  width: number;
  height: number;
};

export type DetailMenuPopoverLayout = {
  placement: 'up' | 'down';
  top: number;
  left: number;
  maxHeight: number;
};

/**
 * Places the map-detail top-right overflow menu tightly against its trigger
 * button without ever stretching the menu height across the full viewport.
 * Falls back to scrolling via `maxHeight` only when content exceeds the
 * available vertical space.
 */
export type DetailMenuItemMetrics = {
  itemHeight: number;
  padY: number;
  containerPad: number;
  fontSize: number;
  iconSize: number;
  needsScroll: boolean;
};

const DEFAULT_DETAIL_MENU_ITEM_HEIGHT = 44;
const MIN_DETAIL_MENU_ITEM_HEIGHT = 24;
const DETAIL_MENU_BORDER_Y = 2;

/**
 * Fits all More-menu buttons inside the available vertical space without
 * forcing scroll by gently stepping down button height, padding, font size,
 * and icon size only when the natural 44px rows would otherwise overflow.
 */
export function computeDetailMenuItemMetrics(
  availableHeight: number,
  itemCount: number,
): DetailMenuItemMetrics {
  const count = Math.max(0, Math.floor(itemCount));
  const usable = Math.max(0, Math.floor(availableHeight));
  const naturalHeight = count * DEFAULT_DETAIL_MENU_ITEM_HEIGHT + 4 * 2 + DETAIL_MENU_BORDER_Y;
  if (count === 0 || usable >= naturalHeight) {
    return {
      itemHeight: DEFAULT_DETAIL_MENU_ITEM_HEIGHT,
      padY: 6,
      containerPad: 4,
      fontSize: 13,
      iconSize: 17,
      needsScroll: false,
    };
  }
  const compactContainerPad = 3;
  const chrome = compactContainerPad * 2 + DETAIL_MENU_BORDER_Y;
  const fitted = Math.floor((usable - chrome) / count);
  const itemHeight = Math.max(MIN_DETAIL_MENU_ITEM_HEIGHT, Math.min(DEFAULT_DETAIL_MENU_ITEM_HEIGHT, fitted));
  const containerPad = itemHeight >= 38 ? 4 : compactContainerPad;
  const padY = itemHeight >= 38 ? 4 : itemHeight >= 32 ? 2 : 1;
  const fontSize = itemHeight >= 38 ? 13 : itemHeight >= 32 ? 12.5 : 12;
  const iconSize = itemHeight >= 38 ? 16 : itemHeight >= 32 ? 15 : 14;
  const totalHeight = count * itemHeight + containerPad * 2 + DETAIL_MENU_BORDER_Y;
  return {
    itemHeight,
    padY,
    containerPad,
    fontSize,
    iconSize,
    needsScroll: totalHeight > usable,
  };
}

export function computeDetailMenuPopoverLayout(input: {
  anchor: DetailMenuRect;
  viewport: DetailMenuViewport;
  popupWidth: number;
  popupContentHeight: number;
  margin?: number;
  gap?: number;
}): DetailMenuPopoverLayout {
  const margin = input.margin ?? 8;
  const gap = input.gap ?? 4;
  const { anchor, viewport, popupWidth, popupContentHeight } = input;

  const viewTop = viewport.offsetTop + margin;
  const viewBottom = viewport.offsetTop + viewport.height - margin;
  const viewLeft = viewport.offsetLeft + margin;
  const viewRight = viewport.offsetLeft + viewport.width - margin;

  const above = Math.max(0, anchor.top - viewTop - gap);
  const below = Math.max(0, viewBottom - anchor.bottom - gap);
  const upward = above >= below;

  const maxHeight = Math.max(44, Math.floor(upward ? above : below));
  const clampedHeight = Math.min(Math.max(0, popupContentHeight), maxHeight);

  const rawLeft = anchor.right - popupWidth;
  const maxLeft = Math.max(viewLeft, viewRight - popupWidth);
  const left = Math.round(Math.max(viewLeft, Math.min(maxLeft, rawLeft)));

  const rawTop = upward
    ? Math.max(viewTop, anchor.top - gap - clampedHeight)
    : anchor.bottom + gap;
  const top = Math.round(Math.max(viewTop, rawTop));

  return {
    placement: upward ? 'up' : 'down',
    top,
    left,
    maxHeight,
  };
}

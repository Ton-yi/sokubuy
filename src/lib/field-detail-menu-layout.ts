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

export const boothDetailMotion = { duration: 180, easing: 'cubic-bezier(.2,.75,.3,1)' };

export type DeferralScroll = { beforeOpen: number | null; lastFollowed: number | null };

function visibleBounds(surface: HTMLElement, stickyGrip: HTMLElement | null, insetTop = 0) {
  const box = surface.getBoundingClientRect();
  const viewport = window.visualViewport;
  const top = Math.max(box.top + insetTop + (stickyGrip?.offsetHeight ?? 0), viewport?.offsetTop ?? 0);
  const bottom = Math.min(box.bottom, viewport ? viewport.offsetTop + viewport.height : window.innerHeight);
  return { top: top + 6, bottom: bottom - 6 };
}

export function animateDeferralDisclosure(card: HTMLElement, region: HTMLElement, sheet: HTMLElement,
  picker: HTMLElement, open: boolean, memory: DeferralScroll) {
  const height = region.getBoundingClientRect().height;
  if (!open && !height && memory.beforeOpen === null) return;

  const initialScroll = sheet.scrollTop;
  const returnScroll = memory.lastFollowed !== null && Math.abs(memory.lastFollowed - initialScroll) < 2
    ? memory.beforeOpen : null;
  if (open && (memory.beforeOpen === null || returnScroll === null)) memory.beforeOpen = initialScroll;
  const grip = sheet.querySelector<HTMLElement>('.field-sheet-grip');
  const sticky = grip && getComputedStyle(grip).position === 'sticky' ? grip : null;
  const summary = card.firstElementChild as HTMLButtonElement;
  const clock = picker.querySelector<HTMLElement>('.field-deferral-clock-row');
  const initialBounds = visibleBounds(sheet, sticky);
  const naturalHeight = picker.getBoundingClientRect().height;
  const bottomPadding = card.clientTop + parseFloat(getComputedStyle(card).paddingBottom);
  const fullCardHeight = card.offsetHeight - height + naturalHeight;
  const backdrop = sheet.parentElement;
  const partialMap = backdrop?.hasAttribute('data-map-preview') && !sheet.hasAttribute('data-map-expanded');
  // Decide which controls fit the final drawer before starting. Switching from
  // the wheels to the whole card mid-frame would jump on short map previews.
  const finalBounds = backdrop ? visibleBounds(backdrop, sticky, parseFloat(getComputedStyle(backdrop).paddingTop)) : initialBounds;
  const availableHeight = finalBounds.bottom - finalBounds.top;
  const visibleClock = open && fullCardHeight > availableHeight ? clock : null;
  const targetTop = visibleClock && visibleClock.getBoundingClientRect().bottom - card.getBoundingClientRect().top > availableHeight
    ? visibleClock : card;
  const targetBottom = open ? visibleClock ?? picker : summary;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches || !region.animate;
  card.toggleAttribute('data-moving', !reduce);
  if (open && partialMap && fullCardHeight > initialBounds.bottom - initialBounds.top) card.setAttribute('data-grow-preview', '');
  if (!open) card.removeAttribute('data-grow-preview');

  const from = naturalHeight ? Math.min(1, height / naturalHeight) : 0;
  const finalRows = open ? '1fr' : '0fr';
  let frame = 0;
  let animation: Animation | undefined;
  let finished = false;
  let following = true;
  function interrupt() {
    if (finished) return;
    following = false;
    memory.lastFollowed = null;
  }
  function follow(progress: number) {
    if (!following) return;
    const bounds = visibleBounds(sheet, sticky);
    // Compare the final, unclipped contents to the original scroll position.
    // Reading live bounds also follows a growing bottom sheet and the keyboard viewport.
    const top = targetTop.getBoundingClientRect().top;
    const bottom = targetBottom.getBoundingClientRect().bottom + (targetBottom === picker ? bottomPadding : 0);
    const moved = sheet.scrollTop - initialScroll;
    const above = top + moved - bounds.top;
    const below = bottom + moved - bounds.bottom;
    const target = !open && returnScroll !== null ? returnScroll : initialScroll + (above < 0 ? above : Math.max(0, below));
    sheet.scrollTop = initialScroll + (target - initialScroll) * progress;
    memory.lastFollowed = sheet.scrollTop;
  }
  function finish() {
    finished = true;
    cancelAnimationFrame(frame);
    // Commit the resting layout only once the last frame is in place. Shrinking
    // the underlying list before starting a return can clamp its scrollTop.
    region.style.gridTemplateRows = finalRows;
    animation?.cancel();
    follow(1);
    card.removeAttribute('data-moving');
    if (!open) memory.beforeOpen = null;
  }
  if (reduce) {
    finish();
  } else {
    const clockAnimation = region.animate([{ gridTemplateRows: `${from}fr` }, { gridTemplateRows: finalRows }],
      { ...boothDetailMotion, fill: 'both' });
    animation = clockAnimation;
    const tick = () => {
      follow(clockAnimation.effect?.getComputedTiming().progress ?? (clockAnimation.playState === 'finished' ? 1 : 0));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    animation.onfinish = finish;
  }
  sheet.addEventListener('touchmove', interrupt, { passive: true });
  sheet.addEventListener('wheel', interrupt, { passive: true });
  const keyScroll = (event: KeyboardEvent) => {
    if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', 'Tab'].includes(event.key)) interrupt();
  };
  sheet.addEventListener('keydown', keyScroll);
  return () => {
    cancelAnimationFrame(frame);
    // In an intrinsically sized grid the resolved fractional track can be
    // shorter than the box it sized. Preserve the box, or a reversal clamps
    // the drawer's scroll position before the next animation can read it.
    region.style.gridTemplateRows = `${region.getBoundingClientRect().height}px`;
    if (animation) { animation.onfinish = null; animation.cancel(); }
    sheet.removeEventListener('touchmove', interrupt);
    sheet.removeEventListener('wheel', interrupt);
    sheet.removeEventListener('keydown', keyScroll);
  };
}

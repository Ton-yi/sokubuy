import { useLayoutEffect, useState, type RefObject } from 'react';
import { fieldEditorScrollDelta, fieldKeyboardVisible, fieldNavigationOcclusion, fieldViewportBounds, lockFieldDocument,
  type FieldNavigationViewport } from '../lib/field-viewport.ts';
import { resolveStableCompactViewport } from '../lib/field-chat-keyboard-state.ts';

export type FieldViewportState = {
  keyboardVisible: boolean;
  keyboardReduced: boolean;
  navigationCovered: boolean;
  navigationOffset: number;
  compactViewport: boolean;
};

function editingField(active: Element | null = document.activeElement): active is HTMLElement {
  if (!(active instanceof HTMLElement)) return false;
  if (active.isContentEditable) return true;
  if (active instanceof HTMLTextAreaElement) return !active.readOnly && !active.disabled;
  return active instanceof HTMLInputElement && !active.readOnly && !active.disabled &&
    !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(active.type);
}

/** Controls that may legitimately keep a software keyboard or a system picker on screen. */
function keyboardCapable(active: Element | null = document.activeElement) {
  return editingField(active) || Boolean(active?.matches('select, input, textarea, [contenteditable]'));
}

/** The same visible-height loss that `fieldKeyboardVisible` treats as a software keyboard. */
function keyboardShrunk(viewport: VisualViewport | null) {
  const layoutHeight = Math.max(document.documentElement.clientHeight, window.innerHeight);
  if (!viewport) return false;
  return layoutHeight - viewport.height * viewport.scale >= Math.max(96, layoutHeight * .15);
}

export function useFieldSheetEditorVisibility(panel: RefObject<HTMLElement | null>, enabled: boolean) {
  useLayoutEffect(() => {
    const sheet = panel.current;
    if (!enabled || !sheet) return;
    const viewport = window.visualViewport;
    let frame: number | undefined;
    // Only geometry changes (keyboard, sheet, composer growth) and focus may dock the composer.
    // A visual-viewport pan caused by the finger must never pull the content back under it.
    let dockRequested = false;
    let touching = false;
    const followUpTimers: number[] = [];
    const observedGroups = new WeakSet<Element>();
    const clearFollowUps = () => {
      while (followUpTimers.length) window.clearTimeout(followUpTimers.pop());
    };
    function reveal() {
      frame = undefined;
      const dock = dockRequested;
      dockRequested = false;
      const input = document.activeElement;
      if (!sheet || !editingField(input) || !sheet.contains(input)) return;
      // Never fight a finger that is scrolling the drawer while the keyboard is up.
      if (touching) return;
      // Avoid fighting an active sheet drag or snap animation; ResizeObserver + post-settle still reveal cleanly.
      const motion = sheet.dataset.sheetMotion;
      if (motion === 'dragging' || motion === 'settling' || motion === 'closing') return;
      // Purchase forms own their scrolling. During the lift, input rectangles are still moving.
      // Scrolling the drawer behind it would change the return position after closing.
      if (input.closest('dialog[open], [data-purchase-lift]')) return;
      const scroller = sheet.hasAttribute('data-field-sheet-subpanel') ? input.closest<HTMLElement>('[data-field-editor-scroll]') : sheet;
      if (!scroller) return;
      const bounds = scroller.getBoundingClientRect();
      const viewportTop = viewport?.offsetTop ?? 0;
      let top = Math.max(bounds.top, viewportTop);
      if (scroller === sheet && sheet.parentElement?.hasAttribute('data-map-preview')) {
        top = Math.max(top, sheet.firstElementChild?.getBoundingClientRect().bottom ?? top);
      }
      const bottom = Math.min(bounds.bottom, viewportTop + (viewport?.height ?? window.innerHeight));
      const field = input.getBoundingClientRect();
      // A visible product cell should keep its row at exactly the same position on tap.
      if (sheet.hasAttribute('data-field-sheet-subpanel') && field.top >= top && field.bottom <= bottom) return;
      const group = input.closest('[data-field-editor-group]');
      const groupBottom = group?.getBoundingClientRect().bottom;
      let delta = fieldEditorScrollDelta(field, top, bottom, groupBottom);
      // A docked composer (task comments) rests directly on the software keyboard like a chat
      // composer: when it is fully visible but floats above the keyboard (content such as the
      // deferral row sits below it), pull the drawer content down until the composer meets the
      // keyboard edge. scrollBy clamps at the top, so short drawers simply stay where they are.
      if (!delta && dock && groupBottom !== undefined && group?.hasAttribute('data-field-editor-dock') && keyboardShrunk(viewport ?? null)) {
        const gap = Math.floor(bottom - 8 - groupBottom);
        if (gap > 1 && scroller.scrollTop > 0) delta = -Math.min(gap, scroller.scrollTop);
      }
      if (delta) scroller.scrollBy({ top: delta, behavior: 'instant' });
    }
    function schedule() { frame ??= window.requestAnimationFrame(reveal); }
    function scheduleDock() { dockRequested = true; schedule(); }
    // The shell and the keyboard resize on different frames on mobile browsers.
    const observer = new ResizeObserver(scheduleDock);
    observer.observe(sheet);
    const observeGroup = (group: Element | null) => {
      if (!group || observedGroups.has(group)) return;
      observedGroups.add(group);
      observer.observe(group);
    };
    // Opening the booth suggestions can grow the editor inside an already full-height sheet.
    sheet.querySelectorAll('[data-field-editor-group]').forEach(group => observeGroup(group));
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof Element) observeGroup(target.closest('[data-field-editor-group]'));
      scheduleDock();
      clearFollowUps();
      if (!editingField(target instanceof Element ? target : document.activeElement)) return;
      // iOS Chrome / Safari (WKWebView) report the keyboard and finish the 240ms shell easing
      // after focusin; re-dock once mid-motion and once after the keyboard has fully settled.
      for (const delay of [160, 320, 520]) {
        followUpTimers.push(window.setTimeout(scheduleDock, delay));
      }
    };
    const onFocusOut = () => clearFollowUps();
    const onTouchStart = () => { touching = true; clearFollowUps(); };
    const onTouchEnd = (event: TouchEvent) => { touching = event.touches.length > 0; };
    viewport?.addEventListener('resize', scheduleDock);
    viewport?.addEventListener('scroll', schedule);
    window.addEventListener('resize', scheduleDock);
    sheet.addEventListener('focusin', onFocusIn);
    sheet.addEventListener('focusout', onFocusOut);
    sheet.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchend', onTouchEnd, { capture: true, passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { capture: true, passive: true });
    sheet.addEventListener('wheel', clearFollowUps, { passive: true });
    sheet.addEventListener('field-purchase-settled', schedule);
    return () => {
      clearFollowUps();
      observer.disconnect();
      viewport?.removeEventListener('resize', scheduleDock);
      viewport?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', scheduleDock);
      sheet.removeEventListener('focusin', onFocusIn);
      sheet.removeEventListener('focusout', onFocusOut);
      sheet.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchend', onTouchEnd, { capture: true });
      window.removeEventListener('touchcancel', onTouchEnd, { capture: true });
      sheet.removeEventListener('wheel', clearFollowUps);
      sheet.removeEventListener('field-purchase-settled', schedule);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, [panel, enabled]);
}

export function useFieldViewport(active: boolean, target?: RefObject<HTMLElement | null>): FieldViewportState | undefined {
  const [bounds, setBounds] = useState<FieldViewportState>();
  useLayoutEffect(() => {
    if (!active) { setBounds(undefined); return; }
    const unlock = lockFieldDocument(document, window);
    const viewport = window.visualViewport;
    let frame: number | undefined;
    let resting: FieldNavigationViewport | undefined;
    let parkNavigation = false;
    let compactViewport = false;
    let hadKeyboardOpen = false;
    let chromeSettled: number | undefined;
    let resizeSettled: number | undefined;
    let keyboardTransitionTimer: number | undefined;
    const blurReconcileTimers: number[] = [];
    let lastHeight: number | undefined;
    let lastWidth: number | undefined;
    let lastScale: number | undefined;
    let lastTop: number | undefined;
    let lastOffset: number | undefined;
    let lastResizeAt = 0;
    let resizingAttr = false;
    let transitionAttr = false;
    // WKWebView (iOS Chrome, in-app browsers) can keep reporting the keyboard-shrunk visual
    // viewport after the keyboard has gone, until the next touch. Once blur reconciliation has
    // waited out every keyboard animation, that exact stale height is read as the full layout.
    let staleKeyboardHeight: number | undefined;
    let activeEditor: HTMLElement | null = null;
    let editorObserver: MutationObserver | undefined;

    const stopEditorObserver = () => {
      editorObserver?.disconnect();
      editorObserver = undefined;
    };
    const clearBlurReconcile = () => {
      while (blurReconcileTimers.length) window.clearTimeout(blurReconcileTimers.pop());
    };
    const clearResizing = () => {
      if (!resizingAttr) return;
      resizingAttr = false;
      target?.current?.removeAttribute('data-viewport-resizing');
    };
    const markResizing = (node: HTMLElement | null) => {
      if (!node) return;
      if (!resizingAttr) {
        resizingAttr = true;
        node.setAttribute('data-viewport-resizing', '');
      }
      window.clearTimeout(resizeSettled);
      resizeSettled = window.setTimeout(clearResizing, 260);
    };
    const clearKeyboardTransition = () => {
      window.clearTimeout(keyboardTransitionTimer);
      keyboardTransitionTimer = undefined;
      if (!transitionAttr) return;
      transitionAttr = false;
      target?.current?.removeAttribute('data-keyboard-transition');
    };
    const markKeyboardTransition = (node: HTMLElement | null) => {
      if (!node) return;
      if (!transitionAttr) {
        transitionAttr = true;
        node.setAttribute('data-keyboard-transition', '');
      }
      window.clearTimeout(keyboardTransitionTimer);
      keyboardTransitionTimer = window.setTimeout(clearKeyboardTransition, 270);
    };
    const scheduleBlurReconcile = () => {
      clearBlurReconcile();
      // iOS Chrome / Safari (WKWebView) under a `position: fixed` body may omit the final
      // visualViewport resize after the keyboard is dismissed (dismiss key, swipe-down blur,
      // tap outside, or unmounting/disabling a focused editor), or leave the layout viewport
      // panned until the user's next touch, which is what made the first swipe snap the drawer
      // back. Re-read the geometry across the whole dismissal (Chrome iOS animates longer than
      // Safari) and flush any stray pan once the keyboard has stopped covering the page.
      for (const delay of [70, 160, 300, 480, 720, 1000]) {
        blurReconcileTimers.push(window.setTimeout(() => {
          if (editingField(document.activeElement)) return;
          const stillShrunk = keyboardShrunk(viewport);
          const panned = window.scrollX !== 0 || window.scrollY !== 0 || (viewport ? viewport.offsetTop > 0 : false);
          if (panned && (!stillShrunk || delay >= 300)) {
            window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
          }
          // No keyboard can still be open a full second after blur with nothing editable or
          // pickable focused: the shrunk height is stale, not a keyboard.
          if (delay === 1000 && !keyboardCapable(document.activeElement)) {
            if (stillShrunk && viewport) staleKeyboardHeight = viewport.height;
            else if (parkNavigation) {
              // Browser toolbar settled at a slightly different height than before focus
              // (3..95px difference); re-baseline resting so navigationOffset never latches.
              resting = undefined;
              parkNavigation = false;
            }
          }
          schedule();
        }, delay));
      }
    };
    const trackActiveEditor = (editor: HTMLElement | null) => {
      if (editor === activeEditor) return;
      activeEditor = editor;
      stopEditorObserver();
      if (!editor || typeof MutationObserver === 'undefined') return;
      const rootNode = target?.current;
      const observeRoot = rootNode && rootNode.contains(editor) ? rootNode : editor.parentElement;
      if (!observeRoot) return;
      // Unmounting, hiding, or disabling a focused editor drops focus to <body> without firing
      // focusout/blur. Watch the owning container only while an editor is focused so dismissal still runs.
      editorObserver = new MutationObserver(() => {
        if (!activeEditor) return;
        if (activeEditor.isConnected && document.activeElement === activeEditor && editingField(activeEditor)) return;
        const next = document.activeElement;
        if (editingField(next)) {
          trackActiveEditor(next);
          schedule();
          return;
        }
        trackActiveEditor(null);
        schedule();
        scheduleBlurReconcile();
      });
      editorObserver.observe(observeRoot, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['disabled', 'hidden', 'inert', 'readonly'],
      });
    };

    const update = () => {
      frame = undefined;
      window.clearTimeout(chromeSettled);
      const layoutHeight = Math.max(document.documentElement.clientHeight, window.innerHeight);
      const layoutWidth = Math.max(document.documentElement.clientWidth, window.innerWidth);
      const focused = document.activeElement;
      const editing = editingField(focused);
      const hadActiveEditor = activeEditor !== null;
      if (editing) {
        trackActiveEditor(focused);
      } else if (hadActiveEditor) {
        trackActiveEditor(null);
        if (!blurReconcileTimers.length) scheduleBlurReconcile();
      }
      const scale = viewport?.scale ?? 1;
      let rawHeight = viewport?.height ?? layoutHeight;
      let rawOffsetTop = viewport?.offsetTop ?? 0;
      if (staleKeyboardHeight !== undefined) {
        if (editing || Math.abs(rawHeight - staleKeyboardHeight) > 1) staleKeyboardHeight = undefined;
        else {
          rawHeight = layoutHeight / scale;
          rawOffsetTop = 0;
        }
      }
      const width = viewport?.width ?? layoutWidth;
      const keyboardThreshold = Math.max(96, layoutHeight * .15);
      const keyboardReduced = layoutHeight - rawHeight * scale >= keyboardThreshold;
      const sameGeometry = lastWidth !== undefined && lastScale !== undefined &&
        Math.abs(width - lastWidth) <= 2 && Math.abs(scale - lastScale) <= .01;
      const keepViewportPan = editing || ((hadKeyboardOpen || parkNavigation) && keyboardReduced);
      const metrics = {
        layoutHeight,
        height: rawHeight,
        offsetTop: rawOffsetTop,
        scale,
        editing: keepViewportPan,
      };
      const size = fieldViewportBounds(metrics);
      const visible = { ...size, width, scale };
      const keyboardVisible = fieldKeyboardVisible({ layoutHeight, layoutWidth, height: rawHeight, width, scale, editing });
      // Touch webviews may resize both viewports. On desktop, resizing the window
      // with a hardware keyboard must not be mistaken for a shrinking visual viewport.
      resting ??= visible;
      const baseline = navigator.maxTouchPoints ? resting : { ...resting, height: Math.min(resting.height, layoutHeight / scale) };
      const occlusion = fieldNavigationOcclusion(baseline, visible);
      // Focus can leave the input before the software keyboard starts closing.
      const closing = occlusion && (occlusion.covered || occlusion.offset > 0);
      parkNavigation = editing ? Boolean(focused.closest('[data-field-park-nav]')) : parkNavigation && Boolean(closing);
      // Never overwrite the pre-keyboard resting height with a keyboard-shrunk frame after blur.
      if (!occlusion || (!editing && !parkNavigation && !keyboardReduced)) resting = visible;
      // Some browsers finish closing the keyboard with a different toolbar height (even when
      // dismissal preserves editor focus, e.g. Android's hide-keyboard button). Keep the last
      // few animation frames anchored, then accept the new resting edge.
      if (!keyboardReduced && parkNavigation && occlusion && !occlusion.covered && occlusion.offset > 0) {
        chromeSettled = window.setTimeout(() => { resting = visible; schedule(); }, 200);
      }
      const navigationOffset = parkNavigation ? occlusion?.offset ?? 0 : 0;
      const keyboardActiveNow = keyboardVisible || (parkNavigation && Boolean(occlusion?.covered)) || (hadKeyboardOpen && keyboardReduced);
      const node = target?.current ?? null;
      const now = performance.now();
      if (node) {
        const deltaHeight = lastHeight !== undefined ? Math.abs(size.height - lastHeight) : 0;
        const geometryChanged = (lastHeight !== undefined && lastHeight !== size.height) ||
          (lastOffset !== undefined && lastOffset !== navigationOffset);
        if (!sameGeometry) {
          clearKeyboardTransition();
        } else if (deltaHeight > 0 && (editing || parkNavigation || hadKeyboardOpen)) {
          if (deltaHeight >= 48) {
            // Discrete keyboard open/close step (iOS Chrome, iOS Safari, standard Android Chrome):
            // ease height, top, nav offset, and backdrop bottom together on one shared curve.
            markKeyboardTransition(node);
          } else if (now - lastResizeAt < 50) {
            // Continuous 60fps per-frame browser keyboard resize: track 1:1 with zero CSS lag.
            clearKeyboardTransition();
          }
        }
        if (geometryChanged && (editing || parkNavigation || hadKeyboardOpen)) markResizing(node);
        if (deltaHeight > 0) lastResizeAt = now;
        if (lastHeight !== size.height) {
          lastHeight = size.height;
          node.style.setProperty('--live-field-viewport', `${size.height}px`);
        }
        if (lastTop !== size.top) {
          lastTop = size.top;
          node.style.setProperty('--live-field-viewport-top', `${size.top}px`);
        }
        if (lastOffset !== navigationOffset) {
          lastOffset = navigationOffset;
          node.style.setProperty('--live-field-nav-offset', `${navigationOffset}px`);
        }
      }
      lastWidth = width;
      lastScale = scale;
      hadKeyboardOpen = keyboardActiveNow;
      compactViewport = resolveStableCompactViewport({
        currentHeight: size.height,
        wasCompact: compactViewport,
        keyboardActive: keyboardActiveNow || navigationOffset > 2,
      });
      const next: FieldViewportState = {
        keyboardVisible,
        keyboardReduced,
        navigationCovered: parkNavigation && (keyboardVisible || Boolean(occlusion?.covered)),
        navigationOffset,
        compactViewport,
      };
      setBounds(previous => previous?.keyboardVisible === next.keyboardVisible &&
        previous.keyboardReduced === next.keyboardReduced &&
        previous.navigationCovered === next.navigationCovered &&
        previous.navigationOffset === next.navigationOffset &&
        previous.compactViewport === next.compactViewport ? previous : next);
    };
    const schedule = () => { frame ??= window.requestAnimationFrame(update); };
    const onFocusIn = () => {
      const focused = document.activeElement;
      if (editingField(focused)) {
        trackActiveEditor(focused);
        clearBlurReconcile();
        staleKeyboardHeight = undefined;
      }
      schedule();
    };
    const onFocusOut = () => {
      if (!editingField(document.activeElement)) trackActiveEditor(null);
      schedule();
      scheduleBlurReconcile();
    };
    update();
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      stopEditorObserver();
      clearBlurReconcile();
      window.clearTimeout(chromeSettled);
      window.clearTimeout(resizeSettled);
      window.clearTimeout(keyboardTransitionTimer);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      const node = target?.current;
      if (node) {
        node.style.removeProperty('--live-field-viewport');
        node.style.removeProperty('--live-field-viewport-top');
        node.style.removeProperty('--live-field-nav-offset');
        node.removeAttribute('data-viewport-resizing');
        node.removeAttribute('data-keyboard-transition');
      }
      unlock();
    };
  }, [active, target]);
  return bounds;
}

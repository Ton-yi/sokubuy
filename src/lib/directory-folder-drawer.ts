import type { ActivityFolder, ActivityFolderSelection } from './activity-folder-domain.ts';
import type { ActivityFolderTone } from './activity-folder-meta.ts';
import { attachFieldNavDialogSwipe } from './field-nav-dialog-swipe.ts';

/**
 * Phone folder drawer ("选择与整理文件夹") + stacked FolderDialog behaviour.
 * Pure decisions live here so they can be unit tested without a DOM; the swipe attach helper below
 * is the only DOM-touching export and is never called during SSR.
 */

export interface FolderDrawerTapResult {
  nextSelection: ActivityFolderSelection;
  /** True when the tapped row is already selected: the second tap confirms and closes the drawer. */
  shouldConfirmClose: boolean;
}

/** First tap previews a folder (drawer stays open); tapping the already-selected row confirms and closes. */
export function resolveFolderDrawerTap(
  currentSelection: ActivityFolderSelection,
  tappedSelection: ActivityFolderSelection,
): FolderDrawerTapResult {
  return { nextSelection: tappedSelection, shouldConfirmClose: tappedSelection === currentSelection };
}

export type FolderDrawerTopLayer = 'folder-dialog' | 'drawer' | 'none';

export interface FolderDrawerOverlayInput {
  drawerOpen: boolean;
  folderRequestOpen: boolean;
  folderDialogLocked?: boolean;
}

export interface FolderDrawerOverlayState {
  drawerOpen: boolean;
  topLayer: FolderDrawerTopLayer;
  drawerSwipeEnabled: boolean;
  dialogSwipeEnabled: boolean;
  drawerEscapeEnabled: boolean;
  dialogEscapeEnabled: boolean;
}

/**
 * The drawer stays open underneath a FolderDialog; only the top layer owns swipe-dismiss and Escape.
 * While the dialog is submitting (locked) neither layer may be dismissed.
 */
export function resolveFolderDrawerOverlayState(input: FolderDrawerOverlayInput): FolderDrawerOverlayState {
  const drawerOwns = input.drawerOpen && !input.folderRequestOpen;
  const dialogOwns = input.folderRequestOpen && !input.folderDialogLocked;
  return {
    drawerOpen: input.drawerOpen,
    topLayer: input.folderRequestOpen ? 'folder-dialog' : input.drawerOpen ? 'drawer' : 'none',
    drawerSwipeEnabled: drawerOwns,
    dialogSwipeEnabled: dialogOwns,
    drawerEscapeEnabled: drawerOwns,
    dialogEscapeEnabled: dialogOwns,
  };
}

/** Done button tone: the concrete folder's tone, or `null` for 全部活动 / 未分类 (default primary style). */
export function folderDrawerDoneTone(
  selectedFolder: Pick<ActivityFolder, 'colorTone'> | null | undefined,
): ActivityFolderTone | null {
  return selectedFolder ? selectedFolder.colorTone : null;
}

/** Same breakpoint as the `.dir-mobile-sheet` / `.dir-folder-dialog` bottom-sheet CSS. */
export const FOLDER_SHEET_MEDIA_QUERY = '(max-width: 760px)';

export interface AttachFolderSheetSwipeOptions {
  onDismiss: () => void;
  /** Class given to the dialog backdrop (via `backdropClassName`) so its scrim follows the drag. */
  backdropClass?: string;
  mediaQuery?: string;
}

function findBackdrop(panel: HTMLElement, backdropClass: string | undefined): HTMLElement | null {
  if (!backdropClass) return null;
  const viewport = panel.parentElement;
  for (let node = viewport?.previousElementSibling ?? null; node; node = node.previousElementSibling) {
    if (node.classList.contains(backdropClass)) return node as HTMLElement;
  }
  return null;
}

function setDismissedMarker(element: HTMLElement | null, on: boolean, offset?: string) {
  if (!element) return;
  if (on) {
    element.dataset.dirSheetDismissed = '';
    if (offset) element.style.setProperty('--dir-sheet-dismiss-offset', offset);
  } else {
    delete element.dataset.dirSheetDismissed;
    element.style.removeProperty('--dir-sheet-dismiss-offset');
  }
}

/**
 * Attaches the 1:1 follow-finger swipe-down dismissal (shared with the field nav pickers) to the dialog
 * popup that contains `handle`, only while the bottom-sheet media query matches. When the swipe itself
 * dismissed the sheet, the popup / scrim stay parked off-screen during Base UI's exit animation.
 */
export function attachFolderSheetSwipe(handle: HTMLElement, options: AttachFolderSheetSwipeOptions): () => void {
  if (typeof window === 'undefined') return () => {};
  const panel = (handle.closest('[data-ui-root]') as HTMLElement | null) ?? handle.parentElement;
  if (!panel) return () => {};
  const layer = findBackdrop(panel, options.backdropClass);
  setDismissedMarker(panel, false);
  setDismissedMarker(layer, false);

  let detach: (() => void) | null = null;
  const sync = (matches: boolean) => {
    if (matches && !detach) detach = attachFieldNavDialogSwipe(panel, layer, { onDismiss: options.onDismiss });
    else if (!matches && detach) { detach(); detach = null; }
  };
  const mql = typeof window.matchMedia === 'function' ? window.matchMedia(options.mediaQuery ?? FOLDER_SHEET_MEDIA_QUERY) : null;
  const onChange = (event: MediaQueryListEvent) => sync(event.matches);
  sync(mql ? mql.matches : true);
  mql?.addEventListener?.('change', onChange);

  return () => {
    mql?.removeEventListener?.('change', onChange);
    if (!detach) return;
    const dismissing = panel.dataset.navDialogMotion === 'closing';
    const offset = panel.style.getPropertyValue('--field-nav-dialog-offset');
    detach();
    detach = null;
    if (dismissing) {
      setDismissedMarker(panel, true, offset);
      setDismissedMarker(layer, true);
    }
  };
}

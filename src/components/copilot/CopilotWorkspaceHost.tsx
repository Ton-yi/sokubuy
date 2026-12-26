import { Component, Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import {
  loadCopilotPrefs, saveCopilotPrefs, shouldHideFloatingCopilotTrigger,
  type CopilotDesktopEntryMode, type CopilotExecutedResult, type CopilotNavAction,
} from '../../lib/ai-copilot.ts';
import { CopilotFloatingTrigger, isAppleKeyboard } from './CopilotEntryControls.tsx';
import type { CopilotJoinEventOutcome, CopilotJoinEventRequest, CopilotPreviewEventInfo } from './CopilotJoinGuidance.tsx';
import type { CopilotEventOption } from './CopilotProposalCard.tsx';

/** A failed `lazy` stays failed, so a retry needs a fresh one. */
const createDrawer = () => lazy(() => import('./CopilotDrawer.tsx'));

/** Layers that keep Ctrl+K / ⌘K for themselves. The drawer is a modal on phones and must still close. */
const SHORTCUT_BLOCKERS = 'dialog[open], [aria-modal="true"]:not(.copilot-panel), [role$="dialog"][data-open], .map-editor-page-root, .field-bottom-nav, .live-field-page';
const EDITABLE = 'input, textarea, [contenteditable]:not([contenteditable="false"])';

type PrefsSession = {
  confirmed: CopilotDesktopEntryMode;
  latest: number;
  queue: Promise<void>;
  load: AbortController;
};

const ENTRY_MODE_CACHE_PREFIX = 'stallrun.copilot.entry-mode:';
function readCachedEntryMode(userId: string | null): CopilotDesktopEntryMode {
  if (!userId || typeof window === 'undefined') return 'floating';
  try {
    return window.localStorage.getItem(`${ENTRY_MODE_CACHE_PREFIX}${userId}`) === 'sidebar' ? 'sidebar' : 'floating';
  } catch { return 'floating'; }
}
function writeCachedEntryMode(userId: string, mode: CopilotDesktopEntryMode) {
  if (typeof window === 'undefined') return;
  try { window.localStorage.setItem(`${ENTRY_MODE_CACHE_PREFIX}${userId}`, mode); } catch { /* ignore */ }
}

/** Open state, the cloud-synced desktop entry position and the global shortcut for one signed-in account. */
export function useCopilotEntryState(
  client: SupabaseClient | null,
  userId: string | null,
  options: { shortcutEnabled?: boolean } = {},
) {
  const shortcutEnabled = options.shortcutEnabled !== false;
  // Remembers whose drawer is open, so switching accounts closes it within the same render.
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [desktopEntryMode, setDesktopEntryMode] = useState<CopilotDesktopEntryMode>(() => readCachedEntryMode(userId));
  const sessionRef = useRef<PrefsSession | null>(null);
  const available = Boolean(client && userId);
  const open = available && openFor === userId;
  const setOpen = useCallback((next: boolean) => setOpenFor(next ? userId : null), [userId]);

  useEffect(() => {
    const initial = readCachedEntryMode(userId);
    setDesktopEntryMode(initial);
    if (!client || !userId) return undefined;
    const load = new AbortController();
    const session: PrefsSession = { confirmed: initial, latest: 0, queue: Promise.resolve(), load };
    sessionRef.current = session;
    loadCopilotPrefs(client, userId, load.signal)
      .then(mode => {
        if (load.signal.aborted) return;
        session.confirmed = mode;
        writeCachedEntryMode(userId, mode);
        setDesktopEntryMode(mode);
      })
      .catch(() => { /* The floating default stays usable without the saved preference. */ });
    return () => {
      load.abort();
      sessionRef.current = null;
    };
  }, [client, userId]);

  const changeDesktopEntryMode = useCallback((next: CopilotDesktopEntryMode) => {
    const session = sessionRef.current;
    if (!client || !userId || !session) return;
    session.load.abort(); // A slow first load must not undo this choice.
    const turn = ++session.latest;
    writeCachedEntryMode(userId, next);
    setDesktopEntryMode(next);
    // Saves run one after another, so the last choice is also the last one written.
    session.queue = session.queue
      .then(() => saveCopilotPrefs(client, userId, next))
      .then(saved => { session.confirmed = saved; writeCachedEntryMode(userId, saved); })
      .catch(() => {
        if (sessionRef.current === session && session.latest === turn) {
          writeCachedEntryMode(userId, session.confirmed);
          setDesktopEntryMode(session.confirmed);
        }
      });
  }, [client, userId]);

  useEffect(() => {
    if (!available || !shortcutEnabled) return undefined;
    const onKey = (event: KeyboardEvent) => {
      // Browser autofill dispatches keydown events without a key.
      if (event.key?.toLowerCase() !== 'k' || event.ctrlKey === event.metaKey || event.altKey || event.shiftKey) return;
      if (event.defaultPrevented || event.isComposing) return;
      // Ctrl+K deletes to the end of the line in macOS text fields; only ⌘K is ours there.
      if (isAppleKeyboard && event.ctrlKey && event.target instanceof Element && event.target.closest(EDITABLE)) return;
      if (document.querySelector(SHORTCUT_BLOCKERS)) return;
      event.preventDefault();
      if (!event.repeat) setOpen(!open);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [available, shortcutEnabled, open, setOpen]);

  return { open, setOpen, desktopEntryMode, changeDesktopEntryMode };
}

/** Keeps a drawer that cannot load from taking the whole workspace down with it. */
class DrawerBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export type CopilotWorkspaceHostProps = {
  client: SupabaseClient;
  userId: string;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  desktopEntryMode: CopilotDesktopEntryMode;
  onChangeDesktopEntryMode: (next: CopilotDesktopEntryMode) => void;
  activeTeamId?: string | null;
  activeEventId?: string | null;
  previewEventId?: string | null;
  previewEvent?: CopilotPreviewEventInfo | null;
  events: readonly CopilotEventOption[];
  isFieldRoute?: boolean;
  isMapEditorRoute?: boolean;
  showDesktopModeToggle?: boolean;
  onNavigate?: (action: CopilotNavAction) => void;
  onTasksMutated?: (result: CopilotExecutedResult) => void;
  onJoinEvent?: (request: CopilotJoinEventRequest) => Promise<CopilotJoinEventOutcome>;
  onOpenDemandImport?: (teamId: string, eventId: string) => void;
};

/** Floating trigger plus the drawer, whose code is only requested once the user first opens it. */
export function CopilotWorkspaceHost({
  onOpen, isFieldRoute = false, isMapEditorRoute = false, onChangeDesktopEntryMode, ...drawerProps
}: CopilotWorkspaceHostProps) {
  const { open, onClose, userId, desktopEntryMode } = drawerProps;
  const { t } = useWorkspaceMessages();
  const [Drawer, setDrawer] = useState(createDrawer);
  const [attempt, setAttempt] = useState(0);
  // Stays set after closing for the exit transition; another account starts without a drawer.
  const [mountedFor, setMountedFor] = useState<string | null>(null);
  if (open && mountedFor !== userId) setMountedFor(userId);
  const hasMountedDrawer = mountedFor === userId;

  const loadError = open && (
    <div className="copilot-load-error" data-ui-root="" data-ui-scene="crisp" role="alert">
      <span>{t('copilotErrUnavailable')}</span>
      <button type="button" onClick={() => { setDrawer(createDrawer); setAttempt(count => count + 1); }}>{t('commonRetry')}</button>
      <button type="button" onClick={onClose}>{t('commonClose')}</button>
    </div>
  );

  return (
    <>
      <CopilotFloatingTrigger
        open={open}
        // Phone widths are handled by CSS, which needs no resize listener and never flashes.
        visible={!shouldHideFloatingCopilotTrigger({ isMobileViewport: false, desktopEntryMode, isFieldRoute, isMapEditorRoute })}
        onOpen={onOpen}
      />
      {hasMountedDrawer && (
        <DrawerBoundary key={`${userId}:${attempt}`} fallback={loadError}>
          <Suspense fallback={null}>
            <Drawer {...drawerProps} onChangeDesktopEntryMode={onChangeDesktopEntryMode} />
          </Suspense>
        </DrawerBoundary>
      )}
    </>
  );
}

export default CopilotWorkspaceHost;

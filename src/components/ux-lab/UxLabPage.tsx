import './ux-lab-base.css';
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, CircleCheck, RotateCcw } from 'lucide-react';
import { createUxLabInitialState } from '../../lib/ux-lab-fixtures.ts';
import { upsertPersonalNote } from '../../lib/ux-lab-notes.ts';
import {
  formatUxLabHash,
  isUxLabHash,
  parseUxLabHash,
  parseUxLabStudio,
  resolveUxLabLandingTab,
  type D1Scheme,
  type UxLabStudioId,
  type UxLabTab,
} from '../../lib/ux-lab-route.ts';
import type { UxLabFolder, UxLabPersonalNote, UxLabTeam } from '../../lib/ux-lab-types.ts';
import { AppearanceSwitcher } from '../../ui/index.ts';
import { LanguageSwitcher } from '../LanguageSwitcher.tsx';
import { D1Workbench } from './D1Workbench.tsx';
import { D2Workbench } from './D2Workbench.tsx';
import { PresenceWorkbench } from './PresenceWorkbench.tsx';
import { collectTeamMediaUrls, revokeMediaUrl, sweepMediaUrls } from './d2-media.ts';
import type { D1NoteDraft, D1ViewMode } from './d1-model.ts';
import { useUxLabI18n, type UxLabMessageKey } from './i18n.ts';

/** Its own chunk, so the archived prototypes never pay for the six studios. */
const NextgenLabShell = lazy(() => import('./nextgen/NextgenLabShell.tsx'));

export interface UxLabPageProps {
  initialTab?: UxLabTab;
  initialStudio?: UxLabStudioId;
  /** D1 is finalized on Scheme C; a legacy `b` link only opens the year / month timeline. */
  initialScheme?: D1Scheme;
  initialTeamId?: string | null;
}

interface ToastState { id: number; message: string }
type ArchiveTab = Exclude<UxLabTab, 'nextgen'>;

const TOAST_MS = 2600;
const ARCHIVE_TABS: ReadonlyArray<readonly [ArchiveTab, UxLabMessageKey]> = [
  ['d1', 'lab.tab.d1'],
  ['d2', 'lab.tab.d2'],
  ['presence', 'lab.tab.presence'],
];

function resolveTeamId(teams: readonly UxLabTeam[], candidate: string | null | undefined): string | null {
  if (candidate && teams.some(team => team.id === candidate)) return candidate;
  return teams[0]?.id ?? null;
}

/** Blob URLs held by note images (seeded fixture images carry none). */
function noteImageUrls(notes: Iterable<UxLabPersonalNote | null | undefined>): Set<string> {
  const urls = new Set<string>();
  for (const note of notes) for (const image of note?.images ?? []) if (image.customUrl) urls.add(image.customUrl);
  return urls;
}

function revokeDroppedUrls(before: ReadonlySet<string>, keep: ReadonlySet<string>) {
  for (const url of before) if (!keep.has(url)) revokeMediaUrl(url);
}

/**
 * Mirrors lab state into `#ux-lab?...` without triggering navigation (client only).
 * The next-gen suite is the default landing tab, so its links carry only `studio`.
 */
function syncHash(tab: UxLabTab, studio: UxLabStudioId, teamId: string | null, locale: string) {
  if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') return;
  try {
    const hash = window.location.hash;
    const queryIndex = hash.indexOf('?');
    const keepLang = queryIndex >= 0 && new URLSearchParams(hash.slice(queryIndex + 1)).has('lang');
    // `scheme` is no longer written: D1 has a single finalized layout.
    const lang = keepLang && (locale === 'ja' || locale === 'en' || locale === 'zh-CN') ? locale : undefined;
    const next = formatUxLabHash(tab === 'nextgen' ? { studio, lang } : { tab, teamId, lang });
    if (next !== hash) {
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}${next}`);
    }
  } catch {
    // Sandboxed browsers may block history writes; the lab still works in memory.
  }
}

export default function UxLabPage({ initialTab = 'nextgen', initialStudio = 'command', initialScheme, initialTeamId = null }: UxLabPageProps) {
  const { t, locale } = useUxLabI18n();
  const [data, setData] = useState(createUxLabInitialState);
  const [tab, setTab] = useState<UxLabTab>(initialTab);
  /** The archived prototype the archive button returns to. */
  const [archiveTab, setArchiveTab] = useState<ArchiveTab>(initialTab === 'nextgen' ? 'd1' : initialTab);
  const [studio, setStudio] = useState<UxLabStudioId>(initialStudio);
  const [teamId, setTeamId] = useState<string | null>(() => resolveTeamId(data.teams, initialTeamId));
  const [viewMode, setViewMode] = useState<D1ViewMode>('grid');
  const [epoch, setEpoch] = useState(0);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastSeq = useRef(0);

  const showToast = useCallback((message: string) => {
    toastSeq.current += 1;
    setToast({ id: toastSeq.current, message });
  }, []);

  useEffect(() => {
    if (!toast || typeof window === 'undefined') return undefined;
    const timer = window.setTimeout(() => {
      setToast(current => (current && current.id === toast.id ? null : current));
    }, TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    setTab(initialTab);
    if (initialTab !== 'nextgen') setArchiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setStudio(initialStudio);
  }, [initialStudio]);

  useEffect(() => {
    if (initialTeamId) setTeamId(resolveTeamId(data.teams, initialTeamId));
  }, [initialTeamId, data.teams]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onHashChange = () => {
      if (!isUxLabHash(window.location.hash)) return;
      const nextTab = resolveUxLabLandingTab(window.location.hash);
      const nextStudio = parseUxLabStudio(window.location.hash);
      const parsed = parseUxLabHash(window.location.hash);
      setTab(nextTab);
      if (nextTab !== 'nextgen') setArchiveTab(nextTab);
      setStudio(nextStudio);
      if (parsed.teamId) setTeamId(resolveTeamId(data.teams, parsed.teamId));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [data.teams]);

  useEffect(() => {
    syncHash(tab, studio, teamId, locale);
  }, [tab, studio, teamId, locale]);

  useEffect(() => () => {
    sweepMediaUrls([]);
  }, []);

  const setFolders = useCallback((folders: UxLabFolder[]) => {
    setData(prev => ({ ...prev, folders }));
  }, []);

  const setTeams = useCallback((teams: UxLabTeam[]) => {
    setData(prev => ({ ...prev, teams }));
  }, []);

  /** Saves (or, for an empty draft, deletes) one note; revokes image URLs the new version dropped. */
  const handleSaveNote = (eventId: string, draft: D1NoteDraft): boolean => {
    const previous = data.notesByEventId[eventId] ?? null;
    const res = upsertPersonalNote(data.notesByEventId, eventId, draft);
    if (!res.ok) return false;
    revokeDroppedUrls(noteImageUrls([previous]), noteImageUrls([res.note]));
    setData(prev => ({ ...prev, notesByEventId: res.notes }));
    // Saving an empty draft for an event that never had a note changes nothing, so stay quiet.
    if (res.note || previous) {
      const eventName = data.events.find(event => event.id === eventId)?.name ?? '';
      showToast(t(res.note ? 'd1.note.savedToast' : 'd1.note.clearedToast', { event: eventName }));
    }
    return true;
  };

  const resetLab = () => {
    const fresh = createUxLabInitialState();
    sweepMediaUrls([
      ...fresh.teams.flatMap(team => collectTeamMediaUrls(team)),
      ...noteImageUrls(Object.values(fresh.notesByEventId)),
    ]);
    setData(fresh);
    setTeamId(current => resolveTeamId(fresh.teams, current));
    setEpoch(value => value + 1);
    showToast(t('lab.resetDone'));
  };

  const openTab = (next: UxLabTab) => {
    setTab(next);
    if (next !== 'nextgen') setArchiveTab(next);
    if (typeof window !== 'undefined') window.scrollTo({ top: 0 });
  };

  const openTeamInD1 = (nextTeamId: string) => {
    setTeamId(resolveTeamId(data.teams, nextTeamId));
    openTab('d1');
  };

  return (
    <div className="ux-lab" data-ui-root="" data-ui-scene="crisp">
      <header className="ux-lab-topbar">
        <div className="ux-lab-brand">
          <span className="ux-lab-logo" aria-hidden="true">ソ</span>
          <span className="ux-lab-brand-text">
            <strong>ソクバイ</strong>
            <span>{t('lab.badge')}</span>
          </span>
        </div>
        {/* Keep both modifiers: a C8 test counts bare `ux-lab-tab` buttons to find the three archived prototypes. */}
        <nav className="ux-lab-tabs ux-lab-tabs--main" aria-label={t('lab.badge')}>
          <button type="button" className="ux-lab-tab ux-lab-tab--lead" aria-pressed={tab === 'nextgen'} onClick={() => openTab('nextgen')}>
            {t('lab.tab.nextgen')}
          </button>
          <button type="button" className="ux-lab-tab ux-lab-tab--archive" aria-pressed={tab !== 'nextgen'} title={t('lab.archive.hint')} onClick={() => openTab(archiveTab)}>
            {t('lab.tab.archive')}
          </button>
        </nav>
        <div className="ux-lab-tools">
          <LanguageSwitcher compact className="language-switcher--desktop-only" />
          <AppearanceSwitcher compact className="size-[38px]" />
          <button type="button" className="ux-btn" aria-label={t('lab.reset')} title={t('lab.reset')} onClick={resetLab}>
            <RotateCcw size={15} aria-hidden="true" />
            <span className="ux-btn-label-wide">{t('lab.reset')}</span>
          </button>
        </div>
      </header>

      <main className="ux-lab-main">
        {tab === 'nextgen' ? <h1 className="ux-visually-hidden">{t('lab.tab.nextgen')}</h1> : (
          <>
            <div className="ux-lab-hero">
              <h1>{t('lab.title')}</h1>
              <p>{t('lab.subtitle')}</p>
            </div>
            <div className="ux-lab-archive">
              <button type="button" className="ux-btn" onClick={() => openTab('nextgen')}>
                <ArrowLeft size={15} aria-hidden="true" />
                <span>{t('lab.tab.nextgen')}</span>
              </button>
              <p>{t('lab.archive.hint')}</p>
              <nav className="ux-lab-tabs" aria-label={t('lab.tab.archive')}>
                {ARCHIVE_TABS.map(([id, label]) => (
                  <button key={id} type="button" className="ux-lab-tab" aria-pressed={tab === id} onClick={() => openTab(id)}>
                    {t(label)}
                  </button>
                ))}
              </nav>
            </div>
          </>
        )}
        {tab === 'nextgen' ? (
          <Suspense fallback={<p className="ux-empty" role="status">{t('lab.nextgen.loading')}</p>}>
            {/* Reset bumps the epoch, which remounts the shell with fresh demo data on the same studio. */}
            <NextgenLabShell key={`nextgen-${epoch}`} initialStudio={studio} onStudioChange={setStudio} onToast={showToast} />
          </Suspense>
        ) : tab === 'd1' ? (
          <D1Workbench
            key={`d1-${epoch}`}
            teams={data.teams}
            events={data.events}
            folders={data.folders}
            onFoldersChange={setFolders}
            notesByEventId={data.notesByEventId}
            onSaveNote={handleSaveNote}
            initialTimeline={initialScheme === 'b'}
            teamId={teamId}
            onTeamChange={setTeamId}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            onToast={showToast}
          />
        ) : tab === 'presence' ? (
          <PresenceWorkbench key={`presence-${epoch}`} />
        ) : (
          <D2Workbench
            key={`d2-${epoch}`}
            teams={data.teams}
            events={data.events}
            onTeamsChange={setTeams}
            onOpenTeamInD1={openTeamInD1}
            onToast={showToast}
          />
        )}
      </main>

      <div className="ux-toast-region" role="status" aria-live="polite">
        {toast ? (
          <div key={toast.id} className="ux-toast">
            <CircleCheck size={16} aria-hidden="true" />
            <span>{toast.message}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

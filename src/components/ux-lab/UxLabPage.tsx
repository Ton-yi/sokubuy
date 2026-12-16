import './ux-lab-base.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CircleCheck, RotateCcw } from 'lucide-react';
import { createUxLabInitialState } from '../../lib/ux-lab-fixtures.ts';
import { formatUxLabHash, type D1Scheme, type UxLabTab } from '../../lib/ux-lab-route.ts';
import type { UxLabFolder, UxLabTeam } from '../../lib/ux-lab-types.ts';
import { AppearanceSwitcher } from '../../ui/index.ts';
import { LanguageSwitcher } from '../LanguageSwitcher.tsx';
import { D1Workbench } from './D1Workbench.tsx';
import { D2Workbench } from './D2Workbench.tsx';
import type { D1ViewMode } from './d1-model.ts';
import { useUxLabI18n } from './i18n.ts';

export interface UxLabPageProps {
  initialTab?: UxLabTab;
  initialScheme?: D1Scheme;
  initialTeamId?: string | null;
}

interface ToastState {
  id: number;
  message: string;
}

const TOAST_MS = 2600;

function resolveTeamId(teams: readonly UxLabTeam[], candidate: string | null | undefined): string | null {
  if (candidate && teams.some(team => team.id === candidate)) return candidate;
  return teams[0]?.id ?? null;
}

/** Mirrors lab state into `#ux-lab?...` without triggering navigation (client only). */
function syncHash(tab: UxLabTab, scheme: D1Scheme, teamId: string | null, locale: string) {
  if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') return;
  try {
    const hash = window.location.hash;
    const queryIndex = hash.indexOf('?');
    const keepLang = queryIndex >= 0 && new URLSearchParams(hash.slice(queryIndex + 1)).has('lang');
    const next = formatUxLabHash({
      tab,
      scheme,
      teamId,
      lang: keepLang && (locale === 'ja' || locale === 'zh-CN') ? locale : undefined,
    });
    if (next !== hash) {
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}${next}`);
    }
  } catch {
    // Sandboxed browsers may block history writes; the lab still works in memory.
  }
}

export default function UxLabPage({ initialTab = 'd1', initialScheme = 'a', initialTeamId = null }: UxLabPageProps) {
  const { t, locale } = useUxLabI18n();
  const [data, setData] = useState(createUxLabInitialState);
  const [tab, setTab] = useState<UxLabTab>(initialTab === 'd2' ? 'd2' : 'd1');
  const [scheme, setScheme] = useState<D1Scheme>(initialScheme);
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
    syncHash(tab, scheme, teamId, locale);
  }, [tab, scheme, teamId, locale]);

  const setFolders = useCallback((folders: UxLabFolder[]) => {
    setData(prev => ({ ...prev, folders }));
  }, []);

  const setTeams = useCallback((teams: UxLabTeam[]) => {
    setData(prev => ({ ...prev, teams }));
  }, []);

  const resetLab = () => {
    const fresh = createUxLabInitialState();
    setData(fresh);
    setTeamId(current => resolveTeamId(fresh.teams, current));
    setEpoch(value => value + 1);
    showToast(t('lab.resetDone'));
  };

  const openTeamInD1 = (nextTeamId: string) => {
    setTeamId(resolveTeamId(data.teams, nextTeamId));
    setTab('d1');
    if (typeof window !== 'undefined') window.scrollTo({ top: 0 });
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
        <nav className="ux-lab-tabs" aria-label={t('lab.title')}>
          <button type="button" className="ux-lab-tab" aria-pressed={tab === 'd1'} onClick={() => setTab('d1')}>
            {t('lab.tab.d1')}
          </button>
          <button type="button" className="ux-lab-tab" aria-pressed={tab === 'd2'} onClick={() => setTab('d2')}>
            {t('lab.tab.d2')}
          </button>
        </nav>
        <div className="ux-lab-tools">
          <LanguageSwitcher compact />
          <AppearanceSwitcher compact className="size-[38px]" />
          <button type="button" className="ux-btn" aria-label={t('lab.reset')} title={t('lab.reset')} onClick={resetLab}>
            <RotateCcw size={15} aria-hidden="true" />
            <span className="ux-btn-label-wide">{t('lab.reset')}</span>
          </button>
        </div>
      </header>

      <main className="ux-lab-main">
        <div className="ux-lab-hero">
          <h1>{t('lab.title')}</h1>
          <p>{t('lab.subtitle')}</p>
        </div>
        {tab === 'd1' ? (
          <D1Workbench
            key={`d1-${epoch}`}
            teams={data.teams}
            events={data.events}
            folders={data.folders}
            onFoldersChange={setFolders}
            scheme={scheme}
            onSchemeChange={setScheme}
            teamId={teamId}
            onTeamChange={setTeamId}
            viewMode={viewMode}
            onViewModeChange={setViewMode}
            onToast={showToast}
          />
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

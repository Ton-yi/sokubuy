import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ChevronLeft, ChevronRight, RefreshCw, Search, ShieldAlert, StickyNote, X } from 'lucide-react';
import { useWorkspaceMessages, workspaceFormatTokyoDateTime } from '../../i18n/workspace.ts';
import {
  listPlatformUsers,
  type PlatformUserDirectoryPage,
  type PlatformUserFilter,
  type PlatformUserGovernanceSaved,
  type PlatformUserSummary,
} from '../../lib/platform-admin-users.ts';
import { Button, SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import { PlatformUserDetailDrawer, UserAvatar, UserStatusPills } from './PlatformUserDetailDrawer.tsx';
import './platform-users.css';

export type PlatformUsersTabProps = {
  client: SupabaseClient;
  userId: string;
  activated: boolean;
  refreshSignal?: number;
  onBusyChange?: (busy: boolean) => void;
};

const PAGE_LIMIT = 20;
const SEARCH_DEBOUNCE_MS = 260;

/* A new object identity is one request, so refreshing simply clones the current query. */
type DirectoryQuery = { search: string; filter: PlatformUserFilter; offset: number };

function sameView(a: DirectoryQuery, b: DirectoryQuery): boolean {
  return a.search === b.search && a.filter === b.filter && a.offset === b.offset;
}

export default function PlatformUsersTab({ client, userId, activated, refreshSignal = 0, onBusyChange }: PlatformUsersTabProps) {
  const { t, locale } = useWorkspaceMessages();
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchDraft, setSearchDraft] = useState('');
  const [query, setQuery] = useState<DirectoryQuery>({ search: '', filter: 'all', offset: 0 });
  const [result, setResult] = useState<{ query: DirectoryQuery; page: PlatformUserDirectoryPage } | null>(null);
  const [failure, setFailure] = useState<{ query: DirectoryQuery; message: string } | null>(null);
  const [selected, setSelected] = useState<PlatformUserSummary | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    const search = searchDraft.trim();
    const timer = setTimeout(() => {
      setQuery(current => (current.search === search ? current : { ...current, search, offset: 0 }));
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchDraft]);

  useEffect(() => {
    if (!activated) return undefined;
    const controller = new AbortController();
    listPlatformUsers(client, userId, { ...query, limit: PAGE_LIMIT }, controller.signal)
      .then(page => {
        if (controller.signal.aborted) return;
        /* The last page can empty out after a status change; step back instead of showing "no match". */
        const lastOffset = Math.max(0, Math.floor((page.total - 1) / page.limit) * page.limit);
        if (page.items.length === 0 && page.total > 0 && lastOffset < query.offset) {
          setQuery({ ...query, offset: lastOffset });
          return;
        }
        setResult({ query, page });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setFailure({ query, message: error instanceof Error ? error.message : String(error) });
      });
    return () => controller.abort();
  }, [activated, client, userId, query, refreshSignal]);

  const error = failure?.query === query ? failure.message : '';
  const loading = activated && !error && result?.query !== query;
  /* Keep the previous page visible while paging/filtering only if it matches or no error just occurred. */
  const page = result && sameView(result.query, query) ? result.page : null;
  const stats = result?.page.stats ?? null;

  const refresh = () => setQuery(current => ({ ...current }));
  const formatCount = (value: number) => value.toLocaleString(locale);

  const handleSaved = (saved: PlatformUserGovernanceSaved) => {
    const { isSuspended, suspendReason, adminNotePreview, version } = saved;
    setResult(current => current && {
      ...current,
      page: {
        ...current.page,
        items: current.page.items.map(item => (
          item.userId === saved.userId ? { ...item, isSuspended, suspendReason, adminNotePreview, version } : item
        )),
      },
    });
    /* Stats, filters and note search all depend on the saved record. */
    refresh();
  };

  const openUser = (user: PlatformUserSummary) => {
    setSelected(user);
    setDrawerOpen(true);
  };

  return (
    <div className="pau-root">
      <header className="pau-heading">
        <h3>{t('psaUsersHeading')}</h3>
        <p>{t('psaUsersDesc')}</p>
      </header>

      <dl className="pau-stats-strip">
        <div className="pau-stat">
          <dt>{t('psaUsersStatTotal')}</dt>
          <dd className="ui-num">{stats ? formatCount(stats.totalUsers) : '—'}</dd>
        </div>
        <div className="pau-stat" data-tone="ok">
          <dt>{t('psaUsersStatActive7d')}</dt>
          <dd className="ui-num">{stats ? formatCount(stats.activeLast7Days) : '—'}</dd>
        </div>
        <div className="pau-stat" data-tone={stats && stats.suspendedUsers > 0 ? 'danger' : undefined}>
          <dt>{t('psaUsersStatSuspended')}</dt>
          <dd className="ui-num">{stats ? formatCount(stats.suspendedUsers) : '—'}</dd>
        </div>
        <div className="pau-stat" data-tone="accent">
          <dt>{t('psaUsersStatSuperAdmins')}</dt>
          <dd className="ui-num">{stats ? formatCount(stats.superAdminUsers) : '—'}</dd>
        </div>
      </dl>

      <div className="pau-toolbar">
        <div className="pau-search">
          <Search size={15} aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            className="pau-input"
            value={searchDraft}
            placeholder={t('psaUsersSearchPlaceholder')}
            aria-label={t('psaUsersSearchAria')}
            autoComplete="off"
            spellCheck={false}
            onChange={event => setSearchDraft(event.target.value)}
          />
          {searchDraft ? (
            <button
              type="button"
              className="pau-search-clear"
              aria-label={t('commonClear')}
              onClick={() => { setSearchDraft(''); searchRef.current?.focus(); }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <div className="pau-filter">
          <SegmentedControl<PlatformUserFilter>
            size="sm"
            value={query.filter}
            aria-label={t('psaUsersFilterAria')}
            onValueChange={filter => setQuery(current => ({ ...current, filter, offset: 0 }))}
          >
            <SegmentedControlItem value="all">{t('psaUsersFilterAll')}</SegmentedControlItem>
            <SegmentedControlItem value="active">{t('psaUsersFilterActive')}</SegmentedControlItem>
            <SegmentedControlItem value="suspended">{t('psaUsersFilterSuspended')}</SegmentedControlItem>
            <SegmentedControlItem value="super_admin">{t('psaUsersFilterSuperAdmin')}</SegmentedControlItem>
          </SegmentedControl>
        </div>
        <Button size="sm" className="pau-refresh" loading={loading} disabled={!activated} onClick={refresh}>
          {loading ? null : <RefreshCw size={13} aria-hidden="true" />}
          {t('psaUsersRefreshBtn')}
        </Button>
      </div>

      {error ? (
        <div className="pau-notice" data-tone="danger" role="alert">
          <ShieldAlert size={15} aria-hidden="true" />
          <span>{error}</span>
          <Button size="sm" onClick={refresh}>{t('commonRetry')}</Button>
        </div>
      ) : null}
      {loading && !page ? <p className="pau-placeholder" role="status">{t('psaUsersLoading')}</p> : null}
      {page && page.items.length === 0 ? <p className="pau-placeholder" role="status">{t('psaUsersEmpty')}</p> : null}

      {page && page.items.length > 0 ? (
        <div className="pau-list-card" data-refreshing={loading ? 'true' : undefined}>
          <div className="pau-list-head" aria-hidden="true">
            <span className="pau-list-head__user">{t('psaUsersColUser')}</span>
            <span>{t('psaUsersColTeamsEvents')}</span>
            <span>{t('psaUsersColLastSignIn')}</span>
          </div>
          <ul className="pau-list" aria-busy={loading}>
            {page.items.map(item => <li key={item.userId}><UserRow user={item} onOpen={openUser} /></li>)}
          </ul>
        </div>
      ) : null}

      {page && page.total > page.limit ? (
        <nav className="pau-pagination" aria-label={t('psaUsersHeading')}>
          <span className="ui-num">
            {t('psaUsersPaginationSummary', {
              from: formatCount(page.items.length === 0 ? 0 : page.offset + 1),
              to: formatCount(page.offset + page.items.length),
              total: formatCount(page.total),
            })}
          </span>
          <div className="pau-actions">
            <Button
              size="sm"
              disabled={loading || page.offset === 0}
              onClick={() => setQuery(current => ({ ...current, offset: Math.max(0, page.offset - page.limit) }))}
            >
              <ChevronLeft size={14} aria-hidden="true" />
              {t('psaUsersPrevPage')}
            </Button>
            <Button
              size="sm"
              disabled={loading || page.offset + page.items.length >= page.total}
              onClick={() => setQuery(current => ({ ...current, offset: page.offset + page.limit }))}
            >
              {t('psaUsersNextPage')}
              <ChevronRight size={14} aria-hidden="true" />
            </Button>
          </div>
        </nav>
      ) : null}

      <PlatformUserDetailDrawer
        client={client}
        currentUserId={userId}
        target={selected}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onSaved={handleSaved}
        onReloadList={refresh}
        onBusyChange={onBusyChange}
      />
    </div>
  );
}

/* The whole row is one button, so everything inside stays phrasing content. */
function UserRow({ user, onOpen }: { user: PlatformUserSummary; onOpen: (user: PlatformUserSummary) => void }) {
  const { t, locale } = useWorkspaceMessages();
  const reason = user.isSuspended ? user.suspendReason.trim() : '';
  const note = user.adminNotePreview.trim();
  return (
    <button type="button" className="pau-user-row" aria-haspopup="dialog" onClick={() => onOpen(user)}>
      <UserAvatar user={user} />
      <span className="pau-row-main">
        <span className="pau-name-line">
          <strong className="pau-name">{user.displayName.trim() || t('commonUnnamed')}</strong>
          <UserStatusPills user={user} />
        </span>
        <span className="pau-sub">
          {user.email ? <span>{user.email}</span> : null}
          <span className="ui-mono" title={user.userId}>{user.userId.slice(0, 8)}</span>
          <span className="pau-tag">{user.authProvider}</span>
        </span>
        {reason ? (
          <span className="pau-preview" data-tone="danger">
            <ShieldAlert size={12} aria-hidden="true" />
            <span>{reason}</span>
          </span>
        ) : null}
        {note ? (
          <span className="pau-preview">
            <StickyNote size={12} aria-hidden="true" />
            <span>{note}</span>
          </span>
        ) : null}
      </span>
      <span className="pau-row-meta ui-num">
        <span>{t('psaUsersOwnedTeamsMeta', { owned: user.ownedTeamCount, joined: user.joinedTeamCount })}</span>
        <span>{t('psaUsersEventsMeta', { count: user.eventCount })}</span>
      </span>
      <span className="pau-row-time ui-num">
        <span className="pau-row-time__label">{t('psaUsersColLastSignIn')}</span>
        {user.lastSignInAt ? workspaceFormatTokyoDateTime(user.lastSignInAt, locale) : t('psaUsersNeverSignedIn')}
      </span>
      <ChevronRight className="pau-row-chevron" size={15} aria-hidden="true" />
    </button>
  );
}

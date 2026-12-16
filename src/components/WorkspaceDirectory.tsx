import { isConflictCode } from '../lib/conflict-code.ts';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowDown, ArrowRight, ArrowUp, ArrowUpDown, CalendarDays, Check, CheckSquare, ChevronRight, Columns2, Globe, LayoutGrid, List, Map, MapPin, Pencil, Plus, RefreshCw, Settings2, Shield, Square, Trash2, Users, X } from 'lucide-react';
import type { DualAspectBannerCrop } from '../lib/dual-aspect-crop.ts';
import { normalizeEventOfficialUrl } from '../lib/event-official-url.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { MemberRpcFailure } from '../lib/member-operations.ts';
import { activityStatusLabel, activityStatusTone } from '../lib/activity-lifecycle.ts';
import { EVENT_PRIORITY_MODE_LABELS } from '../domain/priority.ts';
import { authorizedDirectoryActivity, describeTeamDirectoryActivity, groupProfileTeams, joinDirectoryActivity, loadTeamActivityDirectory, profileTeamTabs, renameDirectoryTeam, sortDirectoryActivities,
  type ProfileTeamTab, type TeamActivityDirectory, type TeamActivityEntry } from '../lib/workspace-directory.ts';
import { eventRoleLabels, isEventManager, teamRoleLabels, type EventRow, type TeamRow } from '../lib/workspace-selection.ts';
import {
  DEFAULT_DIRECTORY_SORT,
  DEFAULT_DIRECTORY_VIEW,
  DIRECTORY_NARROW_MEDIA_QUERY,
  DIRECTORY_SORT_LABELS,
  DIRECTORY_VIEW_LABELS,
  availableDirectoryViews,
  directoryViewHref,
  effectiveDirectoryView,
  resolveInitialDirectoryView,
  sortDirectoryEntries,
  toggleDirectorySort,
  writeStoredDirectoryView,
  type DirectorySort,
  type DirectorySortKey,
  type DirectoryView,
} from '../lib/directory-view-prefs.ts';
import { Button, SegmentedControl, SegmentedControlItem } from '../ui/index.ts';
import { ActivityBatchActionDialog, ActivityDeleteDialog, ActivityManagementModal, ActivityManagementPane } from './ActivityManagementPanel.tsx';
import { EventBannerArt } from './EventBannerCropDialog.tsx';
import { useEventBanners } from './useEventBanners.ts';
import './workspace-directory.css';

const tabNames: Record<ProfileTeamTab, string> = { all: '全部', participating: '参与', managing: '管理', owned: '拥有' };
const dateFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric' });
function activityDates(startsAt: string | null, days?: string[]) {
  if (days?.length) return days.length === 1 ? days[0].replaceAll('-', '/')
    : `${days[0].replaceAll('-', '/')} 起 · ${days.length} 天`;
  return startsAt && Number.isFinite(Date.parse(startsAt)) ? dateFormat.format(new Date(startsAt)) : '日期待定';
}
const profileEntry = (event: EventRow) => ({ ...event, startsAt: event.starts_at });

// ---------- View preference (cards / dense list / master-detail) ----------

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

function browserStorage(): Storage | undefined {
  try { return typeof window === 'undefined' ? undefined : window.localStorage; } catch { return undefined; }
}

function useDirectoryView() {
  const [view, setViewState] = useState<DirectoryView>(() => typeof window === 'undefined'
    ? DEFAULT_DIRECTORY_VIEW
    : resolveInitialDirectoryView({ search: window.location.search, storage: browserStorage() }));
  const narrow = useMediaQuery(DIRECTORY_NARROW_MEDIA_QUERY);
  useEffect(() => {
    // Mirror the choice to `?view=` while keeping the `#team/...` hash route untouched.
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const next = directoryViewHref(window.location.href, view);
    if (next !== current) {
      try { window.history.replaceState(window.history.state, '', next); } catch { /* URL sync is best effort */ }
    }
  }, [view]);
  function setView(next: DirectoryView) {
    setViewState(next);
    writeStoredDirectoryView(browserStorage(), next);
  }
  return { view, setView, narrow, effective: effectiveDirectoryView(view, { narrow }), available: availableDirectoryViews({ narrow }) };
}

const VIEW_ICONS: Record<DirectoryView, ReactNode> = {
  cards: <LayoutGrid size={14} aria-hidden="true" />,
  list: <List size={14} aria-hidden="true" />,
  split: <Columns2 size={14} aria-hidden="true" />,
};

function DirectoryViewSwitch({ value, options, onChange }: {
  value: DirectoryView; options: readonly DirectoryView[]; onChange: (view: DirectoryView) => void;
}) {
  return <SegmentedControl<DirectoryView> aria-label="切换活动视图" value={value} onValueChange={onChange}
    size="sm" scene="crisp" className="workspace-directory-view-switch">
    {options.map(option => <SegmentedControlItem key={option} value={option} aria-label={DIRECTORY_VIEW_LABELS[option]}
      title={DIRECTORY_VIEW_LABELS[option]}>
      {VIEW_ICONS[option]}
    </SegmentedControlItem>)}
  </SegmentedControl>;
}

// ---------- Shared bits ----------

function StatusPill({ status, overlay = false }: { status: string; overlay?: boolean }) {
  return <span className={`workspace-directory-status${overlay ? ' is-overlay' : ''}`} data-status={status} data-tone={activityStatusTone(status)}>
    {status === 'active' && <i className="workspace-directory-status-dot" aria-hidden="true" />}
    {activityStatusLabel(status)}
  </span>;
}

const ShieldPill = () => <span className="workspace-directory-shield-pill"><Shield size={11} aria-hidden="true" />批删保护</span>;

function OfficialLinkCorner({ url, name, compact = false }: {
  url?: string | null | undefined;
  name: string;
  compact?: boolean;
}) {
  const safe = url ? normalizeEventOfficialUrl(url) : null;
  if (!safe) return null;
  return <a
    className={`workspace-directory-official-link${compact ? ' is-compact' : ''}`}
    href={safe}
    target="_blank"
    rel="noopener noreferrer"
    aria-label={`打开「${name}」官方网址`}
    title={`打开官方网址：${safe}`}
    onClick={ev => ev.stopPropagation()}
    onKeyDown={ev => ev.stopPropagation()}
  >
    <Globe size={compact ? 13 : 14} aria-hidden="true" />
  </a>;
}

function CardBanner({ eventId, name, url, crop, status, officialUrl, batchSlot }: {
  eventId: string; name: string; url?: string | undefined; crop?: DualAspectBannerCrop | null | undefined;
  status: string; officialUrl?: string | null | undefined; batchSlot?: ReactNode;
}) {
  return <span className="workspace-directory-card-banner">
    <EventBannerArt eventId={eventId} name={name} url={url} crop={crop} size="card" />
    {batchSlot}
    <StatusPill status={status} overlay />
    {!batchSlot && <OfficialLinkCorner url={officialUrl} name={name} />}
  </span>;
}

function ActivityCard({ eventId, name, status, startsAt, days, teamName, role, roleTone, hint, disabled, onOpen, action = '进入活动',
  batchMode = false, protectedCard = false, bannerUrl, bannerCrop, officialUrl }: {
  eventId: string; name: string; status: string; startsAt: string | null; days?: string[]; teamName?: string | undefined;
  role?: string; roleTone?: 'ok' | 'info' | 'warn' | 'neutral'; hint?: string | undefined;
  disabled?: boolean; onOpen: () => void; action?: string;
  batchMode?: boolean; protectedCard?: boolean; bannerUrl?: string | undefined;
  bannerCrop?: DualAspectBannerCrop | null | undefined; officialUrl?: string | null | undefined;
}) {
  const body = <span className="workspace-directory-card-body">
    <strong className="workspace-directory-card-title">{name}</strong>
    {teamName && <span className="workspace-directory-context">{teamName}</span>}
    <span className="workspace-directory-meta">
      <span className="workspace-directory-date ui-num">{activityDates(startsAt, days)}</span>
      {role && <span className="workspace-directory-role" data-tone={roleTone}>{role}</span>}
      {batchMode && protectedCard && <ShieldPill />}
    </span>
    {hint && <span className="workspace-directory-role-hint">{hint}</span>}
    <span className="workspace-directory-card-action" aria-hidden={batchMode || undefined}>
      <span>{action}</span>
      <ArrowRight size={14} aria-hidden="true" />
    </span>
  </span>;
  if (batchMode) {
    return <li><article className="workspace-directory-card is-batch is-disabled" aria-disabled="true">
      <CardBanner eventId={eventId} name={name} url={bannerUrl} crop={bannerCrop} status={status} batchSlot={<span className="workspace-directory-batch-slot">
        <input type="checkbox" checked={false} disabled aria-label={`${name} 不可批量选择`} />
      </span>} />
      {body}
    </article></li>;
  }
  return <li><article className={`workspace-directory-card workspace-directory-card-link${disabled ? ' is-disabled' : ''}`}>
    <button type="button" className="workspace-directory-card-hit" disabled={disabled} onClick={onOpen}
      aria-label={`${name}：${action}`} />
    <CardBanner eventId={eventId} name={name} url={bannerUrl} crop={bannerCrop} status={status} officialUrl={officialUrl} />
    {body}
  </article></li>;
}

export function ProfileDirectory({ teams, events, onTeam, onEvent, onCreateTeam, disabled = false, client, userId }: {
  teams: TeamRow[]; events: EventRow[]; onTeam: (id: string) => void;
  onEvent: (teamId: string, eventId: string) => void;
  onCreateTeam?: () => void; disabled?: boolean;
  /** Optional: when given, joined activities show their signed 16:9 banners. */
  client?: SupabaseClient; userId?: string;
}) {
  const [tab, setTab] = useState<ProfileTeamTab>(profileTeamTabs[0]);
  const groups = groupProfileTeams(teams);
  const shown = groups[tab];
  const ordered = sortDirectoryActivities(events.map(profileEntry));
  const banners = useEventBanners(client, userId, events.map(event => event.bannerPath));
  return <div className="workspace-directory">
    <section className="workspace-directory-section" aria-label="我的团队">
      <div className="workspace-directory-heading">
        <h2>
          <span className="workspace-directory-heading-icon"><Users size={16} aria-hidden="true" /></span>
          <span>我的团队</span>
        </h2>
        <div className="workspace-directory-heading-right">
          <span className="workspace-directory-count ui-num">{groups.all.length} 个团队</span>
          {onCreateTeam && <Button variant="primary" size="sm" scene="crisp" disabled={disabled} onClick={onCreateTeam}>
            <Plus size={14} aria-hidden="true" />创建团队
          </Button>}
        </div>
      </div>
      <div className="workspace-directory-tabs-wrap">
        <SegmentedControl<ProfileTeamTab>
          aria-label="按团队身份筛选"
          value={tab}
          onValueChange={setTab}
          size="sm"
          scene="crisp"
          className="workspace-directory-seg"
        >
          {profileTeamTabs.map(value => <SegmentedControlItem key={value} value={value}>
            <span>{tabNames[value]}</span>
            <span className="workspace-directory-tab-count ui-num">{groups[value].length}</span>
          </SegmentedControlItem>)}
        </SegmentedControl>
      </div>
      {shown.length ? <ul className="workspace-directory-team-list">{shown.map(team => <li key={team.id}>
        <button type="button" disabled={disabled} onClick={() => onTeam(team.id)}>
          <span className="workspace-directory-icon"><Users size={17} aria-hidden="true" /></span>
          <span className="workspace-directory-team-info">
            <strong>{team.name}</strong>
            <span className="workspace-directory-role">{teamRoleLabels[team.role]}</span>
          </span>
          <ChevronRight size={16} className="workspace-directory-chevron" aria-hidden="true" />
        </button>
      </li>)}</ul> : <p className="workspace-directory-empty">{tab === 'all'
        ? '你尚未加入任何正式团队。先创建一个团队，再在团队下新建活动。'
        : `暂无你${tabNames[tab]}的团队。`}</p>}
    </section>
    <section className="workspace-directory-section" aria-label="已加入的活动">
      <div className="workspace-directory-heading">
        <h2>
          <span className="workspace-directory-heading-icon"><CalendarDays size={16} aria-hidden="true" /></span>
          <span>已加入的活动</span>
        </h2>
        <span className="workspace-directory-count ui-num">{ordered.length} 场活动</span>
      </div>
      {ordered.length ? <ul className="workspace-directory-grid">{ordered.map(event => <ActivityCard key={event.id} eventId={event.id}
        name={event.name} status={event.status} startsAt={event.startsAt} days={event.days} teamName={teams.find(team => team.id === event.team_id)?.name}
        bannerUrl={event.bannerPath ? banners.get(event.bannerPath) : undefined}
        bannerCrop={event.bannerCrop}
        officialUrl={event.officialUrl}
        role={event.role ? eventRoleLabels[event.role] : '参与者'} disabled={disabled} onOpen={() => onEvent(event.team_id, event.id)} />)}</ul>
        : <p className="workspace-directory-empty">进入团队主页创建或加入活动后，会显示在这里。</p>}
    </section>
  </div>;
}

// ---------- Team directory ----------

interface DirectoryRowModel {
  entry: TeamActivityEntry;
  summary: ReturnType<typeof describeTeamDirectoryActivity>;
  manageable: boolean;
  joinable: boolean;
  protectedCard: boolean;
  bannerUrl: string | undefined;
}

function recordCountsLabel(entry: TeamActivityEntry): ReactNode {
  const counts = entry.recordCounts;
  if (!counts) return <span className="workspace-directory-counts-empty">—</span>;
  if (!counts.hasRecords) return <span className="workspace-directory-counts-empty">空活动</span>;
  return <span className="workspace-directory-counts ui-num">
    <span title="任务"><b>{counts.tasks}</b>任务</span>
    <span title="购买"><b>{counts.purchases}</b>购买</span>
    <span title="结算"><b>{counts.settlements}</b>结算</span>
  </span>;
}

function SortHeader({ sortKey, sort, onSort, children, className }: {
  sortKey: DirectorySortKey; sort: DirectorySort; onSort: (key: DirectorySortKey) => void; children?: ReactNode; className: string;
}) {
  const active = sort.key === sortKey;
  const ariaSort = active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none';
  return <th scope="col" className={className} aria-sort={ariaSort}>
    <button type="button" className="workspace-directory-sort" data-active={active || undefined} onClick={() => onSort(sortKey)}>
      <span>{children ?? DIRECTORY_SORT_LABELS[sortKey]}</span>
      {active
        ? (sort.direction === 'asc' ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />)
        : <ArrowUpDown size={12} aria-hidden="true" className="workspace-directory-sort-idle" />}
    </button>
  </th>;
}

function ReadonlyActivityDetail({ model, disabled, joining, onJoin, onOpen }: {
  model: DirectoryRowModel; disabled: boolean; joining: boolean; onJoin: () => void; onOpen: () => void;
}) {
  const { entry, summary } = model;
  const safeOfficialUrl = entry.officialUrl ? normalizeEventOfficialUrl(entry.officialUrl) : null;
  return <section className="workspace-directory-detail-card" aria-label={`活动概览：${entry.name}`}>
    <EventBannerArt eventId={entry.id} name={entry.name} url={model.bannerUrl} crop={entry.bannerCrop} size="hero" ratio="strip" />
    <div className="workspace-directory-detail-body">
      <div className="activity-join-pills">
        <StatusPill status={entry.status} />
        <span className="workspace-directory-role" data-tone={summary.tone}>{summary.statusLabel}</span>
        {entry.priorityMode && <span className="workspace-directory-role" data-tone="neutral">{EVENT_PRIORITY_MODE_LABELS[entry.priorityMode]}</span>}
      </div>
      <h2 className="workspace-directory-detail-title">{entry.name}</h2>
      {summary.hint && <p className="workspace-directory-role-hint">{summary.hint}</p>}
      <dl className="activity-join-details">
        <div className="activity-join-row">
          <dt><CalendarDays size={14} aria-hidden="true" />举办日期</dt>
          <dd className="ui-num">{entry.days.length ? entry.days.map(day => day.replaceAll('-', '/')).join('、') : activityDates(entry.startsAt)}</dd>
        </div>
        {Boolean(entry.locations.length) && <div className="activity-join-row">
          <dt><MapPin size={14} aria-hidden="true" />会场与展厅</dt>
          <dd><ul>{entry.locations.map((location, index) =>
            <li key={`${location.venueName}:${index}`}>{location.venueName}{location.hallNames.length ? ` · ${location.hallNames.join('、')}` : ''}</li>
          )}</ul></dd>
        </div>}
        {safeOfficialUrl && <div className="activity-join-row">
          <dt><Globe size={14} aria-hidden="true" />官方网址</dt>
          <dd><a className="workspace-directory-detail-url" href={safeOfficialUrl} target="_blank" rel="noopener noreferrer">{safeOfficialUrl}</a></dd>
        </div>}
      </dl>
      <div className="workspace-directory-detail-actions">
        {model.joinable && <Button variant="primary" size="sm" scene="crisp" loading={joining} disabled={disabled} onClick={onJoin}>
          {joining ? '正在加入…' : summary.joinActionLabel}
        </Button>}
        <Button variant={model.joinable ? 'ghost' : 'primary'} size="sm" scene="crisp" disabled={disabled} onClick={onOpen}>
          {summary.openActionLabel}<ArrowRight size={14} aria-hidden="true" />
        </Button>
      </div>
    </div>
  </section>;
}

export function TeamDirectory({ client, userId, team, events, onEvent, onJoined, onOpenMaps, onRenamed,
  canCreateEvent, createEventOpen, hasCreateDraft, hasPendingCreate, onToggleCreateEvent, onEventsMutated, onOpenPortalLinks,
  disabled = false, onBusyChange }: {
  client: SupabaseClient; userId: string; team: TeamRow; events: EventRow[];
  onEvent: (teamId: string, eventId: string, withoutAccess: boolean) => void;
  onJoined?: (selection: { teamId: string; eventId: string }) => void;
  onOpenMaps: () => void; onRenamed: () => void;
  canCreateEvent?: boolean;
  createEventOpen?: boolean;
  hasCreateDraft?: boolean;
  hasPendingCreate?: boolean;
  onToggleCreateEvent?: () => void;
  onEventsMutated?: () => void;
  onOpenPortalLinks?: (eventId: string) => void;
  disabled?: boolean; onBusyChange?: (busy: boolean) => void;
}) {
  const nameId = useId();
  const [directory, setDirectory] = useState<{ client: SupabaseClient; scope: string; value: TeamActivityDirectory }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [joiningEventId, setJoiningEventId] = useState<string | null>(null);
  const [joinError, setJoinError] = useState('');
  const [notice, setNotice] = useState('');
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [manageTargetId, setManageTargetId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TeamActivityEntry | null>(null);
  const [batchDialog, setBatchDialog] = useState<'archive' | 'delete' | null>(null);
  const [mutationBusy, setMutationBusy] = useState(false);
  const [sort, setSort] = useState<DirectorySort>(DEFAULT_DIRECTORY_SORT);
  const [splitSelectedId, setSplitSelectedId] = useState<string | null>(null);
  const directoryView = useDirectoryView();
  const mobileList = useMediaQuery('(max-width: 720px)');
  const generation = useRef(0);
  const writing = useRef<object | null>(null);
  const joinController = useRef<AbortController | null>(null);
  const callbacks = useRef({ onRenamed, onJoined, onBusyChange, onEventsMutated });
  callbacks.current = { onRenamed, onJoined, onBusyChange, onEventsMutated };
  const scope = `${userId}:${team.id}`;
  const priorScope = useRef(scope);

  useEffect(() => {
    const ticket = ++generation.current;
    if (priorScope.current !== scope) {
      priorScope.current = scope;
      joinController.current?.abort();
      joinController.current = null;
      setDirectory(undefined); setEditing(false); setName(''); setSaveError(''); setJoinError(''); setNotice('');
      writing.current = null; setSaving(false); setJoiningEventId(null);
      setBatchMode(false); setSelectedIds(new Set()); setManageTargetId(null); setDeleteTarget(null); setBatchDialog(null);
      setSplitSelectedId(null);
    }
    setLoading(true); setError('');
    void loadTeamActivityDirectory(client, userId, team.id).then(value => {
      if (ticket !== generation.current) return;
      setDirectory({ client, scope, value });
      if (!value.canManage) setEditing(false);
    }).catch(cause => {
      if (ticket === generation.current) {
        setDirectory(undefined);
        setError(cause instanceof Error ? cause.message : '团队活动目录暂时无法读取。');
      }
    }).finally(() => { if (ticket === generation.current) setLoading(false); });
    return () => { generation.current += 1; };
  }, [client, scope, team.name, reload]);

  useEffect(() => () => {
    joinController.current?.abort();
    joinController.current = null;
    writing.current = null;
    callbacks.current.onBusyChange?.(false);
  }, [client, scope]);
  const currentDirectory = directory?.client === client && directory.scope === scope ? directory.value : undefined;
  const teamName = currentDirectory?.teamName ?? team.name;
  const role = currentDirectory?.teamRole ?? team.role;
  const canRename = currentDirectory?.canManage && !error && !loading;
  const actionBusy = saving || Boolean(joiningEventId);
  const available = events.filter(event => event.team_id === team.id);
  const rows: TeamActivityEntry[] = currentDirectory?.events ?? available.map(event => ({
    id: event.id, name: event.name, status: event.status, startsAt: event.starts_at, days: event.days ?? [], locations: [],
    canEnter: true, canJoin: false, canManage: isEventManager(event.role), membershipMode: 'legacy',
    ...(event.bannerPath !== undefined ? { bannerPath: event.bannerPath } : {}),
    ...(event.bannerCrop !== undefined ? { bannerCrop: event.bannerCrop } : {}),
    ...(event.officialUrl !== undefined ? { officialUrl: event.officialUrl } : {}),
  }));
  const manageableRows = useMemo(
    () => rows.filter(entry => (entry.canManageLifecycle ?? entry.canManage)),
    [rows],
  );
  const banners = useEventBanners(client, userId, rows.map(entry => entry.bannerPath));
  const models: DirectoryRowModel[] = rows.map(entry => {
    const authorized = authorizedDirectoryActivity(entry, team.id, available);
    return {
      entry,
      summary: describeTeamDirectoryActivity(entry, role, authorized),
      manageable: entry.canManageLifecycle ?? entry.canManage,
      joinable: entry.canJoin && Boolean(onJoined),
      protectedCard: Boolean(entry.recordCounts?.hasRecords),
      bannerUrl: entry.bannerPath ? banners.get(entry.bannerPath) : undefined,
    };
  });
  const modelById = new globalThis.Map(models.map(model => [model.entry.id, model] as const));
  const cardModels = sortDirectoryActivities(rows).map(entry => modelById.get(entry.id)!);
  const sortedModels = sortDirectoryEntries(rows, sort).map(entry => modelById.get(entry.id)!);
  const manageTarget = manageTargetId ? rows.find(entry => entry.id === manageTargetId) ?? null : null;
  const view = directoryView.effective;
  const splitSelected = view === 'split'
    ? sortedModels.find(model => model.entry.id === splitSelectedId) ?? sortedModels[0]
    : undefined;
  const validSelectedIds = useMemo(() => {
    const allowed = new Set(manageableRows.map(row => row.id));
    const next = new Set<string>();
    for (const id of selectedIds) if (allowed.has(id)) next.add(id);
    return next;
  }, [manageableRows, selectedIds]);
  const allSelected = validSelectedIds.size === manageableRows.length && manageableRows.length > 0;

  function toggleSelected(id: string) {
    setSelectedIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    if (allSelected) setSelectedIds(new Set());
    else setSelectedIds(new Set(manageableRows.map(row => row.id)));
  }

  function onMutationBusy(busy: boolean) {
    setMutationBusy(busy);
    callbacks.current.onBusyChange?.(busy);
  }

  function notifyMutated() {
    callbacks.current.onEventsMutated?.();
    setReload(value => value + 1);
  }

  async function saveName(event: FormEvent) {
    event.preventDefault();
    if (!canRename || disabled || writing.current || !name.trim() || name.trim() === teamName) return;
    const ticket = generation.current;
    const writeTicket = {};
    writing.current = writeTicket; setSaving(true); setSaveError(''); setJoinError(''); setNotice('');
    callbacks.current.onBusyChange?.(true);
    try {
      const result = await renameDirectoryTeam(client, userId, team.id, name, teamName);
      if (ticket !== generation.current) return;
      setDirectory(current => current?.client === client && current.scope === scope
        ? { ...current, value: { ...current.value, teamName: result.name } } : current);
      setEditing(false); setNotice('团队名称已更新。');
      callbacks.current.onRenamed();
    } catch (cause) {
      if (ticket !== generation.current) return;
      setSaveError(cause instanceof Error ? cause.message : '团队名称尚未确认保存，请重试。');
      if (cause instanceof MemberRpcFailure && (isConflictCode(cause.code) || cause.code === '42501')) setReload(value => value + 1);
    } finally {
      // A refresh can advance the read generation while the save finishes.
      // Account/team changes reset the form separately and must not receive it.
      if (writing.current === writeTicket) {
        writing.current = null;
        if (priorScope.current === scope) { setSaving(false); callbacks.current.onBusyChange?.(false); }
      }
    }
  }

  async function joinFromDirectory(entry: TeamActivityEntry) {
    if (!entry.canJoin || !callbacks.current.onJoined || disabled || writing.current) return;
    const ticket = generation.current;
    const writeTicket = {};
    const controller = new AbortController();
    joinController.current = controller;
    writing.current = writeTicket;
    setJoiningEventId(entry.id); setJoinError(''); setSaveError(''); setNotice('');
    callbacks.current.onBusyChange?.(true);
    try {
      const selection = await withFieldRequestDeadline(controller.signal, deadline =>
        joinDirectoryActivity(client, userId, team.id, entry.id, deadline));
      if (controller.signal.aborted || ticket !== generation.current) return;
      writing.current = null;
      if (joinController.current === controller) joinController.current = null;
      setJoiningEventId(null);
      callbacks.current.onBusyChange?.(false);
      callbacks.current.onJoined?.(selection);
    } catch (cause) {
      if (controller.signal.aborted || ticket !== generation.current) return;
      setJoinError(cause instanceof Error ? cause.message : '暂时无法确认加入结果，请重试。');
      if (cause instanceof MemberRpcFailure && (isConflictCode(cause.code) || cause.code === '42501')) setReload(value => value + 1);
    } finally {
      if (joinController.current === controller) joinController.current = null;
      if (writing.current === writeTicket) {
        writing.current = null;
        if (priorScope.current === scope) { setJoiningEventId(null); callbacks.current.onBusyChange?.(false); }
      }
    }
  }

  const openEntry = (entry: TeamActivityEntry) => onEvent(team.id, entry.id, !entry.canEnter);
  const controlsLocked = disabled || actionBusy || mutationBusy;

  function batchHandlers(model: DirectoryRowModel) {
    const selectable = batchMode && model.manageable;
    return {
      selectable,
      toggle: () => { if (selectable && !mutationBusy) toggleSelected(model.entry.id); },
      keyToggle: (ev: ReactKeyboardEvent<HTMLElement>) => {
        if (!selectable || mutationBusy || ev.target !== ev.currentTarget) return;
        if (ev.key === ' ' || ev.key === 'Enter') { ev.preventDefault(); toggleSelected(model.entry.id); }
      },
    };
  }

  function batchCheckbox(model: DirectoryRowModel) {
    return <input type="checkbox" checked={validSelectedIds.has(model.entry.id)} disabled={!model.manageable || mutationBusy}
      aria-label={model.manageable ? `选择 ${model.entry.name}` : `${model.entry.name} 不可批量选择`}
      onClick={ev => ev.stopPropagation()}
      onChange={() => { if (batchMode && model.manageable) toggleSelected(model.entry.id); }} />;
  }

  // ----- View A: 16:9 banner cards -----
  function renderCard(model: DirectoryRowModel) {
    const { entry, summary, manageable, joinable, protectedCard, bannerUrl } = model;
    const selected = validSelectedIds.has(entry.id);
    const { selectable, toggle, keyToggle } = batchHandlers(model);
    if (!joinable && !manageable) {
      return <ActivityCard key={entry.id} eventId={entry.id} name={entry.name} status={entry.status} startsAt={entry.startsAt} days={entry.days}
        role={summary.statusLabel} roleTone={summary.tone} hint={summary.hint} disabled={disabled || actionBusy}
        onOpen={() => openEntry(entry)} action={summary.openActionLabel}
        batchMode={batchMode} protectedCard={protectedCard} bannerUrl={bannerUrl}
        bannerCrop={entry.bannerCrop} officialUrl={entry.officialUrl} />;
    }
    const kindClass = joinable ? 'workspace-directory-card-joinable' : 'workspace-directory-card-manage';
    const batchClass = batchMode ? (manageable ? ` is-batch${selected ? ' is-selected' : ''}` : ' is-batch is-disabled') : '';
    const joiningThis = joiningEventId === entry.id;
    return <li key={entry.id}><article className={`workspace-directory-card ${kindClass}${batchClass}`}
      role={selectable ? 'button' : undefined}
      tabIndex={selectable ? (mutationBusy ? -1 : 0) : undefined}
      aria-pressed={selectable ? selected : undefined}
      aria-disabled={batchMode && !manageable ? true : undefined}
      onClick={selectable ? toggle : undefined}
      onKeyDown={selectable ? keyToggle : undefined}>
      <CardBanner eventId={entry.id} name={entry.name} url={bannerUrl} crop={entry.bannerCrop} status={entry.status}
        officialUrl={batchMode ? null : entry.officialUrl}
        batchSlot={batchMode ? <span className="workspace-directory-batch-slot">{batchCheckbox(model)}</span> : undefined} />
      <span className="workspace-directory-card-body">
        <strong className="workspace-directory-card-title">{entry.name}</strong>
        <span className="workspace-directory-meta">
          <span className="workspace-directory-date ui-num">{activityDates(entry.startsAt, entry.days)}</span>
          {manageable && entry.priorityMode && <span className="workspace-directory-role">{EVENT_PRIORITY_MODE_LABELS[entry.priorityMode]}</span>}
          <span className="workspace-directory-role" data-tone={summary.tone}>{summary.statusLabel}</span>
          {batchMode && protectedCard && <ShieldPill />}
        </span>
        {manageable && !joinable && summary.hint && <span className="workspace-directory-role-hint">{summary.hint}</span>}
        <span className="workspace-directory-card-actions">
          {joinable ? <>
            <Button variant="primary" size="sm" scene="crisp" loading={joiningThis}
              disabled={disabled || actionBusy || batchMode} onClick={() => void joinFromDirectory(entry)}>
              {joiningThis ? '正在加入…' : summary.joinActionLabel}
            </Button>
            <Button variant="ghost" size="sm" scene="crisp" disabled={disabled || actionBusy || batchMode}
              onClick={() => openEntry(entry)}>
              {summary.openActionLabel}
              <ArrowRight size={14} aria-hidden="true" />
            </Button>
          </> : <>
            <Button variant="primary" size="sm" scene="crisp" disabled={controlsLocked || batchMode} onClick={() => openEntry(entry)}>
              {summary.openActionLabel}
              <ArrowRight size={14} aria-hidden="true" />
            </Button>
            <span className="workspace-directory-card-tools">
              <Button variant="ghost" size="sm" scene="crisp" disabled={controlsLocked || batchMode} onClick={() => setManageTargetId(entry.id)}>
                <Settings2 size={13} aria-hidden="true" />管理设置
              </Button>
              <Button variant="ghost" size="sm" scene="crisp" disabled={controlsLocked || batchMode} onClick={() => setDeleteTarget(entry)}
                aria-label={`删除 ${entry.name}`}>
                <Trash2 size={13} aria-hidden="true" />删除
              </Button>
            </span>
          </>}
        </span>
      </span>
    </article></li>;
  }

  // ----- Row actions shared by the dense list -----
  function rowActions(model: DirectoryRowModel) {
    const { entry, summary, manageable, joinable } = model;
    const locked = controlsLocked || batchMode;
    const joiningThis = joiningEventId === entry.id;
    return <span className="workspace-directory-row-actions">
      {joinable && <Button variant="primary" size="sm" scene="crisp" loading={joiningThis}
        disabled={disabled || actionBusy || batchMode} onClick={() => void joinFromDirectory(entry)}>
        {joiningThis ? '正在加入…' : '加入'}
      </Button>}
      <Button variant={joinable ? 'ghost' : 'secondary'} size="sm" scene="crisp" disabled={disabled || actionBusy || batchMode}
        title={summary.openActionLabel} onClick={() => openEntry(entry)}>
        {joinable ? '预览' : '进入'}<ArrowRight size={13} aria-hidden="true" />
      </Button>
      {manageable && <span className="workspace-directory-row-tools">
        <button type="button" className="workspace-directory-icon-btn" disabled={locked}
          aria-label={`管理 ${entry.name}`} title="管理设置" onClick={() => setManageTargetId(entry.id)}>
          <Settings2 size={15} aria-hidden="true" />
        </button>
        <button type="button" className="workspace-directory-icon-btn" data-tone="danger" disabled={locked}
          aria-label={`删除 ${entry.name}`} title="删除" onClick={() => setDeleteTarget(entry)}>
          <Trash2 size={15} aria-hidden="true" />
        </button>
      </span>}
    </span>;
  }

  // ----- View B: dense sortable list -----
  function renderList() {
    const onSort = (key: DirectorySortKey) => setSort(current => toggleDirectorySort(current, key));
    return <div className="workspace-directory-table-wrap">
      <table className="workspace-directory-table" data-batch={batchMode || undefined}>
        <thead>
          <tr>
            {batchMode && <th scope="col" className="workspace-directory-col-check">
              <label className="workspace-directory-check-hit">
                <input type="checkbox" checked={allSelected} disabled={mutationBusy || manageableRows.length === 0}
                  aria-label={allSelected ? '取消全选' : '全选可管理的活动'} onChange={toggleSelectAll} />
              </label>
            </th>}
            <SortHeader sortKey="name" sort={sort} onSort={onSort} className="workspace-directory-col-name">活动</SortHeader>
            <SortHeader sortKey="status" sort={sort} onSort={onSort} className="workspace-directory-col-status" />
            <SortHeader sortKey="date" sort={sort} onSort={onSort} className="workspace-directory-col-date" />
            <SortHeader sortKey="records" sort={sort} onSort={onSort} className="workspace-directory-col-records">记录</SortHeader>
            <th scope="col" className="workspace-directory-col-actions"><span className="workspace-directory-sr">操作</span></th>
          </tr>
        </thead>
        <tbody>
          {sortedModels.map(model => {
            const { entry, summary, manageable, protectedCard, bannerUrl } = model;
            const selected = validSelectedIds.has(entry.id);
            const { selectable, toggle, keyToggle } = batchHandlers(model);
            return <tr key={entry.id}
              className={`workspace-directory-row${batchMode ? (manageable ? ' is-batch' : ' is-batch is-disabled') : ''}${selected ? ' is-selected' : ''}`}
              tabIndex={selectable ? (mutationBusy ? -1 : 0) : undefined}
              aria-selected={batchMode ? selected : undefined}
              onClick={selectable ? toggle : undefined}
              onKeyDown={selectable ? keyToggle : undefined}>
              {batchMode && <td className="workspace-directory-col-check">{batchCheckbox(model)}</td>}
              <td className="workspace-directory-col-name">
                <span className="workspace-directory-row-main">
                  <EventBannerArt eventId={entry.id} name={entry.name} url={bannerUrl} crop={entry.bannerCrop} size="thumb"
                    ratio={mobileList ? 'portrait' : 'wide'} className="workspace-directory-thumb" />
                  <span className="workspace-directory-row-text">
                    <span className="workspace-directory-row-title-line">
                      <strong>{entry.name}</strong>
                      {!batchMode && <OfficialLinkCorner url={entry.officialUrl} name={entry.name} compact />}
                    </span>
                    <span className="workspace-directory-row-tags">
                      <span className="workspace-directory-role" data-tone={summary.tone}>{summary.statusLabel}</span>
                      {manageable && entry.priorityMode && <span className="workspace-directory-role" data-tone="neutral">{EVENT_PRIORITY_MODE_LABELS[entry.priorityMode]}</span>}
                      <span className="workspace-directory-row-date-inline ui-num">{activityDates(entry.startsAt, entry.days)}</span>
                    </span>
                  </span>
                </span>
              </td>
              <td className="workspace-directory-col-status"><StatusPill status={entry.status} /></td>
              <td className="workspace-directory-col-date ui-num">{activityDates(entry.startsAt, entry.days)}</td>
              <td className="workspace-directory-col-records">
                <span className="workspace-directory-records-cell">
                  {recordCountsLabel(entry)}
                  {batchMode && protectedCard && <ShieldPill />}
                </span>
              </td>
              <td className="workspace-directory-col-actions" onClick={ev => ev.stopPropagation()}>{rowActions(model)}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>;
  }

  // ----- View C: master-detail split -----
  function renderSplit() {
    const selectedModel = splitSelected;
    return <div className="workspace-directory-split">
      <div className="workspace-directory-master" aria-label="活动清单">
        <ul>
          {sortedModels.map(model => {
            const { entry, bannerUrl } = model;
            const current = selectedModel?.entry.id === entry.id;
            const selected = validSelectedIds.has(entry.id);
            return <li key={entry.id} className={`workspace-directory-master-row${current ? ' is-current' : ''}${batchMode && selected ? ' is-selected' : ''}${batchMode && !model.manageable ? ' is-disabled' : ''}`}>
              {batchMode && <span className="workspace-directory-master-check">{batchCheckbox(model)}</span>}
              <button type="button" className="workspace-directory-master-item" aria-current={current || undefined}
                onClick={() => setSplitSelectedId(entry.id)}>
                <EventBannerArt eventId={entry.id} name={entry.name} url={bannerUrl} crop={entry.bannerCrop} size="mini" className="workspace-directory-master-thumb" />
                <span className="workspace-directory-master-text">
                  <strong>{entry.name}</strong>
                  <span className="workspace-directory-master-meta">
                    <StatusPill status={entry.status} />
                    <span className="ui-num">{activityDates(entry.startsAt, entry.days)}</span>
                  </span>
                </span>
              </button>
            </li>;
          })}
        </ul>
      </div>
      <div className="workspace-directory-detail">
        {!selectedModel ? <p className="workspace-directory-empty">请选择左侧的一场活动。</p>
          : selectedModel.manageable ? <ActivityManagementPane key={selectedModel.entry.id}
            client={client} userId={userId} teamId={team.id} event={selectedModel.entry} bannerUrl={selectedModel.bannerUrl}
            disabled={disabled || actionBusy}
            enterLabel={selectedModel.summary.openActionLabel}
            onEnterEvent={batchMode ? undefined : () => openEntry(selectedModel.entry)}
            onUpdated={notifyMutated}
            onBannerChanged={notifyMutated}
            onDeleted={() => { setSplitSelectedId(null); notifyMutated(); }}
            onOpenPortalLinks={onOpenPortalLinks ? () => onOpenPortalLinks(selectedModel.entry.id) : undefined}
            onBusyChange={onMutationBusy} />
          : <ReadonlyActivityDetail key={selectedModel.entry.id} model={selectedModel}
            disabled={disabled || actionBusy || batchMode} joining={joiningEventId === selectedModel.entry.id}
            onJoin={() => void joinFromDirectory(selectedModel.entry)} onOpen={() => openEntry(selectedModel.entry)} />}
      </div>
    </div>;
  }

  return <section className="workspace-directory workspace-directory-section" aria-label="团队主页">
    <header className="workspace-directory-team-heading">
      <div className="workspace-directory-team-lead">
        <span className="workspace-directory-role-badge">{teamRoleLabels[role]}</span>
        <h1>{teamName}</h1>
        <p className="workspace-directory-team-sub">团队持有活动与可复用的地图模板目录；正式成员可浏览并确认加入活动，进入具体活动后可在顶部或左侧栏打开「任务管理」。</p>
      </div>
      <div className="workspace-directory-team-actions">
        {canRename && <Button variant="ghost" size="sm" scene="crisp" disabled={disabled || actionBusy} aria-expanded={editing}
          onClick={() => { setEditing(value => !value); setName(teamName); setSaveError(''); setJoinError(''); setNotice(''); }}>
          <Pencil size={14} aria-hidden="true" />修改名称
        </Button>}
        <Button variant="secondary" size="sm" scene="crisp" disabled={disabled || actionBusy} onClick={onOpenMaps}>
          <Map size={15} aria-hidden="true" />团队地图管理
        </Button>
      </div>
    </header>
    {editing && <form className="workspace-directory-rename" onSubmit={saveName}>
      <label htmlFor={nameId}>团队名称<input id={nameId} value={name} maxLength={120} required disabled={disabled || actionBusy || !canRename}
        onChange={event => setName(event.currentTarget.value)} autoComplete="off" /></label>
      <div className="workspace-directory-form-actions">
        <Button type="submit" variant="primary" size="sm" scene="crisp" loading={saving}
          disabled={disabled || actionBusy || !canRename || !name.trim() || name.trim() === teamName}>
          {!saving && <Check size={14} aria-hidden="true" />}{saving ? '正在保存…' : '保存名称'}
        </Button>
        <Button variant="ghost" size="sm" scene="crisp" disabled={actionBusy} onClick={() => { setEditing(false); setSaveError(''); }}>
          <X size={14} aria-hidden="true" />取消
        </Button>
      </div>
    </form>}
    {saveError && <p className="workspace-directory-error" role="alert">{saveError}</p>}
    {joinError && <div className="workspace-directory-error" role="alert">
      <span>{joinError}</span>
      <Button variant="ghost" size="sm" scene="crisp" disabled={loading || actionBusy} onClick={() => { setJoinError(''); setReload(value => value + 1); }}>刷新</Button>
    </div>}
    {notice && <p className="workspace-directory-notice" role="status"><Check size={14} aria-hidden="true" />{notice}</p>}
    <div className="workspace-directory-heading" data-activity-heading="">
      <div className="workspace-directory-heading-lead">
        <h2>
          <span className="workspace-directory-heading-icon"><CalendarDays size={16} aria-hidden="true" /></span>
          <span>团队活动</span>
        </h2>
        <span className="workspace-directory-count ui-num">{rows.length} 场活动</span>
      </div>
      <div className="workspace-directory-heading-right">
        {manageableRows.length > 0 && <Button variant={batchMode ? 'tonal' : 'secondary'} size="sm" scene="crisp"
          disabled={loading || actionBusy || mutationBusy}
          onClick={() => { setBatchMode(value => !value); setSelectedIds(new Set()); }}>
          <CheckSquare size={14} aria-hidden="true" />
          {batchMode ? '退出批量' : '批量管理'}
        </Button>}
        {canCreateEvent && onToggleCreateEvent && <Button variant="primary" size="sm" scene="crisp"
          disabled={disabled || actionBusy || mutationBusy}
          aria-haspopup="dialog"
          aria-expanded={createEventOpen}
          onClick={onToggleCreateEvent}>
          <Plus size={14} aria-hidden="true" />
          {hasPendingCreate ? '核对上次创建' : hasCreateDraft ? '继续新建活动' : '新建活动'}
        </Button>}
        <Button variant="ghost" size="sm" scene="crisp" disabled={loading || actionBusy} onClick={() => setReload(value => value + 1)}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} aria-hidden="true" />
          {loading ? '正在读取…' : '刷新'}
        </Button>
        <DirectoryViewSwitch value={view} options={directoryView.available} onChange={directoryView.setView} />
      </div>
    </div>
    {batchMode && <div className="workspace-directory-batch-toolbar" role="toolbar" aria-label="批量管理工具栏">
      <Button variant="ghost" size="sm" scene="crisp" disabled={mutationBusy} onClick={toggleSelectAll}>
        {allSelected
          ? <><Square size={14} aria-hidden="true" />取消全选</>
          : <><CheckSquare size={14} aria-hidden="true" />全选</>}
      </Button>
      <span className="workspace-directory-count ui-num">已选 {validSelectedIds.size} 场</span>
      <Button variant="secondary" size="sm" scene="crisp"
        disabled={mutationBusy || validSelectedIds.size === 0}
        onClick={() => setBatchDialog('archive')}>批量归档</Button>
      <Button variant="danger" size="sm" scene="crisp"
        disabled={mutationBusy || validSelectedIds.size === 0}
        onClick={() => setBatchDialog('delete')}>批量删除</Button>
      <Button variant="ghost" size="sm" scene="crisp" disabled={mutationBusy}
        onClick={() => { setBatchMode(false); setSelectedIds(new Set()); }}>取消</Button>
    </div>}
    {error && <div className="workspace-directory-error" role="alert">
      <span>{error}</span>
      <Button variant="ghost" size="sm" scene="crisp" disabled={loading || actionBusy} onClick={() => setReload(value => value + 1)}>重试</Button>
    </div>}
    {rows.length
      ? view === 'list' ? renderList()
        : view === 'split' ? renderSplit()
          : <ul className="workspace-directory-grid">{cardModels.map(renderCard)}</ul>
      : <p className="workspace-directory-empty" role={loading ? 'status' : undefined}>
        {loading ? '正在读取团队活动…' : error ? '目录恢复后可查看团队的其他活动。' : '团队尚未创建活动。'}</p>}

    <ActivityManagementModal open={Boolean(manageTarget)} onOpenChange={next => { if (!next) setManageTargetId(null); }}
      client={client} userId={userId} teamId={team.id} event={manageTarget}
      bannerUrl={manageTarget?.bannerPath ? banners.get(manageTarget.bannerPath) : undefined}
      disabled={disabled || actionBusy}
      onUpdated={() => { setManageTargetId(null); notifyMutated(); }}
      onBannerChanged={notifyMutated}
      onDeleted={() => { setManageTargetId(null); notifyMutated(); }}
      {...(onOpenPortalLinks ? { onOpenEvent: (eventId: string) => onOpenPortalLinks(eventId) } : {})}
      onBusyChange={onMutationBusy} />

    <ActivityDeleteDialog open={Boolean(deleteTarget)} onOpenChange={next => { if (!next) setDeleteTarget(null); }}
      client={client} userId={userId} teamId={team.id}
      target={deleteTarget ? { id: deleteTarget.id, name: deleteTarget.name, status: deleteTarget.status,
        ...(deleteTarget.recordCounts !== undefined ? { recordCounts: deleteTarget.recordCounts } : {}) } : null}
      onDeleted={() => { setDeleteTarget(null); notifyMutated(); }}
      onArchived={() => { setDeleteTarget(null); notifyMutated(); }}
      onBusyChange={onMutationBusy} />

    <ActivityBatchActionDialog open={batchDialog !== null} mode={batchDialog ?? 'archive'}
      onOpenChange={next => { if (!next) setBatchDialog(null); }}
      client={client} userId={userId} teamId={team.id}
      targets={manageableRows.filter(entry => validSelectedIds.has(entry.id))}
      onCompleted={result => {
        setBatchDialog(null);
        setSelectedIds(new Set());
        setBatchMode(false);
        setNotice(result.message);
        notifyMutated();
      }}
      onBusyChange={onMutationBusy} />
  </section>;
}

export function ActivityJoinPreview({ client, userId, teamId, eventId, disabled, hasDayAccess = false, onJoined, onRefresh, onBusyChange }: {
  client: SupabaseClient; userId: string; teamId: string; eventId: string; disabled: boolean; hasDayAccess?: boolean;
  onJoined: (selection: { teamId: string; eventId: string }) => void; onRefresh: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [preview, setPreview] = useState<{ teamName: string; activity: TeamActivityEntry }>();
  const [readError, setReadError] = useState('');
  const [joinError, setJoinError] = useState('');
  const [joining, setJoining] = useState(false);
  const [reload, setReload] = useState(0);
  const lifetime = useRef<AbortController>(null);
  const writing = useRef(false);

  useEffect(() => {
    const request = new AbortController();
    lifetime.current = request;
    void withFieldRequestDeadline(request.signal, signal => loadTeamActivityDirectory(client, userId, teamId, signal)).then(directory => {
      if (request.signal.aborted) return;
      const activity = directory.events.find(event => event.id === eventId);
      if (activity) setPreview({ teamName: directory.teamName, activity });
      else setReadError('这场活动已不在当前团队的活动目录中。');
    }).catch(cause => {
      if (!request.signal.aborted) setReadError(cause instanceof Error ? cause.message : '暂时无法读取活动预览，请重试。');
    });
    return () => {
      request.abort();
      if (writing.current) { writing.current = false; onBusyChange(false); }
    };
  }, [client, userId, teamId, eventId, reload, onBusyChange]);

  async function join() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || !preview?.activity.canJoin || writing.current || disabled) return;
    writing.current = true;
    setJoining(true); setJoinError(''); onBusyChange(true);
    try {
      const selection = await withFieldRequestDeadline(signal, deadline => joinDirectoryActivity(client, userId, teamId, eventId, deadline));
      if (!signal.aborted) onJoined(selection);
    } catch (cause) {
      if (!signal.aborted) setJoinError(cause instanceof Error ? cause.message : '暂时无法确认加入结果，请重试。');
    } finally {
      if (!signal.aborted) { writing.current = false; setJoining(false); onBusyChange(false); }
    }
  }

  function refreshPreview() {
    setPreview(undefined); setReadError(''); setJoinError('');
    setReload(value => value + 1);
  }

  if (hasDayAccess && !preview?.activity.canJoin) return null;
  if (!preview) return <section className="activity-join-card" aria-label="活动预览">
    {readError ? <div className="activity-join-error-stack">
      <p className="workspace-directory-error" role="alert">{readError}</p>
      <Button variant="secondary" size="sm" scene="crisp" disabled={disabled} onClick={refreshPreview}>重新读取</Button>
    </div>
      : <p className="activity-join-loading" role="status">正在读取活动预览…</p>}
  </section>;

  const { activity, teamName } = preview;
  const joinRoleLabel = activity.joinRole ? `活动${eventRoleLabels[activity.joinRole]}` : undefined;
  const confirmation = activity.canJoin && <Button variant="primary" size="sm" scene="crisp" loading={joining}
    disabled={disabled || joining} onClick={() => void join()}>
    {joining ? '正在加入…' : joinRoleLabel ? `作为${joinRoleLabel}加入` : '确认加入该活动'}
  </Button>;
  const feedback = joinError && <div className="workspace-directory-error" role="alert">
    <span>{joinError}</span>
    <Button variant="ghost" size="sm" scene="crisp" disabled={disabled || joining} onClick={refreshPreview}>刷新活动信息</Button>
  </div>;
  if (hasDayAccess) return <section className="activity-join-card activity-join-banner" aria-label="加入整场活动">
    <div className="activity-join-banner-row">
      <p>{joinRoleLabel ? `你已加入部分举办日，确认后将以${joinRoleLabel}身份进入整场活动。` : '你已加入部分举办日，确认后可进入整场活动。'}</p>
      {confirmation}
    </div>
    {feedback}
  </section>;

  return <section className="activity-join-card" aria-label="活动预览">
    <header className="activity-join-header">
      <div className="activity-join-header-info">
        <span className="workspace-directory-context">{teamName}</span>
        <h1>{activity.name}</h1>
        <div className="activity-join-pills">
          <span className="workspace-directory-status" data-status={activity.status} data-tone={activityStatusTone(activity.status)}>
            {activity.status === 'active' && <i className="workspace-directory-status-dot" aria-hidden="true" />}
            {activityStatusLabel(activity.status)}
          </span>
          <span className="workspace-directory-status" data-tone={activity.canEnter ? 'ok' : activity.canJoin ? 'info' : 'neutral'}>
            {activity.canEnter ? '已加入' : activity.canJoin ? (joinRoleLabel ? `未加入 · 可作为${joinRoleLabel}加入` : '未加入 · 可加入活动') : '未加入'}
          </span>
        </div>
      </div>
      {confirmation || (activity.canEnter && <Button variant="secondary" size="sm" scene="crisp" disabled={disabled} onClick={onRefresh}>
        <RefreshCw size={14} aria-hidden="true" />刷新活动权限
      </Button>)}
    </header>
    {feedback}
    <dl className="activity-join-details">
      <div className="activity-join-row">
        <dt><CalendarDays size={14} aria-hidden="true" />举办日期</dt>
        <dd className="ui-num">{activity.days.length ? activity.days.map(day => day.replaceAll('-', '/')).join('、') : activityDates(activity.startsAt)}</dd>
      </div>
      {Boolean(activity.locations.length) && <div className="activity-join-row">
        <dt><MapPin size={14} aria-hidden="true" />会场与展厅</dt>
        <dd><ul>{activity.locations.map((location, index) =>
          <li key={`${location.venueName}:${index}`}>{location.venueName}{location.hallNames.length ? ` · ${location.hallNames.join('、')}` : ''}</li>
        )}</ul></dd>
      </div>}
      {activity.officialUrl && normalizeEventOfficialUrl(activity.officialUrl) && <div className="activity-join-row">
        <dt><Globe size={14} aria-hidden="true" />官方网址</dt>
        <dd><a className="workspace-directory-detail-url" href={normalizeEventOfficialUrl(activity.officialUrl)!} target="_blank" rel="noopener noreferrer">{normalizeEventOfficialUrl(activity.officialUrl)}</a></dd>
      </div>}
    </dl>
    {!activity.canJoin && !activity.canEnter && <p className="workspace-directory-context">当前无法直接加入该活动。</p>}
  </section>;
}

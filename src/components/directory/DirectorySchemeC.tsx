import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CalendarRange, ChevronsUpDown, Inbox, Layers, PencilLine, Search, SearchX, Trash2, X } from 'lucide-react';
import {
  buildActivityFolderTree, type ActivityFolder, type ActivityFolderAssignMode, type ActivityFolderSelection,
} from '../../lib/activity-folder-domain.ts';
import {
  attachFolderSheetSwipe, folderDrawerDoneTone, resolveFolderDrawerOverlayState, resolveFolderDrawerTap,
} from '../../lib/directory-folder-drawer.ts';
import type { DirectoryView } from '../../lib/directory-view-prefs.ts';
import type { PersonalEventNote } from '../../lib/personal-event-note-domain.ts';
import {
  buildDirectoryTimelineProjection, countActiveDirectoryFilters, EMPTY_DIRECTORY_FILTER, filterDirectoryEvents,
  type DirectoryFilterState,
} from '../../lib/production-directory.ts';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import {
  Button, Dialog, DialogCompactHeader, DialogContent, DialogScrollBody, DialogStickyFooter, DialogTitle,
} from '../../ui/index.ts';
import {
  DirectoryActiveFilterTags, DirectoryEmptyState, DirectoryFilterFields, DirectoryQuickFilterBar, DirectorySearchField,
  DirectoryTimelineToggle,
} from './DirectoryControls.tsx';
import { DirectoryEventCard } from './DirectoryEventCard.tsx';
import { DirectoryFolderTree, DirectoryOrganizePanel } from './DirectoryFolderTree.tsx';
import type { DirectoryCardItem, DirectoryFolderRequest, DirectoryScope } from './directory-types.ts';
import { FolderIcon } from './FolderIcon.tsx';

export interface DirectorySchemeCProps {
  scope: DirectoryScope;
  items: readonly DirectoryCardItem[];
  folders: readonly ActivityFolder[];
  viewMode: DirectoryView;
  timelineMode: boolean;
  onTimelineChange: (next: boolean) => void;
  canReadFolders: boolean;
  canWriteFolders: boolean;
  disabled?: boolean;
  batchMode?: boolean;
  selectedIds?: ReadonlySet<string>;
  selectableIds?: ReadonlySet<string>;
  onToggleSelect?: (eventId: string) => void;
  onVisibleIdsChange?: (ids: readonly string[]) => void;
  batchToolbar?: ReactNode;
  notesByEventId?: Readonly<Record<string, PersonalEventNote>>;
  onOpenEvent: (item: DirectoryCardItem) => void;
  onJoinEvent?: (item: DirectoryCardItem) => void;
  onManageEvent?: (item: DirectoryCardItem) => void;
  onDeleteEvent?: (item: DirectoryCardItem) => void;
  onOpenNote?: (item: DirectoryCardItem, initialMode: 'preview' | 'edit') => void;
  onAssignFolders?: (folderIds: string[], mode: ActivityFolderAssignMode, eventIds: string[]) => Promise<void> | void;
  onAssignFolder?: (folderId: string, eventIds: string[]) => Promise<void> | void;
  onUnassignFolder?: (eventIds: string[]) => Promise<void> | void;
  onRequestFolder?: (request: DirectoryFolderRequest) => void;
  /** True while the host's FolderDialog is open; it stacks above the phone folder drawer and owns swipe / Escape. */
  folderDialogOpen?: boolean;
  emptyMessage?: string;
  emptyHint?: string;
  loading?: boolean;
}

const isImeKey = (event: { nativeEvent: KeyboardEvent; keyCode: number }) =>
  event.nativeEvent.isComposing || event.keyCode === 229;

/**
 * Production D1 directory. Desktop (>= 900px): resident folder rail + composite quick-filter strip.
 * Phones: one compact top bar (folder picker · timeline · inline search · filter drawer); the folder
 * tree and the year / month / status filters each live in a bottom sheet.
 */
export function DirectorySchemeC({
  scope, items, folders, viewMode, timelineMode, onTimelineChange, canReadFolders, canWriteFolders, disabled = false,
  batchMode = false, selectedIds, selectableIds, onToggleSelect, onVisibleIdsChange, batchToolbar, notesByEventId, onOpenEvent, onJoinEvent,
  onManageEvent, onDeleteEvent, onOpenNote, onAssignFolders, onAssignFolder, onUnassignFolder, onRequestFolder, folderDialogOpen = false,
  emptyMessage, emptyHint, loading = false,
}: DirectorySchemeCProps) {
  const { t } = useWorkspaceMessages();
  const [selection, setSelection] = useState<ActivityFolderSelection>(null);
  const [filter, setFilter] = useState<DirectoryFilterState>(EMPTY_DIRECTORY_FILTER);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchButtonRef = useRef<HTMLButtonElement | null>(null);
  const searchWasOpen = useRef(false);

  const selectionMissing = selection !== null && selection !== '__unfiled__' && !folders.some(folder => folder.id === selection);
  const validSelection: ActivityFolderSelection = !canReadFolders || selectionMissing ? null : selection;
  useEffect(() => {
    if (selectionMissing || (!canReadFolders && selection !== null)) setSelection(null);
  }, [selectionMissing, canReadFolders, selection]);

  useEffect(() => {
    // Focus follows the inline search: into the field on open, back to the search icon on collapse.
    if (mobileSearchOpen) searchInputRef.current?.focus();
    else if (searchWasOpen.current) searchButtonRef.current?.focus();
    searchWasOpen.current = mobileSearchOpen;
  }, [mobileSearchOpen]);

  // The folder drawer stays open under a FolderDialog; only the top layer owns swipe-dismiss, Escape and backdrop taps.
  const overlay = resolveFolderDrawerOverlayState({ drawerOpen, folderRequestOpen: folderDialogOpen });
  const folderDialogClosedAt = useRef(0);
  const folderDialogWasOpen = useRef(false);
  useEffect(() => {
    // The gesture that closed FolderDialog (backdrop tap / Escape) must not fall through and also close the drawer.
    if (folderDialogWasOpen.current && !folderDialogOpen) folderDialogClosedAt.current = Date.now();
    folderDialogWasOpen.current = folderDialogOpen;
  }, [folderDialogOpen]);
  const handleDrawerOpenChange = (open: boolean) => {
    if (open) { setDrawerOpen(true); return; }
    if (!overlay.drawerEscapeEnabled || Date.now() - folderDialogClosedAt.current < 400) return;
    setDrawerOpen(false);
  };
  const drawerSwipeEnabled = overlay.drawerSwipeEnabled;
  const drawerHandleRef = useCallback((node: HTMLDivElement | null) => (node && drawerSwipeEnabled
    ? attachFolderSheetSwipe(node, { backdropClass: 'dir-sheet-backdrop', onDismiss: () => setDrawerOpen(false) })
    : undefined), [drawerSwipeEnabled]);

  const currentFolder = validSelection && validSelection !== '__unfiled__'
    ? folders.find(folder => folder.id === validSelection) ?? null
    : null;
  const tree = useMemo(() => buildActivityFolderTree(folders, items.map(item => item.id)), [folders, items]);
  const filtered = useMemo(
    () => filterDirectoryEvents(items, folders, { ...filter, folderId: validSelection }),
    [items, folders, filter, validSelection],
  );
  const filteredIds = useMemo(() => filtered.map(item => item.id), [filtered]);
  const filteredIdsKey = filteredIds.join('\n');
  const visibleIdsCbRef = useRef(onVisibleIdsChange);
  visibleIdsCbRef.current = onVisibleIdsChange;
  const lastReportedIdsKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (lastReportedIdsKeyRef.current === filteredIdsKey) return;
    lastReportedIdsKeyRef.current = filteredIdsKey;
    visibleIdsCbRef.current?.(filteredIds);
  }, [filteredIds, filteredIdsKey]);
  const unfiled = useMemo(
    () => filterDirectoryEvents(items, folders, { ...EMPTY_DIRECTORY_FILTER, folderId: '__unfiled__' }),
    [items, folders],
  );
  const projection = useMemo(() => buildDirectoryTimelineProjection(filtered, timelineMode), [filtered, timelineMode]);
  // The phone drawer owns year / month / status only; the query has its own top-bar control.
  const drawerCount = countActiveDirectoryFilters({ ...filter, query: '' });
  const setQuery = (query: string) => setFilter(prev => ({ ...prev, query }));
  const toggleTimeline = () => onTimelineChange(!timelineMode);

  const selectionLabel = validSelection === null
    ? t('dirAllEvents')
    : validSelection === '__unfiled__' ? t('dirUnfiled') : currentFolder?.name ?? t('dirAllEvents');
  const selectionIcon = validSelection === null
    ? <Layers size={17} aria-hidden="true" />
    : validSelection === '__unfiled__'
      ? <Inbox size={17} aria-hidden="true" />
      : <FolderIcon icon={currentFolder?.icon} tone={currentFolder?.colorTone} size={17} />;
  const doneTone = folderDrawerDoneTone(currentFolder);
  /** Phone drawer rows: the first tap previews a folder, tapping the selected row again confirms and closes. */
  const tapDrawerFolder = (tapped: ActivityFolderSelection) => {
    const { nextSelection, shouldConfirmClose } = resolveFolderDrawerTap(validSelection, tapped);
    setSelection(nextSelection);
    if (shouldConfirmClose) setDrawerOpen(false);
  };

  const assignMulti = onAssignFolders
    ? (folderIds: string[], mode: ActivityFolderAssignMode, eventIds: string[]) => {
      void onAssignFolders(folderIds, mode, eventIds);
    }
    : undefined;
  const assign = onAssignFolder
    ? (folderId: string, eventIds: string[]) => { void onAssignFolder(folderId, eventIds); }
    : undefined;
  const organizeAssign = onAssignFolders
    ? (folderId: string, eventIds: string[]) => onAssignFolders([folderId], 'add', eventIds)
    : onAssignFolder;
  const unassign = onUnassignFolder ? (eventIds: string[]) => { void onUnassignFolder(eventIds); } : undefined;

  const renderCollection = (list: readonly DirectoryCardItem[]) => (
    <div className={viewMode === 'list' ? 'dir-list' : 'dir-grid'} data-batch={batchMode ? 'true' : 'false'}>
      {list.map(item => (
        <DirectoryEventCard
          key={item.id}
          scope={scope}
          item={item}
          viewMode={viewMode}
          folders={folders}
          tree={tree}
          canWriteFolders={canWriteFolders}
          disabled={disabled}
          batchMode={batchMode}
          selected={selectedIds?.has(item.id) ?? false}
          selectable={selectableIds ? selectableIds.has(item.id) : true}
          note={notesByEventId?.[item.id] ?? null}
          onToggleSelect={onToggleSelect}
          onOpen={onOpenEvent}
          onJoin={onJoinEvent}
          onManage={onManageEvent}
          onDelete={onDeleteEvent}
          onOpenNote={onOpenNote}
          onAssignFolders={assignMulti}
          onAssignFolder={assign}
          onUnassignFolder={unassign}
          onRequestFolder={onRequestFolder}
        />
      ))}
    </div>
  );

  let results: ReactNode;
  if (filtered.length === 0) {
    results = <DirectoryEmptyState loading={loading} title={emptyMessage} hint={emptyHint} />;
  } else if (projection.mode === 'timeline') {
    results = (
      <div className="dir-timeline">
        {projection.groups.map(group => {
          const heading = group.year === null ? t('commonUndated') : t('dirYearMonthHeading', { year: group.year, month: group.month ?? '' });
          return (
            <section key={group.key} className="dir-timeline-group" aria-label={heading}>
              <h3 className="dir-timeline-eyebrow">
                <span className="dir-timeline-dot" aria-hidden="true" />
                <span className="dir-num">{heading}</span>
                <span className="dir-timeline-count dir-num">{t('dirTimelineCount', { count: group.events.length })}</span>
              </h3>
              {renderCollection(group.events)}
            </section>
          );
        })}
      </div>
    );
  } else {
    results = renderCollection(projection.events);
  }

  return (
    <div className="dir-c" data-has-folders={canReadFolders ? 'true' : 'false'}>
      {canReadFolders ? (
        <aside className="dir-c-side">
          <DirectoryFolderTree tree={tree} selected={validSelection} onSelect={setSelection} actions="hover"
            canWriteFolders={canWriteFolders} allCount={items.length} unfiledCount={unfiled.length} disabled={disabled}
            onRequestFolder={onRequestFolder} />
        </aside>
      ) : null}

      <div className="dir-c-main">
        <div
          className="dir-c-mbar"
          data-search={mobileSearchOpen ? 'open' : 'closed'}
          onKeyDown={event => {
            if (mobileSearchOpen && event.key === 'Escape' && !isImeKey(event)) {
              event.stopPropagation();
              setMobileSearchOpen(false);
            }
          }}
        >
          {mobileSearchOpen ? (
            <>
              <div className="dir-c-msearch">
                <DirectorySearchField value={filter.query} onChange={setQuery} inputRef={searchInputRef} />
              </div>
              {filter.query.length > 0 ? (
                <button type="button" className="dir-icon-btn dir-micon" aria-label={t('dirClearSearch')} title={t('dirClearSearch')}
                  onClick={() => { setQuery(''); setMobileSearchOpen(false); }}>
                  <SearchX size={18} aria-hidden="true" />
                </button>
              ) : null}
              <button type="button" className="dir-icon-btn dir-micon" aria-label={t('dirCollapseSearch')} title={t('dirCollapseSearch')}
                onClick={() => setMobileSearchOpen(false)}>
                <X size={18} aria-hidden="true" />
              </button>
            </>
          ) : (
            <>
              {canReadFolders ? (
                <button type="button" className="dir-btn dir-c-picker" aria-haspopup="dialog" disabled={disabled}
                  onClick={() => setDrawerOpen(true)}>
                  {selectionIcon}
                  <span className="dir-c-picker-text">
                    <small>{t('dirCurrentFolderLabel')}</small>
                    <strong>{selectionLabel}</strong>
                  </span>
                  <ChevronsUpDown size={15} aria-hidden="true" />
                </button>
              ) : null}
              <DirectoryTimelineToggle compact on={timelineMode} onToggle={toggleTimeline} />
              <button ref={searchButtonRef} type="button" className="dir-icon-btn dir-micon" aria-expanded={false}
                data-has-query={filter.query.trim() ? 'true' : 'false'} aria-label={t('dirSearchEvents')} title={t('dirSearchEvents')}
                onClick={() => setMobileSearchOpen(true)}>
                <Search size={18} aria-hidden="true" />
              </button>
              <button type="button" className="dir-btn dir-c-mfilter" aria-haspopup="dialog" onClick={() => setFilterOpen(true)}>
                <CalendarRange size={15} aria-hidden="true" />
                <span className="dir-c-mfilter-label">{t('dirQuickFilterAria')}</span>
                {drawerCount > 0 ? <span className="dir-count">{drawerCount}</span> : null}
              </button>
            </>
          )}
        </div>
        <div className="dir-c-mtags"><DirectoryActiveFilterTags filter={filter} onChange={setFilter} /></div>

        <div className="dir-c-head">
          <h3 className="dir-c-title">{selectionIcon}<span>{selectionLabel}</span></h3>
          <span className="dir-c-count dir-num">{t('dirTotalEventsCount', { count: filtered.length })}</span>
          <span className="dir-c-head-actions">
            {currentFolder && canWriteFolders && onRequestFolder ? (
              <>
                <button type="button" className="dir-icon-btn" aria-label={t('dirEditFolderAria', { name: currentFolder.name })} title={t('dirEditFolderTitle')}
                  disabled={disabled} onClick={() => onRequestFolder({ mode: 'edit', folder: currentFolder })}>
                  <PencilLine size={15} aria-hidden="true" />
                </button>
                <button type="button" className="dir-icon-btn dir-tree-danger" aria-label={t('dirDeleteFolderAria', { name: currentFolder.name })}
                  title={t('dirDeleteFolderTitle')} disabled={disabled} onClick={() => onRequestFolder({ mode: 'delete', folder: currentFolder })}>
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </>
            ) : null}
            <DirectoryTimelineToggle on={timelineMode} onToggle={toggleTimeline} />
          </span>
        </div>

        <DirectoryQuickFilterBar events={items} filter={filter} onChange={setFilter} />

        {batchToolbar ?? null}

        {results}
      </div>

      <Dialog open={filterOpen} onOpenChange={open => setFilterOpen(open)}>
        <DialogContent size="md" scene="crisp" scrollable className="dir-mobile-sheet">
          <DialogCompactHeader><DialogTitle>{t('dirQuickFilterAria')}</DialogTitle></DialogCompactHeader>
          <DialogScrollBody>
            <DirectoryFilterFields events={items} filter={filter} onChange={setFilter} showSearch={false} />
          </DialogScrollBody>
          <DialogStickyFooter>
            <Button variant="ghost" scene="crisp" disabled={drawerCount === 0}
              onClick={() => setFilter(prev => ({ ...EMPTY_DIRECTORY_FILTER, query: prev.query, folderId: prev.folderId }))}>
              {t('dirClearFilters')}
            </Button>
            <Button variant="primary" scene="crisp" onClick={() => setFilterOpen(false)}>{t('commonDone')}</Button>
          </DialogStickyFooter>
        </DialogContent>
      </Dialog>

      {canReadFolders ? (
        <Dialog open={drawerOpen} onOpenChange={handleDrawerOpenChange} disablePointerDismissal={overlay.topLayer === 'folder-dialog'}>
          <DialogContent size="md" scene="crisp" scrollable className="dir-mobile-sheet dir-sheet" backdropClassName="dir-sheet-backdrop">
            <div ref={drawerHandleRef} className="dir-sheet-handle" data-nav-dialog-grabber="" aria-hidden="true"><span /></div>
            <DialogCompactHeader><DialogTitle>{t('dirFolderDrawerTitle')}</DialogTitle></DialogCompactHeader>
            <DialogScrollBody className="dir-sheet-body">
              {/* Create / edit / delete keep this drawer open underneath the stacked FolderDialog. */}
              <DirectoryFolderTree tree={tree} selected={validSelection} onSelect={tapDrawerFolder} actions="always"
                canWriteFolders={canWriteFolders} allCount={items.length} unfiledCount={unfiled.length} disabled={disabled}
                onRequestFolder={onRequestFolder} />
              {canWriteFolders && organizeAssign ? (
                <DirectoryOrganizePanel currentFolder={currentFolder} unfiled={unfiled} busy={disabled} onAssign={organizeAssign} />
              ) : null}
            </DialogScrollBody>
            <DialogStickyFooter>
              <Button variant="primary" scene="crisp" className="dir-c-drawer-done" data-folder-tone={doneTone ?? undefined}
                onClick={() => setDrawerOpen(false)}>
                {selectionIcon}
                <span>{selectionLabel}</span>
                <span className="dir-num">{t('dirDrawerCountSuffix', { count: filtered.length })}</span>
              </Button>
            </DialogStickyFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

export default DirectorySchemeC;

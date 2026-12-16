import { useId, useMemo, useState } from 'react';
import {
  ChevronRight,
  ChevronUp,
  Folder,
  FolderInput,
  FolderMinus,
  FolderPlus,
  House,
  ListChecks,
  PencilLine,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { filterD1Events } from '../../lib/ux-lab-domain.ts';
import type { D1FilterState, UxLabFolder } from '../../lib/ux-lab-types.ts';
import { Menu, MenuContent, MenuTrigger } from '../../ui/index.ts';
import { ActiveFilterTags, D1FilterFields, EmptyState, EventCollection, ResultCount, ViewToggle } from './D1Controls.tsx';
import { FolderMenuItems } from './D1EventCard.tsx';
import { EventArtwork } from './EventArtwork.tsx';
import {
  childFolders,
  countActiveFilters,
  EMPTY_D1_FILTER,
  eventsDirectlyIn,
  folderPath,
  useD1,
} from './d1-model.ts';
import { useUxLabI18n } from './i18n.ts';

/** Folder card that lives in the same grid / list as event cards (Scheme A). */
function FolderTile({ folder, count, onOpen }: { folder: UxLabFolder; count: number; onOpen: () => void }) {
  const { events, viewMode } = useD1();
  const { t } = useUxLabI18n();
  const label = t('d1.folder.open', { folder: folder.name });
  const countText = t('d1.folder.count', { count });
  if (viewMode === 'list') {
    return (
      <button type="button" className="ux-folder-row" data-tone={folder.colorTone} aria-label={label} onClick={onOpen}>
        <span className="ux-folder-row-icon"><Folder size={20} aria-hidden="true" /></span>
        <span className="ux-folder-row-text">
          <strong>{folder.name}</strong>
          <span className="ux-num">{countText}</span>
        </span>
        <ChevronRight size={18} aria-hidden="true" />
      </button>
    );
  }
  const previews = eventsDirectlyIn(events, folder).slice(0, 3);
  return (
    <button type="button" className="ux-folder-card" data-tone={folder.colorTone} aria-label={label} onClick={onOpen}>
      <span className="ux-folder-cover" aria-hidden="true">
        {[0, 1, 2].map(index => {
          const event = previews[index];
          return event
            ? <EventArtwork key={event.id} motif={event.motif} palette={event.palette} code={event.bannerCode} crop={event.bannerCrop} aspect="portrait" />
            : <span key={`slot-${index}`} className="ux-folder-slot" />;
        })}
        <span className="ux-folder-pocket">
          <Folder size={18} aria-hidden="true" />
          <span className="ux-num">{countText}</span>
        </span>
      </span>
      <span className="ux-folder-meta">
        <strong>{folder.name}</strong>
        <ChevronRight size={16} aria-hidden="true" />
      </span>
    </button>
  );
}

function NewFolderTile({ label, onCreate }: { label: string; onCreate: () => void }) {
  const { viewMode } = useD1();
  return (
    <button type="button" className={viewMode === 'list' ? 'ux-folder-row ux-folder-new' : 'ux-folder-card ux-folder-new'} onClick={onCreate}>
      <FolderPlus size={viewMode === 'list' ? 18 : 22} aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}

export function D1SchemeA() {
  const { events, folders, tree, scope, assign, unassign, requestFolder, viewMode } = useD1();
  const { t } = useUxLabI18n();
  const panelId = useId();
  const [filter, setFilter] = useState<D1FilterState>(EMPTY_D1_FILTER);
  const [panelOpen, setPanelOpen] = useState(false);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);

  const current = folderId ? folders.find(folder => folder.id === folderId) ?? null : null;
  const activeCount = countActiveFilters(filter);
  const filtering = activeCount > 0;
  const path = folderPath(folders, current ? current.id : null);
  const countById = useMemo(() => new Map(tree.map(node => [node.folder.id, node.count])), [tree]);

  const visibleEvents = useMemo(() => {
    if (filtering) return filterD1Events(events, folders, { ...filter, folderId: current ? current.id : null });
    if (current) return eventsDirectlyIn(events, current);
    return filterD1Events(events, folders, { ...EMPTY_D1_FILTER, folderId: '__unfiled__' });
  }, [events, folders, filter, filtering, current]);

  const subFolders = filtering ? [] : childFolders(folders, current ? current.id : null);
  const canCreateHere = !filtering && (!current || scope === 'personal');
  const exitBatch = () => {
    setBatchMode(false);
    setSelected([]);
  };
  const toggleSelect = (id: string) =>
    setSelected(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]));

  const leading = (subFolders.length > 0 || canCreateHere) ? (
    <>
      {subFolders.map(folder => (
        <FolderTile key={folder.id} folder={folder} count={countById.get(folder.id) ?? 0} onOpen={() => setFolderId(folder.id)} />
      ))}
      {canCreateHere ? (
        <NewFolderTile
          label={t(current ? 'd1.folder.newSub' : 'd1.folder.new')}
          onCreate={() => requestFolder({ mode: 'create', parentId: current ? current.id : null })}
        />
      ) : null}
      {visibleEvents.length > 0 ? (
        <p className="ux-grid-label" data-view={viewMode}>
          <span>{current ? current.name : t('d1.folder.unfiledLabel')}</span>
          <span className="ux-num">{t('d1.folder.count', { count: visibleEvents.length })}</span>
        </p>
      ) : null}
    </>
  ) : null;

  return (
    <div className="ux-a" data-batch={batchMode ? 'true' : 'false'}>
      <div className="ux-a-toolbar">
        <button
          type="button"
          className="ux-btn ux-a-filter"
          aria-expanded={panelOpen}
          aria-controls={panelId}
          onClick={() => setPanelOpen(open => !open)}
        >
          <SlidersHorizontal size={15} aria-hidden="true" />
          <span>{t('d1.filter.trigger')}</span>
          {activeCount > 0 ? <span className="ux-count">{activeCount}</span> : null}
        </button>
        <ViewToggle compact />
        <button
          type="button"
          className="ux-btn"
          aria-pressed={batchMode}
          onClick={() => (batchMode ? exitBatch() : setBatchMode(true))}
        >
          <ListChecks size={15} aria-hidden="true" />
          <span>{t(batchMode ? 'd1.batch.cancel' : 'd1.batch.toggle')}</span>
        </button>
        <ResultCount count={visibleEvents.length} />
      </div>

      {panelOpen ? (
        <div className="ux-a-panel" id={panelId}>
          <D1FilterFields filter={filter} onChange={setFilter} />
          <div className="ux-a-panel-foot">
            <button type="button" className="ux-btn ux-btn--ghost" disabled={!filtering} onClick={() => setFilter(EMPTY_D1_FILTER)}>
              {t('d1.filter.clear')}
            </button>
            <button type="button" className="ux-btn ux-btn--primary" onClick={() => setPanelOpen(false)}>
              <ChevronUp size={15} aria-hidden="true" />
              <span>{t('d1.filter.done')}</span>
            </button>
          </div>
        </div>
      ) : (
        <ActiveFilterTags filter={filter} onChange={setFilter} />
      )}

      {current ? (
        <nav className="ux-crumbs" aria-label={t('d1.folder.breadcrumbRoot')}>
          <ol>
            <li>
              <button type="button" className="ux-crumb" onClick={() => setFolderId(null)}>
                <House size={14} aria-hidden="true" />
                <span>{t('d1.folder.breadcrumbRoot')}</span>
              </button>
            </li>
            {path.map((folder, index) => (
              <li key={folder.id}>
                <ChevronRight size={14} className="ux-crumb-sep" aria-hidden="true" />
                {index === path.length - 1 ? (
                  <span className="ux-crumb" aria-current="page">
                    <Folder size={14} className="ux-tone-icon" data-tone={folder.colorTone} aria-hidden="true" />
                    <span>{folder.name}</span>
                  </span>
                ) : (
                  <button type="button" className="ux-crumb" onClick={() => setFolderId(folder.id)}>
                    <Folder size={14} className="ux-tone-icon" data-tone={folder.colorTone} aria-hidden="true" />
                    <span>{folder.name}</span>
                  </button>
                )}
              </li>
            ))}
          </ol>
          <div className="ux-crumb-actions">
            <button type="button" className="ux-btn ux-btn--ghost" aria-label={t('d1.folder.rename')} onClick={() => requestFolder({ mode: 'rename', folder: current })}>
              <PencilLine size={15} aria-hidden="true" />
              <span className="ux-btn-label-wide">{t('d1.folder.rename')}</span>
            </button>
            <button type="button" className="ux-btn ux-btn--ghost ux-tree-danger" aria-label={t('d1.folder.delete')} onClick={() => requestFolder({ mode: 'delete', folder: current })}>
              <Trash2 size={15} aria-hidden="true" />
              <span className="ux-btn-label-wide">{t('d1.folder.delete')}</span>
            </button>
          </div>
        </nav>
      ) : null}

      {leading || visibleEvents.length > 0 ? (
        <EventCollection
          events={visibleEvents}
          leading={leading}
          batchMode={batchMode}
          selectedIds={selected}
          onToggleSelect={toggleSelect}
        />
      ) : null}
      {visibleEvents.length === 0 && (filtering || current) ? <EmptyState /> : null}

      {batchMode ? (
        <div className="ux-batchbar" role="region" aria-label={t('d1.batch.toggle')}>
          <span className="ux-batch-count ux-num">{t('d1.batch.selected', { count: selected.length })}</span>
          <Menu>
            <MenuTrigger className="ux-btn ux-btn--primary" disabled={selected.length === 0}>
              <FolderInput size={15} aria-hidden="true" />
              <span>{t('d1.batch.chooseTarget')}</span>
              <ChevronUp size={14} aria-hidden="true" />
            </MenuTrigger>
            <MenuContent side="top" align="end" className="ux-menu">
              <FolderMenuItems
                onPick={target => {
                  assign(target, selected);
                  exitBatch();
                }}
                onCreate={() => {
                  requestFolder({ mode: 'create', assignEventIds: selected });
                  exitBatch();
                }}
              />
            </MenuContent>
          </Menu>
          {current ? (
            <button
              type="button"
              className="ux-btn ux-btn--danger"
              disabled={selected.length === 0}
              onClick={() => {
                unassign(current.id, selected);
                exitBatch();
              }}
            >
              <FolderMinus size={15} aria-hidden="true" />
              <span>{t('d1.batch.removeCurrent')}</span>
            </button>
          ) : null}
          <button type="button" className="ux-btn ux-btn--ghost" onClick={exitBatch}>{t('d1.batch.cancel')}</button>
        </div>
      ) : null}
    </div>
  );
}

export default D1SchemeA;

import { Fragment, useId, useState, type ReactNode } from 'react';
import { Archive, Check, ChevronDown, MapPin, Tag } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import type { CloudMapDraft } from '../../lib/cloud-map-drafts.ts';
import type { MapTemplateOrgRecord } from '../../lib/map-template-org.ts';
import { partitionHallTemplates } from '../../lib/map-template-series.ts';
import './map-template-org.css';

export type MapTemplateSeriesViewProps = {
  /** Identity of the shown hall; expanded / collapsed choices reset whenever it changes. */
  hallKey: string;
  /** Every template of the hall, archived ones included. */
  templates: readonly CloudMapDraft[];
  orgByDraftId: Readonly<Record<string, MapTemplateOrgRecord | undefined>>;
  showArchived: boolean;
  onShowArchivedChange: (open: boolean) => void;
  batchMode: boolean;
  selectedIds: ReadonlySet<string>;
  onToggleSelect: (draftId: string) => void;
  onSelectAllActive: (draftIds: string[]) => void;
  onClearSelection: () => void;
  onExitBatch: () => void;
  onBatchSetSeries: (draftIds: string[]) => void;
  onBatchMoveHall: (draftIds: string[]) => void;
  onBatchArchive: (draftIds: string[]) => void;
  /** Templates used by running events. Leaving it out counts as "none in use", so older groups all offer archiving. */
  activeEventTemplateIds?: ReadonlySet<string>;
  onArchiveGroup?: (draftIds: string[]) => void;
  canEdit: boolean;
  blocked: boolean;
  renderCard: (template: CloudMapDraft) => ReactNode;
};

type OrgSectionProps = {
  title: string;
  count?: number;
  /** Selected cards inside the section, so a collapsed group never hides part of the selection. */
  selectedCount?: number;
  open: boolean;
  /** Without it the section is a plain, always expanded heading. */
  onToggle?: () => void;
  tone?: 'pinned' | 'archived';
  action?: ReactNode;
  children: ReactNode;
};

function OrgSection({ title, count, selectedCount = 0, open, onToggle, tone, action, children }: OrgSectionProps) {
  const { t } = useMapsMessages();
  const bodyId = useId();
  const label = <>
    <span className="map-org-section-title">{title}</span>
    {count !== undefined && <span className="map-org-section-count">{t('orgGroupCountBadge', { count })}</span>}
    {selectedCount > 0 && <span className="map-org-section-count is-selected">{t('orgBatchBarCount', { count: selectedCount })}</span>}
  </>;
  return (
    <section className="map-org-section" data-tone={tone}>
      <div className="map-org-section-head">
        <h4>
          {onToggle ? (
            <button type="button" className="map-org-section-label" aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={onToggle}>
              <ChevronDown size={15} aria-hidden="true" />{label}
            </button>
          ) : <span className="map-org-section-label">{label}</span>}
        </h4>
        {action}
      </div>
      {open && <div id={bodyId} className="map-management-template-grid">{children}</div>}
    </section>
  );
}

/** Hall template list: a plain grid for small halls, otherwise pinned / series / archived sections with batch organizing. */
export default function MapTemplateSeriesView({
  hallKey, templates, orgByDraftId, showArchived, onShowArchivedChange, batchMode, selectedIds, onToggleSelect, onSelectAllActive,
  onClearSelection, onExitBatch, onBatchSetSeries, onBatchMoveHall, onBatchArchive, activeEventTemplateIds, onArchiveGroup,
  canEdit, blocked, renderCard,
}: MapTemplateSeriesViewProps) {
  const { t } = useMapsMessages();
  const [openState, setOpenState] = useState<{ hallKey: string; groups: ReadonlyMap<string, boolean> }>(() => ({ hallKey, groups: new Map() }));
  // Reset while rendering, so the previous hall's collapsed state is never painted for the new one.
  if (openState.hallKey !== hallKey) setOpenState({ hallKey, groups: new Map() });
  const openGroups: ReadonlyMap<string, boolean> = openState.hallKey === hallKey ? openState.groups : new Map();

  const partition = partitionHallTemplates(templates, orgByDraftId, t('orgUngroupedSeriesLabel'));

  if (partition.flat && !batchMode) {
    const pinnedIds = new Set(partition.pinned.map(template => template.id));
    const flatTemplates = [...partition.pinned, ...templates.filter(template => !pinnedIds.has(template.id))];
    return (
      <div className="map-management-template-grid">
        {flatTemplates.map(template => <Fragment key={template.id}>{renderCard(template)}</Fragment>)}
      </div>
    );
  }

  const isSelectable = (template: CloudMapDraft) => template.revision > 0 && !template.eventId && !('localOnly' in template && template.localOnly);
  const activeIds = [...partition.pinned, ...partition.seriesGroups.flatMap(group => group.templates)].filter(isSelectable).map(template => template.id);
  // Batch actions only ever receive active persisted templates of this hall, even if the caller still holds older selections.
  const selectedActiveIds = activeIds.filter(id => selectedIds.has(id));
  const selectedCount = selectedActiveIds.length;
  const batchDisabled = blocked || !canEdit || selectedCount === 0;
  const countSelected = (rows: readonly CloudMapDraft[]) => batchMode ? rows.filter(row => isSelectable(row) && selectedIds.has(row.id)).length : 0;

  const renderActiveCard = (template: CloudMapDraft) => {
    if (!batchMode || !isSelectable(template)) return <Fragment key={template.id}>{renderCard(template)}</Fragment>;
    const selected = selectedIds.has(template.id);
    return (
      <div key={template.id} className="map-org-selectable-card" data-selected={selected || undefined}>
        <label className="map-org-select">
          <input type="checkbox" checked={selected} disabled={blocked} aria-label={template.file.name}
            onChange={() => onToggleSelect(template.id)} />
        </label>
        {renderCard(template)}
      </div>
    );
  };

  return (
    <div className="map-org-view">
      {batchMode && (
        <div className="map-org-batch-bar" role="group" aria-label={t('hallBatchOrganizeMenu')}>
          <div className="map-org-batch-selection">
            <strong role="status">{t('orgBatchBarCount', { count: selectedCount })}</strong>
            <button type="button" className="map-management-button is-quiet" disabled={blocked || selectedCount === activeIds.length}
              onClick={() => onSelectAllActive(activeIds)}>{t('orgBatchSelectAll')}</button>
            {selectedCount > 0 && (
              <button type="button" className="map-management-button is-quiet" disabled={blocked} onClick={onClearSelection}>
                {t('orgBatchClearSelection')}
              </button>
            )}
          </div>
          <div className="map-org-batch-actions">
            <button type="button" className="map-management-button" disabled={batchDisabled} onClick={() => onBatchSetSeries(selectedActiveIds)}>
              <Tag size={14} aria-hidden="true" />{t('orgBatchSetSeries')}
            </button>
            <button type="button" className="map-management-button" disabled={batchDisabled} onClick={() => onBatchMoveHall(selectedActiveIds)}>
              <MapPin size={14} aria-hidden="true" />{t('orgBatchMoveHall')}
            </button>
            <button type="button" className="map-management-button" disabled={batchDisabled} onClick={() => onBatchArchive(selectedActiveIds)}>
              <Archive size={14} aria-hidden="true" />{t('orgBatchArchive')}
            </button>
          </div>
          <button type="button" className="map-management-button is-primary map-org-batch-exit" disabled={blocked} onClick={onExitBatch}>
            <Check size={14} aria-hidden="true" />{t('orgBatchExit')}
          </button>
        </div>
      )}

      {partition.pinned.length > 0 && (
        <OrgSection title={t('orgPinnedGroupTitle')} count={partition.pinned.length} selectedCount={countSelected(partition.pinned)} tone="pinned" open>
          {partition.pinned.map(renderActiveCard)}
        </OrgSection>
      )}

      {partition.seriesGroups.map((group, index) => {
        const open = openGroups.get(group.key) ?? index === 0;
        const inUse = group.templates.some(template => activeEventTemplateIds?.has(template.id));
        return (
          <OrgSection key={group.key} title={group.label} count={group.templates.length} selectedCount={countSelected(group.templates)} open={open}
            onToggle={() => setOpenState({ hallKey, groups: new Map(openGroups).set(group.key, !open) })}
            action={index >= 1 && !group.isUngrouped && canEdit && onArchiveGroup && !inUse && group.templates.some(isSelectable) && (
              <button type="button" className="map-org-archive-suggest" disabled={blocked} title={t('orgGroupArchiveSuggestTitle')}
                aria-label={`${t('orgGroupArchiveSuggest')} · ${group.label}`}
                onClick={() => onArchiveGroup(group.templates.filter(isSelectable).map(template => template.id))}>
                <Archive size={13} aria-hidden="true" />{t('orgGroupArchiveSuggest')}
              </button>
            )}>
            {group.templates.map(renderActiveCard)}
          </OrgSection>
        );
      })}

      {partition.archived.length > 0 && (
        <OrgSection title={t('orgArchivedGroupTitle', { count: partition.archived.length })} tone="archived" open={showArchived}
          onToggle={() => onShowArchivedChange(!showArchived)}>
          {partition.archived.map(template => <Fragment key={template.id}>{renderCard(template)}</Fragment>)}
        </OrgSection>
      )}
    </div>
  );
}

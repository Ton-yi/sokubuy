import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowRight, ArrowUpDown, Building2, CalendarDays, ChevronRight, Copy, Eye, FilePlus2, FolderOpen, ImagePlus, LayoutGrid, Layers3, Map as MapIcon, MapPin, MessageCircle, Pencil, Plus, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import { evaluateActivityLocationRemovalClick, getActivityLocationRemovalGuard, type activityRemovalDirectory, type ActivityLocationRemoval } from '../lib/activity-map-venues.ts';
import { draftBoothCount, draftCellCount, type CloudMapDraft } from '../lib/cloud-map-drafts.ts';
import { activityMapTemplateChoices, type EventMapHallConfiguration, type UnapplyActivityMapResult } from '../lib/map-management.ts';
import { computeReorderedIds, moveLocationId, type PerDayApplyOverride } from '../lib/map-lifecycle-preferences.ts';
import { formatShortEventDay, hallAssociatedOnDay, summarizeHallMultiDayCoverage, type MultiDayActivitySyncResult, type MultiDayConflict,
  type MultiDayTeamApplyResult, type NumberedEventDay } from '../lib/map-multiday.ts';
import type { AppliedActivityMapTemplate } from '../lib/activity-map-template-selection.ts';
import { appliedUseOnDay, replacementCheckKey, replacementConfirmState } from '../lib/activity-map-template-ux.ts';
import { MapReplacementSourceMissingError, type EventMapRow, type HallRow, type MapReplacementPreview } from '../lib/event-maps.ts';
import { operationId } from '../lib/id.ts';
import type { SaveActivityMapToLibrarySource } from '../lib/map-library-decouple.ts';
import type { Venue, VenueInput } from '../lib/venues.ts';
import {
  mapsActivityCopyApplyLabel, mapsActivityDraftLabel, mapsActivityIndependentLabel, mapsActivityUnsyncedLabel,
  mapsConfirmApplyLabel, mapsConfirmCopyApplyLabel, mapsEventDayLabel, mapsFormatCoverageLabel, mapsLiveMapLabel,
  mapsRemovalGuardReason, mapsRemovalPrompt, mapsTeamTemplateLabel, useMapsMessages, type MapsTranslator,
} from '../i18n/maps.ts';
import ActivityMapTemplateTabs, { type ActivityTemplateRenderContext } from './ActivityMapTemplateTabs.tsx';
import { LazyMapGeometryPreview, MapGeometryPreview } from './MapGeometryPreview.tsx';
import TeamLibrarySaveModePanel, { type SaveActivityMapToLibraryRequest } from './TeamLibrarySaveModePanel.tsx';
import type { TemplateLocation } from './TemplateVenuePicker.tsx';
import InlineUnapplyMapButton from './map-workbench/InlineUnapplyMapButton.tsx';
import MapApplyPreferencesPanel from './map-workbench/MapApplyPreferencesPanel.tsx';
import SortableLocationRow from './map-workbench/SortableLocationRow.tsx';
import type { ApplyTemplateWithPreferencesInput, ApplyTemplateWithPreferencesResult } from './map-workbench/mapLifecycleActions.ts';
import './map-management.css';
import './map-template-ux-refine.css';

export { MapGeometryPreview };

// The venue picker (and its local catalogue store) is only needed inside the assign-hall dialog.
const TemplateVenuePicker = lazy(() => import('./TemplateVenuePicker.tsx'));

type VenueLabel = Pick<Venue, 'id' | 'name'>;

export type MapManagementActivityHall = {
  hall: HallRow;
  venue: VenueLabel;
  draft?: CloudMapDraft;
  published?: EventMapRow;
  publishedDraftRevision?: number;
};

export type MapManagementActivity = {
  id: string;
  name: string;
  dayNumber: number;
  day?: string | null;
  days?: readonly { date: string; number: number }[];
  onDayChange?: (date: string) => void;
  dayChangeDisabled?: boolean;
  mapBoothHyphenated?: boolean;
  orderRevision?: number;
  venues: readonly VenueLabel[];
  attachedHalls: readonly HallRow[];
  removalDirectory: ReturnType<typeof activityRemovalDirectory>;
  halls: readonly MapManagementActivityHall[];
  publishedMaps?: readonly EventMapRow[];
  allConfigurations?: readonly EventMapHallConfiguration[];
  mapContentHashes?: ReadonlyMap<string, string>;
};

type VenueChatEditor = {
  dayLabel: string;
  venueIds: ReadonlySet<string>;
  render: (venueId: string, disabled: boolean, onBusyChange: (busy: boolean) => void) => ReactNode;
};

export type MapManagementProps = {
  teamName: string;
  venues: readonly Venue[];
  halls: readonly HallRow[];
  templates: readonly CloudMapDraft[];
  appliedActivityTemplates?: readonly AppliedActivityMapTemplate[];
  activityMapDrafts?: readonly CloudMapDraft[];
  publishedActivityRevisions?: Readonly<Record<string, number>>;
  activity?: MapManagementActivity;
  renderBackgroundLibrary?: (hall: HallRow, disabled: boolean, inActivity: boolean, onBusyChange: (busy: boolean) => void) => ReactNode;
  venueChatEditor?: VenueChatEditor;
  loading?: boolean;
  busy?: boolean;
  error?: string;
  canEdit?: boolean;
  canEditActivity?: boolean;
  activityOnly?: boolean;
  initialTab?: 'venues' | 'activity';
  onRetry?: () => void | Promise<void>;
  onCreateVenue?: (input: VenueInput) => Promise<Venue>;
  onAttachVenue?: (venue: VenueLabel) => Promise<void>;
  onEditVenue?: (venue: Venue, input: VenueInput) => Promise<Venue>;
  onCreateHall?: (venue: VenueLabel, name: string) => Promise<HallRow>;
  onAttachHall?: (hall: HallRow, scope?: 'current' | 'all') => Promise<void>;
  onEditHall?: (hall: HallRow, name: string) => Promise<HallRow>;
  onCreateTemplate?: (hall: HallRow | undefined, kind: 'blank' | 'image') => void | Promise<void>;
  onEditTemplate: (template: CloudMapDraft) => void | Promise<void>;
  onDeleteVenue?: (venue: VenueLabel) => Promise<void>;
  onDeleteHall?: (hall: HallRow) => Promise<void>;
  onDeleteTemplate?: (template: CloudMapDraft) => Promise<void>;
  onRemoveActivityVenue?: (venue: VenueLabel, confirmedTaskCount?: number) => Promise<ActivityLocationRemoval>;
  onRemoveActivityHall?: (hall: HallRow, confirmedTaskCount?: number, eventDay?: string | null) => Promise<ActivityLocationRemoval>;
  onRemoveActivityTemplate?: (template: CloudMapDraft) => Promise<void>;
  onOpenActivityDraft?: (draft: CloudMapDraft) => void | Promise<void>;
  onApplyTemplate?: (template: CloudMapDraft, hall: HallRow, replacement?: { map: EventMapRow; preview: MapReplacementPreview }) => Promise<void>;
  onApplyTemplateWithPreferences?: (input: ApplyTemplateWithPreferencesInput) => Promise<ApplyTemplateWithPreferencesResult>;
  onUnapplyTemplate?: (hall: HallRow) => Promise<void>;
  onUnapplyActivityMap?: (
    hall: HallRow,
    eventDays: readonly (string | null)[],
    options?: { confirmUnmapTasks?: boolean; expectedTaskCount?: number },
  ) => Promise<UnapplyActivityMapResult>;
  onReorderActivityLocations?: (input: {
    kind: 'venue' | 'hall';
    orderedIds: readonly string[];
    venueId?: string | null;
  }) => Promise<void>;
  onPreviewReplacement?: (template: CloudMapDraft, map: EventMapRow, options?: { boothHyphenated?: boolean }) => Promise<MapReplacementPreview>;
  onPinLegacyReplacement?: (template: CloudMapDraft) => Promise<void>;
  onViewActivityMap?: (map: EventMapRow) => void | Promise<void>;
  onEditActivityMap?: (target: {
    hall: HallRow;
    eventDay: string | null;
    draft?: CloudMapDraft;
    published?: EventMapRow;
  }) => void | Promise<void>;
  onSaveActivityMapToLibrary?: (
    request: SaveActivityMapToLibraryRequest,
    onProgress: (stage: 'bridging_image' | 'saving') => void,
  ) => Promise<CloudMapDraft>;
  onLoadDraftFile?: (draft: CloudMapDraft, signal: AbortSignal) => Promise<CloudMapDraft>;
  onImportTemplate?: (selectedHall?: HallRow) => void;
  onAssignTemplateHall?: (template: CloudMapDraft, location: TemplateLocation) => Promise<CloudMapDraft>;
  onCreatePickerVenue?: (name: string) => Promise<Pick<Venue, 'id' | 'name'>>;
  onApplyTemplateMultiDay?: (
    template: CloudMapDraft,
    hall: HallRow,
    targetDays: readonly NumberedEventDay[],
    options?: { assignUnassignedToHall?: boolean },
  ) => Promise<MultiDayTeamApplyResult>;
  onSyncActivityMapDays?: (
    sourceDraft: CloudMapDraft,
    hall: HallRow,
    targetDays: readonly NumberedEventDay[],
    sourceDay?: string | null,
  ) => Promise<MultiDayActivitySyncResult>;
  onPrepareActivityTemplate?: (
    template: CloudMapDraft,
    hall: HallRow,
    options?: { assignUnassignedToHall?: boolean },
  ) => Promise<CloudMapDraft>;
  onBusyChange?: (busy: boolean) => void;
  onDialogOpenChange?: (open: boolean) => void;
};

/** Where an activity apply source comes from when it is not already bound to the target hall. */
type ApplySourceOrigin = 'unassigned' | 'other-hall';
type PickerModal = { kind: 'pick-venue' } | { kind: 'pick-hall'; venue: VenueLabel } | { kind: 'pick-template'; hall: HallRow };
type ModalState = PickerModal
  | { kind: 'venue'; venue?: Venue; attachToActivity?: boolean }
  | { kind: 'venue-chat'; venue: VenueLabel }
  | { kind: 'hall'; venue: VenueLabel; hall?: HallRow; attachToActivity?: boolean }
  | { kind: 'preview'; template: CloudMapDraft; activityDraft?: boolean; editable?: boolean }
  | { kind: 'apply'; template: CloudMapDraft; hall: HallRow; day: string | null; dayNumber: number; sourceOrigin?: ApplySourceOrigin }
  | { kind: 'assign-hall'; template: CloudMapDraft }
  | { kind: 'sync-days'; template: CloudMapDraft; hall: HallRow; sourceDay: string | null; sourceDayNumber?: number; publishedMap?: EventMapRow }
  | { kind: 'unapply'; hall: HallRow; draft: CloudMapDraft; dayNumber: number; day: string | null }
  | { kind: 'delete-template'; template: CloudMapDraft; picker?: PickerModal }
  | { kind: 'delete-venue'; venue: VenueLabel; picker?: PickerModal }
  | { kind: 'delete-hall'; hall: HallRow; picker?: PickerModal }
  | { kind: 'remove-activity-template'; template: CloudMapDraft }
  | { kind: 'remove-activity-venue'; venue: VenueLabel; taskCount?: number }
  | { kind: 'remove-activity-hall'; hall: HallRow; taskCount?: number; eventDay: string | null };

type Confirmation = { title: string; summary: string; label: string; execute?: () => Promise<void | ActivityLocationRemoval> };
type DeleteAction = { label: string; shortLabel?: string; onClick: () => void };

const blankVenue = { name: '', address: '', description: '' };
const templateKey = (template: CloudMapDraft) => `${template.id}:${template.revision}`;
const hallStatus = (t: MapsTranslator, row?: MapManagementActivityHall) => row?.published ? t('mgmtHallStatusApplied') : row?.draft ? t('mgmtHallStatusDraft') : undefined;

function Dialog({ title, subtitle, blocked, onClose, children }: {
  title: string; subtitle?: string; blocked: boolean; onClose: () => void; children: ReactNode;
}) {
  const { t } = useMapsMessages();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { if (element?.open) element.close(); };
  }, []);
  return <dialog ref={dialog} className="map-management-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!blocked) onClose(); }}>
    <div className="map-management-dialog-heading">
      <div>{subtitle && <p>{subtitle}</p>}<h3 id={titleId}>{title}</h3></div>
      <button type="button" className="map-management-icon" aria-label={t('mgmtCloseDialogAria')} disabled={blocked} onClick={onClose}><X size={19} /></button>
    </div>
    {children}
  </dialog>;
}

function DeleteButton({ action, disabled, describedBy }: {
  action: DeleteAction; disabled: boolean; describedBy?: string;
}) {
  return <button type="button" className="map-management-icon map-management-danger" disabled={disabled}
    aria-label={action.label} title={action.label} aria-describedby={describedBy}
    onClick={action.onClick}><Trash2 size={14} /></button>;
}

/** On-demand, dismissible notice shown only after a blocked venue/hall removal click. */
function RemovalFeedback({ id, reason, onDismiss }: { id: string; reason: string; onDismiss: () => void }) {
  const { t } = useMapsMessages();
  return <div id={id} className="map-management-removal-feedback" role="status">
    <span>{reason}</span>
    <button type="button" className="map-management-icon" aria-label={t('mgmtCloseHint')} title={t('mgmtCloseHint')} onClick={onDismiss}><X size={13} aria-hidden="true" /></button>
  </div>;
}

/** Per-day conflict report for multi-day apply/sync. Any conflict means zero days were written. */
function MultiDayConflictList({ conflicts }: { conflicts: readonly MultiDayConflict[] }) {
  const { t } = useMapsMessages();
  return <div className="map-management-replacement-status is-blocked" role="alert">
    <p>{t('dlgMultiDayConflictIntro', { count: conflicts.length })}</p>
    <ul className="map-management-day-conflicts">{conflicts.map(conflict => <li key={conflict.day}>
      <strong>{t('selectorDayNumbered', { dayNumber: conflict.dayNumber, day: formatShortEventDay(conflict.day) })}</strong>
      <ul className="map-management-conflicts">{conflict.blocked.map(code => <li key={code}>{code}</li>)}</ul>
    </li>)}</ul>
  </div>;
}

function CatalogueOption({ name, detail, icon, action, disabled, onSelect, deleteAction, deleteDisabled }: {
  name: string; detail?: string; icon?: ReactNode; action?: ReactNode; disabled: boolean; onSelect: () => void;
  deleteAction?: DeleteAction; deleteDisabled: boolean;
}) {
  return <div className="map-management-picker-option">
    <button className="map-management-row" type="button" disabled={disabled} onClick={onSelect}>
      {icon}<span><strong>{name}</strong>{detail && <small>{detail}</small>}</span>{action}
    </button>
    {deleteAction && <DeleteButton action={deleteAction} disabled={deleteDisabled} />}
  </div>;
}

type RevisionUpdate = {
  heading: string;
  detail: string;
  activitySync?: boolean;
  primary?: { label: string; icon?: ReactNode; onClick: () => void };
};
/**
 * Card toolbar action. Non-primary extras render as icon-only tools (full `label` in aria-label / title);
 * `variant: 'primary'` and `lead` extras render as the right-anchored CTA showing `shortLabel`.
 */
type TemplateCardExtra = {
  label: string; shortLabel?: string; icon?: ReactNode; onClick: () => void; variant?: 'link' | 'button' | 'primary'; lead?: boolean;
};

function TemplateCard({ template, blocked, canEdit, onPreview, onEdit, editLabel, deleteAction, inlineAction, apply, summary, uses, usesStale, update, extras, singleRowActions, onLoadDraftFile }: {
  template: CloudMapDraft; blocked: boolean; canEdit: boolean; onPreview: () => void; onEdit?: () => void; editLabel?: string;
  deleteAction?: DeleteAction;
  inlineAction?: ReactNode;
  apply?: { label: string; shortLabel?: string; onClick: () => void };
  summary?: string;
  uses?: string;
  usesStale?: boolean;
  update?: RevisionUpdate;
  extras?: readonly TemplateCardExtra[];
  singleRowActions?: boolean;
  onLoadDraftFile?: (draft: CloudMapDraft, signal: AbortSignal) => Promise<CloudMapDraft>;
}) {
  const { t } = useMapsMessages();
  const compact = Boolean(singleRowActions && apply);
  const primaryExtras = extras?.filter(extra => extra.variant === 'primary') ?? [];
  const leadExtra = !apply && !primaryExtras.length ? extras?.find(extra => extra.lead) : undefined;
  const toolExtras = extras?.filter(extra => extra.variant !== 'primary' && extra !== leadExtra) ?? [];
  const editable = Boolean(onEdit && canEdit);
  // 编辑 is the right-anchored CTA only when no stronger action (套用 / 分配展厅 / lead extra) is present.
  const editIsCta = editable && !apply && !primaryExtras.length && !leadExtra;
  const editText = editLabel ?? t('mgmtEditTemplate');
  return <article className={`map-management-template${update ? ' has-update' : ''}${update?.activitySync ? ' has-activity-sync' : ''}`}>
    {update && <div className={`map-management-template-update${update.activitySync ? ' is-activity-sync' : ''}`} role="status">
      <RefreshCw size={14} aria-hidden="true" />
      <span><strong>{update.heading}</strong><small>{update.detail}</small></span>
      {update.primary && <button type="button" className="map-management-button is-primary" disabled={blocked} onClick={update.primary.onClick}>
        {update.primary.icon}{update.primary.label}</button>}
    </div>}
    <button type="button" className="map-management-template-preview" disabled={blocked} onClick={onPreview} aria-label={t('mgmtPreviewAria', { name: template.file.name })}>
      <LazyMapGeometryPreview draft={template} onLoadDraftFile={onLoadDraftFile} />
      <span className="map-management-template-copy"><strong>{template.file.name}</strong>
        <span className="map-management-template-meta">
          <span className="map-management-meta-chip"><LayoutGrid size={11} aria-hidden="true" />{t('mgmtBoothCount', { count: draftBoothCount(template) })}</span>
          <span className="map-management-meta-chip is-revision">{summary ?? t('mgmtRevision', { revision: template.revision })}</span>
        </span>
        {uses && <small className={`map-management-template-live${usesStale ? ' is-stale' : ''}`}>{uses}</small>}
      </span>
    </button>
    {/* `map-ux-actions` is the shared action-bar hook. `map-card-toolbar`: one nowrap row of equal icon tools
        (`data-tool="icon"`, full wording in aria-label / title) + one right-anchored short CTA (`data-tool="cta"`).
        Only an expanded InlineUnapplyMapButton callout breaks onto its own full-width row. */}
    <div className={`map-management-template-actions${compact ? ' is-single-row' : ''} map-ux-actions map-card-toolbar`}>
      <button type="button" className="map-management-icon map-management-template-preview-icon" data-tool="icon" disabled={blocked}
        onClick={onPreview} aria-label={t('mgmtPreviewAria', { name: template.file.name })} title={t('mgmtPreviewTitle')}>
        <Eye size={15} aria-hidden="true" />
      </button>
      {editable && !editIsCta && <button type="button" className="map-management-link is-edit" data-tool="icon" disabled={blocked}
        aria-label={editText} title={editText} onClick={onEdit}>
        <Pencil size={14} aria-hidden="true" />
      </button>}
      {toolExtras.map(extra => <button key={extra.label} type="button" className="map-management-link" data-tool={extra.icon ? 'icon' : undefined} disabled={blocked}
        aria-label={extra.label} title={extra.label} onClick={extra.onClick}>
        {extra.icon ?? extra.shortLabel ?? extra.label}</button>)}
      {/* Delete keeps its text node right before </button> (SSR contract); CSS collapses it to a pure icon. */}
      {deleteAction && <button type="button" className="map-management-link map-management-danger is-delete" data-tool="icon" disabled={blocked}
        aria-label={deleteAction.label} title={deleteAction.label} onClick={deleteAction.onClick}>
        <Trash2 size={14} aria-hidden="true" />{deleteAction.shortLabel ?? t('mgmtDeleteShort')}
      </button>}
      {inlineAction}
      {editIsCta && <button type="button" className="map-management-link is-edit" data-tool="cta" disabled={blocked}
        aria-label={editText} title={editText} onClick={onEdit}>
        <Pencil size={13} aria-hidden="true" /><span className="map-card-cta-text">{t('mgmtEditShort')}</span>
      </button>}
      {leadExtra && <button type="button" className="map-management-link is-lead" data-tool="cta" disabled={blocked}
        aria-label={leadExtra.label} title={leadExtra.label} onClick={leadExtra.onClick}>
        {leadExtra.icon}<span className="map-card-cta-text">{leadExtra.shortLabel ?? leadExtra.label}</span>
      </button>}
      {primaryExtras.map(extra => <button key={extra.label} type="button"
        className="map-management-button is-primary map-management-card-primary" data-tool="cta" disabled={blocked}
        aria-label={extra.label} title={extra.label} onClick={extra.onClick}>
        {extra.icon}<span className="map-card-cta-text">{extra.shortLabel ?? extra.label}</span></button>)}
      {apply && <button type="button" className="map-management-button" data-tool="cta" disabled={blocked}
        aria-label={apply.label} title={apply.label} onClick={apply.onClick}>
        <ArrowRight size={14} aria-hidden="true" /><span className="map-card-cta-text">{apply.shortLabel ?? apply.label}</span>
      </button>}
    </div>
  </article>;
}

export default function MapManagement({ teamName, venues, halls, templates, appliedActivityTemplates = [],
  activityMapDrafts = [], publishedActivityRevisions, activity, renderBackgroundLibrary, venueChatEditor, loading = false, busy = false, error,
  canEdit = false, canEditActivity = canEdit, activityOnly = false, initialTab = 'venues', onRetry, onCreateVenue, onEditVenue, onCreateHall, onEditHall,
  onAttachVenue, onAttachHall, onCreateTemplate, onEditTemplate, onDeleteVenue, onDeleteHall, onDeleteTemplate, onOpenActivityDraft, onApplyTemplate, onApplyTemplateWithPreferences, onUnapplyTemplate,
  onUnapplyActivityMap, onReorderActivityLocations,
  onRemoveActivityVenue, onRemoveActivityHall, onRemoveActivityTemplate, onPreviewReplacement, onPinLegacyReplacement, onViewActivityMap, onEditActivityMap, onSaveActivityMapToLibrary, onLoadDraftFile,
  onImportTemplate, onAssignTemplateHall, onCreatePickerVenue, onApplyTemplateMultiDay, onSyncActivityMapDays, onPrepareActivityTemplate,
  onBusyChange, onDialogOpenChange }: MapManagementProps) {
  const { t, locale } = useMapsMessages();
  const errorMessage = (failure: unknown) => failure instanceof Error ? failure.message : t('mgmtActionError');
  const [tab, setTab] = useState(initialTab);
  const [venueId, setVenueId] = useState('');
  const [hallId, setHallId] = useState('');
  const [unassigned, setUnassigned] = useState(false);
  const [modal, setModal] = useState<ModalState>();
  const [saveToLibrarySession, setSaveToLibrarySession] = useState<{
    source: SaveActivityMapToLibrarySource;
    activityId?: string;
    eventDay: string | null;
    dayNumber?: number;
  }>();
  const [venueInput, setVenueInput] = useState(blankVenue);
  const [attachScope, setAttachScope] = useState<'current' | 'all'>('current');
  const [hallName, setHallName] = useState('');
  const [replacementResult, setReplacementResult] = useState<{ key: string; preview: MapReplacementPreview }>();
  const [replacementChecking, setReplacementChecking] = useState<string>();
  const [replacementNeedsPinKey, setReplacementNeedsPinKey] = useState<string>();
  const [removalFeedback, setRemovalFeedback] = useState<{ kind: 'venue' | 'hall'; id: string; reason: string } | null>(null);
  useEffect(() => {
    setRemovalFeedback(null);
    setModal(current => current?.kind === 'pick-hall' || current?.kind === 'remove-activity-hall' ||
      current?.kind === 'sync-days' || (current?.kind === 'hall' && current.attachToActivity) ? undefined : current);
  }, [activity?.id, activity?.day]);
  const [assignLocation, setAssignLocation] = useState<TemplateLocation | null>(null);
  const [applyDaySelection, setApplyDaySelection] = useState<readonly string[]>([]);
  const [assignUnassignedToHall, setAssignUnassignedToHall] = useState(true);
  const [applyMapName, setApplyMapName] = useState('');
  const [applyBoothHyphenated, setApplyBoothHyphenated] = useState(true);
  const [applyDayOverrides, setApplyDayOverrides] = useState<Record<string, PerDayApplyOverride | undefined>>({});
  const [dragLocation, setDragLocation] = useState<{ kind: 'venue' | 'hall'; fromIndex: number; overIndex: number } | null>(null);
  const [syncDaySelection, setSyncDaySelection] = useState<readonly string[]>([]);
  const [multiDayConflicts, setMultiDayConflicts] = useState<readonly MultiDayConflict[]>();
  const replacementRequest = useRef(0);
  const autoCheckedReplacement = useRef<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [auxiliaryPending, setAuxiliaryPending] = useState(false);
  const [saveModeSubmitting, setSaveModeSubmitting] = useState(false);
  const [actionError, setActionError] = useState('');
  const actionInFlight = useRef(false);
  const mounted = useRef(true);
  const venueAttempt = useRef<VenueInput | undefined>(undefined);
  const headingId = useId();
  const venueRemovalHintId = useId();
  const hallRemovalHintId = useId();
  const baseBlocked = busy || loading || pending || auxiliaryPending;
  const blocked = baseBlocked || saveModeSubmitting;
  const activeTab = !activity ? 'venues' : activityOnly ? 'activity' : tab;
  const activityView = activeTab === 'activity';
  const showUnassigned = !activityView && unassigned;
  const configuredHalls = activity?.halls ?? [];
  const hallConfigurations = new Map(configuredHalls.map(row => [row.hall.id, row]));
  const shownVenues = activityView ? activity?.venues ?? [] : venues;
  const shownHalls = activityView ? configuredHalls.map(row => row.hall) : halls;
  const selectedVenue = shownVenues.find(venue => venue.id === venueId) ?? shownVenues[0];
  const venueHalls = shownHalls.filter(hall => hall.venue_id === selectedVenue?.id);
  const selectedHall = venueHalls.find(hall => hall.id === hallId) ?? venueHalls[0];
  const attachedVenueIds = new Set(shownVenues.map(venue => venue.id));
  const attachedHallIds = new Set(shownHalls.map(hall => hall.id));
  const selectedVenueDetails = venues.find(venue => venue.id === selectedVenue?.id);
  const selectedCatalogueHall = halls.find(hall => hall.id === selectedHall?.id);
  const selectedConfiguration = hallConfigurations.get(selectedHall?.id ?? '');
  const hallIds = new Set(halls.map(hall => hall.id));
  const unassignedTemplates = templates.filter(template => !template.hallId || !hallIds.has(template.hallId));
  const availableTeamTemplateIds = new Set(templates.filter(template => !('localOnly' in template && template.localOnly)).map(template => template.id));
  const liveTemplateUses = appliedActivityTemplates.filter(use => use.published);
  const liveTemplateIds = new Set(liveTemplateUses.map(use => use.template.id));
  const pendingTemplateIds = new Set(appliedActivityTemplates.filter(use => !use.published).map(use => use.template.id));
  const activityTabUses = useMemo(() => {
    const result: AppliedActivityMapTemplate[] = appliedActivityTemplates.filter(use => use.published || Boolean(use.template.eventId));
    const seenIds = new Set(result.map(use => use.template.id));
    const currentDay = activity?.day ?? null;
    if (selectedHall && selectedConfiguration?.draft?.eventId && !seenIds.has(selectedConfiguration.draft.id)) {
      seenIds.add(selectedConfiguration.draft.id);
      result.push({ eventDay: currentDay, template: selectedConfiguration.draft, published: Boolean(selectedConfiguration.published) });
    }
    for (const draft of activityMapDrafts) {
      if (draft.eventId && draft.hallId && !seenIds.has(draft.id)) {
        seenIds.add(draft.id);
        result.push({ eventDay: currentDay, template: draft, published: false });
      }
    }
    return result;
  }, [appliedActivityTemplates, activity?.day, selectedHall, selectedConfiguration, activityMapDrafts]);
  const displayedTemplates = showUnassigned ? unassignedTemplates : templates.filter(template => selectedHall && template.hallId === selectedHall.id);
  const hallChoices = modal?.kind === 'pick-hall' ? halls.filter(hall => hall.venue_id === modal.venue.id) : [];
  const pickTemplateChoices = modal?.kind === 'pick-template' ? activityMapTemplateChoices(templates, halls, modal.hall.id) : undefined;
  const templateChoices = pickTemplateChoices?.matching ?? [];
  const activityDays: readonly NumberedEventDay[] = activity?.days ?? [];
  const multiDayActivity = activityDays.length > 1;
  const returnPicker = modal && 'picker' in modal ? modal.picker : undefined;
  const applyHall = modal?.kind === 'apply' ? modal.hall : undefined;
  const applyConfiguration = hallConfigurations.get(applyHall?.id ?? '');
  const applyMap = applyConfiguration?.published;
  const isActivityTemplateApply = modal?.kind === 'apply' && Boolean(modal.template.eventId);
  // Only an independent activity template is considered "already synced" when its draft revision matches the live `event_maps` revision.
  // Team templates are always copied into an independent activity template, so they are never counted as already applied here.
  const isApplied = modal?.kind === 'apply' && isActivityTemplateApply && Boolean(applyMap) &&
    applyConfiguration?.draft?.id === modal.template.id &&
    applyConfiguration?.publishedDraftRevision === modal.template.revision;
  const applyEmpty = modal?.kind === 'apply' && draftCellCount(modal.template) === 0;
  const applyDateChanged = modal?.kind === 'apply' && ((activity?.day ?? null) !== modal.day || activity?.dayNumber !== modal.dayNumber);
  const applyLiveUse = modal?.kind === 'apply'
    ? liveTemplateUses.find(use => use.eventDay === modal.day && use.template.hallId === modal.hall.id) : undefined;
  const applyOrigin = modal?.kind === 'apply' ? modal.sourceOrigin : undefined;
  const applyCrossHall = Boolean(applyOrigin);
  const applyCurrentDate = modal?.kind === 'apply' ? (modal.day ?? activityDays[0]?.date ?? null) : null;
  // Team templates in a multi-day activity may target several event days at once (every day is preflighted first).
  const applyMultiDayPicker = modal?.kind === 'apply' && !isActivityTemplateApply && multiDayActivity
    && Boolean(onApplyTemplateWithPreferences || onApplyTemplateMultiDay);
  const selectedApplyDays: NumberedEventDay[] = modal?.kind !== 'apply' ? []
    : applyMultiDayPicker ? activityDays.filter(day => applyDaySelection.includes(day.date))
    : modal.day ? [{ date: modal.day, number: modal.dayNumber }] : [];
  /**
   * - single: the existing one-day apply / replacement-preview flow (unchanged behaviour).
   * - multi: `onApplyTemplateMultiDay` (several days, another day, or a template not yet bound to this hall).
   * - prepare: bind/copy the template to this hall first, then continue with the single-day flow.
   * - blocked: unassigned / other-hall source without team-template permission or a capable handler (preview only).
   */
  const applyRoute: 'single' | 'multi' | 'prepare' | 'blocked' = modal?.kind !== 'apply' ? 'single'
    : applyCrossHall && !canEdit ? 'blocked'
    : applyMultiDayPicker && (applyCrossHall || selectedApplyDays.length !== 1 || selectedApplyDays[0].date !== applyCurrentDate) ? 'multi'
    : !applyCrossHall ? 'single'
    : (onApplyTemplateWithPreferences || onApplyTemplateMultiDay) && selectedApplyDays.length ? 'multi'
    : onPrepareActivityTemplate ? 'prepare' : 'blocked';
  const applyWithPreferencesActive = Boolean(
    modal?.kind === 'apply' && canEditActivity && !isApplied && !applyDateChanged && !applyEmpty
    && applyRoute !== 'blocked' && onApplyTemplateWithPreferences,
  );
  // Replacing a live map always runs the booth-match preview; confirmation stays gated on zero blocked booths.
  const replacing = modal?.kind === 'apply' && applyRoute === 'single' && Boolean(applyMap) && canEditActivity && !isApplied && !applyDateChanged && !applyEmpty;
  const replacementKey = replacing && modal?.kind === 'apply' && applyMap
    ? `${replacementCheckKey(modal.template, applyMap.id)}${applyWithPreferencesActive ? `:${applyBoothHyphenated ? 'hyphen' : 'compact'}` : ''}`
    : undefined;
  const replacementPreview = replacementKey && replacementResult?.key === replacementKey ? replacementResult.preview : undefined;
  const replacementGate = replacementConfirmState(replacing, replacementPreview);
  const checkingReplacement = Boolean(replacementKey && replacementChecking === replacementKey);
  const currentDayLabel = activity ? mapsEventDayLabel(t, activity.dayNumber, null) : '';
  const chatVenue = modal?.kind === 'venue' || modal?.kind === 'venue-chat' ? modal.venue : undefined;
  const syncModal = modal?.kind === 'sync-days' ? modal : undefined;
  // A card that still mirrors a team-library original (same revision) can also fill empty days via the multi-day team apply.
  const syncTeamOriginal = syncModal && !syncModal.template.eventId
    ? templates.find(row => row.id === syncModal.template.id && row.revision === syncModal.template.revision &&
      !row.eventId && availableTeamTemplateIds.has(row.id))
    : undefined;
  const syncViaTeamApply = Boolean(syncTeamOriginal && onApplyTemplateMultiDay);
  const syncTargets = syncModal ? activityDays.filter(day => day.date !== syncModal.sourceDay).map(day => {
    const live = liveMapFor(syncModal.hall.id, day.date);
    return { day, live, selectable: syncViaTeamApply || Boolean(onSyncActivityMapDays) };
  }) : [];
  const selectedSyncDays = syncTargets.filter(target => target.selectable && syncDaySelection.includes(target.day.date)).map(target => target.day);
  const setAuxiliaryBusy = useCallback((saving: boolean) => {
    setAuxiliaryPending(saving);
    onBusyChange?.(saving);
  }, [onBusyChange]);
  const handleSaveModeSubmittingChange = useCallback((saving: boolean) => {
    setSaveModeSubmitting(saving);
    onBusyChange?.(saving);
  }, [onBusyChange]);
  const openSaveToLibrary = useCallback((source: SaveActivityMapToLibrarySource) => {
    setSaveToLibrarySession({
      source,
      activityId: activity?.id,
      eventDay: activity?.day ?? null,
      dayNumber: activity?.dayNumber,
    });
  }, [activity?.id, activity?.day, activity?.dayNumber]);
  const activeSaveToLibrarySource = saveToLibrarySession && activityView && selectedHall &&
    saveToLibrarySession.source.hall.id === selectedHall.id &&
    saveToLibrarySession.activityId === activity?.id &&
    saveToLibrarySession.eventDay === (activity?.day ?? null) &&
    saveToLibrarySession.dayNumber === activity?.dayNumber &&
    onSaveActivityMapToLibrary
    ? saveToLibrarySession.source
    : undefined;
  const roomEditor = canEditActivity && chatVenue && venueChatEditor?.venueIds.has(chatVenue.id)
    ? venueChatEditor.render(chatVenue.id, blocked, setAuxiliaryBusy) : null;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (saveToLibrarySession && !activeSaveToLibrarySource) {
      setSaveToLibrarySession(undefined);
    }
  }, [saveToLibrarySession, activeSaveToLibrarySource]);
  useEffect(() => { onDialogOpenChange?.(Boolean(modal || activeSaveToLibrarySource)); return () => onDialogOpenChange?.(false); },
    [Boolean(modal || activeSaveToLibrarySource), onDialogOpenChange]);

  async function act(action: () => void | Promise<unknown>, after?: () => void) {
    if (blocked || actionInFlight.current) return;
    actionInFlight.current = true;
    setPending(true);
    setActionError('');
    onBusyChange?.(true);
    try { await action(); if (mounted.current) after?.(); }
    catch (failure) { if (mounted.current) setActionError(errorMessage(failure)); }
    finally { actionInFlight.current = false; if (mounted.current) setPending(false); onBusyChange?.(false); }
  }

  function resetReplacementCheck() {
    replacementRequest.current += 1;
    autoCheckedReplacement.current = undefined;
    setReplacementResult(undefined);
    setReplacementChecking(undefined);
    setReplacementNeedsPinKey(undefined);
  }
  /** Live map of a hall on an event day; the selected-day configuration wins over the multi-day index. */
  function liveMapFor(hallId: string, date: string | null): EventMapRow | undefined {
    if (date === (activity?.day ?? null)) {
      const current = hallConfigurations.get(hallId)?.published;
      if (current) return current;
    }
    return activity?.publishedMaps?.find(map => map.hall?.id === hallId && (map.event_day ?? null) === date);
  }

  function templateLocationOf(template: CloudMapDraft): TemplateLocation | null {
    const hall = template.hallId ? halls.find(row => row.id === template.hallId) : undefined;
    const venue = hall ? venues.find(row => row.id === hall.venue_id) : undefined;
    return hall && venue ? { venueId: venue.id, venueName: venue.name, hallId: hall.id, hallName: hall.name } : null;
  }

  function associatedOn(hallId: string, day: string) {
    return (day === activity?.day && hallConfigurations.has(hallId)) ||
      hallAssociatedOnDay(hallId, day, activity?.allConfigurations ?? [], activity?.publishedMaps ?? []);
  }

  function defaultApplyDays(hall: HallRow, day: string | null): string[] {
    if (activityDays.length <= 1) return day ? [day] : [];
    return activityDays.filter(entry => associatedOn(hall.id, entry.date)).map(entry => entry.date);
  }

  function openModal(next: ModalState) {
    if (blocked) return;
    setActionError('');
    resetReplacementCheck();
    setMultiDayConflicts(undefined);
    if (next.kind === 'venue') setVenueInput(next.venue ? { name: next.venue.name, address: next.venue.address ?? '', description: next.venue.description ?? '' } : blankVenue);
    if (next.kind === 'pick-hall') setAttachScope('current');
    if (next.kind === 'hall') setHallName(next.hall?.name ?? '');
    if (next.kind === 'assign-hall') setAssignLocation(templateLocationOf(next.template));
    if (next.kind === 'apply') {
      setApplyDaySelection(defaultApplyDays(next.hall, next.day));
      setAssignUnassignedToHall(true);
      setApplyMapName(next.template.file.name.trim() || next.hall.name);
      setApplyBoothHyphenated(activity?.mapBoothHyphenated ?? true);
      setApplyDayOverrides({});
    }
    if (next.kind === 'sync-days') {
      setSyncDaySelection(activityDays.filter(day => day.date !== next.sourceDay && associatedOn(next.hall.id, day.date)).map(day => day.date));
    }
    setModal(next);
  }
  function closeModal() { if (!blocked) { resetReplacementCheck(); setMultiDayConflicts(undefined); setModal(returnPicker); setActionError(''); } }

  /** Runs the booth-match preview for the open apply modal. Strictly read-only; results for a closed or switched modal are discarded. */
  function checkReplacement() {
    if (modal?.kind !== 'apply' || !applyMap || !replacementKey || !onPreviewReplacement || blocked || actionInFlight.current) return;
    const key = replacementKey, template = modal.template, map = applyMap;
    const previewOptions = applyWithPreferencesActive ? { boothHyphenated: applyBoothHyphenated } : undefined;
    const request = ++replacementRequest.current;
    const current = () => mounted.current && replacementRequest.current === request;
    setReplacementResult(undefined);
    setReplacementChecking(key);
    setReplacementNeedsPinKey(undefined);
    void act(async () => {
      try {
        const preview = await onPreviewReplacement(template, map, previewOptions);
        if (current()) setReplacementResult({ key, preview });
      } catch (failure) {
        if (current()) {
          if (failure instanceof MapReplacementSourceMissingError && !template.eventId && onPinLegacyReplacement) {
            setReplacementNeedsPinKey(key);
            throw new Error(t('dlgLegacyUpgradeNeeded'));
          }
          throw failure;
        }
      } finally {
        if (current()) setReplacementChecking(undefined);
      }
    });
  }

  function pinLegacyAndCheckReplacement() {
    if (modal?.kind !== 'apply' || !applyMap || !replacementKey || !onPinLegacyReplacement || !onPreviewReplacement || blocked || actionInFlight.current) return;
    const key = replacementKey, template = modal.template, map = applyMap;
    const previewOptions = applyWithPreferencesActive ? { boothHyphenated: applyBoothHyphenated } : undefined;
    const request = ++replacementRequest.current;
    const current = () => mounted.current && replacementRequest.current === request;
    setReplacementResult(undefined);
    setReplacementChecking(key);
    setReplacementNeedsPinKey(undefined);
    void act(async () => {
      try {
        await onPinLegacyReplacement(template);
        const preview = await onPreviewReplacement(template, map, previewOptions);
        if (current()) setReplacementResult({ key, preview });
      } catch (failure) {
        if (current()) throw failure;
      } finally {
        if (current()) setReplacementChecking(undefined);
      }
    });
  }

  useEffect(() => {
    if (!replacementKey || blocked || autoCheckedReplacement.current === replacementKey) return;
    autoCheckedReplacement.current = replacementKey;
    checkReplacement();
  }, [replacementKey, blocked]);
  function chooseVenue(id: string) { setVenueId(id); setHallId(''); setUnassigned(false); setSaveToLibrarySession(undefined); setRemovalFeedback(null); }
  function chooseHall(id: string) { setHallId(id); setUnassigned(false); setSaveToLibrarySession(undefined); setRemovalFeedback(null); }
  function chooseTab(next: 'venues' | 'activity') { setTab(next); setActionError(''); setSaveToLibrarySession(undefined); setRemovalFeedback(null); }
  function chooseDay(date: string) {
    if (!activity || blocked || activity.dayChangeDisabled || !activity.onDayChange || date === (activity.day ?? null)) return;
    setSaveToLibrarySession(undefined);
    setRemovalFeedback(null);
    activity.onDayChange(date);
  }
  function moveDay(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const count = activityDays.length;
    let next: number;
    switch (event.key) {
      case 'ArrowLeft': next = (index - 1 + count) % count; break;
      case 'ArrowRight': next = (index + 1) % count; break;
      case 'Home': next = 0; break;
      case 'End': next = count - 1; break;
      default: return;
    }
    event.preventDefault();
    chooseDay(activityDays[next].date);
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  /** Keep-one guard is evaluated only on click: blocked removals show a dismissible notice and never open the confirm dialog. */
  function requestActivityVenueRemoval(venue: VenueLabel) {
    if (!activity || blocked) return;
    const guard = getActivityLocationRemovalGuard('venue', activity.removalDirectory, venue.id);
    const verdict = evaluateActivityLocationRemovalClick('venue', activity.removalDirectory, venue.id);
    if (!guard.allowed || verdict.action === 'block') {
      const reason = mapsRemovalGuardReason(t, locale, verdict.action === 'block' ? verdict.reason : guard.reason, 'venue');
      setRemovalFeedback({ kind: 'venue', id: venue.id, reason });
      return;
    }
    setRemovalFeedback(null);
    openModal({ kind: 'remove-activity-venue', venue });
  }
  function requestActivityHallRemoval(hall: HallRow) {
    if (!activity || blocked) return;
    const eventDay = activity.day ?? null;
    const anotherDayRetainsHall = eventDay !== null && activityDays.some(day => day.date !== eventDay && associatedOn(hall.id, day.date));
    const guard = getActivityLocationRemovalGuard('hall', activity.removalDirectory, hall.id);
    const verdict = evaluateActivityLocationRemovalClick('hall', activity.removalDirectory, hall.id);
    if (!anotherDayRetainsHall && (!guard.allowed || verdict.action === 'block')) {
      const reason = mapsRemovalGuardReason(t, locale, verdict.action === 'block' ? verdict.reason : guard.reason, 'hall');
      setRemovalFeedback({ kind: 'hall', id: hall.id, reason });
      return;
    }
    setRemovalFeedback(null);
    openModal({ kind: 'remove-activity-hall', hall, eventDay });
  }

  function submitVenue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (modal?.kind !== 'venue' || (!modal.venue && !onCreateVenue) || (modal.venue && !onEditVenue)) return;
    const editing = modal.venue;
    const input = { name: venueInput.name.trim(), address: venueInput.address.trim(), description: venueInput.description.trim() };
    if (!input.name) return;
    const previous = venueAttempt.current;
    const request = previous?.name === input.name && previous.address === input.address && previous.description === input.description && (!editing || previous.id === editing.id)
      ? previous : { id: editing?.id ?? operationId(), ...input };
    venueAttempt.current = request;
    void act(async () => {
      const venue = editing ? await onEditVenue!(editing, request) : await onCreateVenue!(request);
      if (modal.attachToActivity) await onAttachVenue?.(venue);
      if (mounted.current) { chooseVenue(venue.id); setVenueInput(blankVenue); venueAttempt.current = undefined; }
    }, () => setModal(undefined));
  }

  function submitHall(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (modal?.kind !== 'hall' || !hallName.trim() || (!modal.hall && !onCreateHall) || (modal.hall && !onEditHall)) return;
    const venue = modal.venue;
    const editing = modal.hall;
    void act(async () => {
      const hall = editing ? await onEditHall!(editing, hallName.trim()) : await onCreateHall!(venue, hallName.trim());
      if (modal.attachToActivity) await onAttachHall?.(hall, attachScope);
      if (mounted.current) { setVenueId(venue.id); chooseHall(hall.id); setHallName(''); }
    }, () => setModal(undefined));
  }

  function submitAssignHall() {
    if (modal?.kind !== 'assign-hall' || !assignLocation || !onAssignTemplateHall || !canEdit) return;
    const template = modal.template, location = assignLocation;
    void act(async () => {
      const saved = await onAssignTemplateHall(template, location);
      if (!mounted.current) return;
      // Follow the template to its new hall so the result is visible right away.
      setVenueId(saved.location?.venueId ?? location.venueId);
      chooseHall(saved.hallId ?? location.hallId);
    }, () => setModal(undefined));
  }

  /** Wave 6 atomic apply with direct display-name + booth-separator preferences (single or multi-day). */
  function submitApplyWithPreferences() {
    if (modal?.kind !== 'apply' || !onApplyTemplateWithPreferences) return;
    if (applyRoute === 'single' && replacing && !replacementGate.allowed) return;
    const targetDays: { date: string | null; number: number }[] = applyMultiDayPicker
      ? selectedApplyDays
      : [{ date: modal.day, number: modal.dayNumber }];
    if (!targetDays.length) return;
    const uniformName = applyMapName.trim();
    if (!uniformName) return;
    const { template, hall, sourceOrigin } = modal;
    setMultiDayConflicts(undefined);
    void act(async () => {
      const result = await onApplyTemplateWithPreferences({
        template,
        hall,
        targetDays,
        uniformName,
        uniformHyphenated: applyBoothHyphenated,
        perDayOverrides: targetDays.length > 1 ? applyDayOverrides : undefined,
        assignUnassignedToHall: sourceOrigin === 'unassigned' ? assignUnassignedToHall : undefined,
      });
      if (!mounted.current) return;
      if (!result.ok) {
        setMultiDayConflicts(result.conflicts);
        if (result.preparedTemplate) {
          setModal(current => current?.kind === 'apply' && current.template === template && current.hall === hall
            ? { ...current, template: result.preparedTemplate!, sourceOrigin: undefined } : current);
        }
        return;
      }
      resetReplacementCheck();
      setModal(undefined);
    });
  }

  /** Multi-day / cross-hall team template apply. Conflicts keep the dialog open and list every blocked day. */
  function submitMultiDayApply() {
    if (modal?.kind !== 'apply' || applyRoute !== 'multi' || !onApplyTemplateMultiDay || !selectedApplyDays.length) return;
    const { template, hall, sourceOrigin } = modal, days = selectedApplyDays;
    const options = sourceOrigin === 'unassigned' ? { assignUnassignedToHall } : undefined;
    setMultiDayConflicts(undefined);
    void act(async () => {
      const result = await onApplyTemplateMultiDay(template, hall, days, options);
      if (!mounted.current) return;
      if (!result.ok) {
        setMultiDayConflicts(result.conflicts);
        // Retry against the already prepared (bound or copied) revision instead of re-preparing the original source.
        const prepared = result.preparedTemplate;
        if (prepared) setModal(current => current?.kind === 'apply' && current.template === template && current.hall === hall
          ? { ...current, template: prepared, sourceOrigin: undefined } : current);
        return;
      }
      resetReplacementCheck();
      setModal(undefined);
    });
  }

  /** Single-day fallback for unassigned / other-hall sources: bind or copy to this hall, then reuse the regular apply flow. */
  function submitPreparedApply() {
    if (modal?.kind !== 'apply' || applyRoute !== 'prepare' || !onPrepareActivityTemplate || !onApplyTemplate) return;
    const { template, hall, day, dayNumber, sourceOrigin } = modal, liveMap = applyMap;
    const options = sourceOrigin === 'unassigned' ? { assignUnassignedToHall } : undefined;
    void act(async () => {
      const prepared = await onPrepareActivityTemplate(template, hall, options);
      if (!mounted.current) return;
      if (liveMap) {
        // A live map needs the booth-match preview first: reopen the regular apply flow on the prepared template.
        resetReplacementCheck();
        setModal({ kind: 'apply', template: prepared, hall, day, dayNumber });
        return;
      }
      await onApplyTemplate(prepared, hall);
      if (mounted.current) { resetReplacementCheck(); setModal(undefined); }
    });
  }

  function submitSyncDays() {
    if (modal?.kind !== 'sync-days' || !selectedSyncDays.length) return;
    const { template, hall, sourceDay } = modal, days = selectedSyncDays;
    const teamOriginal = syncTeamOriginal;
    setMultiDayConflicts(undefined);
    void act(async () => {
      const result = teamOriginal && onApplyTemplateMultiDay
        ? await onApplyTemplateMultiDay(teamOriginal, hall, days)
        : onSyncActivityMapDays ? await onSyncActivityMapDays(template, hall, days, sourceDay) : undefined;
      if (!result || !mounted.current) return;
      if (!result.ok) { setMultiDayConflicts(result.conflicts); return; }
      setModal(undefined);
    });
  }

  const localError = actionError && <p className="map-management-error" role="alert">{actionError}</p>;
  const mutationDisabled = blocked || !canEdit;
  const activityMutationDisabled = blocked || !canEditActivity;
  // Removal notices exist only after a blocked click on the matching venue/hall (no permanent warning on load).
  const venueFeedback = activityView && removalFeedback?.kind === 'venue' && removalFeedback.id === selectedVenue?.id ? removalFeedback : undefined;
  const hallFeedback = activityView && removalFeedback?.kind === 'hall' && removalFeedback.id === selectedHall?.id ? removalFeedback : undefined;

  const canChooseActivityTemplate = canEditActivity && Boolean((onApplyTemplate || onApplyTemplateWithPreferences)
    && (!selectedConfiguration?.published || onPreviewReplacement || onApplyTemplateWithPreferences));
  // Unassigned / other-hall sources must be bound or copied to the target hall first, which needs team-template rights.
  const canApplyCrossHall = canEdit && canEditActivity && Boolean(onApplyTemplate || onApplyTemplateWithPreferences) &&
    Boolean(onPrepareActivityTemplate || ((onApplyTemplateWithPreferences || onApplyTemplateMultiDay) && (activity?.day || multiDayActivity)));

  function openCrossHallApply(template: CloudMapDraft, hall: HallRow, sourceOrigin: ApplySourceOrigin) {
    if (!activity) return;
    openModal({ kind: 'apply', template, hall, day: activity.day ?? null, dayNumber: activity.dayNumber, sourceOrigin });
  }

  function hallLabelOf(hallId: string | undefined) {
    const hall = hallId ? halls.find(row => row.id === hallId) : undefined;
    const venue = hall ? venues.find(row => row.id === hall.venue_id) : undefined;
    return hall ? [venue?.name, hall.name].filter(Boolean).join(' / ') : undefined;
  }

  /** Collapsible "unassigned / other hall" choices shared by the template picker dialog and the 团队模板库 tab. */
  function renderExtraTemplateChoices(hall: HallRow, choices: { unassigned: readonly CloudMapDraft[]; otherHalls: readonly CloudMapDraft[] }, picker?: PickerModal) {
    const total = choices.unassigned.length + choices.otherHalls.length;
    if (!total) return null;
    const option = (template: CloudMapDraft, origin: ApplySourceOrigin) => {
      const source = origin === 'other-hall' ? hallLabelOf(template.hallId) : undefined;
      const detail = [source ? t('dlgExtraSourcePrefix', { source }) : undefined, mapsTeamTemplateLabel(t, template.revision),
        canApplyCrossHall ? t('dlgClickPreviewApply') : t('dlgPreviewOnly')].filter(Boolean).join(' · ');
      return <CatalogueOption key={templateKey(template)} name={template.file.name} detail={detail}
        icon={<MapIcon size={16} aria-hidden="true" />} action={canApplyCrossHall ? <ArrowRight size={15} /> : <Eye size={15} />} disabled={blocked}
        onSelect={() => canApplyCrossHall ? openCrossHallApply(template, hall, origin) : openModal({ kind: 'preview', template })}
        deleteDisabled={mutationDisabled} deleteAction={picker && canEdit && onDeleteTemplate ? { label: t('mgmtDeleteTeamTemplateAria', { name: template.file.name }),
          onClick: () => openModal({ kind: 'delete-template', template, picker }) } : undefined} />;
    };
    return <details className="map-management-extra-templates">
      <summary>
        <FolderOpen size={15} aria-hidden="true" />
        <span>{t('dlgExtraTemplatesSummary', { total })}</span>
        <ChevronRight size={14} aria-hidden="true" className="map-management-extra-chevron" />
      </summary>
      <div className="map-management-extra-body">
        {!canApplyCrossHall && <p className="map-management-extra-note is-permission">
          {canEditActivity ? t('dlgExtraPermActivity') : t('dlgExtraPermReadOnly')}
        </p>}
        {choices.unassigned.length > 0 && <section className="map-management-extra-group" aria-label={t('mgmtUnassignedTemplates')}>
          <h4>{t('mgmtUnassignedTemplates')} <small>{choices.unassigned.length}</small></h4>
          <p className="map-management-extra-note">{t('dlgExtraUnassignedNote')}</p>
          <div className="map-management-picker-options">{choices.unassigned.map(template => option(template, 'unassigned'))}</div>
        </section>}
        {choices.otherHalls.length > 0 && <section className="map-management-extra-group" aria-label={t('dlgExtraOtherHallsTitle')}>
          <h4>{t('dlgExtraOtherHallsTitle')} <small>{choices.otherHalls.length}</small></h4>
          <p className="map-management-extra-note">{t('dlgExtraOtherHallsNote')}</p>
          <div className="map-management-picker-options">{choices.otherHalls.map(template => option(template, 'other-hall'))}</div>
        </section>}
      </div>
    </details>;
  }

  function unapplyCurrentDraft() {
    const draft = selectedConfiguration?.draft;
    if (!activity || !selectedHall || !draft?.source) return;
    openModal({ kind: 'unapply', hall: selectedHall, draft, dayNumber: activity.dayNumber, day: activity.day ?? null });
  }

  function previewActivityTemplate(template: CloudMapDraft, hall: HallRow) {
    if (!activity) return;
    openModal({ kind: 'apply', template, hall, day: activity.day ?? null, dayNumber: activity.dayNumber });
  }

  /** Live `event_maps` revision for a hall/day. Falls back to the currently-selected hall config when not indexed. */
  function publishedRevisionFor(hallId: string, eventDay: string | null, draftId: string): number | undefined {
    const indexed = publishedActivityRevisions?.[`${hallId}:${eventDay ?? ''}`];
    if (typeof indexed === 'number') return indexed;
    if (selectedHall?.id === hallId && (activity?.day ?? null) === eventDay && selectedConfiguration?.draft?.id === draftId) {
      return selectedConfiguration.publishedDraftRevision;
    }
    return undefined;
  }

  function openSaveToLibraryForActivityDraft(draft: CloudMapDraft, eventDay = activity?.day ?? null, dayLabel = currentDayLabel) {
    if (!selectedHall || !onSaveActivityMapToLibrary) return;
    openSaveToLibrary({
      kind: 'activity_draft', draft, hall: selectedHall, venueName: selectedVenue?.name,
      eventDay, dayLabel,
    });
  }

  function openSaveToLibraryForPublishedMap(map: EventMapRow, template: CloudMapDraft, dayLabel = currentDayLabel) {
    if (!selectedHall || !onSaveActivityMapToLibrary) return;
    openSaveToLibrary({
      kind: 'event_map', map, hall: selectedHall, venueName: selectedVenue?.name,
      boothCount: draftBoothCount(template),
      hasBackgroundImage: Boolean(template.imageHash || template.imagePath),
      backgroundBucket: template.imagePath ? 'stallrun-map-drafts' : undefined,
      backgroundPath: template.imagePath,
      dayLabel,
    });
  }

  function renderTemplate(template: CloudMapDraft, uses: readonly AppliedActivityMapTemplate[] = [], context?: ActivityTemplateRenderContext) {
    const day = activity?.day ?? null;
    const appliedTab = activityView && context?.tab === 'applied';
    const isActivityDraft = Boolean(template.eventId);
    const teamTemplate = !activityView ? template : templates.find(row => row.id === template.id);
    const deletable = Boolean(canEdit && onDeleteTemplate && template.revision > 0 && !template.eventId);
    const dayUse = appliedUseOnDay(uses, day);
    // Card thumbnail and 预览 stay strictly read-only so previewing never triggers addEventMapTemplate / replacement checks.
    const openPreview = () => openModal({
      kind: 'preview', template, activityDraft: isActivityDraft && activityView, editable: !appliedTab && !isActivityDraft,
    });

    if (!activityView) {
      const deleteAction: DeleteAction | undefined = deletable
        ? { label: t('mgmtDeleteTeamTemplateAria', { name: template.file.name }), shortLabel: t('mgmtDeleteShort'), onClick: () => openModal({ kind: 'delete-template', template }) }
        : undefined;
      const templateUnassigned = showUnassigned || !template.hallId || !hallIds.has(template.hallId);
      const assignable = canEdit && Boolean(onAssignTemplateHall) && template.revision > 0 && !template.eventId &&
        !('localOnly' in template && template.localOnly);
      const teamExtras: TemplateCardExtra[] = assignable
        ? [templateUnassigned
          ? { label: t('mgmtAssignToHall'), shortLabel: t('mgmtAssignHallShort'), icon: <MapPin size={14} aria-hidden="true" />, variant: 'primary',
            onClick: () => openModal({ kind: 'assign-hall', template }) }
          : { label: t('mgmtChangeHall'), icon: <MapPin size={14} aria-hidden="true" />,
            onClick: () => openModal({ kind: 'assign-hall', template }) }]
        : [];
      return <TemplateCard key={templateKey(template)} template={template} blocked={blocked} canEdit={canEdit}
        onPreview={openPreview} onEdit={() => void act(() => onEditTemplate(template))}
        deleteAction={deleteAction} summary={mapsTeamTemplateLabel(t, template.revision)} extras={teamExtras} onLoadDraftFile={onLoadDraftFile} />;
    }

    // Activity view — split by tab.
    if (appliedTab) {
      const displayedUse = context?.displayedUse ?? dayUse ?? uses[uses.length - 1];
      const draftEventDay = isActivityDraft && selectedConfiguration?.draft?.id === template.id
        ? day
        : (displayedUse?.eventDay ?? day);
      const onCurrentDay = draftEventDay === day;
      const draftDayNumber = activity?.days?.find(entry => entry.date === draftEventDay)?.number
        ?? (onCurrentDay ? activity?.dayNumber : undefined);
      const draftDayLabel = mapsEventDayLabel(t, draftDayNumber, draftEventDay);
      const cardPublishedMap = !selectedHall
        ? undefined
        : isActivityDraft
          ? (onCurrentDay && selectedConfiguration?.draft?.id === template.id ? selectedConfiguration.published : undefined)
          : displayedUse?.published
            ? (onCurrentDay
              ? selectedConfiguration?.published
              : activity?.publishedMaps?.find(map => map.hall?.id === selectedHall.id && (map.event_day ?? null) === draftEventDay))
            : undefined;
      const liveRev = selectedHall ? publishedRevisionFor(selectedHall.id, draftEventDay, template.id) : undefined;
      const hasUnsyncedActivityEdits = Boolean(
        isActivityDraft && selectedHall && onCurrentDay && selectedConfiguration?.published &&
        selectedConfiguration.draft?.id === template.id &&
        typeof liveRev === 'number' && template.revision > liveRev,
      );
      const summary = isActivityDraft
        ? mapsActivityIndependentLabel(t, template.revision)
        : t('mgmtHistoricalSnapshot', { revision: template.revision });
      const usageDays = uses.map(use => {
        const number = activity?.days?.find(entry => entry.date === use.eventDay)?.number ?? (use.eventDay === day ? activity?.dayNumber : undefined);
        const useDayLabel = mapsEventDayLabel(t, number, use.eventDay);
        const useLiveRev = publishedRevisionFor(use.template.hallId ?? '', use.eventDay, use.template.id);
        if (!use.published) return mapsActivityDraftLabel(t, useDayLabel, use.template.revision);
        if (typeof useLiveRev === 'number') return mapsLiveMapLabel(t, useDayLabel, useLiveRev);
        return locale === 'zh-CN'
          ? (use.template.eventId ? `${useDayLabel}线上生效中` : mapsLiveMapLabel(t, useDayLabel, use.template.revision))
          : (use.template.eventId ? t('mgmtOnlineActive', { dayLabel: useDayLabel }) : mapsLiveMapLabel(t, useDayLabel, use.template.revision));
      });
      const canOpenLocalDraft = isActivityDraft && onOpenActivityDraft;
      const canEditActivityMap = Boolean(
        canEditActivity && selectedHall && onCurrentDay && (
          (isActivityDraft && (onEditActivityMap || canOpenLocalDraft)) ||
          (!isActivityDraft && cardPublishedMap && onEditActivityMap)
        ),
      );
      const canSaveToLibrary = Boolean(
        canEdit && canEditActivity && onSaveActivityMapToLibrary && selectedHall &&
        (isActivityDraft || cardPublishedMap),
      );
      const extras: TemplateCardExtra[] = [];
      if (canEditActivityMap && selectedHall) {
        extras.push({
          label: t('mgmtEditActivityMap'), shortLabel: t('mgmtEditShort'), lead: true, icon: <Pencil size={14} aria-hidden="true" />,
          onClick: () => {
            if (onEditActivityMap) {
              void act(() => onEditActivityMap({
                hall: selectedHall, eventDay: draftEventDay,
                draft: isActivityDraft ? template : undefined,
                published: cardPublishedMap,
              }));
            } else if (isActivityDraft && onOpenActivityDraft) {
              void act(() => onOpenActivityDraft(template));
            }
          },
        });
      }
      if (canSaveToLibrary) {
        extras.push({
          label: t('mgmtSaveToLibrary'), icon: <Upload size={14} aria-hidden="true" />,
          onClick: () => {
            if (isActivityDraft) openSaveToLibraryForActivityDraft(template, draftEventDay, draftDayLabel);
            else if (cardPublishedMap) openSaveToLibraryForPublishedMap(cardPublishedMap, template, draftDayLabel);
          },
        });
      }
      const savedDayDraft = isActivityDraft && template.eventId === activity?.id && template.hallId === selectedHall?.id &&
        selectedConfiguration?.draft?.id === template.id && selectedConfiguration.draft.revision === template.revision &&
        template.revision > 0 && draftCellCount(template) > 0 && !('localOnly' in template && template.localOnly);
      const canSyncDays = Boolean(
        canEditActivity && multiDayActivity && selectedHall && onCurrentDay && (cardPublishedMap || savedDayDraft) &&
        (onSyncActivityMapDays || (!isActivityDraft && onApplyTemplateMultiDay && availableTeamTemplateIds.has(template.id))),
      );
      if (canSyncDays && selectedHall) {
        extras.push({
          label: t('mgmtSyncOtherDays'), icon: <Copy size={14} aria-hidden="true" />,
          onClick: () => openModal({
            kind: 'sync-days', template, hall: selectedHall, sourceDay: draftEventDay,
            sourceDayNumber: draftDayNumber, publishedMap: cardPublishedMap,
          }),
        });
      }
      let deleteAction: DeleteAction | undefined;
      if (!onUnapplyActivityMap && !isActivityDraft && canEditActivity && onRemoveActivityTemplate && pendingTemplateIds.has(template.id) && !liveTemplateIds.has(template.id)) {
        deleteAction = { label: t('mgmtRemoveActivityDraftAria', { name: template.file.name }), shortLabel: t('mgmtRemoveDraftShort'),
          onClick: () => openModal({ kind: 'remove-activity-template', template }) };
      }
      const inlineUnapplyAction = canEditActivity && onUnapplyActivityMap && selectedHall && (cardPublishedMap || isActivityDraft)
        ? <InlineUnapplyMapButton
            hall={selectedHall}
            eventDay={draftEventDay}
            dayLabel={draftDayLabel}
            mapName={cardPublishedMap?.name ?? template.file.name}
            iconOnly
            disabled={activityMutationDisabled}
            onUnapply={onUnapplyActivityMap}
            onBusyChange={setAuxiliaryBusy}
          />
        : undefined;
      const canApplyDraftToDay = Boolean(isActivityDraft && selectedHall && selectedConfiguration?.draft?.id === template.id &&
        !selectedConfiguration.published && canChooseActivityTemplate);
      const canCopyApplyHistorical = Boolean(!isActivityDraft && selectedHall && !dayUse && canChooseActivityTemplate &&
        availableTeamTemplateIds.has(template.id));
      const apply = canApplyDraftToDay && selectedHall
        ? { label: t('mgmtApplyToActivity'), shortLabel: t('mgmtApplyShort'), onClick: () => previewActivityTemplate(template, selectedHall) }
        : canCopyApplyHistorical && selectedHall
          ? { label: selectedConfiguration?.published ? t('uxActivityCopyApply') : t('mgmtCopyApplyToDay', { dayLabel: currentDayLabel }),
            shortLabel: selectedConfiguration?.published ? t('mgmtApplyShort') : t('mgmtCopyApplyShort'),
            onClick: () => previewActivityTemplate(template, selectedHall) }
          : undefined;
      const update: RevisionUpdate | undefined = hasUnsyncedActivityEdits && typeof liveRev === 'number' ? {
        heading: mapsActivityUnsyncedLabel(t, liveRev, template.revision),
        detail: t('mgmtUnsyncedDetail', { dayLabel: currentDayLabel }),
        activitySync: true,
        primary: canChooseActivityTemplate && selectedHall
          ? { label: t('mgmtUpdateLiveMap'), icon: <RefreshCw size={14} aria-hidden="true" />,
            onClick: () => previewActivityTemplate(template, selectedHall) }
          : undefined,
      } : undefined;
      return <TemplateCard key={templateKey(template)} template={template} blocked={blocked} canEdit={false}
        onPreview={openPreview} deleteAction={deleteAction} inlineAction={inlineUnapplyAction} summary={summary}
        uses={usageDays.length ? usageDays.join(t('listSep')) : undefined} usesStale={hasUnsyncedActivityEdits}
        update={update} extras={extras} apply={apply} onLoadDraftFile={onLoadDraftFile} />;
    }

    // Activity view, 'all' tab — team library templates.
    const applicable = Boolean(selectedHall && canChooseActivityTemplate && template.hallId === selectedHall.id &&
      availableTeamTemplateIds.has(template.id));
    const deleteAction: DeleteAction | undefined = deletable
      ? { label: t('mgmtDeleteTeamTemplateAria', { name: template.file.name }), shortLabel: t('mgmtDeleteShort'),
        onClick: () => openModal({ kind: 'delete-template', template }) }
      : undefined;
    const openApply = () => { if (applicable && selectedHall) previewActivityTemplate(template, selectedHall); };
    return <TemplateCard key={templateKey(template)} template={template} blocked={blocked} canEdit={canEdit && Boolean(teamTemplate)}
      onPreview={openPreview} onEdit={teamTemplate ? () => void act(() => onEditTemplate(teamTemplate)) : undefined}
      deleteAction={deleteAction} summary={mapsTeamTemplateLabel(t, template.revision)}
      apply={applicable ? { label: mapsActivityCopyApplyLabel(t, Boolean(selectedConfiguration?.published)), shortLabel: t('mgmtApplyShort'), onClick: openApply } : undefined}
      singleRowActions={applicable} onLoadDraftFile={onLoadDraftFile} />;
  }

  function confirmationForModal(): Confirmation | undefined {
    switch (modal?.kind) {
      case 'unapply': {
        const configured = hallConfigurations.get(modal.hall.id);
        const current = canEditActivity && (activity?.day ?? null) === modal.day && activity?.dayNumber === modal.dayNumber &&
          !configured?.published && configured?.draft?.id === modal.draft.id && configured.draft.revision === modal.draft.revision;
        const dayLabel = modal.day ? t('dlgDayWithParenDate', { dayNumber: modal.dayNumber, date: modal.day }) : t('mgmtDayShort', { dayNumber: modal.dayNumber });
        return {
          title: t('mgmtDiscardActivityDraft'), label: t('dlgConfirmDiscardDraftLabel'),
          summary: t('dlgConfirmDiscardDraftBody', { dayLabel, hallName: modal.hall.name, draftName: modal.draft.file.name }),
          execute: current && onUnapplyTemplate ? () => onUnapplyTemplate(modal.hall) : undefined,
        };
      }
      case 'delete-template':
        return {
          title: t('dlgDeleteTemplateTitle'), label: t('dlgConfirmDeleteTeam'),
          summary: 'localOnly' in modal.template && modal.template.localOnly
            ? t('dlgDeleteLocalTemplateBody', { name: modal.template.file.name })
            : t('dlgDeleteTeamTemplateBody', { name: modal.template.file.name }),
          execute: canEdit && onDeleteTemplate ? () => onDeleteTemplate(modal.template) : undefined,
        };
      case 'delete-hall':
        return {
          title: t('dlgDeleteHallTitle'), label: t('dlgConfirmDeleteTeam'), summary: t('dlgDeleteHallBody', { name: modal.hall.name }),
          execute: onDeleteHall ? () => onDeleteHall(modal.hall) : undefined,
        };
      case 'delete-venue':
        return {
          title: t('dlgDeleteVenueTitle'), label: t('dlgConfirmDeleteTeam'), summary: t('dlgDeleteVenueBody', { name: modal.venue.name }),
          execute: onDeleteVenue ? () => onDeleteVenue(modal.venue) : undefined,
        };
      case 'remove-activity-venue':
        return {
          ...mapsRemovalPrompt(t, 'venue', modal.venue.name, modal.taskCount),
          execute: onRemoveActivityVenue ? () => onRemoveActivityVenue(modal.venue, modal.taskCount) : undefined,
        };
      case 'remove-activity-hall':
        return {
          ...mapsRemovalPrompt(t, 'hall', modal.hall.name, modal.taskCount, modal.eventDay ? activityDays.find(day => day.date === modal.eventDay)?.number ?? activity?.dayNumber : undefined),
          execute: onRemoveActivityHall && (modal.eventDay || (activity && getActivityLocationRemovalGuard('hall', activity.removalDirectory, modal.hall.id).allowed))
            ? () => onRemoveActivityHall(modal.hall, modal.taskCount, modal.eventDay) : undefined,
        };
      case 'remove-activity-template':
        return {
          title: t('dlgRemoveActivityTemplateTitle'), label: t('dlgConfirmRemoveActivity'),
          summary: t('dlgRemoveActivityTemplateBody', { name: modal.template.file.name }),
          execute: onRemoveActivityTemplate ? () => onRemoveActivityTemplate(modal.template) : undefined,
        };
    }
  }
  const confirmation = confirmationForModal();

  function submitConfirmation() {
    const execute = confirmation?.execute;
    if (!execute) return;
    void act(async () => {
      const result = await execute();
      if (!mounted.current) return;
      setModal(current => {
        if (current !== modal) return current;
        if (result && !result.removed && (current?.kind === 'remove-activity-hall' || current?.kind === 'remove-activity-venue')) {
          return { ...current, taskCount: result.activeTaskCount };
        }
        return returnPicker;
      });
    });
  }

  function previewLabelsForModal(): { text: string; tone?: 'team' | 'live' | 'stale' | 'draft' }[] {
    if (modal?.kind !== 'preview' && modal?.kind !== 'apply') return [];
    const template = modal.template;
    if (!activityView || !activity) return [{ text: t('mgmtRevision', { revision: template.revision }) }];
    const labels: { text: string; tone?: 'team' | 'live' | 'stale' | 'draft' }[] = [];
    const isActivityDraft = modal.kind === 'preview' ? Boolean(modal.activityDraft) : Boolean(template.eventId);
    if (isActivityDraft) {
      labels.push({ text: mapsActivityIndependentLabel(t, template.revision), tone: 'draft' });
    } else if (modal.kind === 'preview' && modal.editable === false) {
      labels.push({ text: t('mgmtHistoricalSnapshot', { revision: template.revision }), tone: 'team' });
    } else {
      labels.push({ text: mapsTeamTemplateLabel(t, template.revision), tone: 'team' });
    }
    if (modal.kind === 'preview' && isActivityDraft) {
      const liveRev = selectedHall && selectedConfiguration?.published && selectedConfiguration.draft?.id === template.id
        ? selectedConfiguration.publishedDraftRevision : undefined;
      if (typeof liveRev === 'number') {
        labels.push({ text: mapsLiveMapLabel(t, currentDayLabel, liveRev),
          tone: liveRev === template.revision ? 'live' : 'stale' });
      }
      return labels;
    }
    if (modal.kind === 'preview' && !isActivityDraft && modal.editable !== false) {
      return labels;
    }
    const live = modal.kind === 'apply' ? applyLiveUse
      : liveTemplateUses.find(use => use.eventDay === (activity.day ?? null) && use.template.id === template.id && use.template.hallId === template.hallId);
    if (live) {
      const sameTemplate = live.template.id === template.id;
      const liveHallId = modal.kind === 'apply' ? modal.hall.id : (live.template.hallId ?? selectedHall?.id ?? '');
      const provenLiveRev = publishedRevisionFor(liveHallId, live.eventDay, live.template.id);
      const liveDayLabel = modal.kind === 'apply' ? mapsEventDayLabel(t, modal.dayNumber, modal.day) : currentDayLabel;
      if (live.template.eventId && typeof provenLiveRev !== 'number') {
        labels.push({
          text: sameTemplate ? t('mgmtOnlineActive', { dayLabel: liveDayLabel }) : t('mgmtOnlineActiveOther', { dayLabel: liveDayLabel, name: live.template.file.name }),
          tone: 'stale',
        });
      } else {
        const liveRev = provenLiveRev ?? live.template.revision;
        labels.push({ text: mapsLiveMapLabel(t, liveDayLabel, liveRev, sameTemplate ? undefined : live.template.file.name),
          tone: sameTemplate && liveRev === template.revision ? 'live' : 'stale' });
      }
    }
    return labels;
  }
  const previewLabels = previewLabelsForModal();
  const previewDeleteTarget = modal?.kind === 'preview' && !modal.activityDraft && modal.editable !== false && canEdit && onDeleteTemplate
    ? (activityView
      ? templates.find(row => row.id === modal.template.id && row.hallId === modal.template.hallId && row.revision > 0)
      : modal.template.revision > 0 ? modal.template : undefined)
    : undefined;

  const canReorderVenues = Boolean(activityView && canEditActivity && onReorderActivityLocations && shownVenues.length > 1);
  const canReorderHalls = Boolean(activityView && canEditActivity && onReorderActivityLocations && selectedVenue && venueHalls.length > 1);

  function reorderLocations(kind: 'venue' | 'hall', orderedIds: string[], targetVenueId?: string | null) {
    if (!onReorderActivityLocations || activityMutationDisabled) return;
    void act(() => onReorderActivityLocations({ kind, orderedIds, venueId: targetVenueId ?? null }));
  }

  function handleLocationDragStart(kind: 'venue' | 'hall', index: number, id: string, event: DragEvent<HTMLDivElement>) {
    if (activityMutationDisabled) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = 'move';
    try { event.dataTransfer.setData('text/plain', id); } catch { /* ignore */ }
    setDragLocation({ kind, fromIndex: index, overIndex: index });
  }

  function handleLocationDragOver(kind: 'venue' | 'hall', index: number, event: DragEvent<HTMLDivElement>) {
    if (!dragLocation || dragLocation.kind !== kind) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dragLocation.overIndex !== index) {
      setDragLocation(current => current && current.kind === kind ? { ...current, overIndex: index } : current);
    }
  }

  function handleLocationDrop(kind: 'venue' | 'hall', index: number, ids: readonly string[], targetVenueId: string | null, event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    const active = dragLocation;
    setDragLocation(null);
    if (!active || active.kind !== kind || active.fromIndex === index) return;
    const nextIds = computeReorderedIds(ids, active.fromIndex, index);
    if (nextIds.every((item, i) => item === ids[i])) return;
    reorderLocations(kind, nextIds, targetVenueId);
  }

  return <section className="map-management" aria-labelledby={headingId} aria-busy={loading || pending || auxiliaryPending}>
    <header className="map-management-header">
      <div className="map-management-brand"><Layers3 size={21} aria-hidden="true" /><div><h2 id={headingId}>{activityView ? t('mgmtWorkspaceHeading') : t('mgmtTeamHeading')}</h2>
        <p>{activityView && activity ? activity.name : `ソクバイ · ${teamName}`}</p>
      </div></div>
      {activityView && activity && (multiDayActivity ? (() => {
        const activeDate = activity.day ?? activityDays[0].date;
        const dayDisabled = blocked || Boolean(activity.dayChangeDisabled) || !activity.onDayChange;
        return <div className="map-management-day-switch">
          <span className="map-management-day-switch-label"><CalendarDays size={15} aria-hidden="true" />{t('mgmtMapDate')}</span>
          <div className="map-management-day-pills" role="tablist" aria-label={t('mgmtActivityDaysAria')}>
            {activityDays.map(({ date, number }, index) => {
              const active = date === activeDate;
              return <button key={date} type="button" role="tab" className="map-management-day-pill" aria-selected={active}
                data-active={active || undefined} tabIndex={active ? 0 : -1} title={t('mgmtDayTitle', { dayNumber: number, date })} disabled={dayDisabled}
                onKeyDown={event => moveDay(event, index)} onClick={() => chooseDay(date)}>
                <span className="map-management-day-pill-number">{t('mgmtDayShort', { dayNumber: number })}</span>
                <span className="map-management-day-pill-sep" aria-hidden="true">·</span>
                <span className="map-management-day-pill-date">{formatShortEventDay(date)}</span>
              </button>;
            })}
          </div>
        </div>;
      })() : <span className="map-management-muted map-management-day-static">
        <CalendarDays size={14} aria-hidden="true" />{activity.day ? t('mgmtDayTitle', { dayNumber: activity.dayNumber, date: activity.day }) : `${t('mgmtDayShort', { dayNumber: activity.dayNumber })}${t('mgmtDayPendingSuffix')}`}
      </span>)}
      {!activityOnly && activity && <nav className="map-management-tabs" aria-label={t('mgmtTabsAria')}>
        <button type="button" aria-current={activeTab === 'venues' ? 'page' : undefined} disabled={blocked} onClick={() => chooseTab('venues')}><Building2 size={16} />{t('mgmtTabVenues')}</button>
        <button type="button" aria-current={activeTab === 'activity' ? 'page' : undefined} disabled={blocked} onClick={() => chooseTab('activity')}><MapIcon size={16} />{t('mgmtTabActivity')}</button>
      </nav>}
    </header>
    {error && <div className="map-management-feedback"><p className="map-management-error" role="alert">{error}</p>{onRetry && <button className="map-management-link" type="button" disabled={blocked} onClick={() => void act(onRetry)}><RefreshCw size={14} />{t('mgmtRetryLoad')}</button>}</div>}
    {loading && <p className="map-management-feedback map-management-muted" role="status">{t('mgmtLoadingCatalog')}</p>}
    {!modal && localError && <div className="map-management-feedback">{localError}</div>}
    {!canEdit && activeTab === 'venues' && !activityOnly && <p className="map-management-permission">{t('mgmtReadOnlyNote')}</p>}
    <div className="map-management-columns">
      <aside className="map-management-column map-management-venues" aria-label={t('mgmtVenuesAria')}>
        <div className="map-management-column-heading">
          <h3>{t('selectorVenue')} <span>{shownVenues.length}</span></h3>
          <div className="map-management-heading-icons">
            {!showUnassigned && selectedVenueDetails && onEditVenue && <button className="map-management-icon" type="button"
              aria-label={t('mgmtEditVenueAria', { name: selectedVenueDetails.name })} disabled={blocked} onClick={() => openModal({ kind: 'venue', venue: selectedVenueDetails })}><Pencil size={14} /></button>}
            {!showUnassigned && (activityView ? selectedVenue && onRemoveActivityVenue && <DeleteButton disabled={activityMutationDisabled}
              describedBy={venueFeedback ? venueRemovalHintId : undefined}
              action={{ label: t('mgmtRemoveActivityVenueAria', { name: selectedVenue.name }), onClick: () => requestActivityVenueRemoval(selectedVenue) }} />
              : selectedVenueDetails && onDeleteVenue && <DeleteButton disabled={blocked}
                action={{ label: t('mgmtDeleteVenueAria', { name: selectedVenueDetails.name }), onClick: () => openModal({ kind: 'delete-venue', venue: selectedVenueDetails }) }} />)}
            {(activityView ? onAttachVenue : onCreateVenue) && <button className="map-management-icon" type="button" aria-label={activityView ? t('mgmtAddVenueToActivityAria') : t('mgmtAddVenueAria')} disabled={blocked}
              onClick={() => openModal({ kind: activityView ? 'pick-venue' : 'venue' })}><Plus size={17} /></button>}
          </div>
          <div className="map-ux-actions-extra" data-map-ux-slot="venue-order">
            {canReorderVenues && <span className="map-management-order-hint" title={t('mgmtDragVenueOrderTitle')}>
              <ArrowUpDown size={12} aria-hidden="true" /><span className="map-action-sr">{t('mgmtDragSortSr')}</span></span>}
          </div>
        </div>
        <div className="map-management-navigation-list">{shownVenues.map((venue, index) => {
          const venueHallCount = shownHalls.filter(hall => hall.venue_id === venue.id).length;
          const address = !activityView ? venues.find(row => row.id === venue.id)?.address?.trim() : undefined;
          const selected = !showUnassigned && selectedVenue?.id === venue.id;
          const rowContent = <>
            <Building2 size={17} />
            <span><strong>{venue.name}</strong>
              {address && <small className="map-management-row-address" title={address}><MapPin size={10} aria-hidden="true" /><span>{address}</span></small>}
              <small className="map-management-count">{t('mgmtHallCount', { count: venueHallCount })}</small></span>
            <ChevronRight size={14} />
          </>;
          if (!canReorderVenues) {
            return <button type="button" className="map-management-row" key={venue.id} aria-pressed={selected}
              disabled={blocked} onClick={() => chooseVenue(venue.id)}>{rowContent}</button>;
          }
          const venueIds = shownVenues.map(item => item.id);
          const isDragging = dragLocation?.kind === 'venue' && dragLocation.fromIndex === index;
          const dropPosition = dragLocation?.kind === 'venue' && dragLocation.overIndex === index && dragLocation.fromIndex !== index
            ? (dragLocation.fromIndex > index ? 'before' : 'after')
            : null;
          return <SortableLocationRow
            key={venue.id}
            id={venue.id}
            label={venue.name}
            index={index}
            total={shownVenues.length}
            selected={selected}
            disabled={activityMutationDisabled}
            dragging={isDragging}
            dropPosition={dropPosition}
            onSelect={() => chooseVenue(venue.id)}
            onMoveUp={() => reorderLocations('venue', moveLocationId(venueIds, venue.id, -1), null)}
            onMoveDown={() => reorderLocations('venue', moveLocationId(venueIds, venue.id, 1), null)}
            onDragStart={event => handleLocationDragStart('venue', index, venue.id, event)}
            onDragOver={event => handleLocationDragOver('venue', index, event)}
            onDrop={event => handleLocationDrop('venue', index, venueIds, null, event)}
            onDragEnd={() => setDragLocation(null)}
          >
            {rowContent}
          </SortableLocationRow>;
        })}</div>
        {!showUnassigned && venueFeedback && <RemovalFeedback id={venueRemovalHintId} reason={venueFeedback.reason} onDismiss={() => setRemovalFeedback(null)} />}
        {!shownVenues.length && !loading && <p className="map-management-empty-copy">{activityView ? t('mgmtEmptyActivityVenues') : onCreateVenue ? t('mgmtEmptyCreateVenueHint') : t('mgmtEmptyNoVenues')}</p>}
        {!activityView && <button type="button" className="map-management-unassigned" aria-pressed={showUnassigned}
          disabled={blocked} onClick={() => { setUnassigned(true); setRemovalFeedback(null); }}><FolderOpen size={16} /><span>{t('mgmtUnassignedTemplates')}</span><small>{unassignedTemplates.length}</small></button>}
        {activityView && selectedVenue && canEditActivity && venueChatEditor?.venueIds.has(selectedVenue.id) &&
          <button type="button" className="map-management-link map-management-chat-link" disabled={activityMutationDisabled}
            aria-label={t('mgmtEditVenueChatAria', { name: selectedVenue.name })} onClick={() => openModal({ kind: 'venue-chat', venue: selectedVenue })}>
            <MessageCircle size={15} />{t('mgmtVenueChat')}
          </button>}
      </aside>
      <aside className="map-management-column map-management-halls" aria-label={t('mgmtHallsAria')}>
        <div className="map-management-column-heading">
          <h3>{t('selectorHall')} <span>{showUnassigned ? '—' : venueHalls.length}</span></h3>
          <div className="map-management-heading-icons">
            {!showUnassigned && selectedVenueDetails && selectedCatalogueHall && onEditHall && <button className="map-management-icon" type="button"
              aria-label={t('mgmtEditHallAria', { name: selectedCatalogueHall.name })} disabled={blocked} onClick={() => openModal({ kind: 'hall', venue: selectedVenueDetails, hall: selectedCatalogueHall })}><Pencil size={14} /></button>}
            {!showUnassigned && (activityView ? selectedHall && onRemoveActivityHall && <DeleteButton disabled={activityMutationDisabled}
              describedBy={hallFeedback ? hallRemovalHintId : undefined}
              action={{ label: t('mgmtRemoveActivityHallAria', { name: selectedHall.name }), onClick: () => requestActivityHallRemoval(selectedHall) }} />
              : selectedCatalogueHall && onDeleteHall && <DeleteButton disabled={blocked}
                action={{ label: t('mgmtDeleteHallAria', { name: selectedCatalogueHall.name }), onClick: () => openModal({ kind: 'delete-hall', hall: selectedCatalogueHall }) }} />)}
            {!showUnassigned && selectedVenueDetails && (activityView ? onAttachHall : onCreateHall) && <button className="map-management-icon" type="button"
              aria-label={activityView ? t('mgmtAddHallToActivityAria', { name: selectedVenueDetails.name }) : t('mgmtAddHallForVenueAria', { name: selectedVenueDetails.name })} disabled={blocked}
              onClick={() => openModal({ kind: activityView ? 'pick-hall' : 'hall', venue: selectedVenueDetails })}><Plus size={17} /></button>}
          </div>
          <div className="map-ux-actions-extra" data-map-ux-slot="hall-order">
            {canReorderHalls && <span className="map-management-order-hint" title={t('mgmtDragHallOrderTitle')}>
              <ArrowUpDown size={12} aria-hidden="true" /><span className="map-action-sr">{t('mgmtDragSortSr')}</span></span>}
          </div>
        </div>
        {showUnassigned ? <p className="map-management-empty-copy">{canEdit && onAssignTemplateHall
          ? t('mgmtUnassignedExplainCanEdit')
          : t('mgmtUnassignedExplainReadOnly')}</p> : <>
          <p className="map-management-column-subtitle">{selectedVenue?.name ?? t('mgmtPleaseSelectVenue')}</p>
          <div className="map-management-navigation-list">{venueHalls.map((hall, index) => {
            const configuration = activityView ? hallConfigurations.get(hall.id) : undefined;
            const status = activityView ? hallStatus(t, configuration) : t('mgmtTemplateCount', { count: templates.filter(template => template.hallId === hall.id).length });
            const statusTone = configuration?.published ? 'published' : configuration?.draft ? 'draft' : undefined;
            const coverage = activityView && activity && multiDayActivity ? summarizeHallMultiDayCoverage({
              hallId: hall.id, days: activityDays, publishedMaps: activity.publishedMaps ?? [],
              configurations: activity.allConfigurations ?? [], contentHashes: activity.mapContentHashes,
            }) : undefined;
            const coverageLabel = coverage ? mapsFormatCoverageLabel(t, locale, coverage, activityDays) : '';
            const selected = selectedHall?.id === hall.id;
            const rowContent = <>
              <span><strong>{hall.name}</strong>
                {(status || coverageLabel) && <span className="map-management-hall-badges">
                  {status && <small className={activityView ? 'map-management-hall-status' : 'map-management-count'}
                    data-hall-status={statusTone}>{coverage && activity ? t('mgmtDayWithStatus', { dayNumber: activity.dayNumber, status }) : status}</small>}
                  {coverageLabel && <span className="map-management-coverage-badge" data-coverage={coverage!.status}
                    title={t('mgmtCrossDayCoverageTitle', { label: coverageLabel })}>{coverageLabel}</span>}
                </span>}
              </span><ChevronRight size={14} />
            </>;
            if (!canReorderHalls) {
              return <button className="map-management-row" type="button" key={hall.id} aria-pressed={selected}
                disabled={blocked} onClick={() => chooseHall(hall.id)}>{rowContent}</button>;
            }
            const hallIdsInVenue = venueHalls.map(item => item.id);
            const isDragging = dragLocation?.kind === 'hall' && dragLocation.fromIndex === index;
            const dropPosition = dragLocation?.kind === 'hall' && dragLocation.overIndex === index && dragLocation.fromIndex !== index
              ? (dragLocation.fromIndex > index ? 'before' : 'after')
              : null;
            return <SortableLocationRow
              key={hall.id}
              id={hall.id}
              label={hall.name}
              index={index}
              total={venueHalls.length}
              selected={selected}
              disabled={activityMutationDisabled}
              dragging={isDragging}
              dropPosition={dropPosition}
              onSelect={() => chooseHall(hall.id)}
              onMoveUp={() => reorderLocations('hall', moveLocationId(hallIdsInVenue, hall.id, -1), selectedVenue!.id)}
              onMoveDown={() => reorderLocations('hall', moveLocationId(hallIdsInVenue, hall.id, 1), selectedVenue!.id)}
              onDragStart={event => handleLocationDragStart('hall', index, hall.id, event)}
              onDragOver={event => handleLocationDragOver('hall', index, event)}
              onDrop={event => handleLocationDrop('hall', index, hallIdsInVenue, selectedVenue!.id, event)}
              onDragEnd={() => setDragLocation(null)}
            >
              {rowContent}
            </SortableLocationRow>;
          })}</div>
          {selectedVenue && !venueHalls.length && !loading && <p className="map-management-empty-copy">{t('mgmtEmptyVenueHalls')}</p>}
          {hallFeedback && <RemovalFeedback id={hallRemovalHintId} reason={hallFeedback.reason} onDismiss={() => setRemovalFeedback(null)} />}
          {/* One nowrap toolbar: short lead pill (查看地图 / 编辑草稿) + icon tools; an expanded unapply callout takes its own row. */}
          {activityView && selectedConfiguration && <div className="map-management-hall-actions map-ux-actions map-card-toolbar">
            {selectedConfiguration.published && onViewActivityMap && <button className="map-management-link is-lead" type="button" data-tool="cta"
              disabled={blocked} aria-label={t('mgmtViewActivityMap')} title={t('mgmtViewActivityMap')}
              onClick={() => void act(() => onViewActivityMap(selectedConfiguration.published!))}>
              <Eye size={14} aria-hidden="true" /><span className="map-card-cta-text">{t('mgmtViewMapShort')}</span></button>}
            {selectedConfiguration.published && canEditActivity && onEditActivityMap && selectedHall &&
              <button className="map-management-link" type="button" data-tool="icon" disabled={activityMutationDisabled}
                aria-label={t('mgmtEditActivityMap')} title={t('mgmtEditActivityMap')}
                onClick={() => void act(() => onEditActivityMap({
                  hall: selectedHall, eventDay: activity?.day ?? null,
                  draft: selectedConfiguration.draft, published: selectedConfiguration.published,
                }))}><Pencil size={14} aria-hidden="true" /></button>}
            {selectedConfiguration.published && canEdit && canEditActivity && onSaveActivityMapToLibrary && selectedHall &&
              <button className="map-management-link" type="button" data-tool="icon" disabled={activityMutationDisabled}
                aria-label={t('mgmtSaveToLibrary')} title={t('mgmtSaveToLibrary')}
                onClick={() => {
                  if (selectedConfiguration.draft) openSaveToLibraryForActivityDraft(selectedConfiguration.draft);
                  else if (selectedConfiguration.published) {
                    openSaveToLibrary({
                      kind: 'event_map', map: selectedConfiguration.published, hall: selectedHall, venueName: selectedVenue?.name,
                      dayLabel: currentDayLabel,
                    });
                  }
                }}><Upload size={14} aria-hidden="true" /></button>}
            {selectedConfiguration.published && canEditActivity && onUnapplyActivityMap && selectedHall &&
              <InlineUnapplyMapButton
                compact
                iconOnly
                hall={selectedHall}
                eventDay={activity?.day ?? null}
                dayLabel={currentDayLabel}
                mapName={selectedConfiguration.published.name}
                disabled={activityMutationDisabled}
                onUnapply={onUnapplyActivityMap}
                onBusyChange={setAuxiliaryBusy}
              />}
            {selectedConfiguration.draft && !selectedConfiguration.published && <>
              {canEditActivity && onOpenActivityDraft && <button className="map-management-link is-lead" type="button" data-tool="cta"
                disabled={activityMutationDisabled} aria-label={t('mgmtEditActivityDraft')} title={t('mgmtEditActivityDraft')}
                onClick={() => void act(() => onOpenActivityDraft(selectedConfiguration.draft!))}>
                <Pencil size={14} aria-hidden="true" /><span className="map-card-cta-text">{t('mgmtEditDraftShort')}</span></button>}
              {canEditActivity && onOpenActivityDraft
                ? <button className="map-management-link" type="button" data-tool="icon" disabled={blocked}
                    aria-label={t('mgmtPreviewActivityDraft')} title={t('mgmtPreviewActivityDraft')}
                    onClick={() => openModal({ kind: 'preview', template: selectedConfiguration.draft!, activityDraft: true })}>
                    <Eye size={14} aria-hidden="true" /></button>
                : <button className="map-management-link is-lead" type="button" data-tool="cta" disabled={blocked}
                    aria-label={t('mgmtPreviewActivityDraft')} title={t('mgmtPreviewActivityDraft')}
                    onClick={() => openModal({ kind: 'preview', template: selectedConfiguration.draft!, activityDraft: true })}>
                    <Eye size={14} aria-hidden="true" /><span className="map-card-cta-text">{t('mgmtPreviewDraftShort')}</span></button>}
              {canEditActivity && onUnapplyTemplate && selectedConfiguration.draft.source &&
                <button className="map-management-link map-management-danger" type="button" data-tool="icon" disabled={activityMutationDisabled}
                  aria-label={t('mgmtDiscardActivityDraft')} title={t('mgmtDiscardActivityDraft')} onClick={unapplyCurrentDraft}>
                  <Trash2 size={14} aria-hidden="true" /></button>}
            </>}
          </div>}
        </>}
      </aside>
      <main className="map-management-main">
        {activeSaveToLibrarySource && <TeamLibrarySaveModePanel
          key={`${activeSaveToLibrarySource.kind}:${activeSaveToLibrarySource.kind === 'activity_draft' ? activeSaveToLibrarySource.draft.id : activeSaveToLibrarySource.map.id}:${activeSaveToLibrarySource.hall.id}`}
          variant="inline"
          source={activeSaveToLibrarySource}
          teamTemplates={templates}
          disabled={baseBlocked}
          onSubmit={onSaveActivityMapToLibrary!}
          onLoadDraftFile={onLoadDraftFile}
          onRefreshTemplates={onRetry}
          onSubmittingChange={handleSaveModeSubmittingChange}
          onClose={() => setSaveToLibrarySession(undefined)}
        />}
        <div hidden={Boolean(activeSaveToLibrarySource)}>
        <div className="map-management-main-heading">
          <div>
            <p className="map-management-breadcrumb">{showUnassigned ? t('tabsAll') : [selectedVenue?.name, selectedHall?.name].filter(Boolean).join(' / ') || t('tabsAll')}</p>
            <h3>{showUnassigned ? t('mgmtUnassignedTemplates') : t('mgmtMapTemplates')} {!activityView && <span className="map-management-count">{displayedTemplates.length}</span>}</h3>
            {!activityView && !showUnassigned && selectedVenueDetails?.address?.trim() && <p className="map-management-heading-address">
              <MapPin size={12} aria-hidden="true" />{selectedVenueDetails.address.trim()}</p>}
          </div>
          <div className="map-management-actions map-ux-actions">
            {!activityView && canEdit && onImportTemplate && <button className="map-management-button map-management-import" type="button"
              disabled={mutationDisabled} title={t('mgmtImportTitle')}
              onClick={() => { if (!mutationDisabled) onImportTemplate(showUnassigned ? undefined : selectedHall); }}>
              <Upload size={15} aria-hidden="true" />{t('mgmtImportTemplate')}</button>}
            {canEdit && onCreateTemplate && (!activityView || selectedCatalogueHall) && <>
              <button className="map-management-button" type="button" disabled={mutationDisabled}
                onClick={() => void act(() => onCreateTemplate(showUnassigned ? undefined : selectedHall, 'image'))}><ImagePlus size={15} />{t('mgmtUploadBg')}</button>
              <button className="map-management-button is-primary" type="button" disabled={mutationDisabled}
                onClick={() => void act(() => onCreateTemplate(showUnassigned ? undefined : selectedHall, 'blank'))}><FilePlus2 size={15} />
                {activityView ? t('mgmtNewMapTemplate') : showUnassigned || !selectedHall ? t('mgmtNewUnassignedBlank') : t('mgmtNewBlankTemplate')}</button>
            </>}
            {activityView && selectedCatalogueHall && (canChooseActivityTemplate || canEdit && onDeleteTemplate) &&
              <button className="map-management-icon" type="button" aria-label={t('mgmtOpenTeamTemplatesAria')} title={t('mgmtPickFromTeamLibraryTitle')} disabled={blocked}
                onClick={() => openModal({ kind: 'pick-template', hall: selectedCatalogueHall })}><Plus size={17} /></button>}
          </div>
          <div className="map-ux-actions-extra" data-map-ux-slot="apply-preferences" />
        </div>
        {!showUnassigned && selectedHall && renderBackgroundLibrary?.(selectedHall, blocked, activityView, setAuxiliaryBusy)}
        {activityView && selectedHall ? (() => {
          const hallActivityUses = activityTabUses.filter(use => use.template.hallId === selectedHall.id);
          const needsLegacyFallback = Boolean(selectedConfiguration?.published
            && !hallActivityUses.some(use => use.eventDay === (activity?.day ?? null)));
          const legacyFallback = needsLegacyFallback && selectedConfiguration?.published ? (() => {
            const published = selectedConfiguration.published!;
            const legacyEditable = Boolean(canEditActivity && onEditActivityMap);
            return <article className="map-management-legacy-live-card" aria-label={t('mgmtLegacyMapAria', { name: published.name })}>
              <div className="map-management-legacy-live-head">
                <strong>{published.name}</strong>
                <div className="map-management-legacy-live-badges">
                  <span className="map-management-revision-label is-team">{t('mgmtLegacyMapBadge')}</span>
                  <span className="map-management-revision-label is-live">{t('mgmtLiveActiveOnDay', { dayLabel: currentDayLabel })}</span>
                </div>
              </div>
              <p className="map-management-legacy-live-note">
                {t('mgmtLegacyMapNote')}
              </p>
              {/* Same toolbar rhythm as template cards: icon tools left, 编辑 (or 查看地图 when read-only) anchored right. */}
              <div className="map-management-legacy-live-actions map-ux-actions map-card-toolbar">
                {onViewActivityMap && (legacyEditable
                  ? <button type="button" className="map-management-link" data-tool="icon" disabled={blocked}
                      aria-label={t('mgmtViewActivityMap')} title={t('mgmtViewActivityMap')}
                      onClick={() => void act(() => onViewActivityMap(published))}><Eye size={15} aria-hidden="true" /></button>
                  : <button type="button" className="map-management-link is-lead" data-tool="cta" disabled={blocked}
                      aria-label={t('mgmtViewActivityMap')} title={t('mgmtViewActivityMap')}
                      onClick={() => void act(() => onViewActivityMap(published))}>
                      <Eye size={14} aria-hidden="true" /><span className="map-card-cta-text">{t('mgmtViewMapShort')}</span></button>)}
                {canEdit && canEditActivity && onSaveActivityMapToLibrary && <button type="button" className="map-management-link" data-tool="icon"
                  disabled={activityMutationDisabled} aria-label={t('mgmtSaveToLibrary')} title={t('mgmtSaveToLibrary')} onClick={() => openSaveToLibrary({
                    kind: 'event_map', map: published, hall: selectedHall, venueName: selectedVenue?.name, dayLabel: currentDayLabel,
                  })}><Upload size={14} aria-hidden="true" /></button>}
                {canEditActivity && multiDayActivity && onSyncActivityMapDays && selectedConfiguration?.draft &&
                  <button type="button" className="map-management-link" data-tool="icon" disabled={activityMutationDisabled}
                    aria-label={t('mgmtSyncOtherDays')} title={t('mgmtSyncOtherDays')}
                    onClick={() => openModal({
                      kind: 'sync-days', template: selectedConfiguration.draft!, hall: selectedHall,
                      sourceDay: activity?.day ?? null, sourceDayNumber: activity?.dayNumber, publishedMap: published,
                    })}><Copy size={14} aria-hidden="true" /></button>}
                {canEditActivity && onUnapplyActivityMap && selectedHall &&
                  <InlineUnapplyMapButton
                    iconOnly
                    hall={selectedHall}
                    eventDay={activity?.day ?? null}
                    dayLabel={currentDayLabel}
                    mapName={published.name}
                    disabled={activityMutationDisabled}
                    onUnapply={onUnapplyActivityMap}
                    onBusyChange={setAuxiliaryBusy}
                  />}
                {legacyEditable && <button type="button" className="map-management-link is-lead" data-tool="cta"
                  disabled={activityMutationDisabled} aria-label={t('mgmtEditActivityMap')} title={t('mgmtEditActivityMap')}
                  onClick={() => void act(() => onEditActivityMap!({
                    hall: selectedHall, eventDay: activity?.day ?? null,
                    draft: selectedConfiguration?.draft, published,
                  }))}><Pencil size={14} aria-hidden="true" /><span className="map-card-cta-text">{t('mgmtEditShort')}</span></button>}
              </div>
            </article>;
          })() : undefined;
          const extraChoices = activityMapTemplateChoices(templates, halls, selectedHall.id);
          const extraCount = extraChoices.unassigned.length + extraChoices.otherHalls.length;
          return <ActivityMapTemplateTabs key={selectedHall.id} hallId={selectedHall.id}
            currentDay={activity?.day ?? null} templates={templates} appliedTemplates={activityTabUses}
            loading={loading} disabled={blocked} legacyLiveFallback={legacyFallback}
            legacyFallbackCount={needsLegacyFallback ? 1 : 0}
            extraTemplatesSection={extraCount ? renderExtraTemplateChoices(selectedHall, extraChoices) : undefined}
            extraTemplatesCount={extraCount} onTabChange={() => setRemovalFeedback(null)} renderTemplate={renderTemplate} />;
        })()
          : displayedTemplates.length ? <div className="map-management-template-grid">{displayedTemplates.map(template => renderTemplate(template))}</div>
          : !loading && <div className="map-management-empty">
            <MapIcon size={28} /><strong>{showUnassigned ? t('mgmtEmptyNoUnassigned') : selectedHall ? t('mgmtEmptyNoHallTemplates')
              : !activityView && !shownVenues.length ? t('mgmtEmptyNoTeamVenues') : !activityView && selectedVenue ? t('mgmtEmptyNoVenueHalls') : t('mgmtEmptySelectHall')}</strong>
            {selectedHall && canEdit && !showUnassigned && <p>{onImportTemplate ? t('mgmtEmptyHallActionsWithImport') : t('mgmtEmptyHallActionsNoImport')}</p>}
            {!activityView && !showUnassigned && !selectedHall && <p>{!shownVenues.length
              ? t('mgmtEmptyNoVenuesGuide')
              : t('mgmtEmptyNoHallsGuide')}</p>}
            {!activityView && <div className="map-management-empty-actions">
              {!showUnassigned && !shownVenues.length && onCreateVenue && <button className="map-management-button is-primary" type="button" disabled={blocked}
                onClick={() => openModal({ kind: 'venue' })}><Plus size={15} aria-hidden="true" />{t('mgmtAddVenueAria')}</button>}
              {!showUnassigned && !selectedHall && selectedVenueDetails && onCreateHall && <button className="map-management-button is-primary" type="button" disabled={blocked}
                onClick={() => openModal({ kind: 'hall', venue: selectedVenueDetails })}><Plus size={15} aria-hidden="true" />{t('mgmtAddHall')}</button>}
              {!showUnassigned && selectedHall && canEdit && onCreateTemplate && <>
                <button className="map-management-button" type="button" disabled={mutationDisabled}
                  onClick={() => void act(() => onCreateTemplate(selectedHall, 'image'))}><ImagePlus size={15} aria-hidden="true" />{t('mgmtUploadBg')}</button>
                <button className="map-management-button is-primary" type="button" disabled={mutationDisabled}
                  onClick={() => void act(() => onCreateTemplate(selectedHall, 'blank'))}><FilePlus2 size={15} aria-hidden="true" />{t('mgmtNewBlankTemplate')}</button>
              </>}
              {canEdit && onImportTemplate && <button className="map-management-button" type="button" disabled={mutationDisabled}
                onClick={() => { if (!mutationDisabled) onImportTemplate(showUnassigned ? undefined : selectedHall); }}>
                <Upload size={15} aria-hidden="true" />{t('mgmtImportTemplate')}</button>}
            </div>}
          </div>}
        </div>
      </main>
    </div>
    {modal && <Dialog title={confirmation?.title ?? (modal.kind === 'venue-chat' ? t('mgmtVenueChat')
      : modal.kind === 'pick-venue' ? t('dlgPickVenueTitle') : modal.kind === 'pick-hall' ? t('dlgPickHallTitle') : modal.kind === 'pick-template' ? t('dlgPickTemplateTitle')
      : modal.kind === 'venue' ? modal.venue ? t('dlgEditVenueTitle') : t('mgmtAddVenueAria')
      : modal.kind === 'hall' ? modal.hall ? t('dlgEditHallTitle') : t('mgmtAddHall') : modal.kind === 'preview' || modal.kind === 'apply' ? modal.template.file.name
      : modal.kind === 'assign-hall' ? (templateLocationOf(modal.template) ? t('dlgReassignHallTitle') : t('dlgAssignHallTitle'))
      : modal.kind === 'sync-days' ? t('dlgSyncDaysTitle') : t('dlgConfirmActionTitle'))}
      subtitle={modal.kind === 'venue-chat' ? [venueChatEditor?.dayLabel, modal.venue.name].filter(Boolean).join(' · ')
        : modal.kind === 'assign-hall' ? modal.template.file.name
        : modal.kind === 'sync-days' ? [modal.hall.name, mapsEventDayLabel(t, modal.sourceDayNumber, modal.sourceDay)].filter(Boolean).join(' · ')
        : modal.kind === 'hall' || modal.kind === 'pick-hall' ? modal.venue.name : modal.kind === 'pick-template' ? modal.hall.name : modal.kind === 'apply'
          ? [shownVenues.find(venue => venue.id === modal.hall.venue_id)?.name, modal.hall.name, t('mgmtDayShort', { dayNumber: modal.dayNumber }), modal.day].filter(Boolean).join(' / ')
          : modal.kind === 'preview' ? modal.template.location ? `${modal.template.location.venueName} / ${modal.template.location.hallName}` : t('mgmtUnassignedTemplates') : undefined}
      blocked={blocked} onClose={closeModal}>
      {confirmation && <div className="map-management-confirmation">
        {modal.kind === 'remove-activity-hall' && activity?.day && activityDays.some(day =>
          day.date !== activity.day && associatedOn(modal.hall.id, day.date)) &&
          <fieldset disabled={blocked}><legend>{t('dlgRemoveScopeLegend')}</legend>
            <label><input type="radio" name="remove-hall-scope" checked={modal.eventDay !== null}
              onChange={() => setModal({ ...modal, eventDay: activity.day ?? null, taskCount: undefined })} />{t('dlgRemoveScopeDayOnly', { dayNumber: activity.dayNumber })}</label>
            <label><input type="radio" name="remove-hall-scope" checked={modal.eventDay === null}
              onChange={() => setModal({ ...modal, eventDay: null, taskCount: undefined })} />{t('dlgRemoveScopeAllDays')}</label>
          </fieldset>}
        <p>{confirmation.summary}</p>
        {modal.kind === 'remove-activity-hall' && activity && modal.eventDay === null && !confirmation.execute &&
          <p role="alert">{mapsRemovalGuardReason(t, locale, getActivityLocationRemovalGuard('hall', activity.removalDirectory, modal.hall.id).reason, 'hall')}</p>}
        {localError}
        <div className="map-management-dialog-actions">
          <button className="map-management-button" type="button" disabled={blocked} onClick={closeModal}>{t('bgLibCancel')}</button>
          <button className="map-management-button map-management-danger is-danger" type="button" disabled={blocked || !confirmation.execute}
            onClick={submitConfirmation}>
            {pending ? t('mgmtProcessing') : confirmation.label}
          </button>
        </div>
      </div>}
      {modal.kind === 'venue-chat' && roomEditor}
      {modal.kind === 'pick-venue' && <div className="map-management-picker">
        {venues.length ? <div className="map-management-picker-options">{venues.map(venue => {
          const attached = attachedVenueIds.has(venue.id);
          return <CatalogueOption key={venue.id} name={venue.name} detail={attached ? t('dlgVenueAttached') : venue.address ?? undefined} icon={<Building2 size={16} />}
            action={attached ? undefined : <Plus size={15} />} disabled={activityMutationDisabled || attached}
            onSelect={() => void act(() => onAttachVenue!(venue), () => { chooseVenue(venue.id); setModal(undefined); })}
            deleteDisabled={blocked} deleteAction={onDeleteVenue ? { label: t('mgmtDeleteVenueAria', { name: venue.name }),
              onClick: () => openModal({ kind: 'delete-venue', venue, picker: modal }) } : undefined} />;
        })}</div> : <p className="map-management-muted">{t('dlgTeamVenuesEmpty')}</p>}
        {localError}
        {onCreateVenue && <div className="map-management-dialog-actions"><button type="button" className="map-management-button is-primary" disabled={activityMutationDisabled}
          onClick={() => openModal({ kind: 'venue', attachToActivity: true })}><Plus size={15} />{t('dlgCreateNewVenue')}</button></div>}
      </div>}
      {modal.kind === 'pick-hall' && <div className="map-management-picker">
        {multiDayActivity && <fieldset disabled={activityMutationDisabled}><legend>{t('dlgAttachScopeLegend')}</legend>
          <label><input type="radio" name="attach-hall-scope" checked={attachScope === 'current'}
            onChange={() => setAttachScope('current')} />{t('dlgAttachScopeCurrent')}</label>
          <label><input type="radio" name="attach-hall-scope" checked={attachScope === 'all'}
            onChange={() => setAttachScope('all')} />{t('dlgAttachScopeAll')}</label>
        </fieldset>}
        {hallChoices.length ? <div className="map-management-picker-options">{hallChoices.map(hall => {
          const attached = attachScope === 'all' ? activityDays.every(day => associatedOn(hall.id, day.date)) : attachedHallIds.has(hall.id);
          return <CatalogueOption key={hall.id} name={hall.name} detail={attached ? (attachScope === 'all' ? t('dlgHallAttachedAll') : t('dlgHallAttachedCurrent')) : undefined}
            action={attached ? undefined : <Plus size={15} />} disabled={activityMutationDisabled || attached}
            onSelect={() => void act(() => onAttachHall!(hall, attachScope), () => { chooseHall(hall.id); setModal(undefined); })}
            deleteDisabled={blocked} deleteAction={onDeleteHall ? { label: t('mgmtDeleteHallAria', { name: hall.name }),
              onClick: () => openModal({ kind: 'delete-hall', hall, picker: modal }) } : undefined} />;
        })}</div> : <p className="map-management-muted">{t('dlgVenueHallsEmpty')}</p>}
        {localError}
        {onCreateHall && <div className="map-management-dialog-actions"><button type="button" className="map-management-button is-primary" disabled={activityMutationDisabled}
          onClick={() => openModal({ kind: 'hall', venue: modal.venue, attachToActivity: true })}><Plus size={15} />{t('dlgCreateNewHall')}</button></div>}
      </div>}
      {modal.kind === 'pick-template' && <div className="map-management-picker">
        {templateChoices.length ? <div className="map-management-picker-options">{templateChoices.map(template => {
          const applicable = canChooseActivityTemplate && availableTeamTemplateIds.has(template.id);
          const copyLabel = selectedConfiguration?.published ? t('dlgClickCopyReplace') : t('dlgClickCopyApply');
          return <CatalogueOption key={templateKey(template)} name={template.file.name}
            detail={applicable ? `${mapsTeamTemplateLabel(t, template.revision)} · ${copyLabel}` : mapsTeamTemplateLabel(t, template.revision)}
            icon={<MapIcon size={16} />} action={applicable ? <ArrowRight size={15} /> : <Eye size={15} />} disabled={blocked}
            onSelect={() => applicable ? previewActivityTemplate(template, modal.hall) : openModal({ kind: 'preview', template })}
            deleteDisabled={mutationDisabled} deleteAction={canEdit && onDeleteTemplate ? { label: t('mgmtDeleteTeamTemplateAria', { name: template.file.name }),
              onClick: () => openModal({ kind: 'delete-template', template, picker: modal }) } : undefined} />;
        })}</div> : <p className="map-management-muted">{pickTemplateChoices && (pickTemplateChoices.unassigned.length || pickTemplateChoices.otherHalls.length)
          ? t('dlgHallNoOwnTemplatesExtra') : t('dlgHallNoTemplates')}</p>}
        {pickTemplateChoices && renderExtraTemplateChoices(modal.hall, pickTemplateChoices, modal)}
        {localError}
      </div>}
      {modal.kind === 'assign-hall' && (() => {
        const current = templateLocationOf(modal.template);
        const unchanged = Boolean(current && assignLocation && current.hallId === assignLocation.hallId);
        return <div className="map-management-assign">
          <p className="map-management-picker-note">{current
            ? t('dlgReassignIntro', { venue: current.venueName, hall: current.hallName })
            : t('dlgAssignIntro')}</p>
          <Suspense fallback={<p className="map-management-muted" role="status">{t('dlgLoadingDirectory')}</p>}>
            <TemplateVenuePicker scope="map-management-assign" venues={venues} halls={halls} allowLocalVenue={false} cloudCatalogue
              value={assignLocation} onChange={setAssignLocation} disabled={blocked}
              onCreateVenue={onCreatePickerVenue} onCreateHall={onCreateHall} />
          </Suspense>
          {unchanged && <p className="map-management-extra-note">{t('dlgSameHallNote')}</p>}
          {localError}
          <div className="map-management-dialog-actions">
            <button className="map-management-button" type="button" disabled={blocked} onClick={closeModal}>{t('bgLibCancel')}</button>
            <button className="map-management-button is-primary" type="button"
              disabled={mutationDisabled || !assignLocation || unchanged || !onAssignTemplateHall} onClick={submitAssignHall}>
              {pending ? (current ? t('dlgChangingHall') : t('dlgAssigningHall')) : current ? t('dlgConfirmChange') : t('dlgConfirmAssign')}
            </button>
          </div>
        </div>;
      })()}
      {modal.kind === 'sync-days' && (() => {
        const sourceLabel = mapsEventDayLabel(t, modal.sourceDayNumber, modal.sourceDay);
        const sourceDayText = `${sourceLabel}${modal.sourceDay ? ` · ${formatShortEventDay(modal.sourceDay)}` : ''}`;
        return <div className="map-management-sync">
          <p className="map-management-picker-note">
            {t(syncViaTeamApply ? 'dlgSyncSourceIntroTeam' : 'dlgSyncSourceIntroActivity', { name: modal.template.file.name, sourceDay: sourceDayText })}
          </p>
          {syncTargets.length ? <fieldset className="map-management-day-checklist">
            <legend>{t('dlgSyncLegend')}</legend>
            {syncTargets.map(({ day, live, selectable }) => <label key={day.date} className="map-management-day-option" data-disabled={!selectable || undefined}>
              <input type="checkbox" disabled={blocked || !selectable} checked={selectable && syncDaySelection.includes(day.date)}
                onChange={event => {
                  const checked = event.currentTarget.checked;
                  setMultiDayConflicts(undefined);
                  setSyncDaySelection(current => checked ? [...new Set([...current, day.date])] : current.filter(date => date !== day.date));
                }} />
              <span className="map-management-day-option-label">{t('selectorDayNumbered', { dayNumber: day.number, day: formatShortEventDay(day.date) })}</span>
              <span className="map-management-day-state" data-state={live ? 'live' : 'empty'}>{live ? t('dlgDayStateLive') : t('dlgDayStateEmpty')}</span>
              <small className="map-management-day-option-note">{live
                ? t('dlgSyncNoteLive')
                : !associatedOn(modal.hall.id, day.date) ? t('dlgSyncNoteAttachAndApply') : t('dlgSyncNoteCopyApply')}</small>
            </label>)}
          </fieldset> : <p className="map-management-muted">{t('dlgNoOtherDays')}</p>}
          {multiDayConflicts?.length ? <MultiDayConflictList conflicts={multiDayConflicts} /> : null}
          {localError}
          <div className="map-management-dialog-actions">
            <button className="map-management-button" type="button" disabled={blocked} onClick={closeModal}>{t('bgLibCancel')}</button>
            <button className="map-management-button is-primary" type="button"
              disabled={activityMutationDisabled || !selectedSyncDays.length || !(syncViaTeamApply || onSyncActivityMapDays)} onClick={submitSyncDays}>
              {pending ? t('dlgSyncingDays') : selectedSyncDays.length ? t('dlgConfirmSyncCount', { count: selectedSyncDays.length }) : t('dlgConfirmSync')}
            </button>
          </div>
        </div>;
      })()}
      {modal.kind === 'venue' && <form className="map-management-form" onSubmit={submitVenue}>
        <label>{t('dlgVenueNameLabel')}<input autoFocus required maxLength={200} value={venueInput.name} disabled={blocked} onChange={event => setVenueInput({ ...venueInput, name: event.currentTarget.value })} placeholder={t('dlgVenueNamePlaceholder')} /></label>
        <label>{t('dlgVenueAddressLabel')}<input maxLength={300} value={venueInput.address} disabled={blocked} onChange={event => setVenueInput({ ...venueInput, address: event.currentTarget.value })} /></label>
        <label>{t('dlgVenueDescLabel')}<textarea rows={3} maxLength={2000} value={venueInput.description} disabled={blocked} onChange={event => setVenueInput({ ...venueInput, description: event.currentTarget.value })} /></label>
        {localError}<div className="map-management-dialog-actions"><button className="map-management-button" type="button" disabled={blocked} onClick={closeModal}>{t('bgLibCancel')}</button><button className="map-management-button is-primary" type="submit" disabled={blocked || !venueInput.name.trim()}>{pending ? t('dlgSaving') : modal.attachToActivity ? t('dlgCreateAndAttach') : t('dlgSaveVenue')}</button></div>
      </form>}
      {modal.kind === 'venue' && roomEditor && <section className="map-management-venue-chat">
        <h4>{t('mgmtVenueChat')}</h4>
        <p className="map-management-muted">{venueChatEditor?.dayLabel}</p>
        {roomEditor}
      </section>}
      {modal.kind === 'hall' && <form className="map-management-form" onSubmit={submitHall}>
        <label>{t('dlgHallNameLabel')}<input autoFocus required maxLength={200} value={hallName} disabled={blocked} onChange={event => setHallName(event.currentTarget.value)} placeholder={t('dlgHallNamePlaceholder')} /></label>
        {localError}<div className="map-management-dialog-actions"><button className="map-management-button" type="button" disabled={blocked} onClick={closeModal}>{t('bgLibCancel')}</button><button className="map-management-button is-primary" type="submit" disabled={blocked || !hallName.trim()}>{pending ? t('dlgSaving') : modal.attachToActivity ? t('dlgCreateAndAttach') : t('dlgSaveHall')}</button></div>
      </form>}
      {(modal.kind === 'preview' || modal.kind === 'apply') && <>
        <LazyMapGeometryPreview draft={modal.template} large onLoadDraftFile={onLoadDraftFile} />
        <div className="map-management-preview-meta">
          <span>{t('mgmtBoothCount', { count: draftBoothCount(modal.template) })}</span>
          {previewLabels.map(label => <span key={label.text} className={label.tone ? `map-management-revision-label is-${label.tone}` : undefined}>{label.text}</span>)}
          <span>{modal.template.file.background ? t('dlgBgDimensions', { width: modal.template.file.background.width, height: modal.template.file.background.height }) : t('saveLibBgBlank')}</span>
        </div>
        {modal.kind === 'apply' && canEditActivity && applyOrigin && <div className="map-management-source-note" data-origin={applyOrigin}>
          {applyOrigin === 'other-hall'
            ? <p>{t('dlgOtherHallCopyNote', { source: hallLabelOf(modal.template.hallId) ?? t('dlgOtherHallFallback') })}</p>
            : <>
              <label className="map-management-check">
                <input type="checkbox" checked={assignUnassignedToHall} disabled={blocked || applyRoute === 'blocked'}
                  onChange={event => { setAssignUnassignedToHall(event.currentTarget.checked); setMultiDayConflicts(undefined); }} />
                <span>{t('dlgAssignUnassignedCheck', { hallName: modal.hall.name })}</span>
              </label>
              <small>{assignUnassignedToHall
                ? t('dlgAssignUnassignedMoveNote')
                : t('dlgAssignUnassignedCopyNote')}</small>
            </>}
          {applyRoute === 'blocked' && <p className="is-permission">{t('dlgCrossHallPermBlocked')}</p>}
        </div>}
        {modal.kind === 'apply' && canEditActivity && applyMultiDayPicker && (() => {
          const allSelected = selectedApplyDays.length === activityDays.length;
          const someSelected = selectedApplyDays.length > 0 && !allSelected;
          return <fieldset className="map-management-day-checklist">
            <legend>{t('dlgApplyDaysLegend')}</legend>
            <label className="map-management-day-option is-all">
              <input type="checkbox" checked={allSelected} disabled={blocked || applyRoute === 'blocked'}
                ref={input => { if (input) input.indeterminate = someSelected; }}
                onChange={() => { setMultiDayConflicts(undefined); setApplyDaySelection(allSelected ? [] : activityDays.map(day => day.date)); }} />
              <span className="map-management-day-option-label">{t('dlgApplyAllDays')}</span>
              <small className="map-management-day-option-note">{t('dlgApplyDaysFraction', { selected: selectedApplyDays.length, total: activityDays.length })}</small>
            </label>
            {activityDays.map(day => {
              const live = liveMapFor(modal.hall.id, day.date);
              return <label key={day.date} className="map-management-day-option" data-current={day.date === applyCurrentDate || undefined}>
                <input type="checkbox" checked={applyDaySelection.includes(day.date)} disabled={blocked || applyRoute === 'blocked'}
                  onChange={event => {
                    const checked = event.currentTarget.checked;
                    setMultiDayConflicts(undefined);
                    setApplyDaySelection(current => checked ? [...new Set([...current, day.date])] : current.filter(date => date !== day.date));
                  }} />
                <span className="map-management-day-option-label">{t('selectorDayNumbered', { dayNumber: day.number, day: formatShortEventDay(day.date) })}{day.date === applyCurrentDate ? t('dlgCurrentDaySuffix') : ''}</span>
                <span className="map-management-day-state" data-state={live ? 'live' : 'empty'}>{live ? t('dlgDayStateLiveCheck') : t('dlgDayStateEmpty')}</span>
                {!associatedOn(modal.hall.id, day.date) && <small>{t('dlgWillAttachHall')}</small>}
              </label>;
            })}
            {!selectedApplyDays.length && <small className="map-management-day-checklist-hint">{t('dlgSelectAtLeastOneDay')}</small>}
          </fieldset>;
        })()}
        {modal.kind === 'apply' && applyWithPreferencesActive && (
          <MapApplyPreferencesPanel
            template={modal.template}
            hall={modal.hall}
            selectedDays={applyMultiDayPicker ? selectedApplyDays : [{ date: modal.day, number: modal.dayNumber }]}
            uniformName={applyMapName}
            onUniformNameChange={setApplyMapName}
            uniformHyphenated={applyBoothHyphenated}
            onUniformHyphenatedChange={setApplyBoothHyphenated}
            perDayOverrides={applyDayOverrides}
            onPerDayOverridesChange={setApplyDayOverrides}
            disabled={activityMutationDisabled}
          />
        )}
        {modal.kind === 'apply' && canEditActivity && (applyRoute === 'multi' || applyRoute === 'prepare') && !applyEmpty && !applyDateChanged &&
          <p className="map-management-picker-note">{applyRoute === 'multi'
            ? t('dlgMultiApplyNote', { teamLabel: mapsTeamTemplateLabel(t, modal.template.revision), count: selectedApplyDays.length })
            : applyMap
              ? t('dlgPrepareReplaceNote')
              : t('dlgPrepareApplyNote')}</p>}
        {multiDayConflicts?.length ? <MultiDayConflictList conflicts={multiDayConflicts} /> : null}
        {modal.kind === 'apply' && canEditActivity && (applyRoute === 'single' || applyEmpty || applyDateChanged) && <p className="map-management-picker-note">
          {applyDateChanged ? t('dlgApplyDateChanged') : isApplied ? t('dlgApplyAlreadyApplied') : applyEmpty
            ? t('dlgApplyEmptyTemplate')
            : isActivityTemplateApply
              ? applyMap
                ? t('dlgApplyActivityReplaceNote', { draftLabel: mapsActivityIndependentLabel(t, modal.template.revision), dayNumber: modal.dayNumber })
                : t('dlgApplyActivityNewNote')
              : applyMap
                ? t('dlgApplyTeamReplaceNote', { teamLabel: mapsTeamTemplateLabel(t, modal.template.revision), dayNumber: modal.dayNumber })
                : t('dlgApplyTeamNewNote')}
        </p>}
        {checkingReplacement && <p className="map-management-replacement-status is-checking" role="status">
          <RefreshCw size={13} aria-hidden="true" />{t('dlgCheckingReplacement')}
        </p>}
        {replacementPreview && (replacementGate.conflicts.length
          ? <div className="map-management-replacement-status is-blocked" role="alert">
            <p>{t('dlgReplacementBlocked', { count: replacementGate.conflicts.length })}</p>
            <ul className="map-management-conflicts">{replacementGate.conflicts.map(code => <li key={code}>{code}</li>)}</ul>
          </div>
          : <p className="map-management-replacement-status is-clear" role="status">
            {t('dlgReplacementClear', { matched: replacementPreview.matched_count, total: replacementPreview.booth_count })}
          </p>)}
        {localError}
        <div className="map-management-dialog-actions">
          {previewDeleteTarget && <button className="map-management-button map-management-danger map-management-dialog-delete" type="button" disabled={blocked}
            aria-label={t('mgmtDeleteTeamTemplateAria', { name: previewDeleteTarget.file.name })}
            onClick={() => openModal({ kind: 'delete-template', template: previewDeleteTarget })}><Trash2 size={15} />{t('dlgDeleteTemplateButton')}</button>}
          <button className="map-management-button" type="button" disabled={blocked} onClick={closeModal}>{t('dlgClosePreview')}</button>
          {modal.kind === 'preview' && modal.activityDraft && canEdit && canEditActivity && onSaveActivityMapToLibrary && selectedHall &&
            <button className="map-management-button" type="button" disabled={blocked}
              onClick={() => {
                const draft = modal.template;
                setModal(undefined);
                openSaveToLibraryForActivityDraft(draft);
              }}><Upload size={15} />{t('mgmtSaveToLibrary')}</button>}
          {((modal.kind === 'preview' && modal.activityDraft) ||
            (modal.kind === 'apply' && applyEmpty && isActivityTemplateApply)) &&
            canEditActivity && (onEditActivityMap || onOpenActivityDraft) &&
            <button className="map-management-button is-primary" type="button" disabled={blocked}
              onClick={() => void act(() => {
                if (onEditActivityMap && selectedHall) return onEditActivityMap({
                  hall: selectedHall, eventDay: activity?.day ?? null,
                  draft: modal.template, published: selectedConfiguration?.published,
                });
                return onOpenActivityDraft?.(modal.template);
              }, () => setModal(undefined))}>
              <Pencil size={15} />{t('mgmtEditActivityMap')}
            </button>}
          {((modal.kind === 'preview' && !modal.activityDraft && canEdit && modal.editable !== false) ||
            (modal.kind === 'apply' && applyEmpty && canEdit && !isActivityTemplateApply)) &&
            <button className="map-management-button is-primary" type="button" disabled={blocked}
              onClick={() => void act(() => onEditTemplate(templates.find(row => row.id === modal.template.id) ?? modal.template), () => setModal(undefined))}>
              <Pencil size={15} />{t('mgmtEditTemplate')}
            </button>}
          {modal.kind === 'apply' && canEditActivity && !isApplied && !applyDateChanged && !applyEmpty && applyRoute === 'multi' &&
            <button type="button" className="map-management-button is-primary"
              disabled={activityMutationDisabled || !selectedApplyDays.length || (applyWithPreferencesActive ? !applyMapName.trim() : !onApplyTemplateMultiDay)}
              onClick={applyWithPreferencesActive ? submitApplyWithPreferences : submitMultiDayApply}>
              {pending ? t('dlgApplyingMultiDay')
                : selectedApplyDays.length === 1 ? t('dlgCopyApplyOneDay', { dayNumber: selectedApplyDays[0].number })
                  : t('dlgCopyApplyMultiDays', { count: selectedApplyDays.length })}
            </button>}
          {modal.kind === 'apply' && canEditActivity && !isApplied && !applyDateChanged && !applyEmpty && applyRoute === 'prepare' &&
            <button type="button" className="map-management-button is-primary"
              disabled={activityMutationDisabled || (applyWithPreferencesActive ? !applyMapName.trim() : (!onPrepareActivityTemplate || !onApplyTemplate))}
              onClick={applyWithPreferencesActive ? submitApplyWithPreferences : submitPreparedApply}>
              {pending ? t('dlgPreparingApply')
                : applyOrigin === 'other-hall' || !assignUnassignedToHall
                  ? (applyMap ? t('dlgPrepareCopyAndCheck') : t('dlgPrepareCopyAndApply'))
                  : (applyMap ? t('dlgPrepareBindAndCheck') : t('dlgPrepareBindAndApply'))}
            </button>}
          {modal.kind === 'apply' && canEditActivity && !isApplied && !applyDateChanged && !applyEmpty && applyRoute === 'single' && <>
            {replacing && replacementNeedsPinKey === replacementKey && onPinLegacyReplacement && !checkingReplacement && <button type="button" className="map-management-button"
              disabled={activityMutationDisabled} onClick={pinLegacyAndCheckReplacement}>{t('dlgPinLegacyAndCheck')}</button>}
            {replacing && replacementNeedsPinKey !== replacementKey && onPreviewReplacement && !checkingReplacement && <button type="button" className="map-management-button"
              disabled={activityMutationDisabled} onClick={checkReplacement}>{replacementPreview ? t('dlgRecheckMatch') : t('dlgCheckMatch')}</button>}
            {(onApplyTemplateWithPreferences || onApplyTemplate) && <button type="button"
              className={`map-management-button is-primary${replacing && replacementGate.allowed ? ' is-ready' : ''}`}
              disabled={activityMutationDisabled || !replacementGate.allowed || (applyWithPreferencesActive && !applyMapName.trim())}
              onClick={() => {
                if (!replacementGate.allowed || (replacing && !(applyMap && replacementPreview))) return;
                if (applyWithPreferencesActive) {
                  submitApplyWithPreferences();
                  return;
                }
                if (!onApplyTemplate) return;
                void act(() => onApplyTemplate(modal.template, modal.hall, replacing && applyMap && replacementPreview
                  ? { map: applyMap, preview: replacementPreview } : undefined), () => { resetReplacementCheck(); setModal(undefined); });
              }}>
              {pending && !checkingReplacement
                ? isActivityTemplateApply
                  ? (replacing ? t('dlgUpdating') : t('dlgApplying'))
                  : (replacing ? t('dlgReplacing') : t('dlgCopyingApplying'))
                : (isActivityTemplateApply ? mapsConfirmApplyLabel(t, replacing) : mapsConfirmCopyApplyLabel(t, replacing))}
            </button>}
          </>}
        </div>
      </>}
    </Dialog>}
    {pending && <span className="map-management-processing" role="status">{t('mgmtProcessing')}</span>}
  </section>;
}

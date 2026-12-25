import { useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from 'react';
import {
  Archive, ArrowDown, ArrowRight, ArrowUp, ArrowUpDown, Building2, CalendarDays, ChevronRight, Copy, Download, Eye, FolderOpen, Globe, Image as ImageIcon,
  Inbox, Layers3, ListChecks, Map as MapIcon, MapPin, MessageCircle, Pencil, Pin, Plus, RefreshCw, Tag, Trash2, Upload,
} from 'lucide-react';
import { evaluateActivityLocationRemovalClick, getActivityLocationRemovalGuard, type activityRemovalDirectory, type ActivityLocationRemoval } from '../lib/activity-map-venues.ts';
import { draftBoothCount, draftCellCount, type CloudMapDraft, type HallMapBackground } from '../lib/cloud-map-drafts.ts';
import { activityMapTemplateChoices, type EventMapHallConfiguration, type UnapplyActivityMapResult } from '../lib/map-management.ts';
import { computeReorderedIds, moveLocationId, type PerDayApplyOverride } from '../lib/map-lifecycle-preferences.ts';
import { buildActivityCrossDayMatrix } from '../lib/map-matrix-view.ts';
import { formatShortEventDay, hallAssociatedOnDay, summarizeHallMultiDayCoverage, type MultiDayActivitySyncResult, type MultiDayConflict,
  type MultiDayTeamApplyResult, type NumberedEventDay } from '../lib/map-multiday.ts';
import type { AppliedActivityMapTemplate } from '../lib/activity-map-template-selection.ts';
import { appliedUseOnDay, replacementCheckKey, replacementConfirmState } from '../lib/activity-map-template-ux.ts';
import { MapReplacementSourceMissingError, type EventMapRow, type HallRow, type MapReplacementPreview } from '../lib/event-maps.ts';
import type { MovedBoothReplacementDiff, ParsedTemplatePackageSummary } from '../lib/event-studio-preview.ts';
import { operationId } from '../lib/id.ts';
import type { SaveActivityMapToLibrarySource } from '../lib/map-library-decouple.ts';
import { partitionTeamVenues, readPinnedVenueIds, togglePinnedVenueId } from '../lib/team-venue-pins.ts';
import type { MapTemplateOrgPatch, MapTemplateOrgRecord } from '../lib/map-template-org.ts';
import type { Venue, VenueInput } from '../lib/venues.ts';
import {
  mapsActivityCopyApplyLabel, mapsActivityDraftLabel, mapsActivityIndependentLabel, mapsActivityUnsyncedLabel,
  mapsConfirmApplyLabel, mapsConfirmCopyApplyLabel, mapsEventDayLabel, mapsFormatCoverageLabel, mapsLiveMapLabel,
  mapsRemovalGuardReason, mapsRemovalPrompt, mapsTeamTemplateLabel, useMapsMessages, type MapsTranslator,
} from '../i18n/maps.ts';
import { MoreMenu, type MoreMenuItem } from '../ui/index.ts';
import ActivityMapTemplateTabs, { type ActivityTemplateRenderContext } from './ActivityMapTemplateTabs.tsx';
import { LazyMapGeometryPreview, MapGeometryPreview } from './MapGeometryPreview.tsx';
import TeamLibrarySaveModePanel, { type SaveActivityMapToLibraryRequest } from './TeamLibrarySaveModePanel.tsx';
import TemplateVenuePicker, { type TemplateLocation } from './TemplateVenuePicker.tsx';
import AddMapEntryMenu, { type AddMapEntryMenuProps } from './map-workbench/AddMapEntryMenu.tsx';
import MapApplyPreferencesPanel from './map-workbench/MapApplyPreferencesPanel.tsx';
import MapCrossDayMatrix, { renderMapDaySwitch } from './map-workbench/MapCrossDayMatrix.tsx';
import MapReplacementStatusCard from './map-workbench/MapReplacementStatusCard.tsx';
import {
  CatalogueOption,
  Dialog,
  RemovalFeedback,
  TemplateCard,
  type RevisionUpdate,
  type TemplateCardExtra,
} from './map-workbench/MapManagementPrimitives.tsx';
import SortableLocationRow from './map-workbench/SortableLocationRow.tsx';
import TeamVenueFilterBar, { TeamVenueList } from './map-workbench/TeamVenueFilterBar.tsx';
import MapTemplateSeriesView from './map-workbench/MapTemplateSeriesView.tsx';
import { BatchMoveHallDialog, OrgUndoToast, SetSeriesDialog } from './map-workbench/MapOrgDialogs.tsx';
import { useMapManagementOrg } from './map-workbench/useMapManagementOrg.ts';
import type { ApplyTemplateWithPreferencesInput, ApplyTemplateWithPreferencesResult } from './map-workbench/mapLifecycleActions.ts';
import './map-management.css';
import './map-template-ux-refine.css';
import './map-workbench/map-matrix-upgrade.css';

export { MapGeometryPreview };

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
  /** Keys the pinned venues on this device; falls back to `teamName`. */
  teamId?: string;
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
  onUnapplyActivityMap?: (hall: HallRow, eventDays: readonly (string | null)[],
    options?: { confirmUnmapTasks?: boolean; expectedTaskCount?: number }) => Promise<UnapplyActivityMapResult>;
  onReorderActivityLocations?: (input: { kind: 'venue' | 'hall'; orderedIds: readonly string[]; venueId?: string | null }) => Promise<void>;
  onPreviewReplacement?: (template: CloudMapDraft, map: EventMapRow, options?: { boothHyphenated?: boolean }) => Promise<MapReplacementPreview>;
  onLoadReplacementDiff?: (template: CloudMapDraft, map: EventMapRow, options?: { boothHyphenated?: boolean }, signal?: AbortSignal) => Promise<MovedBoothReplacementDiff[]>;
  lastParsedImport?: ParsedTemplatePackageSummary | null;
  onPinLegacyReplacement?: (template: CloudMapDraft) => Promise<void>;
  onViewActivityMap?: (map: EventMapRow) => void | Promise<void>;
  onEditActivityMap?: (target: { hall: HallRow; eventDay: string | null; draft?: CloudMapDraft; published?: EventMapRow }) => void | Promise<void>;
  onSaveActivityMapToLibrary?: (request: SaveActivityMapToLibraryRequest, onProgress: (stage: 'bridging_image' | 'saving') => void) => Promise<CloudMapDraft>;
  onLoadDraftFile?: (draft: CloudMapDraft, signal: AbortSignal) => Promise<CloudMapDraft>;
  onImportTemplate?: (selectedHall?: HallRow) => void;
  onImportTemplateFile?: (file: File, selectedHall?: HallRow) => void | Promise<void>;
  onAssignTemplateHall?: (template: CloudMapDraft, location: TemplateLocation) => Promise<CloudMapDraft>;
  onCreatePickerVenue?: (name: string) => Promise<Pick<Venue, 'id' | 'name'>>;
  onApplyTemplateMultiDay?: (template: CloudMapDraft, hall: HallRow, targetDays: readonly NumberedEventDay[],
    options?: { assignUnassignedToHall?: boolean }) => Promise<MultiDayTeamApplyResult>;
  onSyncActivityMapDays?: (sourceDraft: CloudMapDraft, hall: HallRow, targetDays: readonly NumberedEventDay[],
    sourceDay?: string | null) => Promise<MultiDayActivitySyncResult>;
  onPrepareActivityTemplate?: (template: CloudMapDraft, hall: HallRow, options?: { assignUnassignedToHall?: boolean }) => Promise<CloudMapDraft>;
  onOpenMarketplace?: (initialSearch?: string, hall?: HallRow) => void;
  /** The marketplace is a page of this workspace: the header tab reports the hall in view, the host renders the panel. */
  marketplaceActive?: boolean;
  onMarketplaceActiveChange?: (active: boolean, hall?: HallRow) => void;
  renderMarketplacePanel?: (onBusyChange: (busy: boolean) => void) => ReactNode;
  onOpenAiStudio?: (selectedHall?: HallRow, initialFile?: File) => void;
  /** Team owner / admin only; falls back to `canEdit` when omitted. */
  canPublishToMarketplace?: boolean;
  onPublishTemplateToMarketplace?: (template: CloudMapDraft) => void;
  publishedMarketplaceDraftIds?: ReadonlySet<string>;
  onExportTemplate?: (template: CloudMapDraft) => void | Promise<void>;
  hallBackgroundsByHallId?: Readonly<Record<string, readonly HallMapBackground[]>>;
  loadingHallBackgroundsId?: string | null;
  onEnsureHallBackgrounds?: (hall: HallRow) => void;
  onCreateTemplateFromBackground?: (hall: HallRow, bg: HallMapBackground) => void;
  /** Without these two, archiving only lasts for this session. */
  archivedDraftIds?: ReadonlySet<string>;
  onArchiveTemplate?: (template: CloudMapDraft, archived: boolean) => void | Promise<void>;
  pinnedDraftIds?: ReadonlySet<string>;
  onTogglePinTemplate?: (template: CloudMapDraft) => void | Promise<void>;
  onSetTemplateSeries?: (template: CloudMapDraft) => void;
  orgByDraftId?: Readonly<Record<string, MapTemplateOrgRecord | undefined>>;
  onUpdateTemplateOrg?: (draftIds: readonly string[], patch: MapTemplateOrgPatch) => Promise<void>;
  activeEventTemplateIds?: ReadonlySet<string>;
  batchOrganizeActive?: boolean;
  onToggleBatchOrganize?: () => void;
  onBusyChange?: (busy: boolean) => void;
  onDialogOpenChange?: (open: boolean) => void;
};

/** Where an activity apply source comes from when it is not already bound to the target hall. */
type ApplySourceOrigin = 'unassigned' | 'other-hall';
type PickerModal = { kind: 'pick-venue' } | { kind: 'pick-hall'; venue: VenueLabel } | { kind: 'pick-template'; hall: HallRow; targetDay?: string };
type ModalState = PickerModal
  | { kind: 'venue'; venue?: Venue; attachToActivity?: boolean }
  | { kind: 'venue-chat'; venue: VenueLabel }
  | { kind: 'hall'; venue: VenueLabel; hall?: HallRow; attachToActivity?: boolean }
  | { kind: 'preview'; template: CloudMapDraft; activityDraft?: boolean; editable?: boolean }
  | { kind: 'apply'; template: CloudMapDraft; hall: HallRow; day: string | null; dayNumber: number; sourceOrigin?: ApplySourceOrigin; initialDays?: readonly string[] }
  | { kind: 'assign-hall'; template: CloudMapDraft }
  | { kind: 'sync-days'; template: CloudMapDraft; hall: HallRow; sourceDay: string | null; sourceDayNumber?: number; publishedMap?: EventMapRow }
  | { kind: 'unapply'; hall: HallRow; draft: CloudMapDraft; dayNumber: number; day: string | null }
  | { kind: 'unapply-activity-map'; hall: HallRow; eventDay: string | null; dayLabel: string; mapName: string; activeTaskCount?: number }
  | { kind: 'bg-library'; hall: HallRow }
  | { kind: 'delete-template'; template: CloudMapDraft; picker?: PickerModal }
  | { kind: 'delete-venue'; venue: VenueLabel; picker?: PickerModal }
  | { kind: 'delete-hall'; hall: HallRow; picker?: PickerModal }
  | { kind: 'remove-activity-template'; template: CloudMapDraft }
  | { kind: 'remove-activity-venue'; venue: VenueLabel; taskCount?: number }
  | { kind: 'remove-activity-hall'; hall: HallRow; taskCount?: number; eventDay: string | null };

type Confirmation = { title: string; summary: string; label: string; execute?: () => Promise<void | ActivityLocationRemoval | UnapplyActivityMapResult> };

const blankVenue = { name: '', address: '', description: '' };
const TEMPLATE_DRAG_TYPE = 'application/x-sokubuy-template-id';
const templateKey = (template: CloudMapDraft) => `${template.id}:${template.revision}`;
const isLocalOnly = (template: CloudMapDraft) => 'localOnly' in template && Boolean(template.localOnly);
const foldName = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
/** Longest hall name found inside the template name. A tie, or a one-character name, is too ambiguous to suggest. */
function inferHallForTemplate(name: string, halls: readonly HallRow[]): HallRow | undefined {
  const target = foldName(name);
  const matches = halls.map(hall => ({ hall, key: foldName(hall.name) })).filter(({ key }) => key.length > 1 && target.includes(key))
    .sort((left, right) => right.key.length - left.key.length);
  return matches[0]?.key.length === matches[1]?.key.length ? undefined : matches[0].hall;
}
const hallStatus = (t: MapsTranslator, row?: MapManagementActivityHall) => row?.published ? t('mgmtHallStatusApplied') : row?.draft ? t('mgmtHallStatusDraft') : undefined;

export default function MapManagement({ teamId, teamName, venues, halls, templates, appliedActivityTemplates = [],
  activityMapDrafts = [], publishedActivityRevisions, activity, renderBackgroundLibrary, venueChatEditor, loading = false, busy = false, error,
  canEdit = false, canEditActivity = canEdit, activityOnly = false, initialTab = 'venues', onRetry, onCreateVenue, onEditVenue, onCreateHall, onEditHall,
  onAttachVenue, onAttachHall, onCreateTemplate, onEditTemplate, onDeleteVenue, onDeleteHall, onDeleteTemplate, onOpenActivityDraft, onApplyTemplate, onApplyTemplateWithPreferences, onUnapplyTemplate,
  onUnapplyActivityMap, onReorderActivityLocations,
  onRemoveActivityVenue, onRemoveActivityHall, onRemoveActivityTemplate, onPreviewReplacement, onLoadReplacementDiff, onPinLegacyReplacement, onViewActivityMap, onEditActivityMap, onSaveActivityMapToLibrary, onLoadDraftFile,
  onImportTemplateFile, onAssignTemplateHall, onCreatePickerVenue, onApplyTemplateMultiDay, onSyncActivityMapDays, onPrepareActivityTemplate,
  onOpenMarketplace, marketplaceActive = false, onMarketplaceActiveChange, renderMarketplacePanel, onOpenAiStudio, canPublishToMarketplace = canEdit, onPublishTemplateToMarketplace, publishedMarketplaceDraftIds, onExportTemplate,
  hallBackgroundsByHallId, loadingHallBackgroundsId, onEnsureHallBackgrounds, onCreateTemplateFromBackground, archivedDraftIds, onArchiveTemplate,
  pinnedDraftIds, onTogglePinTemplate, onSetTemplateSeries, orgByDraftId, onUpdateTemplateOrg, activeEventTemplateIds,
  batchOrganizeActive, onToggleBatchOrganize, onBusyChange, onDialogOpenChange }: MapManagementProps) {
  const { t, locale } = useMapsMessages();
  const errorMessage = (failure: unknown) => failure instanceof Error ? failure.message : t('mgmtActionError');
  const [tab, setTab] = useState(initialTab);
  const [venueId, setVenueId] = useState('');
  const [hallId, setHallId] = useState('');
  const [unassigned, setUnassigned] = useState(false);
  const venuePinKey = teamId ?? teamName;
  const [venueSearch, setVenueSearch] = useState('');
  const [pinnedVenueIds, setPinnedVenueIds] = useState<string[]>(() => readPinnedVenueIds(venuePinKey));
  const [pinnedGroupOpen, setPinnedGroupOpen] = useState(true);
  const [othersGroupOpen, setOthersGroupOpen] = useState(true);
  useEffect(() => { setPinnedVenueIds(readPinnedVenueIds(venuePinKey)); }, [venuePinKey]);
  const teamVenueGroups = useMemo(() => partitionTeamVenues({ venues, halls, templates, pinnedIds: pinnedVenueIds, query: venueSearch }),
    [venues, halls, templates, pinnedVenueIds, venueSearch]);
  const [modal, setModal] = useState<ModalState>();
  const [saveToLibrarySession, setSaveToLibrarySession] = useState<{ source: SaveActivityMapToLibrarySource; activityId?: string; eventDay: string | null; dayNumber?: number }>();
  const [venueInput, setVenueInput] = useState(blankVenue);
  const [attachScope, setAttachScope] = useState<'current' | 'all'>('current');
  const [hallName, setHallName] = useState('');
  const [replacementResult, setReplacementResult] = useState<{ key: string; preview: MapReplacementPreview }>();
  const [replacementMovedBooths, setReplacementMovedBooths] = useState<{ key: string; booths: MovedBoothReplacementDiff[] }>();
  const [replacementChecking, setReplacementChecking] = useState<string>();
  const [replacementNeedsPinKey, setReplacementNeedsPinKey] = useState<string>();
  const [removalFeedback, setRemovalFeedback] = useState<{ kind: 'venue' | 'hall'; id: string; reason: string } | null>(null);
  useEffect(() => {
    setRemovalFeedback(null);
    setModal(current => current?.kind === 'pick-hall' || current?.kind === 'remove-activity-hall' ||
      current?.kind === 'unapply-activity-map' || current?.kind === 'sync-days' || (current?.kind === 'hall' && current.attachToActivity) ? undefined : current);
  }, [activity?.id, activity?.day]);
  const [assignLocation, setAssignLocation] = useState<TemplateLocation | null>(null);
  const [applyDaySelection, setApplyDaySelection] = useState<readonly string[]>([]);
  const [assignUnassignedToHall, setAssignUnassignedToHall] = useState(true);
  const [applyMapName, setApplyMapName] = useState('');
  const [applyBoothHyphenated, setApplyBoothHyphenated] = useState(true);
  const [applyDayOverrides, setApplyDayOverrides] = useState<Record<string, PerDayApplyOverride | undefined>>({});
  const [applyHydratedDraft, setApplyHydratedDraft] = useState<{ key: string; draft: CloudMapDraft }>();
  const [dragLocation, setDragLocation] = useState<{ kind: 'venue' | 'hall'; fromIndex: number; overIndex: number } | null>(null);
  const [syncDaySelection, setSyncDaySelection] = useState<readonly string[]>([]);
  const [multiDayConflicts, setMultiDayConflicts] = useState<readonly MultiDayConflict[]>();
  const replacementRequest = useRef(0);
  const autoCheckedReplacement = useRef<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [inspectingFile, setInspectingFile] = useState<string>();
  const [showArchived, setShowArchived] = useState(false);
  const dragDepthRef = useRef(0);
  const [mainDropOver, setMainDropOver] = useState(false);
  const [dropHallId, setDropHallId] = useState<string>();
  const [auxiliaryPending, setAuxiliaryPending] = useState(false);
  const [saveModeSubmitting, setSaveModeSubmitting] = useState(false);
  const [actionError, setActionError] = useState('');
  const actionInFlight = useRef(false);
  const mounted = useRef(true);
  const venueAttempt = useRef<VenueInput | undefined>(undefined);
  const marketplaceOpen = Boolean(marketplaceActive && renderMarketplacePanel);
  const headerRef = useRef<HTMLElement>(null);
  // On a phone the hall toolbar sits far below the tabs, so opening the marketplace from there brings its top back into view.
  useEffect(() => { if (marketplaceOpen) headerRef.current?.scrollIntoView({ block: 'nearest' }); }, [marketplaceOpen]);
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
  const targetHall = showUnassigned ? undefined : selectedHall;
  const org = useMapManagementOrg({
    templates, venues, halls, venueSearch, hallKey: showUnassigned ? '__unassigned__' : (selectedHall?.id ?? ''),
    orgByDraftId, onUpdateTemplateOrg, onArchiveTemplate, onTogglePinTemplate, onAssignTemplateHall,
    archivedDraftIds, pinnedDraftIds, canEdit, act, t,
  });
  const effectiveArchivedIds = org.effectiveArchivedIds;
  const effectivePinnedIds = org.effectivePinnedIds;
  const effectiveBatchMode = batchOrganizeActive ?? org.batchMode;
  const effectiveActiveEventTemplateIds = useMemo(() => {
    const ids = new Set<string>(activeEventTemplateIds ?? []);
    for (const use of appliedActivityTemplates) ids.add(use.template.id);
    return ids;
  }, [activeEventTemplateIds, appliedActivityTemplates]);
  const viewTemplates = showUnassigned ? unassignedTemplates : templates.filter(template => selectedHall && template.hallId === selectedHall.id);
  const archivedInViewCount = viewTemplates.filter(template => effectiveArchivedIds.has(template.id)).length;
  const displayedTemplates = viewTemplates.filter(template => activityView || showArchived || !effectiveArchivedIds.has(template.id))
    .sort((left, right) => Number(effectivePinnedIds.has(right.id)) - Number(effectivePinnedIds.has(left.id)));
  // Templates can be dropped on any hall while sorting the inbox, so that view lists every hall instead of one venue's.
  const canDropTemplates = !activityView && canEdit && Boolean(onAssignTemplateHall);
  const hallRows = !showUnassigned ? venueHalls : canDropTemplates ? venues.flatMap(venue => halls.filter(hall => hall.venue_id === venue.id)) : [];
  const hallChoices = modal?.kind === 'pick-hall' ? halls.filter(hall => hall.venue_id === modal.venue.id) : [];
  const pickTemplateChoices = modal?.kind === 'pick-template' ? activityMapTemplateChoices(templates, halls, modal.hall.id) : undefined;
  const templateChoices = pickTemplateChoices?.matching ?? [];
  const activityDays: readonly NumberedEventDay[] = activity?.days ?? [];
  const multiDayActivity = activityDays.length > 1;
  const matrix = useMemo(() => activityView && multiDayActivity && activity ? buildActivityCrossDayMatrix({
    halls: activity.attachedHalls, days: activityDays, configurations: activity.allConfigurations ?? [],
    publishedMaps: activity.publishedMaps ?? [], contentHashes: activity.mapContentHashes,
  }) : undefined, [activityView, multiDayActivity, activity, activityDays]);
  const dayDisabled = blocked || Boolean(activity?.dayChangeDisabled) || !activity?.onDayChange;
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
  const applyTemplate = modal?.kind === 'apply' ? modal.template : undefined;
  const applyTemplateKey = applyTemplate ? `${applyTemplate.eventId ?? 'template'}:${templateKey(applyTemplate)}` : undefined;
  const resolvedApplyTemplate = applyTemplate && applyTemplateKey && applyHydratedDraft && applyHydratedDraft.key === applyTemplateKey
    ? applyHydratedDraft.draft : applyTemplate;
  useEffect(() => {
    if (!applyTemplate || !applyTemplateKey || !onLoadDraftFile || !applyTemplate.fileSummaryOnly
      || applyTemplate.file.cells.length > 0 || draftCellCount(applyTemplate) === 0 || applyHydratedDraft?.key === applyTemplateKey) return;
    const controller = new AbortController();
    void onLoadDraftFile(applyTemplate, controller.signal).then(full => {
      if (!controller.signal.aborted) setApplyHydratedDraft({ key: applyTemplateKey, draft: full });
    }).catch(() => {});
    return () => controller.abort();
  }, [applyTemplate, applyTemplateKey, onLoadDraftFile, applyHydratedDraft?.key]);
  // Replacing a live map always runs the booth-match preview; confirmation stays gated on zero blocked booths.
  const replacing = modal?.kind === 'apply' && applyRoute === 'single' && Boolean(applyMap) && canEditActivity && !isApplied && !applyDateChanged && !applyEmpty;
  const replacementKey = replacing && modal?.kind === 'apply' && applyMap
    ? `${replacementCheckKey(modal.template, applyMap.id)}${applyWithPreferencesActive ? `:${applyBoothHyphenated ? 'hyphen' : 'compact'}` : ''}`
    : undefined;
  const replacementPreview = replacementKey && replacementResult?.key === replacementKey ? replacementResult.preview : undefined;
  const replacementMoved = replacementKey && replacementMovedBooths?.key === replacementKey ? replacementMovedBooths.booths : undefined;
  const replacementGate = replacementConfirmState(replacing, replacementPreview);
  const loadReplacementDiffRef = useRef(onLoadReplacementDiff);
  loadReplacementDiffRef.current = onLoadReplacementDiff;
  useEffect(() => {
    const loader = loadReplacementDiffRef.current;
    if (!replacementKey || !applyMap || !resolvedApplyTemplate || !loader || !replacementPreview) return;
    if (replacementMovedBooths?.key === replacementKey) return;
    const controller = new AbortController();
    const previewOptions = applyWithPreferencesActive ? { boothHyphenated: applyBoothHyphenated } : undefined;
    void loader(resolvedApplyTemplate, applyMap, previewOptions, controller.signal)
      .then(booths => {
        if (!controller.signal.aborted) setReplacementMovedBooths({ key: replacementKey, booths });
      })
      .catch(() => { /* Moved booth preview is advisory. */ });
    return () => controller.abort();
  }, [replacementKey, applyMap, resolvedApplyTemplate, replacementPreview, applyWithPreferencesActive, applyBoothHyphenated, replacementMovedBooths?.key]);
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
    setSaveToLibrarySession({ source, activityId: activity?.id, eventDay: activity?.day ?? null, dayNumber: activity?.dayNumber });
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
  useEffect(() => {
    onDialogOpenChange?.(Boolean(modal || activeSaveToLibrarySource || org.seriesDialogTemplates || org.batchMoveIds));
    return () => onDialogOpenChange?.(false);
  }, [Boolean(modal || activeSaveToLibrarySource || org.seriesDialogTemplates || org.batchMoveIds), onDialogOpenChange]);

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
    setReplacementMovedBooths(undefined);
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
      setApplyDaySelection(next.initialDays ? [...next.initialDays] : defaultApplyDays(next.hall, next.day));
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

  /**
   * Runs the booth-match preview for the open apply modal; results for a closed or switched modal are discarded.
   * Read-only unless `pinLegacyFirst` is set, which first saves the missing source revision of an older template.
   */
  function checkReplacement(pinLegacyFirst = false) {
    if (modal?.kind !== 'apply' || !applyMap || !replacementKey || !onPreviewReplacement || (pinLegacyFirst && !onPinLegacyReplacement) || blocked || actionInFlight.current) return;
    const key = replacementKey, template = modal.template, map = applyMap;
    const previewOptions = applyWithPreferencesActive ? { boothHyphenated: applyBoothHyphenated } : undefined;
    const request = ++replacementRequest.current;
    const current = () => mounted.current && replacementRequest.current === request;
    setMultiDayConflicts(undefined);
    setReplacementResult(undefined);
    setReplacementChecking(key);
    setReplacementNeedsPinKey(undefined);
    void act(async () => {
      try {
        if (pinLegacyFirst) await onPinLegacyReplacement?.(template);
        const preview = await onPreviewReplacement(template, map, previewOptions);
        if (current()) setReplacementResult({ key, preview });
      } catch (failure) {
        if (!current()) return;
        if (!pinLegacyFirst && failure instanceof MapReplacementSourceMissingError && !template.eventId && onPinLegacyReplacement) {
          setReplacementNeedsPinKey(key);
          throw new Error(t('dlgLegacyUpgradeNeeded'));
        }
        throw failure;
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
  function handleTogglePinVenue(id: string) {
    setPinnedVenueIds(current => {
      const next = togglePinnedVenueId(venuePinKey, id, undefined, current);
      if (next.includes(id)) setPinnedGroupOpen(true);
      else setOthersGroupOpen(true);
      return next;
    });
  }
  /** Searching reopens collapsed groups so a match is never hidden behind a closed heading. */
  function changeVenueSearch(next: string) { setVenueSearch(next); if (next.trim()) { setPinnedGroupOpen(true); setOthersGroupOpen(true); } }
  function chooseHall(id: string) { setHallId(id); setUnassigned(false); setSaveToLibrarySession(undefined); setRemovalFeedback(null); }
  function chooseTab(next: 'venues' | 'activity') { setTab(next); setActionError(''); setSaveToLibrarySession(undefined); setRemovalFeedback(null); }
  function chooseDay(date: string) {
    if (!activity || blocked || activity.dayChangeDisabled || !activity.onDayChange || date === (activity.day ?? null)) return;
    setSaveToLibrarySession(undefined);
    setRemovalFeedback(null);
    activity.onDayChange(date);
  }

  /** Keep-one guard is evaluated only on click: blocked removals show a dismissible notice and never open the confirm dialog. */
  function requestActivityVenueRemoval(venue: VenueLabel) {
    if (!activity || blocked) return;
    const guard = getActivityLocationRemovalGuard('venue', activity.removalDirectory, venue.id);
    const verdict = evaluateActivityLocationRemovalClick('venue', activity.removalDirectory, venue.id);
    if (!guard.allowed || verdict.action === 'block') {
      const reason = mapsRemovalGuardReason(t, locale, verdict.action === 'block' ? verdict.reason : guard.reason, 'venue');
      // The row menu also works on rows that are not selected; the notice only shows under the selected one.
      if (selectedVenue?.id !== venue.id) chooseVenue(venue.id);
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
      if (selectedHall?.id !== hall.id) chooseHall(hall.id);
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

  /** One-step assignment for the suggested hall and for cards dropped on a hall row. The view stays put so more cards can follow. */
  function assignTemplateToHall(template: CloudMapDraft, hall: HallRow) {
    const venue = venues.find(row => row.id === hall.venue_id);
    if (!venue || !canAssignTemplate(template) || template.hallId === hall.id) return;
    void act(() => onAssignTemplateHall?.(template, { venueId: venue.id, venueName: venue.name, hallId: hall.id, hallName: hall.name }));
  }
  function canAssignTemplate(template: CloudMapDraft) {
    return canEdit && Boolean(onAssignTemplateHall) && template.revision > 0 && !template.eventId && !isLocalOnly(template);
  }
  function hallDropProps(hall: HallRow) {
    if (!canDropTemplates) return {};
    return {
      'data-template-drop': dropHallId === hall.id || undefined,
      onDragOver: (event: DragEvent<HTMLDivElement>) => {
        if (blocked || !event.dataTransfer.types.includes(TEMPLATE_DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        if (dropHallId !== hall.id) setDropHallId(hall.id);
      },
      onDragLeave: (event: DragEvent<HTMLDivElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropHallId(undefined);
      },
      onDrop: (event: DragEvent<HTMLDivElement>) => {
        setDropHallId(undefined);
        const template = templates.find(row => row.id === event.dataTransfer.getData(TEMPLATE_DRAG_TYPE));
        if (!template) return;
        event.preventDefault();
        assignTemplateToHall(template, hall);
      },
    };
  }

  function toggleArchive(template: CloudMapDraft, nextArchived: boolean): void | Promise<void> {
    return org.archiveDrafts([template.id], nextArchived);
  }

  function importMapFile(file: File) {
    if (!onImportTemplateFile) return;
    void act(async () => {
      setInspectingFile(file.name);
      try { await onImportTemplateFile(file, targetHall); }
      finally { if (mounted.current) setInspectingFile(undefined); }
    });
  }

  /** Whole-column file drop. Dragging a card by its thumbnail can also report `Files`, so card drags are ruled out by their own type. */
  const canAcceptFileDrop = !activityView && canEdit && !blocked && !activeSaveToLibrarySource && Boolean(onImportTemplateFile || onOpenAiStudio);
  const carriesFiles = (event: DragEvent<HTMLElement>) => canAcceptFileDrop
    && Array.from(event.dataTransfer.types).includes('Files') && !event.dataTransfer.types.includes(TEMPLATE_DRAG_TYPE);
  function resetFileDrag() { dragDepthRef.current = 0; setMainDropOver(false); }
  useEffect(() => {
    if (!canAcceptFileDrop) { dragDepthRef.current = 0; setMainDropOver(false); }
  }, [canAcceptFileDrop]);
  useEffect(() => {
    if (!mainDropOver) return;
    const clear = () => { dragDepthRef.current = 0; setMainDropOver(false); };
    window.addEventListener('dragend', clear);
    window.addEventListener('drop', clear);
    return () => { window.removeEventListener('dragend', clear); window.removeEventListener('drop', clear); };
  }, [mainDropOver]);
  function dropFile(event: DragEvent<HTMLElement>) {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (!file || blocked) return;
    if ((/\.(zip|json)$/i.test(file.name) || file.type === 'application/zip' || file.type === 'application/json') && onImportTemplateFile) importMapFile(file);
    else if ((/^image\/(png|jpeg|webp)$/.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name)) && onOpenAiStudio) onOpenAiStudio(targetHall, file);
    else setActionError(t('hallGlobalDropInvalid'));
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
        template, hall, targetDays, uniformName, uniformHyphenated: applyBoothHyphenated,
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

  function previewActivityTemplate(template: CloudMapDraft, hall: HallRow, targetDay?: string) {
    if (!activity) return;
    const targetEntry = targetDay ? activityDays.find(entry => entry.date === targetDay) : undefined;
    openModal({
      kind: 'apply', template, hall,
      day: targetEntry ? targetEntry.date : (activity.day ?? null),
      dayNumber: targetEntry ? targetEntry.number : activity.dayNumber,
      ...(targetEntry ? { initialDays: [targetEntry.date] } : {}),
    });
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
    openSaveToLibrary({ kind: 'activity_draft', draft, hall: selectedHall, venueName: selectedVenue?.name, eventDay, dayLabel });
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

  const toolbarMenu = (name: string, items: MoreMenuItem[]) => <MoreMenu ariaLabel={t('cardMoreMenuAria', { name })} items={items} disabled={blocked}
    scene="crisp" size="sm" variant="ghost" align="end" triggerClassName="size-[var(--mmx-tool,32px)] p-0" />;
  const toolbarCta = (label: string, shortLabel: string, icon: ReactNode, onClick: () => void) => <button className="map-management-link is-lead" type="button"
    data-tool="cta" disabled={blocked} aria-label={label} title={label} onClick={onClick}>{icon}<span className="map-card-cta-text">{shortLabel}</span></button>;

  /** ⋯ entries that every team-library card shares, in the team view and on the activity's 团队模板库 tab. */
  function teamLibraryItems(template: CloudMapDraft): MoreMenuItem[] {
    const saved = template.revision > 0 && !template.eventId;
    return [
      { id: 'publish-market', group: 'share', label: t(publishedMarketplaceDraftIds?.has(template.id) ? 'shareToMarketUpdateShort' : 'shareToMarketShort'),
        icon: <Globe size={15} />, hidden: !(canPublishToMarketplace && onPublishTemplateToMarketplace && saved && !isLocalOnly(template)),
        onSelect: () => onPublishTemplateToMarketplace?.(template) },
      { id: 'export-zip', group: 'share', label: t('cardExportZipAction'), icon: <Download size={15} />,
        hidden: !onExportTemplate || template.revision <= 0, onSelect: () => void act(() => onExportTemplate?.(template)) },
      { id: 'delete', group: 'danger', label: t('cardDeleteAction'), icon: <Trash2 size={15} />,
        hidden: !(canEdit && onDeleteTemplate && saved), onSelect: () => openModal({ kind: 'delete-template', template }) },
    ];
  }

  /** Primary button + ⋯ for the selected hall's live map: the hall bar, and the card for maps from before activity templates existed. */
  function renderLiveMapActions(published: EventMapRow, legacy: boolean) {
    if (!selectedHall) return null;
    const hall = selectedHall, eventDay = activity?.day ?? null, draft = selectedConfiguration?.draft;
    const view = onViewActivityMap ? () => void act(() => onViewActivityMap(published)) : undefined;
    const edit = canEditActivity && onEditActivityMap ? () => void act(() => onEditActivityMap({ hall, eventDay, draft, published })) : undefined;
    const editFirst = Boolean(edit && (legacy || !view));
    return <>
      {editFirst && edit ? toolbarCta(t('mgmtEditActivityMap'), t('cardEditAction'), <Pencil size={14} aria-hidden="true" />, edit)
        : view && toolbarCta(t('mgmtViewActivityMap'), t('mgmtViewMapShort'), <Eye size={14} aria-hidden="true" />, view)}
      {toolbarMenu(published.name, [
        { id: 'view-live', group: 'common', label: t('cardViewLiveMapAction'), icon: <Eye size={15} />, hidden: !view || !editFirst, onSelect: () => view?.() },
        { id: 'edit', group: 'common', label: t('mgmtEditActivityMap'), icon: <Pencil size={15} />, hidden: !edit || editFirst, onSelect: () => edit?.() },
        { id: 'sync-days', group: 'organize', label: t('cardSyncOtherDaysAction'), icon: <Copy size={15} />,
          hidden: !(legacy && canEditActivity && multiDayActivity && onSyncActivityMapDays && draft),
          onSelect: () => draft && openModal({ kind: 'sync-days', template: draft, hall, sourceDay: eventDay, sourceDayNumber: activity?.dayNumber, publishedMap: published }) },
        { id: 'save-to-library', group: 'share', label: t('saveToLibraryShort'), icon: <Upload size={15} />,
          hidden: !(canEdit && canEditActivity && onSaveActivityMapToLibrary),
          onSelect: () => draft && !legacy ? openSaveToLibraryForActivityDraft(draft)
            : openSaveToLibrary({ kind: 'event_map', map: published, hall, venueName: selectedVenue?.name, dayLabel: currentDayLabel }) },
        { id: 'remove-from-activity', group: 'danger', label: t('cardRemoveFromActivityAction'), icon: <Trash2 size={15} />,
          hidden: !(canEditActivity && onUnapplyActivityMap),
          onSelect: () => openModal({ kind: 'unapply-activity-map', hall, eventDay, dayLabel: currentDayLabel, mapName: published.name }) },
      ])}
    </>;
  }

  /** The ⋯ menu of a venue or hall row; `ids` is the visible order used for moving a row up or down. */
  function renderRowMenu(kind: 'venue' | 'hall', row: VenueLabel, ids: readonly string[], items: readonly MoreMenuItem[]) {
    const index = ids.indexOf(row.id), reorderable = kind === 'venue' ? canReorderVenues : canReorderHalls;
    const move = (step: -1 | 1) => reorderLocations(kind, moveLocationId(ids, row.id, step), kind === 'hall' ? selectedVenue?.id : null);
    return <MoreMenu ariaLabel={t(kind === 'venue' ? 'venueRowMoreAria' : 'hallRowMoreAria', { name: row.name })} disabled={blocked}
      size="xs" variant="ghost" scene="crisp" align="end" stopPropagation items={[...items,
        { id: 'move-up', group: 'organize', label: t('rowMoveUp'), icon: <ArrowUp size={15} />, hidden: !reorderable, disabled: index <= 0, onSelect: () => move(-1) },
        { id: 'move-down', group: 'organize', label: t('rowMoveDown'), icon: <ArrowDown size={15} />, hidden: !reorderable, disabled: index >= ids.length - 1, onSelect: () => move(1) },
      ]} />;
  }

  function renderVenueRowMenu(venue: VenueLabel, isPinned = false) {
    const details = venues.find(row => row.id === venue.id);
    return renderRowMenu('venue', venue, shownVenues.map(row => row.id), [
      { id: 'pin', group: 'common', label: t(isPinned ? 'rowUnpinVenue' : 'rowPinVenue'), icon: <Pin size={15} />, hidden: activityView,
        onSelect: () => handleTogglePinVenue(venue.id) },
      { id: 'rename', group: 'common', label: t('rowRenameVenue'), icon: <Pencil size={15} />, hidden: !details || !onEditVenue,
        onSelect: () => details && openModal({ kind: 'venue', venue: details }) },
      { id: 'chat', group: 'common', label: t('rowVenueChat'), icon: <MessageCircle size={15} />,
        hidden: !(activityView && canEditActivity && venueChatEditor?.venueIds.has(venue.id)), onSelect: () => openModal({ kind: 'venue-chat', venue }) },
      activityView
        ? { id: 'remove', group: 'danger', label: t('rowRemoveVenueActivity'), icon: <Trash2 size={15} />, hidden: !(canEditActivity && onRemoveActivityVenue),
          onSelect: () => requestActivityVenueRemoval(venue) }
        : { id: 'delete', group: 'danger', label: t('rowDeleteVenue'), icon: <Trash2 size={15} />, hidden: !onDeleteVenue,
          onSelect: () => openModal({ kind: 'delete-venue', venue }) },
    ]);
  }

  function renderHallRowMenu(hall: HallRow) {
    const venue = venues.find(row => row.id === hall.venue_id), details = halls.find(row => row.id === hall.id);
    return renderRowMenu('hall', hall, venueHalls.map(row => row.id), [
      { id: 'rename', group: 'common', label: t('rowRenameHall'), icon: <Pencil size={15} />, hidden: !venue || !details || !onEditHall,
        onSelect: () => venue && details && openModal({ kind: 'hall', venue, hall: details }) },
      activityView
        ? { id: 'remove', group: 'danger', label: t('rowRemoveHallActivity'), icon: <Trash2 size={15} />, hidden: !(canEditActivity && onRemoveActivityHall),
          onSelect: () => requestActivityHallRemoval(hall) }
        : { id: 'delete', group: 'danger', label: t('rowDeleteHall'), icon: <Trash2 size={15} />, hidden: !onDeleteHall,
          onSelect: () => openModal({ kind: 'delete-hall', hall }) },
    ]);
  }

  function renderTemplate(template: CloudMapDraft, uses: readonly AppliedActivityMapTemplate[] = [], context?: ActivityTemplateRenderContext) {
    const day = activity?.day ?? null;
    const appliedTab = activityView && context?.tab === 'applied';
    const isActivityDraft = Boolean(template.eventId);
    const teamTemplate = !activityView ? template : templates.find(row => row.id === template.id);
    const dayUse = appliedUseOnDay(uses, day);
    // Card thumbnail and 预览 stay strictly read-only so previewing never triggers addEventMapTemplate / replacement checks.
    const openPreview = () => openModal({
      kind: 'preview', template, activityDraft: isActivityDraft && activityView, editable: !appliedTab && !isActivityDraft,
    });

    if (!activityView) {
      const templateUnassigned = showUnassigned || !template.hallId || !hallIds.has(template.hallId);
      const assignable = canAssignTemplate(template);
      const needsHall = assignable && templateUnassigned;
      const inferred = needsHall ? inferHallForTemplate(template.file.name, halls) : undefined;
      const archived = effectiveArchivedIds.has(template.id), pinned = effectivePinnedIds.has(template.id);
      const canOrganizeTemplate = canEdit && template.revision > 0 && !isLocalOnly(template);
      const edit = () => void act(() => onEditTemplate(template));
      const openAssign = () => openModal({ kind: 'assign-hall', template });
      const assignIcon = <MapPin size={14} aria-hidden="true" />;
      const extras: TemplateCardExtra[] = !needsHall ? [] : [inferred
        ? { label: t('cardAssignInferredHall', { hall: inferred.name }), icon: assignIcon, variant: 'primary', onClick: () => assignTemplateToHall(template, inferred) }
        : { label: t('mgmtAssignToHall'), shortLabel: t('mgmtAssignHallShort'), icon: assignIcon, variant: 'primary', onClick: openAssign }];
      return <TemplateCard key={templateKey(template)} template={template} blocked={blocked} canEdit={canEdit} archived={archived} pinned={pinned}
        onPreview={openPreview} onEdit={edit} uses={publishedMarketplaceDraftIds?.has(template.id) ? t('mktPublishedBadge') : undefined}
        summary={mapsTeamTemplateLabel(t, template.revision)} extras={extras} onLoadDraftFile={onLoadDraftFile}
        draggable={assignable} onDragStart={event => {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData(TEMPLATE_DRAG_TYPE, template.id);
        }} onDragEnd={() => setDropHallId(undefined)}
        moreItems={[
          { id: 'pin', group: 'common', label: t(pinned ? 'cardUnpinAction' : 'cardPinAction'), icon: <Pin size={15} />, hidden: !canOrganizeTemplate && !onTogglePinTemplate,
            onSelect: () => void act(() => org.togglePinDraft(template)) },
          { id: 'series', group: 'common', label: t('cardSetSeriesAction'), icon: <Tag size={15} />, hidden: !canOrganizeTemplate && !onSetTemplateSeries,
            onSelect: () => { if (onSetTemplateSeries) onSetTemplateSeries(template); else { setActionError(''); org.setSeriesDialogTemplates([template]); } } },
          { id: 'edit', group: 'common', label: t('cardEditAction'), icon: <Pencil size={15} />, hidden: !needsHall, onSelect: edit },
          // Also offered next to a suggested hall, so a wrong suggestion can be overridden.
          { id: 'move-hall', group: 'organize', label: t(needsHall ? 'mgmtAssignToHall' : 'cardMoveHallAction'), icon: <MapPin size={15} />,
            hidden: !assignable || (needsHall && !inferred), onSelect: openAssign },
          { id: 'archive', group: 'organize', label: t(archived ? 'cardUnarchiveAction' : 'cardArchiveAction'), icon: <Archive size={15} />,
            hidden: !(canEdit && template.revision > 0 && !isLocalOnly(template)), onSelect: () => void act(() => toggleArchive(template, !archived)) },
          ...teamLibraryItems(template),
        ]} />;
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
      const editMap = !canEditActivityMap || !selectedHall ? undefined : () => {
        if (onEditActivityMap) {
          void act(() => onEditActivityMap({
            hall: selectedHall, eventDay: draftEventDay,
            draft: isActivityDraft ? template : undefined,
            published: cardPublishedMap,
          }));
        } else if (isActivityDraft && onOpenActivityDraft) {
          void act(() => onOpenActivityDraft(template));
        }
      };
      const savedDayDraft = isActivityDraft && template.eventId === activity?.id && template.hallId === selectedHall?.id &&
        selectedConfiguration?.draft?.id === template.id && selectedConfiguration.draft.revision === template.revision &&
        template.revision > 0 && draftCellCount(template) > 0 && !('localOnly' in template && template.localOnly);
      const canSyncDays = Boolean(
        canEditActivity && multiDayActivity && selectedHall && onCurrentDay && (cardPublishedMap || savedDayDraft) &&
        (onSyncActivityMapDays || (!isActivityDraft && onApplyTemplateMultiDay && availableTeamTemplateIds.has(template.id))),
      );
      const removable = canEditActivity && onUnapplyActivityMap && selectedHall && (cardPublishedMap || isActivityDraft)
        ? () => openModal({ kind: 'unapply-activity-map', hall: selectedHall, eventDay: draftEventDay, dayLabel: draftDayLabel,
          mapName: cardPublishedMap?.name ?? template.file.name })
        : !onUnapplyActivityMap && isActivityDraft && canEditActivity && onUnapplyTemplate && selectedHall && template.source &&
          selectedConfiguration?.draft?.id === template.id && !selectedConfiguration.published
          ? () => openModal({ kind: 'unapply', hall: selectedHall, draft: template, dayNumber: activity?.dayNumber ?? 1, day: activity?.day ?? null })
        : !onUnapplyActivityMap && !isActivityDraft && canEditActivity && onRemoveActivityTemplate && pendingTemplateIds.has(template.id) && !liveTemplateIds.has(template.id)
          ? () => openModal({ kind: 'remove-activity-template', template }) : undefined;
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
          ? { label: t('cardUpdateLiveAction'), icon: <RefreshCw size={14} aria-hidden="true" />,
            onClick: () => previewActivityTemplate(template, selectedHall) }
          : undefined,
      } : undefined;
      // Updating or applying takes the primary button when it is available; editing then moves into the menu.
      const editInMenu = Boolean(update?.primary || apply);
      return <TemplateCard key={templateKey(template)} template={template} blocked={blocked} canEdit={false}
        onPreview={openPreview} summary={summary}
        uses={usageDays.length ? usageDays.join(t('listSep')) : undefined} usesStale={hasUnsyncedActivityEdits}
        update={update} apply={apply} onLoadDraftFile={onLoadDraftFile}
        extras={editMap && !editInMenu ? [{ label: t('mgmtEditActivityMap'), shortLabel: t('cardEditAction'), lead: true,
          icon: <Pencil size={14} aria-hidden="true" />, onClick: editMap }] : undefined}
        moreItems={[
          { id: 'edit', group: 'common', label: t('mgmtEditActivityMap'), icon: <Pencil size={15} />, hidden: !editMap || !editInMenu, onSelect: () => editMap?.() },
          { id: 'view-live', group: 'common', label: t('cardViewLiveMapAction'), icon: <MapIcon size={15} />, hidden: !cardPublishedMap || !onViewActivityMap,
            onSelect: () => void act(() => cardPublishedMap && onViewActivityMap?.(cardPublishedMap)) },
          { id: 'preview', group: 'common', label: t('cardPreviewAction'), icon: <Eye size={15} />, onSelect: openPreview },
          { id: 'sync-days', group: 'organize', label: t('cardSyncOtherDaysAction'), icon: <Copy size={15} />, hidden: !canSyncDays,
            onSelect: () => selectedHall && openModal({ kind: 'sync-days', template, hall: selectedHall, sourceDay: draftEventDay,
              sourceDayNumber: draftDayNumber, publishedMap: cardPublishedMap }) },
          { id: 'save-to-library', group: 'share', label: t('saveToLibraryShort'), icon: <Upload size={15} />, hidden: !canSaveToLibrary,
            onSelect: () => {
              if (isActivityDraft) openSaveToLibraryForActivityDraft(template, draftEventDay, draftDayLabel);
              else if (cardPublishedMap) openSaveToLibraryForPublishedMap(cardPublishedMap, template, draftDayLabel);
            } },
          { id: 'remove-from-activity', group: 'danger', label: t('cardRemoveFromActivityAction'), icon: <Trash2 size={15} />, hidden: !removable,
            onSelect: () => removable?.() },
        ]} />;
    }

    // Activity view, 'all' tab — team library templates.
    const applicable = Boolean(selectedHall && canChooseActivityTemplate && template.hallId === selectedHall.id &&
      availableTeamTemplateIds.has(template.id));
    const openApply = () => { if (applicable && selectedHall) previewActivityTemplate(template, selectedHall); };
    const editTeam = canEdit && teamTemplate ? () => void act(() => onEditTemplate(teamTemplate)) : undefined;
    return <TemplateCard key={templateKey(template)} template={template} blocked={blocked} canEdit={canEdit} onPreview={openPreview} onEdit={editTeam}
      archived={effectiveArchivedIds.has(template.id)} summary={mapsTeamTemplateLabel(t, template.revision)}
      apply={applicable ? { label: mapsActivityCopyApplyLabel(t, Boolean(selectedConfiguration?.published)), shortLabel: t('mgmtApplyShort'), onClick: openApply } : undefined}
      singleRowActions={applicable} onLoadDraftFile={onLoadDraftFile}
      moreItems={[
        { id: 'edit', group: 'common', label: t('mgmtEditTemplate'), icon: <Pencil size={15} />, hidden: !editTeam || !applicable, onSelect: () => editTeam?.() },
        ...teamLibraryItems(template),
      ]} />;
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
      case 'unapply-activity-map': {
        // Without a count the server refuses while tasks still use the map; the dialog then shows that count and asks again.
        const { hall, eventDay, dayLabel, mapName, activeTaskCount } = modal;
        const options = activeTaskCount === undefined ? undefined : { confirmUnmapTasks: true, expectedTaskCount: activeTaskCount };
        return {
          title: t('unapplyDialogTitle'), label: t(options ? 'unapplyDialogConfirmUnmap' : 'unapplyDialogConfirm'),
          summary: activeTaskCount === undefined ? t('unapplyDialogSummary', { hall: hall.name, day: dayLabel, name: mapName })
            : t('unapplyDialogActiveTasksWarning', { count: activeTaskCount }),
          execute: canEditActivity && onUnapplyActivityMap ? () => onUnapplyActivityMap(hall, [eventDay], options) : undefined,
        };
      }
      case 'delete-template':
        return {
          title: t('dlgDeleteTemplateTitle'), label: t('dlgConfirmDeleteTeam'),
          summary: t(isLocalOnly(modal.template) ? 'dlgDeleteLocalTemplateBody' : 'dlgDeleteTeamTemplateBody', { name: modal.template.file.name }),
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
        if (result && 'unapplied' in result) {
          return !result.unapplied && current?.kind === 'unapply-activity-map' ? { ...current, activeTaskCount: result.activeTaskCount } : returnPicker;
        }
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
    if (modal.kind === 'preview' && !isActivityDraft && modal.editable !== false) return labels;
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

  /** Venue or hall row: sortable while the order can be changed, otherwise a plain button beside its ⋯ menu. */
  function renderLocationRow(kind: 'venue' | 'hall', row: VenueLabel, index: number, ids: readonly string[], selected: boolean, content: ReactNode,
    onSelect: () => void, menu: ReactNode, dropProps: ReturnType<typeof hallDropProps> = {}) {
    if (!(kind === 'venue' ? canReorderVenues : canReorderHalls)) return <div className="map-management-row-with-menu" key={row.id} {...dropProps}>
      <button className="map-management-row" type="button" aria-pressed={selected} disabled={blocked} onClick={onSelect}>{content}</button>{menu}
    </div>;
    const parentId = kind === 'hall' ? selectedVenue?.id ?? null : null;
    const drag = dragLocation?.kind === kind ? dragLocation : undefined;
    return <SortableLocationRow key={row.id} id={row.id} label={row.name} index={index} total={ids.length} selected={selected}
      disabled={activityMutationDisabled} dragging={drag?.fromIndex === index} trailingAction={menu} onSelect={onSelect}
      dropPosition={!drag || drag.overIndex !== index || drag.fromIndex === index ? null : drag.fromIndex > index ? 'before' : 'after'}
      onMoveUp={() => reorderLocations(kind, moveLocationId(ids, row.id, -1), parentId)}
      onMoveDown={() => reorderLocations(kind, moveLocationId(ids, row.id, 1), parentId)}
      onDragStart={event => handleLocationDragStart(kind, index, row.id, event)}
      onDragOver={event => handleLocationDragOver(kind, index, event)}
      onDrop={event => handleLocationDrop(kind, index, ids, parentId, event)}
      onDragEnd={() => setDragLocation(null)}>{content}</SortableLocationRow>;
  }

  /** Moves the page to a matrix cell's hall and day. */
  function focusMatrixCell(day: string, id: string) {
    const row = matrix?.rows.find(item => item.hallId === id);
    if (row) { setVenueId(row.venueId); chooseHall(id); chooseDay(day); }
    return row;
  }
  /** Same, for cell actions that need the hall itself; undefined when the cell cannot be acted on right now. */
  function openMatrixCell(day: string, id: string) {
    const hall = halls.find(item => item.id === id) ?? shownHalls.find(item => item.id === id);
    const row = hall && !blocked ? focusMatrixCell(day, id) : undefined;
    return hall && row ? { hall, row } : undefined;
  }

  const addMapProps: Omit<AddMapEntryMenuProps, 'variant'> = {
    activityView, canEdit, disabled: blocked, selectedHall: targetHall,
    onOpenMarketplace: onOpenMarketplace ? search => onOpenMarketplace(search, targetHall) : undefined,
    canChooseFromLibrary: Boolean(selectedCatalogueHall && canChooseActivityTemplate),
    hallBackgrounds: targetHall ? hallBackgroundsByHallId?.[targetHall.id] : undefined,
    loadingHallBackgrounds: Boolean(targetHall && loadingHallBackgroundsId === targetHall.id),
    onEnsureHallBackgrounds: targetHall && onEnsureHallBackgrounds ? () => onEnsureHallBackgrounds(targetHall) : undefined,
    onPickFromTeamLibrary: selectedCatalogueHall ? () => openModal({ kind: 'pick-template', hall: selectedCatalogueHall }) : undefined,
    onUploadMapFile: canEdit && onImportTemplateFile ? importMapFile : undefined,
    onUploadBackgroundImage: canEdit && onOpenAiStudio ? file => onOpenAiStudio(targetHall, file) : undefined,
    onSelectExistingBackground: canEdit && targetHall && onCreateTemplateFromBackground ? bg => onCreateTemplateFromBackground(targetHall, bg) : undefined,
    onCreateBlank: canEdit && onCreateTemplate ? () => void act(() => onCreateTemplate(targetHall, 'blank')) : undefined,
  };

  return <section className="map-management" aria-labelledby={headingId} aria-busy={loading || pending || auxiliaryPending}>
    <header ref={headerRef} className="map-management-header">
      <div className="map-management-brand"><Layers3 size={21} aria-hidden="true" /><div><h2 id={headingId}>{activityView ? t('mgmtWorkspaceHeading') : t('mgmtTeamHeading')}</h2>
        <p>{activityView && activity ? activity.name : t('mgmtTeamBrand', { teamName })}</p>
      </div></div>
      {!marketplaceOpen && activityView && activity && (multiDayActivity
        ? renderMapDaySwitch({ days: activityDays, activeDay: activity.day, disabled: dayDisabled, onChange: chooseDay, t })
        : <span className="map-management-muted map-management-day-static">
        <CalendarDays size={14} aria-hidden="true" />{activity.day ? t('mgmtDayTitle', { dayNumber: activity.dayNumber, date: activity.day }) : `${t('mgmtDayShort', { dayNumber: activity.dayNumber })}${t('mgmtDayPendingSuffix')}`}
      </span>)}
      {((!activityOnly && activity) || renderMarketplacePanel) && <nav className="map-management-tabs" aria-label={t('mgmtTabsAria')}>
        {!activityOnly && activity ? <>
          <button type="button" aria-current={!marketplaceOpen && activeTab === 'venues' ? 'page' : undefined} disabled={blocked}
            onClick={() => { chooseTab('venues'); onMarketplaceActiveChange?.(false); }}><Building2 size={16} />{t('mgmtTabVenues')}</button>
          <button type="button" aria-current={!marketplaceOpen && activeTab === 'activity' ? 'page' : undefined} disabled={blocked}
            onClick={() => { chooseTab('activity'); onMarketplaceActiveChange?.(false); }}><MapIcon size={16} />{t('mgmtTabActivity')}</button>
        </> : <button type="button" aria-current={!marketplaceOpen ? 'page' : undefined} disabled={blocked} onClick={() => onMarketplaceActiveChange?.(false)}>
          <MapIcon size={16} aria-hidden="true" />{activityView ? t('mgmtTabActivity') : t('mgmtTabTeamLibrary')}</button>}
        {renderMarketplacePanel && <button type="button" aria-current={marketplaceOpen ? 'page' : undefined} disabled={blocked}
          onClick={() => { if (!marketplaceOpen) { setSaveToLibrarySession(undefined); setRemovalFeedback(null); setActionError(''); onMarketplaceActiveChange?.(true, targetHall); } }}>
          <Globe size={16} aria-hidden="true" />{t('mktOpenButton')}</button>}
      </nav>}
    </header>
    {error && <div className="map-management-feedback"><p className="map-management-error" role="alert">{error}</p>{onRetry && <button className="map-management-link" type="button" disabled={blocked} onClick={() => void act(onRetry)}><RefreshCw size={14} />{t('mgmtRetryLoad')}</button>}</div>}
    {loading && !marketplaceOpen && <p className="map-management-feedback map-management-muted" role="status">{t('mgmtLoadingCatalog')}</p>}
    {!modal && !org.seriesDialogTemplates && !org.batchMoveIds && localError && <div className="map-management-feedback">{localError}</div>}
    {!marketplaceOpen && matrix && <MapCrossDayMatrix matrix={matrix} days={activityDays} activeHallId={selectedHall?.id}
      activeDay={activity?.day ?? activityDays[0].date} disabled={dayDisabled}
      onSelectCell={(day, id) => { if (!dayDisabled) focusMatrixCell(day, id); }}
      onQuickApplyCell={canEditActivity ? (day, id) => {
        const cell = openMatrixCell(day, id);
        if (cell) openModal({ kind: 'pick-template', hall: cell.hall, targetDay: day });
      } : undefined}
      onRevertCellToShared={canEditActivity ? (day, id) => {
        const cell = openMatrixCell(day, id);
        if (!cell) return;
        const { hall, row } = cell;
        const universalCell = row.cells.find(item => item.scope === 'universal');
        const universalConfig = universalCell
          ? activity?.allConfigurations?.find(cfg => cfg.hall.id === id && (cfg.eventDay ?? null) === universalCell.day)
          : undefined;
        const hasUnsyncedSharedDraft = Boolean(
          universalConfig?.draft && typeof universalConfig.publishedDraftRevision === 'number'
          && universalConfig.draft.revision > universalConfig.publishedDraftRevision,
        );
        const universalUse = universalCell
          ? appliedActivityTemplates.find(use => use.template.hallId === id && use.eventDay === universalCell.day && use.published)
          : undefined;
        if (hasUnsyncedSharedDraft && universalCell) {
          setActionError(t('mgmtUnsyncedDetail', { dayLabel: mapsEventDayLabel(t, universalCell.dayNumber, universalCell.day) }));
          return;
        }
        const sourceTemplate = (!hasUnsyncedSharedDraft ? universalConfig?.draft : undefined) ?? universalUse?.template;
        if (sourceTemplate && universalCell && (onSyncActivityMapDays || onApplyTemplateMultiDay)) {
          openModal({ kind: 'sync-days', template: sourceTemplate, hall, sourceDay: universalCell.day,
            sourceDayNumber: universalCell.dayNumber, publishedMap: liveMapFor(id, universalCell.day) });
          setSyncDaySelection([day]);
          return;
        }
        openModal({ kind: 'pick-template', hall, targetDay: day });
      } : undefined}
      onSetCellOverride={canEditActivity ? (day, id) => {
        const hall = openMatrixCell(day, id)?.hall;
        if (!hall) return;
        const liveMap = liveMapFor(id, day);
        const dayConfig = activity?.allConfigurations?.find(cfg => cfg.hall.id === id && (cfg.eventDay ?? null) === day);
        if (liveMap && onEditActivityMap) {
          void act(() => onEditActivityMap({ hall, eventDay: day, draft: dayConfig?.draft, published: liveMap }));
          return;
        }
        openModal({ kind: 'pick-template', hall, targetDay: day });
      } : undefined} />}
    {!marketplaceOpen && !canEdit && activeTab === 'venues' && !activityOnly && <p className="map-management-permission">{t('mgmtReadOnlyNote')}</p>}
    {marketplaceOpen ? renderMarketplacePanel?.(setAuxiliaryBusy) : <div className="map-management-columns">
      <aside className="map-management-column map-management-venues" aria-label={t('mgmtVenuesAria')}>
        <div className="map-management-column-heading">
          <h3>{t('selectorVenue')} <span>{shownVenues.length}</span></h3>
          <div className="map-management-heading-icons">
            {(activityView ? onAttachVenue : onCreateVenue) && <button className="map-management-icon" type="button" aria-label={activityView ? t('mgmtAddVenueToActivityAria') : t('mgmtAddVenueAria')} disabled={blocked}
              onClick={() => openModal({ kind: activityView ? 'pick-venue' : 'venue' })}><Plus size={17} /></button>}
          </div>
          <div className="map-ux-actions-extra" data-map-ux-slot="venue-order">
            {canReorderVenues && <span className="map-management-order-hint" title={t('mgmtDragVenueOrderTitle')}>
              <ArrowUpDown size={12} aria-hidden="true" /><span className="map-action-sr">{t('mgmtDragSortSr')}</span></span>}
          </div>
        </div>
        {!activityView && (showUnassigned || unassignedTemplates.length > 0) && <button type="button" className="map-management-unassigned is-inbox"
          aria-pressed={showUnassigned} aria-label={t('unassignedInboxAria', { count: unassignedTemplates.length })} disabled={blocked}
          onClick={() => { setUnassigned(true); setRemovalFeedback(null); }}>
          <Inbox size={15} aria-hidden="true" /><span>{t('unassignedInboxLabel')}</span><small>{unassignedTemplates.length}</small></button>}
        {!activityView ? shownVenues.length > 0 && <>
          <TeamVenueFilterBar query={venueSearch} onQueryChange={changeVenueSearch} totalCount={shownVenues.length}
            matchedCount={teamVenueGroups.pinned.length + teamVenueGroups.others.length} pinnedCount={teamVenueGroups.pinned.length} disabled={blocked} />
          <TeamVenueList groups={teamVenueGroups} halls={shownHalls} query={venueSearch} selectedId={showUnassigned ? undefined : selectedVenue?.id}
            disabled={blocked} pinnedOpen={pinnedGroupOpen} othersOpen={othersGroupOpen} onPinnedOpenChange={setPinnedGroupOpen}
            onOthersOpenChange={setOthersGroupOpen} onSelect={chooseVenue} onTogglePin={handleTogglePinVenue}
            renderRowActions={(venue, isPinned) => renderVenueRowMenu(venue, isPinned)}
            matchedTemplates={org.matchedTemplates}
            onSelectMatchedTemplate={match => {
              if (match.venueId && match.hallId) { setVenueId(match.venueId); chooseHall(match.hallId); }
              else { setUnassigned(true); setRemovalFeedback(null); }
              const full = templates.find(item => item.id === match.template.id);
              if (full && effectiveArchivedIds.has(full.id)) setShowArchived(true);
            }} />
        </> : <div className="map-management-navigation-list">{shownVenues.map((venue, index) => renderLocationRow('venue', venue, index,
          shownVenues.map(item => item.id), selectedVenue?.id === venue.id, <>
            <Building2 size={17} />
            <span><strong>{venue.name}</strong>
              <small className="map-management-count">{t('mgmtHallCount', { count: shownHalls.filter(hall => hall.venue_id === venue.id).length })}</small></span>
            <ChevronRight size={14} />
          </>, () => chooseVenue(venue.id), renderVenueRowMenu(venue)))}</div>}
        {!showUnassigned && venueFeedback && <RemovalFeedback id={venueRemovalHintId} reason={venueFeedback.reason} onDismiss={() => setRemovalFeedback(null)} />}
        {!shownVenues.length && !loading && <p className="map-management-empty-copy">{activityView ? t('mgmtEmptyActivityVenues') : onCreateVenue ? t('mgmtEmptyCreateVenueHint') : t('mgmtEmptyNoVenues')}</p>}
      </aside>
      <aside className="map-management-column map-management-halls" aria-label={t('mgmtHallsAria')}>
        <div className="map-management-column-heading">
          <h3>{t('selectorHall')} <span>{showUnassigned && !hallRows.length ? '—' : hallRows.length}</span></h3>
          <div className="map-management-heading-icons">
            {!showUnassigned && selectedVenueDetails && (activityView ? onAttachHall : onCreateHall) && <button className="map-management-icon" type="button"
              aria-label={activityView ? t('mgmtAddHallToActivityAria', { name: selectedVenueDetails.name }) : t('mgmtAddHallForVenueAria', { name: selectedVenueDetails.name })} disabled={blocked}
              onClick={() => openModal({ kind: activityView ? 'pick-hall' : 'hall', venue: selectedVenueDetails })}><Plus size={17} /></button>}
          </div>
          <div className="map-ux-actions-extra" data-map-ux-slot="hall-order">
            {canReorderHalls && <span className="map-management-order-hint" title={t('mgmtDragHallOrderTitle')}>
              <ArrowUpDown size={12} aria-hidden="true" /><span className="map-action-sr">{t('mgmtDragSortSr')}</span></span>}
          </div>
        </div>
        {showUnassigned ? <p className="map-management-empty-copy">{t(hallRows.length ? 'unassignedDragHint'
          : canDropTemplates ? 'mgmtUnassignedExplainCanEdit' : 'mgmtUnassignedExplainReadOnly')}</p>
          : <p className="map-management-column-subtitle">{selectedVenue?.name ?? t('mgmtPleaseSelectVenue')}</p>}
        <div className="map-management-navigation-list">{hallRows.map((hall, index) => {
          const configuration = activityView ? hallConfigurations.get(hall.id) : undefined;
          const status = dropHallId === hall.id ? t('rowDropAssignHint') : activityView ? hallStatus(t, configuration)
            : t('mgmtTemplateCount', { count: templates.filter(template => template.hallId === hall.id).length });
          const venueName = showUnassigned ? venues.find(venue => venue.id === hall.venue_id)?.name : undefined;
          const statusTone = configuration?.published ? 'published' : configuration?.draft ? 'draft' : undefined;
          const coverage = activityView && activity && multiDayActivity ? summarizeHallMultiDayCoverage({
            hallId: hall.id, days: activityDays, publishedMaps: activity.publishedMaps ?? [],
            configurations: activity.allConfigurations ?? [], contentHashes: activity.mapContentHashes,
          }) : undefined;
          const coverageLabel = coverage ? mapsFormatCoverageLabel(t, locale, coverage, activityDays) : '';
          return renderLocationRow('hall', hall, index, hallRows.map(item => item.id), targetHall?.id === hall.id, <>
            <span><strong>{hall.name}</strong>
              {(venueName || status || coverageLabel) && <span className="map-management-hall-badges">
                {venueName && <small className="map-management-count">{venueName}</small>}
                {status && <small className={activityView ? 'map-management-hall-status' : 'map-management-count'}
                  data-hall-status={statusTone}>{coverage && activity ? t('mgmtDayWithStatus', { dayNumber: activity.dayNumber, status }) : status}</small>}
                {coverageLabel && <span className="map-management-coverage-badge" data-coverage={coverage!.status}
                  title={t('mgmtCrossDayCoverageTitle', { label: coverageLabel })}>{coverageLabel}</span>}
              </span>}
            </span><ChevronRight size={14} />
          </>, () => { setVenueId(hall.venue_id); chooseHall(hall.id); }, renderHallRowMenu(hall), hallDropProps(hall));
        })}</div>
        {!showUnassigned && selectedVenue && !venueHalls.length && !loading && <p className="map-management-empty-copy">{t('mgmtEmptyVenueHalls')}</p>}
        {hallFeedback && <RemovalFeedback id={hallRemovalHintId} reason={hallFeedback.reason} onDismiss={() => setRemovalFeedback(null)} />}
      </aside>
      <main className="map-management-main" onDragEnter={event => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        dragDepthRef.current += 1;
        setMainDropOver(!blocked);
      }} onDragOver={event => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = blocked ? 'none' : 'copy';
      }} onDragLeave={() => {
        if (dragDepthRef.current > 0 && --dragDepthRef.current <= 0) resetFileDrag();
      }} onDropCapture={resetFileDrag} onDrop={dropFile}>
        {mainDropOver && <div className="map-management-drop-overlay" role="status"><Upload size={28} aria-hidden="true" />
          <strong>{t('hallGlobalDropTitle')}</strong><span>{t('hallGlobalDropHint')}</span></div>}
        {activeSaveToLibrarySource && <TeamLibrarySaveModePanel
          key={`${activeSaveToLibrarySource.kind}:${activeSaveToLibrarySource.kind === 'activity_draft' ? activeSaveToLibrarySource.draft.id : activeSaveToLibrarySource.map.id}:${activeSaveToLibrarySource.hall.id}`}
          variant="inline" source={activeSaveToLibrarySource} teamTemplates={templates} disabled={baseBlocked}
          onSubmit={onSaveActivityMapToLibrary!} onLoadDraftFile={onLoadDraftFile} onRefreshTemplates={onRetry}
          onSubmittingChange={handleSaveModeSubmittingChange} onClose={() => setSaveToLibrarySession(undefined)} />}
        <div hidden={Boolean(activeSaveToLibrarySource)}>
        <div className="map-management-main-heading">
          <div>
            <p className="map-management-breadcrumb">{showUnassigned ? t('tabsAll') : [selectedVenue?.name, selectedHall?.name].filter(Boolean).join(' / ') || t('tabsAll')}</p>
            <h3>{showUnassigned ? t('mgmtUnassignedTemplates') : t('mgmtMapTemplates')} {!activityView && <span className="map-management-count">{displayedTemplates.length}</span>}</h3>
            {!activityView && !showUnassigned && selectedVenueDetails?.address?.trim() && <p className="map-management-heading-address">
              <MapPin size={12} aria-hidden="true" />{selectedVenueDetails.address.trim()}</p>}
          </div>
          <div className="map-management-actions map-ux-actions">
            {!renderMarketplacePanel && onOpenMarketplace && <button className="map-management-button is-quiet" type="button" disabled={blocked}
              title={t('mktOpenButtonTitle')} onClick={() => onOpenMarketplace(targetHall?.name, targetHall)}><Globe size={15} aria-hidden="true" />{t('mktOpenButton')}</button>}
            <AddMapEntryMenu variant="popover" {...addMapProps} />
            <MoreMenu ariaLabel={t('hallMoreMenuAria')} variant="secondary" size="sm" scene="crisp" align="end" disabled={blocked} items={[
              { id: 'hall-bg-library', group: 'organize', label: t('hallBgLibraryMenu'), icon: <ImageIcon size={15} />, hidden: !targetHall || !renderBackgroundLibrary,
                onSelect: () => targetHall && openModal({ kind: 'bg-library', hall: targetHall }) },
              { id: 'batch-organize', group: 'organize', label: t('hallBatchOrganizeMenu'), icon: <ListChecks size={15} />, checked: effectiveBatchMode,
                hidden: activityView || !canEdit || showUnassigned || viewTemplates.length === 0,
                onSelect: () => { if (onToggleBatchOrganize) onToggleBatchOrganize(); else org.toggleBatchMode(); } },
              { id: 'show-archived', group: 'organize', icon: <Archive size={15} />, checked: showArchived, hidden: activityView,
                label: archivedInViewCount > 0 ? t('hallShowArchivedCount', { count: archivedInViewCount }) : t('hallShowArchivedMenu'),
                onSelect: () => setShowArchived(value => !value) },
            ]} />
          </div>
          <div className="map-ux-actions-extra" data-map-ux-slot="apply-preferences" />
        </div>
        {activityView && selectedHall ? (() => {
          const hallActivityUses = activityTabUses.filter(use => use.template.hallId === selectedHall.id);
          const legacyMap = hallActivityUses.some(use => use.eventDay === (activity?.day ?? null)) ? undefined : selectedConfiguration?.published;
          const legacyFallback = legacyMap && <article className="map-management-legacy-live-card" aria-label={t('mgmtLegacyMapAria', { name: legacyMap.name })}>
            <div className="map-management-legacy-live-head">
              <strong>{legacyMap.name}</strong>
              <div className="map-management-legacy-live-badges">
                <span className="map-management-revision-label is-team">{t('mgmtLegacyMapBadge')}</span>
                <span className="map-management-revision-label is-live">{t('mgmtLiveActiveOnDay', { dayLabel: currentDayLabel })}</span>
              </div>
            </div>
            <p className="map-management-legacy-live-note">{t('mgmtLegacyMapNote')}</p>
            <div className="map-management-legacy-live-actions map-ux-actions map-card-toolbar">{renderLiveMapActions(legacyMap, true)}</div>
          </article>;
          const extraChoices = activityMapTemplateChoices(templates, halls, selectedHall.id);
          const extraCount = extraChoices.unassigned.length + extraChoices.otherHalls.length;
          return <ActivityMapTemplateTabs key={selectedHall.id} hallId={selectedHall.id} currentDay={activity?.day ?? null} templates={templates} appliedTemplates={activityTabUses}
            loading={loading} disabled={blocked} legacyLiveFallback={legacyFallback} legacyFallbackCount={legacyMap ? 1 : 0}
            extraTemplatesSection={extraCount ? renderExtraTemplateChoices(selectedHall, extraChoices) : undefined} extraTemplatesCount={extraCount}
            onOpenMarketplace={canEdit && onOpenMarketplace ? () => onOpenMarketplace(selectedHall.name, selectedHall) : undefined}
            onCreateNewMap={canEdit && onOpenAiStudio ? () => onOpenAiStudio(selectedHall) : canEdit && onCreateTemplate ? () => void act(() => onCreateTemplate(selectedHall, 'blank')) : undefined}
            onTabChange={() => setRemovalFeedback(null)} renderTemplate={renderTemplate} />;
        })()
          : !activityView && !showUnassigned && viewTemplates.length > 0 ? (
            <MapTemplateSeriesView hallKey={selectedHall?.id ?? ''} templates={viewTemplates} orgByDraftId={org.effectiveOrgByDraftId} showArchived={showArchived} onShowArchivedChange={setShowArchived}
              batchMode={effectiveBatchMode} selectedIds={org.selectedIds} onToggleSelect={org.toggleSelect} onSelectAllActive={org.selectAllActive}
              onClearSelection={org.clearSelection} onExitBatch={onToggleBatchOrganize ?? org.exitBatch}
              onBatchSetSeries={ids => { setActionError(''); org.setSeriesDialogTemplates(viewTemplates.filter(item => ids.includes(item.id))); }}
              onBatchMoveHall={ids => { setActionError(''); org.setBatchMoveIds(ids); }} onBatchArchive={ids => void act(() => org.archiveDrafts(ids, true))}
              activeEventTemplateIds={effectiveActiveEventTemplateIds} onArchiveGroup={ids => void act(() => org.archiveDrafts(ids, true))}
              canEdit={canEdit} blocked={blocked} renderCard={template => renderTemplate(template)} />
          )
          : displayedTemplates.length ? <div className="map-management-template-grid">{displayedTemplates.map(template => renderTemplate(template))}</div>
          : !loading && <div className="map-management-empty">
            <MapIcon size={28} /><strong>{showUnassigned ? t('mgmtEmptyNoUnassigned') : selectedHall ? t('mgmtEmptyNoHallTemplates')
              : !activityView && !shownVenues.length ? t('mgmtEmptyNoTeamVenues') : !activityView && selectedVenue ? t('mgmtEmptyNoVenueHalls') : t('mgmtEmptySelectHall')}</strong>
            {!activityView && !showUnassigned && !selectedHall && <>
              <p>{!shownVenues.length ? t('mgmtEmptyNoVenuesGuide') : t('mgmtEmptyNoHallsGuide')}</p>
              <div className="map-management-empty-actions">
                {!shownVenues.length && onCreateVenue && <button className="map-management-button is-primary" type="button" disabled={blocked}
                  onClick={() => openModal({ kind: 'venue' })}><Plus size={15} aria-hidden="true" />{t('mgmtAddVenueAria')}</button>}
                {selectedVenueDetails && onCreateHall && <button className="map-management-button is-primary" type="button" disabled={blocked}
                  onClick={() => openModal({ kind: 'hall', venue: selectedVenueDetails })}><Plus size={15} aria-hidden="true" />{t('mgmtAddHall')}</button>}
              </div>
            </>}
            {!activityView && targetHall && <><p>{t('emptyHallTemplateValue')}</p><AddMapEntryMenu variant="inline" {...addMapProps} /></>}
            {!activityView && archivedInViewCount > 0 && <button className="map-management-link" type="button" onClick={() => setShowArchived(true)}>
              <Archive size={14} aria-hidden="true" />{t('hallShowArchivedCount', { count: archivedInViewCount })}</button>}
          </div>}
        </div>
      </main>
    </div>}
    <SetSeriesDialog open={Boolean(org.seriesDialogTemplates?.length)} templates={org.seriesDialogTemplates ?? []}
      initialSeries={org.initialSeriesForDialog} blocked={blocked} error={actionError} onSave={org.saveSeriesForDialog}
      onClose={() => { setActionError(''); org.setSeriesDialogTemplates(null); }} />
    <BatchMoveHallDialog open={Boolean(org.batchMoveIds?.length)} scope={teamId ? `team:${teamId}` : 'map-org-batch-move'}
      count={org.batchMoveIds?.length ?? 0} venues={venues} halls={halls} blocked={blocked} error={actionError}
      onCreateVenue={onCreatePickerVenue} onCreateHall={onCreateHall} onSubmit={org.submitBatchMoveHall}
      onClose={() => { setActionError(''); org.setBatchMoveIds(null); }} />
    {org.undoToast && <OrgUndoToast message={org.undoToast.message} onUndo={org.undoToast.undo} onDismiss={org.dismissUndoToast} />}
    {modal && <Dialog title={confirmation?.title ?? (modal.kind === 'venue-chat' ? t('mgmtVenueChat')
      : modal.kind === 'pick-venue' ? t('dlgPickVenueTitle') : modal.kind === 'pick-hall' ? t('dlgPickHallTitle') : modal.kind === 'pick-template' ? t('dlgPickTemplateTitle')
      : modal.kind === 'venue' ? modal.venue ? t('dlgEditVenueTitle') : t('mgmtAddVenueAria')
      : modal.kind === 'hall' ? modal.hall ? t('dlgEditHallTitle') : t('mgmtAddHall') : modal.kind === 'preview' || modal.kind === 'apply' ? modal.template.file.name
      : modal.kind === 'assign-hall' ? (templateLocationOf(modal.template) ? t('dlgReassignHallTitle') : t('dlgAssignHallTitle'))
      : modal.kind === 'sync-days' ? t('dlgSyncDaysTitle') : modal.kind === 'bg-library' ? t('hallBgLibraryMenu') : t('dlgConfirmActionTitle'))}
      subtitle={modal.kind === 'venue-chat' ? [venueChatEditor?.dayLabel, modal.venue.name].filter(Boolean).join(' · ')
        : modal.kind === 'assign-hall' ? modal.template.file.name
        : modal.kind === 'sync-days' ? [modal.hall.name, mapsEventDayLabel(t, modal.sourceDayNumber, modal.sourceDay)].filter(Boolean).join(' · ')
        : modal.kind === 'hall' || modal.kind === 'pick-hall' ? modal.venue.name : modal.kind === 'pick-template' || modal.kind === 'bg-library' ? modal.hall.name : modal.kind === 'apply'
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
          {modal.kind === 'delete-template' && canEdit && !effectiveArchivedIds.has(modal.template.id) && !isLocalOnly(modal.template) &&
            <button className="map-management-button" type="button" disabled={blocked} onClick={() => void act(() => toggleArchive(modal.template, true), closeModal)}>
              <Archive size={15} aria-hidden="true" />{t('cardSwitchToArchiveBtn')}</button>}
          <button className="map-management-button map-management-danger is-danger" type="button" disabled={blocked || !confirmation.execute}
            onClick={submitConfirmation}>{pending ? t('mgmtProcessing') : confirmation.label}</button>
        </div>
      </div>}
      {/* Creating from a background opens the full-screen editor, which stays inert behind an open modal dialog, so close this one. */}
      {modal.kind === 'bg-library' && <div onClick={event => {
        if ((event.target as Element).closest('button.hall-map-background-library-card')) setModal(undefined);
      }}>{renderBackgroundLibrary?.(modal.hall, blocked, activityView, setAuxiliaryBusy)}{localError}</div>}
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
            onSelect={() => applicable ? previewActivityTemplate(template, modal.hall, modal.targetDay) : openModal({ kind: 'preview', template })}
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
          <TemplateVenuePicker scope="map-management-assign" venues={venues} halls={halls} allowLocalVenue={false} cloudCatalogue
            value={assignLocation} onChange={setAssignLocation} disabled={blocked}
            onCreateVenue={onCreatePickerVenue} onCreateHall={onCreateHall} />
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
          <MapReplacementStatusCard multiDayConflicts={multiDayConflicts} />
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
        <LazyMapGeometryPreview draft={modal.kind === 'apply' && resolvedApplyTemplate ? resolvedApplyTemplate : modal.template} large onLoadDraftFile={onLoadDraftFile} />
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
          <MapApplyPreferencesPanel template={resolvedApplyTemplate ?? modal.template} hall={modal.hall} disabled={activityMutationDisabled}
            selectedDays={applyMultiDayPicker ? selectedApplyDays : [{ date: modal.day, number: modal.dayNumber }]}
            uniformName={applyMapName} onUniformNameChange={setApplyMapName}
            uniformHyphenated={applyBoothHyphenated} onUniformHyphenatedChange={setApplyBoothHyphenated}
            perDayOverrides={applyDayOverrides} onPerDayOverridesChange={setApplyDayOverrides} />
        )}
        {modal.kind === 'apply' && canEditActivity && (applyRoute === 'multi' || applyRoute === 'prepare') && !applyEmpty && !applyDateChanged &&
          <p className="map-management-picker-note">{applyRoute === 'multi'
            ? t('dlgMultiApplyNote', { teamLabel: mapsTeamTemplateLabel(t, modal.template.revision), count: selectedApplyDays.length })
            : applyMap
              ? t('dlgPrepareReplaceNote')
              : t('dlgPrepareApplyNote')}</p>}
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
        <MapReplacementStatusCard checking={checkingReplacement} preview={replacementPreview} multiDayConflicts={multiDayConflicts} movedBooths={replacementMoved} />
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
              disabled={activityMutationDisabled} onClick={() => checkReplacement(true)}>{t('dlgPinLegacyAndCheck')}</button>}
            {replacing && replacementNeedsPinKey !== replacementKey && onPreviewReplacement && !checkingReplacement && <button type="button" className="map-management-button"
              disabled={activityMutationDisabled} onClick={() => checkReplacement()}>{replacementPreview ? t('dlgRecheckMatch') : t('dlgCheckMatch')}</button>}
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
    {pending && <span className="map-management-processing" role="status">{inspectingFile ? `${t('dropTemplateInspect')} · ${inspectingFile}` : t('mgmtProcessing')}</span>}
  </section>;
}

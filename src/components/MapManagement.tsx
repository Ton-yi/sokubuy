import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRight, Building2, CalendarDays, ChevronRight, Eye, FilePlus2, FolderOpen, ImagePlus, LayoutGrid, Layers3, Map as MapIcon, MapPin, MessageCircle, Pencil, Plus, RefreshCw, Trash2, Upload, X } from 'lucide-react';
import { activityRemovalPrompt, getActivityLocationRemovalGuard, type activityRemovalDirectory, type ActivityLocationRemoval } from '../lib/activity-map-venues.ts';
import { draftBoothCount, draftCellCount, type CloudMapDraft } from '../lib/cloud-map-drafts.ts';
import { activityMapTemplateChoices } from '../lib/map-management.ts';
import type { AppliedActivityMapTemplate } from '../lib/activity-map-template-selection.ts';
import { activityCopyApplyLabel, activityDraftLabel, activityIndependentTemplateLabel, activityUnsyncedEditLabel,
  appliedUseOnDay, confirmApplyLabel, confirmCopyApplyLabel, eventDayLabel, liveMapLabel, replacementCheckKey,
  replacementConfirmState, teamTemplateLabel } from '../lib/activity-map-template-ux.ts';
import { MapReplacementSourceMissingError, type EventMapRow, type HallRow, type MapReplacementPreview } from '../lib/event-maps.ts';
import { operationId } from '../lib/id.ts';
import type { SaveActivityMapToLibrarySource } from '../lib/map-library-decouple.ts';
import type { Venue, VenueInput } from '../lib/venues.ts';
import ActivityMapTemplateTabs, { type ActivityTemplateRenderContext } from './ActivityMapTemplateTabs.tsx';
import { LazyMapGeometryPreview, MapGeometryPreview } from './MapGeometryPreview.tsx';
import TeamLibrarySaveModePanel, { type SaveActivityMapToLibraryRequest } from './TeamLibrarySaveModePanel.tsx';
import './map-management.css';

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
  venues: readonly VenueLabel[];
  attachedHalls: readonly HallRow[];
  removalDirectory: ReturnType<typeof activityRemovalDirectory>;
  halls: readonly MapManagementActivityHall[];
  publishedMaps?: readonly EventMapRow[];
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
  onAttachHall?: (hall: HallRow) => Promise<void>;
  onEditHall?: (hall: HallRow, name: string) => Promise<HallRow>;
  onCreateTemplate?: (hall: HallRow | undefined, kind: 'blank' | 'image') => void | Promise<void>;
  onEditTemplate: (template: CloudMapDraft) => void | Promise<void>;
  onDeleteVenue?: (venue: VenueLabel) => Promise<void>;
  onDeleteHall?: (hall: HallRow) => Promise<void>;
  onDeleteTemplate?: (template: CloudMapDraft) => Promise<void>;
  onRemoveActivityVenue?: (venue: VenueLabel, confirmedTaskCount?: number) => Promise<ActivityLocationRemoval>;
  onRemoveActivityHall?: (hall: HallRow, confirmedTaskCount?: number) => Promise<ActivityLocationRemoval>;
  onRemoveActivityTemplate?: (template: CloudMapDraft) => Promise<void>;
  onOpenActivityDraft?: (draft: CloudMapDraft) => void | Promise<void>;
  onApplyTemplate?: (template: CloudMapDraft, hall: HallRow, replacement?: { map: EventMapRow; preview: MapReplacementPreview }) => Promise<void>;
  onUnapplyTemplate?: (hall: HallRow) => Promise<void>;
  onPreviewReplacement?: (template: CloudMapDraft, map: EventMapRow) => Promise<MapReplacementPreview>;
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
  onBusyChange?: (busy: boolean) => void;
  onDialogOpenChange?: (open: boolean) => void;
};

type PickerModal = { kind: 'pick-venue' } | { kind: 'pick-hall'; venue: VenueLabel } | { kind: 'pick-template'; hall: HallRow };
type ModalState = PickerModal
  | { kind: 'venue'; venue?: Venue; attachToActivity?: boolean }
  | { kind: 'venue-chat'; venue: VenueLabel }
  | { kind: 'hall'; venue: VenueLabel; hall?: HallRow; attachToActivity?: boolean }
  | { kind: 'preview'; template: CloudMapDraft; activityDraft?: boolean; editable?: boolean }
  | { kind: 'apply'; template: CloudMapDraft; hall: HallRow; day: string | null; dayNumber: number }
  | { kind: 'unapply'; hall: HallRow; draft: CloudMapDraft; dayNumber: number; day: string | null }
  | { kind: 'delete-template'; template: CloudMapDraft; picker?: PickerModal }
  | { kind: 'delete-venue'; venue: VenueLabel; picker?: PickerModal }
  | { kind: 'delete-hall'; hall: HallRow; picker?: PickerModal }
  | { kind: 'remove-activity-template'; template: CloudMapDraft }
  | { kind: 'remove-activity-venue'; venue: VenueLabel; taskCount?: number }
  | { kind: 'remove-activity-hall'; hall: HallRow; taskCount?: number };

type Confirmation = { title: string; summary: string; label: string; execute?: () => Promise<void | ActivityLocationRemoval> };
type DeleteAction = { label: string; shortLabel?: string; onClick: () => void };

const blankVenue = { name: '', address: '', description: '' };
const errorMessage = (error: unknown) => error instanceof Error ? error.message : '操作结果暂未确认，请重试。';
const templateKey = (template: CloudMapDraft) => `${template.id}:${template.revision}`;
const hallStatus = (row?: MapManagementActivityHall) => row?.published ? '已套用' : row?.draft ? '待套用草稿' : undefined;

function Dialog({ title, subtitle, blocked, onClose, children }: {
  title: string; subtitle?: string; blocked: boolean; onClose: () => void; children: ReactNode;
}) {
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
      <button type="button" className="map-management-icon" aria-label="关闭弹窗" disabled={blocked} onClick={onClose}><X size={19} /></button>
    </div>
    {children}
  </dialog>;
}

function DeleteButton({ action, disabled, blockedReason, describedBy }: {
  action: DeleteAction; disabled: boolean; blockedReason?: string; describedBy?: string;
}) {
  return <button type="button" className="map-management-icon map-management-danger" disabled={disabled || Boolean(blockedReason)}
    aria-label={action.label} title={blockedReason ?? action.label} aria-describedby={blockedReason ? describedBy : undefined}
    onClick={action.onClick}><Trash2 size={14} /></button>;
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
type TemplateCardExtra = { label: string; icon?: ReactNode; onClick: () => void; variant?: 'link' | 'button' };

function TemplateCard({ template, blocked, canEdit, onPreview, onEdit, editLabel, deleteAction, apply, summary, uses, usesStale, update, extras, singleRowActions, onLoadDraftFile }: {
  template: CloudMapDraft; blocked: boolean; canEdit: boolean; onPreview: () => void; onEdit?: () => void; editLabel?: string;
  deleteAction?: DeleteAction;
  apply?: { label: string; onClick: () => void };
  summary?: string;
  uses?: string;
  usesStale?: boolean;
  update?: RevisionUpdate;
  extras?: readonly TemplateCardExtra[];
  singleRowActions?: boolean;
  onLoadDraftFile?: (draft: CloudMapDraft, signal: AbortSignal) => Promise<CloudMapDraft>;
}) {
  const compact = Boolean(singleRowActions && apply);
  return <article className={`map-management-template${update ? ' has-update' : ''}${update?.activitySync ? ' has-activity-sync' : ''}`}>
    {update && <div className={`map-management-template-update${update.activitySync ? ' is-activity-sync' : ''}`} role="status">
      <RefreshCw size={14} aria-hidden="true" />
      <span><strong>{update.heading}</strong><small>{update.detail}</small></span>
      {update.primary && <button type="button" className="map-management-button is-primary" disabled={blocked} onClick={update.primary.onClick}>
        {update.primary.icon}{update.primary.label}</button>}
    </div>}
    <button type="button" className="map-management-template-preview" disabled={blocked} onClick={onPreview} aria-label={`预览 ${template.file.name}`}>
      <LazyMapGeometryPreview draft={template} onLoadDraftFile={onLoadDraftFile} />
      <span className="map-management-template-copy"><strong>{template.file.name}</strong>
        <span className="map-management-template-meta">
          <span className="map-management-meta-chip"><LayoutGrid size={11} aria-hidden="true" />{draftBoothCount(template)} 个摊位</span>
          <span className="map-management-meta-chip is-revision">{summary ?? `修订 ${template.revision}`}</span>
        </span>
        {uses && <small className={`map-management-template-live${usesStale ? ' is-stale' : ''}`}>{uses}</small>}
      </span>
    </button>
    <div className={`map-management-template-actions${compact ? ' is-single-row' : ''}`}>
      {compact
        ? <button type="button" className="map-management-icon map-management-template-preview-icon" disabled={blocked}
            onClick={onPreview} aria-label={`预览 ${template.file.name}`} title="预览">
            <Eye size={14} aria-hidden="true" />
          </button>
        : <button type="button" className="map-management-link" disabled={blocked} onClick={onPreview}><Eye size={14} />预览</button>}
      {onEdit && canEdit && <button type="button" className="map-management-link is-edit" disabled={blocked} onClick={onEdit}>
        <Pencil size={13} aria-hidden="true" />{editLabel ?? '编辑模板'}{compact ? null : <ArrowRight size={13} />}
      </button>}
      {extras?.map(extra => extra.variant === 'button' ? <button key={extra.label} type="button" className="map-management-button" disabled={blocked} onClick={extra.onClick}>
        {extra.icon}{extra.label}</button>
        : <button key={extra.label} type="button" className="map-management-link" disabled={blocked} onClick={extra.onClick}>
          {extra.icon}{extra.label}</button>)}
      {deleteAction && <button type="button" className="map-management-link map-management-danger is-delete" disabled={blocked}
        aria-label={deleteAction.label} title={deleteAction.label} onClick={deleteAction.onClick}>
        <Trash2 size={14} aria-hidden="true" />{deleteAction.shortLabel ?? '删除'}
      </button>}
      {apply && <button type="button" className="map-management-button" disabled={blocked} onClick={apply.onClick}><ArrowRight size={14} />{apply.label}</button>}
    </div>
  </article>;
}

export default function MapManagement({ teamName, venues, halls, templates, appliedActivityTemplates = [],
  activityMapDrafts = [], publishedActivityRevisions, activity, renderBackgroundLibrary, venueChatEditor, loading = false, busy = false, error,
  canEdit = false, canEditActivity = canEdit, activityOnly = false, initialTab = 'venues', onRetry, onCreateVenue, onEditVenue, onCreateHall, onEditHall,
  onAttachVenue, onAttachHall, onCreateTemplate, onEditTemplate, onDeleteVenue, onDeleteHall, onDeleteTemplate, onOpenActivityDraft, onApplyTemplate, onUnapplyTemplate,
  onRemoveActivityVenue, onRemoveActivityHall, onRemoveActivityTemplate, onPreviewReplacement, onPinLegacyReplacement, onViewActivityMap, onEditActivityMap, onSaveActivityMapToLibrary, onLoadDraftFile,
  onBusyChange, onDialogOpenChange }: MapManagementProps) {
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
  const [hallName, setHallName] = useState('');
  const [replacementResult, setReplacementResult] = useState<{ key: string; preview: MapReplacementPreview }>();
  const [replacementChecking, setReplacementChecking] = useState<string>();
  const [replacementNeedsPinKey, setReplacementNeedsPinKey] = useState<string>();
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
  const shownHalls = activityView ? activity?.attachedHalls ?? [] : halls;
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
  const templateChoices = modal?.kind === 'pick-template' ? activityMapTemplateChoices(templates, halls, modal.hall.id).matching : [];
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
  // Replacing a live map always runs the booth-match preview; confirmation stays gated on zero blocked booths.
  const replacing = modal?.kind === 'apply' && Boolean(applyMap) && canEditActivity && !isApplied && !applyDateChanged && !applyEmpty;
  const replacementKey = replacing && modal?.kind === 'apply' && applyMap ? replacementCheckKey(modal.template, applyMap.id) : undefined;
  const replacementPreview = replacementKey && replacementResult?.key === replacementKey ? replacementResult.preview : undefined;
  const replacementGate = replacementConfirmState(replacing, replacementPreview);
  const checkingReplacement = Boolean(replacementKey && replacementChecking === replacementKey);
  const currentDayLabel = activity ? eventDayLabel(activity.dayNumber, null) : '';
  const chatVenue = modal?.kind === 'venue' || modal?.kind === 'venue-chat' ? modal.venue : undefined;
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
  function openModal(next: ModalState) {
    if (blocked) return;
    setActionError('');
    resetReplacementCheck();
    if (next.kind === 'venue') setVenueInput(next.venue ? { name: next.venue.name, address: next.venue.address ?? '', description: next.venue.description ?? '' } : blankVenue);
    if (next.kind === 'hall') setHallName(next.hall?.name ?? '');
    setModal(next);
  }
  function closeModal() { if (!blocked) { resetReplacementCheck(); setModal(returnPicker); setActionError(''); } }

  /** Runs the booth-match preview for the open apply modal. Strictly read-only; results for a closed or switched modal are discarded. */
  function checkReplacement() {
    if (modal?.kind !== 'apply' || !applyMap || !replacementKey || !onPreviewReplacement || blocked || actionInFlight.current) return;
    const key = replacementKey, template = modal.template, map = applyMap;
    const request = ++replacementRequest.current;
    const current = () => mounted.current && replacementRequest.current === request;
    setReplacementResult(undefined);
    setReplacementChecking(key);
    setReplacementNeedsPinKey(undefined);
    void act(async () => {
      try {
        const preview = await onPreviewReplacement(template, map);
        if (current()) setReplacementResult({ key, preview });
      } catch (failure) {
        if (current()) {
          if (failure instanceof MapReplacementSourceMissingError && !template.eventId && onPinLegacyReplacement) {
            setReplacementNeedsPinKey(key);
            throw new Error('当前数据库尚未完成解耦升级，核对摊位前需先将此模板加入本活动。');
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
    const request = ++replacementRequest.current;
    const current = () => mounted.current && replacementRequest.current === request;
    setReplacementResult(undefined);
    setReplacementChecking(key);
    setReplacementNeedsPinKey(undefined);
    void act(async () => {
      try {
        await onPinLegacyReplacement(template);
        const preview = await onPreviewReplacement(template, map);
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
  function chooseVenue(id: string) { setVenueId(id); setHallId(''); setUnassigned(false); setSaveToLibrarySession(undefined); }
  function chooseHall(id: string) { setHallId(id); setUnassigned(false); setSaveToLibrarySession(undefined); }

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
      if (modal.attachToActivity) await onAttachHall?.(hall);
      if (mounted.current) { setVenueId(venue.id); chooseHall(hall.id); setHallName(''); }
    }, () => setModal(undefined));
  }

  const localError = actionError && <p className="map-management-error" role="alert">{actionError}</p>;
  const mutationDisabled = blocked || !canEdit;
  const activityMutationDisabled = blocked || !canEditActivity;
  const venueRemovalGuard = activity && getActivityLocationRemovalGuard('venue', activity.removalDirectory, selectedVenue?.id);
  const hallRemovalGuard = activity && getActivityLocationRemovalGuard('hall', activity.removalDirectory, selectedHall?.id);
  const venueRemovalBlockedReason = activityView && selectedVenue && onRemoveActivityVenue && canEditActivity && venueRemovalGuard && !venueRemovalGuard.allowed
    ? venueRemovalGuard.reason : undefined;
  const hallRemovalBlockedReason = activityView && selectedHall && onRemoveActivityHall && canEditActivity && hallRemovalGuard && !hallRemovalGuard.allowed
    ? hallRemovalGuard.reason : undefined;

  const canChooseActivityTemplate = canEditActivity && Boolean(onApplyTemplate && (!selectedConfiguration?.published || onPreviewReplacement));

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
        ? { label: `从团队删除地图模板 ${template.file.name}`, shortLabel: '删除', onClick: () => openModal({ kind: 'delete-template', template }) }
        : undefined;
      return <TemplateCard key={templateKey(template)} template={template} blocked={blocked} canEdit={canEdit}
        onPreview={openPreview} onEdit={() => void act(() => onEditTemplate(template))}
        deleteAction={deleteAction} summary={teamTemplateLabel(template.revision)} onLoadDraftFile={onLoadDraftFile} />;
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
      const draftDayLabel = eventDayLabel(draftDayNumber, draftEventDay);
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
        ? activityIndependentTemplateLabel(template.revision)
        : `已套用历史快照（修订 ${template.revision}）`;
      const usageDays = uses.map(use => {
        const number = activity?.days?.find(entry => entry.date === use.eventDay)?.number ?? (use.eventDay === day ? activity?.dayNumber : undefined);
        const useDayLabel = eventDayLabel(number, use.eventDay);
        const useLiveRev = publishedRevisionFor(use.template.hallId ?? '', use.eventDay, use.template.id);
        if (!use.published) return activityDraftLabel(useDayLabel, use.template.revision);
        if (typeof useLiveRev === 'number') return liveMapLabel(useDayLabel, useLiveRev);
        return use.template.eventId ? `${useDayLabel}线上生效中` : liveMapLabel(useDayLabel, use.template.revision);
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
          label: '编辑活动地图', icon: <Pencil size={14} aria-hidden="true" />,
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
          label: '回存至模板库', icon: <Upload size={14} aria-hidden="true" />,
          onClick: () => {
            if (isActivityDraft) openSaveToLibraryForActivityDraft(template, draftEventDay, draftDayLabel);
            else if (cardPublishedMap) openSaveToLibraryForPublishedMap(cardPublishedMap, template, draftDayLabel);
          },
        });
      }
      let deleteAction: DeleteAction | undefined;
      if (!isActivityDraft && canEditActivity && onRemoveActivityTemplate && pendingTemplateIds.has(template.id) && !liveTemplateIds.has(template.id)) {
        deleteAction = { label: `从本活动移除地图草稿 ${template.file.name}`, shortLabel: '移除草稿',
          onClick: () => openModal({ kind: 'remove-activity-template', template }) };
      }
      const canApplyDraftToDay = Boolean(isActivityDraft && selectedHall && selectedConfiguration?.draft?.id === template.id &&
        !selectedConfiguration.published && canChooseActivityTemplate);
      const canCopyApplyHistorical = Boolean(!isActivityDraft && selectedHall && !dayUse && canChooseActivityTemplate &&
        availableTeamTemplateIds.has(template.id));
      const apply = canApplyDraftToDay && selectedHall
        ? { label: '套用到活动', onClick: () => previewActivityTemplate(template, selectedHall) }
        : canCopyApplyHistorical && selectedHall
          ? { label: selectedConfiguration?.published ? '套用活动地图' : `复制并套用到${currentDayLabel}`,
            onClick: () => previewActivityTemplate(template, selectedHall) }
          : undefined;
      const update: RevisionUpdate | undefined = hasUnsyncedActivityEdits && typeof liveRev === 'number' ? {
        heading: activityUnsyncedEditLabel(liveRev, template.revision),
        detail: `本活动独立模板已保存新修改，尚未推送到${currentDayLabel}现场地图。`,
        activitySync: true,
        primary: canChooseActivityTemplate && selectedHall
          ? { label: '更新现场地图', icon: <RefreshCw size={14} aria-hidden="true" />,
            onClick: () => previewActivityTemplate(template, selectedHall) }
          : undefined,
      } : undefined;
      return <TemplateCard key={templateKey(template)} template={template} blocked={blocked} canEdit={false}
        onPreview={openPreview} deleteAction={deleteAction} summary={summary}
        uses={usageDays.length ? usageDays.join('、') : undefined} usesStale={hasUnsyncedActivityEdits}
        update={update} extras={extras} apply={apply} onLoadDraftFile={onLoadDraftFile} />;
    }

    // Activity view, 'all' tab — team library templates.
    const applicable = Boolean(selectedHall && canChooseActivityTemplate && template.hallId === selectedHall.id &&
      availableTeamTemplateIds.has(template.id));
    const deleteAction: DeleteAction | undefined = deletable
      ? { label: `从团队删除地图模板 ${template.file.name}`, shortLabel: '删除',
        onClick: () => openModal({ kind: 'delete-template', template }) }
      : undefined;
    const openApply = () => { if (applicable && selectedHall) previewActivityTemplate(template, selectedHall); };
    return <TemplateCard key={templateKey(template)} template={template} blocked={blocked} canEdit={canEdit && Boolean(teamTemplate)}
      onPreview={openPreview} onEdit={teamTemplate ? () => void act(() => onEditTemplate(teamTemplate)) : undefined}
      deleteAction={deleteAction} summary={teamTemplateLabel(template.revision)}
      apply={applicable ? { label: activityCopyApplyLabel(Boolean(selectedConfiguration?.published)), onClick: openApply } : undefined}
      singleRowActions={applicable} onLoadDraftFile={onLoadDraftFile} />;
  }

  function confirmationForModal(): Confirmation | undefined {
    switch (modal?.kind) {
      case 'unapply': {
        const configured = hallConfigurations.get(modal.hall.id);
        const current = canEditActivity && (activity?.day ?? null) === modal.day && activity?.dayNumber === modal.dayNumber &&
          !configured?.published && configured?.draft?.id === modal.draft.id && configured.draft.revision === modal.draft.revision;
        const dayLabel = `第${modal.dayNumber}天${modal.day ? `（${modal.day}）` : ''}`;
        return {
          title: '放弃活动草稿', label: '确认放弃草稿',
          summary: `清除${dayLabel}「${modal.hall.name}」的活动草稿「${modal.draft.file.name}」，包括该草稿中的修改。`,
          execute: current && onUnapplyTemplate ? () => onUnapplyTemplate(modal.hall) : undefined,
        };
      }
      case 'delete-template':
        return {
          title: '从团队删除地图模板', label: '确认从团队删除',
          summary: 'localOnly' in modal.template && modal.template.localOnly
            ? `从当前浏览器删除本机模板「${modal.template.file.name}」。`
            : `从团队模板库删除「${modal.template.file.name}」。各活动仍可使用已有地图和独立草稿。`,
          execute: canEdit && onDeleteTemplate ? () => onDeleteTemplate(modal.template) : undefined,
        };
      case 'delete-hall':
        return {
          title: '从团队删除展厅', label: '确认从团队删除', summary: `从团队目录删除展厅「${modal.hall.name}」，团队活动将无法再选用。`,
          execute: onDeleteHall ? () => onDeleteHall(modal.hall) : undefined,
        };
      case 'delete-venue':
        return {
          title: '从团队删除会场', label: '确认从团队删除', summary: `从团队目录删除会场「${modal.venue.name}」，团队活动将无法再选用。`,
          execute: onDeleteVenue ? () => onDeleteVenue(modal.venue) : undefined,
        };
      case 'remove-activity-venue':
        return {
          ...activityRemovalPrompt('venue', modal.venue.name, modal.taskCount),
          execute: onRemoveActivityVenue ? () => onRemoveActivityVenue(modal.venue, modal.taskCount) : undefined,
        };
      case 'remove-activity-hall':
        return {
          ...activityRemovalPrompt('hall', modal.hall.name, modal.taskCount),
          execute: onRemoveActivityHall ? () => onRemoveActivityHall(modal.hall, modal.taskCount) : undefined,
        };
      case 'remove-activity-template':
        return {
          title: '从本活动移除地图草稿', label: '确认从活动移除',
          summary: `清除本活动各举办日从「${modal.template.file.name}」制作的待套用草稿及其中的修改。团队模板仍可使用。`,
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
    if (!activityView || !activity) return [{ text: `修订 ${template.revision}` }];
    const labels: { text: string; tone?: 'team' | 'live' | 'stale' | 'draft' }[] = [];
    const isActivityDraft = modal.kind === 'preview' ? Boolean(modal.activityDraft) : Boolean(template.eventId);
    if (isActivityDraft) {
      labels.push({ text: activityIndependentTemplateLabel(template.revision), tone: 'draft' });
    } else if (modal.kind === 'preview' && modal.editable === false) {
      labels.push({ text: `已套用历史快照（修订 ${template.revision}）`, tone: 'team' });
    } else {
      labels.push({ text: teamTemplateLabel(template.revision), tone: 'team' });
    }
    if (modal.kind === 'preview' && isActivityDraft) {
      const liveRev = selectedHall && selectedConfiguration?.published && selectedConfiguration.draft?.id === template.id
        ? selectedConfiguration.publishedDraftRevision : undefined;
      if (typeof liveRev === 'number') {
        labels.push({ text: liveMapLabel(currentDayLabel, liveRev),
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
      const liveDayLabel = modal.kind === 'apply' ? eventDayLabel(modal.dayNumber, modal.day) : currentDayLabel;
      if (live.template.eventId && typeof provenLiveRev !== 'number') {
        labels.push({
          text: sameTemplate ? `${liveDayLabel}线上生效中` : `${liveDayLabel}线上 · ${live.template.file.name}`,
          tone: 'stale',
        });
      } else {
        const liveRev = provenLiveRev ?? live.template.revision;
        labels.push({ text: liveMapLabel(liveDayLabel, liveRev, sameTemplate ? undefined : live.template.file.name),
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

  return <section className="map-management" aria-labelledby={headingId} aria-busy={loading || pending || auxiliaryPending}>
    <header className="map-management-header">
      <div className="map-management-brand"><Layers3 size={21} aria-hidden="true" /><div><h2 id={headingId}>{activityView ? '地图工作区' : '团队地图管理'}</h2>
        <p>{activityView && activity ? activity.name : `ソクバイ · ${teamName}`}</p>
      </div></div>
      {activityView && activity && (activity.days?.length ? <label className="map-management-day-select">
        <span><CalendarDays size={15} aria-hidden="true" />地图日期</span>
        <select value={activity.day ?? activity.days[0].date} disabled={blocked || activity.dayChangeDisabled || !activity.onDayChange}
          onChange={event => { setSaveToLibrarySession(undefined); activity.onDayChange?.(event.currentTarget.value); }}>
          {activity.days.map(({ date, number }) => <option key={date} value={date}>第{number}天 · {date}</option>)}
        </select>
      </label> : <span className="map-management-muted">第{activity.dayNumber}天{activity.day ? ` · ${activity.day}` : ' · 日期待定'}</span>)}
      {!activityOnly && activity && <nav className="map-management-tabs" aria-label="地图管理页面">
        <button type="button" aria-current={activeTab === 'venues' ? 'page' : undefined} disabled={blocked} onClick={() => { setTab('venues'); setActionError(''); setSaveToLibrarySession(undefined); }}><Building2 size={16} />会场管理</button>
        <button type="button" aria-current={activeTab === 'activity' ? 'page' : undefined} disabled={blocked} onClick={() => { setTab('activity'); setActionError(''); setSaveToLibrarySession(undefined); }}><MapIcon size={16} />活动地图</button>
      </nav>}
    </header>
    {error && <div className="map-management-feedback"><p className="map-management-error" role="alert">{error}</p>{onRetry && <button className="map-management-link" type="button" disabled={blocked} onClick={() => void act(onRetry)}><RefreshCw size={14} />重新读取</button>}</div>}
    {loading && <p className="map-management-feedback map-management-muted" role="status">正在读取会场、展厅与地图…</p>}
    {!modal && localError && <div className="map-management-feedback">{localError}</div>}
    {!canEdit && activeTab === 'venues' && !activityOnly && <p className="map-management-permission">当前账号可以查看团队地图模板。团队管理者可以编辑。</p>}
    <div className="map-management-columns">
      <aside className="map-management-column map-management-venues" aria-label="会场列表">
        <div className="map-management-column-heading">
          <h3>会场 <span>{shownVenues.length}</span></h3>
          <div className="map-management-heading-icons">
            {!showUnassigned && selectedVenueDetails && onEditVenue && <button className="map-management-icon" type="button"
              aria-label={`修改会场 ${selectedVenueDetails.name}`} disabled={blocked} onClick={() => openModal({ kind: 'venue', venue: selectedVenueDetails })}><Pencil size={14} /></button>}
            {!showUnassigned && (activityView ? selectedVenue && onRemoveActivityVenue && <DeleteButton disabled={activityMutationDisabled}
              blockedReason={venueRemovalBlockedReason} describedBy={venueRemovalHintId}
              action={{ label: `从本活动移除会场 ${selectedVenue.name}`, onClick: () => openModal({ kind: 'remove-activity-venue', venue: selectedVenue }) }} />
              : selectedVenueDetails && onDeleteVenue && <DeleteButton disabled={blocked}
                action={{ label: `从团队删除会场 ${selectedVenueDetails.name}`, onClick: () => openModal({ kind: 'delete-venue', venue: selectedVenueDetails }) }} />)}
            {(activityView ? onAttachVenue : onCreateVenue) && <button className="map-management-icon" type="button" aria-label={activityView ? '添加会场到活动' : '新增会场'} disabled={blocked}
              onClick={() => openModal({ kind: activityView ? 'pick-venue' : 'venue' })}><Plus size={17} /></button>}
          </div>
        </div>
        <div className="map-management-navigation-list">{shownVenues.map(venue => {
          const venueHallCount = shownHalls.filter(hall => hall.venue_id === venue.id).length;
          const address = !activityView ? venues.find(row => row.id === venue.id)?.address?.trim() : undefined;
          return <button type="button" className="map-management-row" key={venue.id} aria-pressed={!showUnassigned && selectedVenue?.id === venue.id}
            disabled={blocked} onClick={() => chooseVenue(venue.id)}><Building2 size={17} />
            <span><strong>{venue.name}</strong>
              {address && <small className="map-management-row-address" title={address}><MapPin size={10} aria-hidden="true" /><span>{address}</span></small>}
              <small className="map-management-count">{venueHallCount} 个展厅</small></span>
            <ChevronRight size={14} /></button>;
        })}</div>
        {!showUnassigned && venueRemovalBlockedReason && <p id={venueRemovalHintId} className="map-management-empty-copy map-management-removal-hint">{venueRemovalBlockedReason}</p>}
        {!shownVenues.length && !loading && <p className="map-management-empty-copy">{activityView ? '当前活动还没有会场。' : onCreateVenue ? '先创建会场，再添加展厅。' : '暂无可查看的会场。'}</p>}
        {!activityView && <button type="button" className="map-management-unassigned" aria-pressed={showUnassigned}
          disabled={blocked} onClick={() => setUnassigned(true)}><FolderOpen size={16} /><span>未分配模板</span><small>{unassignedTemplates.length}</small></button>}
        {activityView && selectedVenue && canEditActivity && venueChatEditor?.venueIds.has(selectedVenue.id) &&
          <button type="button" className="map-management-link map-management-chat-link" disabled={activityMutationDisabled}
            aria-label={`编辑${selectedVenue.name}场馆聊天室`} onClick={() => openModal({ kind: 'venue-chat', venue: selectedVenue })}>
            <MessageCircle size={15} />场馆聊天室
          </button>}
      </aside>
      <aside className="map-management-column map-management-halls" aria-label="展厅列表">
        <div className="map-management-column-heading">
          <h3>展厅 <span>{showUnassigned ? '—' : venueHalls.length}</span></h3>
          <div className="map-management-heading-icons">
            {!showUnassigned && selectedVenueDetails && selectedCatalogueHall && onEditHall && <button className="map-management-icon" type="button"
              aria-label={`修改展厅 ${selectedCatalogueHall.name}`} disabled={blocked} onClick={() => openModal({ kind: 'hall', venue: selectedVenueDetails, hall: selectedCatalogueHall })}><Pencil size={14} /></button>}
            {!showUnassigned && (activityView ? selectedHall && onRemoveActivityHall && <DeleteButton disabled={activityMutationDisabled}
              blockedReason={hallRemovalBlockedReason} describedBy={hallRemovalHintId}
              action={{ label: `从本活动移除展厅 ${selectedHall.name}`, onClick: () => openModal({ kind: 'remove-activity-hall', hall: selectedHall }) }} />
              : selectedCatalogueHall && onDeleteHall && <DeleteButton disabled={blocked}
                action={{ label: `从团队删除展厅 ${selectedCatalogueHall.name}`, onClick: () => openModal({ kind: 'delete-hall', hall: selectedCatalogueHall }) }} />)}
            {!showUnassigned && selectedVenueDetails && (activityView ? onAttachHall : onCreateHall) && <button className="map-management-icon" type="button"
              aria-label={activityView ? `添加${selectedVenueDetails.name}的展厅到活动` : `为${selectedVenueDetails.name}新增展厅`} disabled={blocked}
              onClick={() => openModal({ kind: activityView ? 'pick-hall' : 'hall', venue: selectedVenueDetails })}><Plus size={17} /></button>}
          </div>
        </div>
        {showUnassigned ? <p className="map-management-empty-copy">这些模板还没有关联到现有展厅。打开编辑器可补充所属会场与展厅。</p> : <>
          <p className="map-management-column-subtitle">{selectedVenue?.name ?? '请选择会场'}</p>
          <div className="map-management-navigation-list">{venueHalls.map(hall => {
            const configuration = activityView ? hallConfigurations.get(hall.id) : undefined;
            const status = activityView ? hallStatus(configuration) : `${templates.filter(template => template.hallId === hall.id).length} 份模板`;
            const statusTone = configuration?.published ? 'published' : configuration?.draft ? 'draft' : undefined;
            return <button className="map-management-row" type="button" key={hall.id} aria-pressed={selectedHall?.id === hall.id}
              disabled={blocked} onClick={() => chooseHall(hall.id)}>
              <span><strong>{hall.name}</strong>{status && <small className={activityView ? 'map-management-hall-status' : 'map-management-count'}
                data-hall-status={statusTone}>{status}</small>}</span><ChevronRight size={14} />
            </button>;
          })}</div>
          {selectedVenue && !venueHalls.length && !loading && <p className="map-management-empty-copy">这个会场尚未添加展厅。</p>}
          {hallRemovalBlockedReason && <p id={hallRemovalHintId} className="map-management-empty-copy map-management-removal-hint">{hallRemovalBlockedReason}</p>}
          {activityView && selectedConfiguration && <div className="map-management-hall-actions">
            {selectedConfiguration.published && onViewActivityMap && <button className="map-management-link is-lead" type="button" disabled={blocked}
              onClick={() => void act(() => onViewActivityMap(selectedConfiguration.published!))}><Eye size={14} />查看活动地图</button>}
            {selectedConfiguration.published && canEditActivity && onEditActivityMap && selectedHall &&
              <button className="map-management-link" type="button" disabled={activityMutationDisabled}
                onClick={() => void act(() => onEditActivityMap({
                  hall: selectedHall, eventDay: activity?.day ?? null,
                  draft: selectedConfiguration.draft, published: selectedConfiguration.published,
                }))}><Pencil size={14} />编辑活动地图</button>}
            {selectedConfiguration.published && canEdit && canEditActivity && onSaveActivityMapToLibrary && selectedHall &&
              <button className="map-management-link" type="button" disabled={activityMutationDisabled}
                onClick={() => {
                  if (selectedConfiguration.draft) openSaveToLibraryForActivityDraft(selectedConfiguration.draft);
                  else if (selectedConfiguration.published) {
                    openSaveToLibrary({
                      kind: 'event_map', map: selectedConfiguration.published, hall: selectedHall, venueName: selectedVenue?.name,
                      dayLabel: currentDayLabel,
                    });
                  }
                }}><Upload size={14} />回存至模板库</button>}
            {selectedConfiguration.draft && !selectedConfiguration.published && <>
              <button className="map-management-link" type="button" disabled={blocked}
                onClick={() => openModal({ kind: 'preview', template: selectedConfiguration.draft!, activityDraft: true })}><Eye size={14} />预览活动草稿</button>
              {canEditActivity && onOpenActivityDraft && <button className="map-management-link is-lead" type="button" disabled={activityMutationDisabled}
                onClick={() => void act(() => onOpenActivityDraft(selectedConfiguration.draft!))}><Pencil size={14} />编辑活动草稿</button>}
              {canEditActivity && onUnapplyTemplate && selectedConfiguration.draft.source &&
                <button className="map-management-link map-management-danger" type="button" disabled={activityMutationDisabled} onClick={unapplyCurrentDraft}>放弃活动草稿</button>}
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
            <p className="map-management-breadcrumb">{showUnassigned ? '团队模板库' : [selectedVenue?.name, selectedHall?.name].filter(Boolean).join(' / ') || '团队模板库'}</p>
            <h3>{showUnassigned ? '未分配模板' : '地图模板'} {!activityView && <span className="map-management-count">{displayedTemplates.length}</span>}</h3>
            {!activityView && !showUnassigned && selectedVenueDetails?.address?.trim() && <p className="map-management-heading-address">
              <MapPin size={12} aria-hidden="true" />{selectedVenueDetails.address.trim()}</p>}
          </div>
          <div className="map-management-actions">
            {canEdit && onCreateTemplate && (!activityView || selectedCatalogueHall) && <>
              <button className="map-management-button" type="button" disabled={mutationDisabled}
                onClick={() => void act(() => onCreateTemplate(showUnassigned ? undefined : selectedHall, 'image'))}><ImagePlus size={15} />上传底图</button>
              <button className="map-management-button is-primary" type="button" disabled={mutationDisabled}
                onClick={() => void act(() => onCreateTemplate(showUnassigned ? undefined : selectedHall, 'blank'))}><FilePlus2 size={15} />
                {activityView ? '新建地图模板' : showUnassigned || !selectedHall ? '未归档空白模板' : '空白模板'}</button>
            </>}
            {activityView && selectedCatalogueHall && (canChooseActivityTemplate || canEdit && onDeleteTemplate) &&
              <button className="map-management-icon" type="button" aria-label="打开团队地图模板一览" title="从团队模板库选择" disabled={blocked}
                onClick={() => openModal({ kind: 'pick-template', hall: selectedCatalogueHall })}><Plus size={17} /></button>}
          </div>
        </div>
        {!showUnassigned && selectedHall && renderBackgroundLibrary?.(selectedHall, blocked, activityView, setAuxiliaryBusy)}
        {activityView && selectedHall ? (() => {
          const hallActivityUses = activityTabUses.filter(use => use.template.hallId === selectedHall.id);
          const needsLegacyFallback = Boolean(selectedConfiguration?.published && hallActivityUses.length === 0);
          const legacyFallback = needsLegacyFallback && selectedConfiguration?.published ? (() => {
            const published = selectedConfiguration.published!;
            return <article className="map-management-legacy-live-card" aria-label={`${published.name}（历史活动地图）`}>
              <div className="map-management-legacy-live-head">
                <strong>{published.name}</strong>
                <div className="map-management-legacy-live-badges">
                  <span className="map-management-revision-label is-team">历史活动地图</span>
                  <span className="map-management-revision-label is-live">{currentDayLabel}现场生效中</span>
                </div>
              </div>
              <p className="map-management-legacy-live-note">
                这是早期发布的活动地图。点击「编辑活动地图」将自动转为本活动独立模板，不改动团队模板库。
              </p>
              <div className="map-management-legacy-live-actions">
                {onViewActivityMap && <button type="button" className="map-management-link" disabled={blocked}
                  onClick={() => void act(() => onViewActivityMap(published))}><Eye size={14} aria-hidden="true" />查看活动地图</button>}
                {canEditActivity && onEditActivityMap && <button type="button" className="map-management-link" disabled={activityMutationDisabled}
                  onClick={() => void act(() => onEditActivityMap({
                    hall: selectedHall, eventDay: activity?.day ?? null,
                    draft: selectedConfiguration?.draft, published,
                  }))}><Pencil size={14} aria-hidden="true" />编辑活动地图</button>}
                {canEdit && canEditActivity && onSaveActivityMapToLibrary && <button type="button" className="map-management-link"
                  disabled={activityMutationDisabled} onClick={() => openSaveToLibrary({
                    kind: 'event_map', map: published, hall: selectedHall, venueName: selectedVenue?.name, dayLabel: currentDayLabel,
                  })}><Upload size={14} aria-hidden="true" />回存至模板库</button>}
              </div>
            </article>;
          })() : undefined;
          return <ActivityMapTemplateTabs key={selectedHall.id} hallId={selectedHall.id}
            currentDay={activity?.day ?? null} templates={templates} appliedTemplates={activityTabUses}
            loading={loading} disabled={blocked} legacyLiveFallback={legacyFallback}
            legacyFallbackCount={needsLegacyFallback ? 1 : 0} renderTemplate={renderTemplate} />;
        })()
          : displayedTemplates.length ? <div className="map-management-template-grid">{displayedTemplates.map(template => renderTemplate(template))}</div>
          : !loading && <div className="map-management-empty">
            <MapIcon size={28} /><strong>{showUnassigned ? '没有未分配的模板' : selectedHall ? '这个展厅还没有地图模板'
              : !activityView && !shownVenues.length ? '团队目录还没有会场' : !activityView && selectedVenue ? '这个会场还没有展厅' : '请先选择展厅'}</strong>
            {selectedHall && canEdit && !showUnassigned && <p>可新建空白地图模板或上传底图。</p>}
            {!activityView && !showUnassigned && !selectedHall && <p>{!shownVenues.length
              ? '先新增会场，再为会场添加展厅，就能在展厅下保存可复用的地图模板。'
              : '为会场添加展厅后，即可在展厅下新建地图模板并管理底图。'}</p>}
            {!activityView && !showUnassigned && <div className="map-management-empty-actions">
              {!shownVenues.length && onCreateVenue && <button className="map-management-button is-primary" type="button" disabled={blocked}
                onClick={() => openModal({ kind: 'venue' })}><Plus size={15} aria-hidden="true" />新增会场</button>}
              {!selectedHall && selectedVenueDetails && onCreateHall && <button className="map-management-button is-primary" type="button" disabled={blocked}
                onClick={() => openModal({ kind: 'hall', venue: selectedVenueDetails })}><Plus size={15} aria-hidden="true" />新增展厅</button>}
              {selectedHall && canEdit && onCreateTemplate && <>
                <button className="map-management-button" type="button" disabled={mutationDisabled}
                  onClick={() => void act(() => onCreateTemplate(selectedHall, 'image'))}><ImagePlus size={15} aria-hidden="true" />上传底图</button>
                <button className="map-management-button is-primary" type="button" disabled={mutationDisabled}
                  onClick={() => void act(() => onCreateTemplate(selectedHall, 'blank'))}><FilePlus2 size={15} aria-hidden="true" />空白模板</button>
              </>}
            </div>}
          </div>}
        </div>
      </main>
    </div>
    {modal && <Dialog title={confirmation?.title ?? (modal.kind === 'venue-chat' ? '场馆聊天室'
      : modal.kind === 'pick-venue' ? '添加会场到活动' : modal.kind === 'pick-hall' ? '添加展厅到活动' : modal.kind === 'pick-template' ? '团队地图模板一览'
      : modal.kind === 'venue' ? modal.venue ? '修改会场资料' : '新增会场'
      : modal.kind === 'hall' ? modal.hall ? '修改展厅名称' : '新增展厅' : modal.kind === 'preview' || modal.kind === 'apply' ? modal.template.file.name : '确认操作')}
      subtitle={modal.kind === 'venue-chat' ? [venueChatEditor?.dayLabel, modal.venue.name].filter(Boolean).join(' · ')
        : modal.kind === 'hall' || modal.kind === 'pick-hall' ? modal.venue.name : modal.kind === 'pick-template' ? modal.hall.name : modal.kind === 'apply'
          ? [shownVenues.find(venue => venue.id === modal.hall.venue_id)?.name, modal.hall.name, `第${modal.dayNumber}天`, modal.day].filter(Boolean).join(' / ')
          : modal.kind === 'preview' ? modal.template.location ? `${modal.template.location.venueName} / ${modal.template.location.hallName}` : '未分配模板' : undefined}
      blocked={blocked} onClose={closeModal}>
      {confirmation && <div className="map-management-confirmation">
        <p>{confirmation.summary}</p>
        {localError}
        <div className="map-management-dialog-actions">
          <button className="map-management-button" type="button" disabled={blocked} onClick={closeModal}>取消</button>
          <button className="map-management-button map-management-danger is-danger" type="button" disabled={blocked || !confirmation.execute}
            onClick={submitConfirmation}>
            {pending ? '正在处理…' : confirmation.label}
          </button>
        </div>
      </div>}
      {modal.kind === 'venue-chat' && roomEditor}
      {modal.kind === 'pick-venue' && <div className="map-management-picker">
        {venues.length ? <div className="map-management-picker-options">{venues.map(venue => {
          const attached = attachedVenueIds.has(venue.id);
          return <CatalogueOption key={venue.id} name={venue.name} detail={attached ? '已加入本活动' : venue.address ?? undefined} icon={<Building2 size={16} />}
            action={attached ? undefined : <Plus size={15} />} disabled={activityMutationDisabled || attached}
            onSelect={() => void act(() => onAttachVenue!(venue), () => { chooseVenue(venue.id); setModal(undefined); })}
            deleteDisabled={blocked} deleteAction={onDeleteVenue ? { label: `从团队删除会场 ${venue.name}`,
              onClick: () => openModal({ kind: 'delete-venue', venue, picker: modal }) } : undefined} />;
        })}</div> : <p className="map-management-muted">团队目录暂无会场。</p>}
        {localError}
        {onCreateVenue && <div className="map-management-dialog-actions"><button type="button" className="map-management-button is-primary" disabled={activityMutationDisabled}
          onClick={() => openModal({ kind: 'venue', attachToActivity: true })}><Plus size={15} />新建会场</button></div>}
      </div>}
      {modal.kind === 'pick-hall' && <div className="map-management-picker">
        {hallChoices.length ? <div className="map-management-picker-options">{hallChoices.map(hall => {
          const attached = attachedHallIds.has(hall.id);
          return <CatalogueOption key={hall.id} name={hall.name} detail={attached ? '已加入本活动' : undefined}
            action={attached ? undefined : <Plus size={15} />} disabled={activityMutationDisabled || attached}
            onSelect={() => void act(() => onAttachHall!(hall), () => { chooseHall(hall.id); setModal(undefined); })}
            deleteDisabled={blocked} deleteAction={onDeleteHall ? { label: `从团队删除展厅 ${hall.name}`,
              onClick: () => openModal({ kind: 'delete-hall', hall, picker: modal }) } : undefined} />;
        })}</div> : <p className="map-management-muted">这个会场暂无展厅。</p>}
        {localError}
        {onCreateHall && <div className="map-management-dialog-actions"><button type="button" className="map-management-button is-primary" disabled={activityMutationDisabled}
          onClick={() => openModal({ kind: 'hall', venue: modal.venue, attachToActivity: true })}><Plus size={15} />新建展厅</button></div>}
      </div>}
      {modal.kind === 'pick-template' && <div className="map-management-picker">
        {templateChoices.length ? <div className="map-management-picker-options">{templateChoices.map(template => {
          const applicable = canChooseActivityTemplate && availableTeamTemplateIds.has(template.id);
          const copyLabel = selectedConfiguration?.published ? '点击复制并替换' : '点击复制并套用';
          return <CatalogueOption key={templateKey(template)} name={template.file.name}
            detail={applicable ? `${teamTemplateLabel(template.revision)} · ${copyLabel}` : teamTemplateLabel(template.revision)}
            icon={<MapIcon size={16} />} action={applicable ? <ArrowRight size={15} /> : <Eye size={15} />} disabled={blocked}
            onSelect={() => applicable ? previewActivityTemplate(template, modal.hall) : openModal({ kind: 'preview', template })}
            deleteDisabled={mutationDisabled} deleteAction={canEdit && onDeleteTemplate ? { label: `从团队删除地图模板 ${template.file.name}`,
              onClick: () => openModal({ kind: 'delete-template', template, picker: modal }) } : undefined} />;
        })}</div> : <p className="map-management-muted">这个展厅暂无地图模板。</p>}
        {localError}
      </div>}
      {modal.kind === 'venue' && <form className="map-management-form" onSubmit={submitVenue}>
        <label>会场名称<input autoFocus required maxLength={200} value={venueInput.name} disabled={blocked} onChange={event => setVenueInput({ ...venueInput, name: event.currentTarget.value })} placeholder="例如 東京ビッグサイト" /></label>
        <label>地址<input maxLength={300} value={venueInput.address} disabled={blocked} onChange={event => setVenueInput({ ...venueInput, address: event.currentTarget.value })} /></label>
        <label>说明<textarea rows={3} maxLength={2000} value={venueInput.description} disabled={blocked} onChange={event => setVenueInput({ ...venueInput, description: event.currentTarget.value })} /></label>
        {localError}<div className="map-management-dialog-actions"><button className="map-management-button" type="button" disabled={blocked} onClick={closeModal}>取消</button><button className="map-management-button is-primary" type="submit" disabled={blocked || !venueInput.name.trim()}>{pending ? '正在保存…' : modal.attachToActivity ? '新建并加入活动' : '保存会场'}</button></div>
      </form>}
      {modal.kind === 'venue' && roomEditor && <section className="map-management-venue-chat">
        <h4>场馆聊天室</h4>
        <p className="map-management-muted">{venueChatEditor?.dayLabel}</p>
        {roomEditor}
      </section>}
      {modal.kind === 'hall' && <form className="map-management-form" onSubmit={submitHall}>
        <label>展厅名称<input autoFocus required maxLength={200} value={hallName} disabled={blocked} onChange={event => setHallName(event.currentTarget.value)} placeholder="例如 東１２３" /></label>
        {localError}<div className="map-management-dialog-actions"><button className="map-management-button" type="button" disabled={blocked} onClick={closeModal}>取消</button><button className="map-management-button is-primary" type="submit" disabled={blocked || !hallName.trim()}>{pending ? '正在保存…' : modal.attachToActivity ? '新建并加入活动' : '保存展厅'}</button></div>
      </form>}
      {(modal.kind === 'preview' || modal.kind === 'apply') && <>
        <LazyMapGeometryPreview draft={modal.template} large onLoadDraftFile={onLoadDraftFile} />
        <div className="map-management-preview-meta">
          <span>{draftBoothCount(modal.template)} 个摊位</span>
          {previewLabels.map(label => <span key={label.text} className={label.tone ? `map-management-revision-label is-${label.tone}` : undefined}>{label.text}</span>)}
          <span>{modal.template.file.background ? `底图 ${modal.template.file.background.width} × ${modal.template.file.background.height}` : '空白底图'}</span>
        </div>
        {modal.kind === 'apply' && canEditActivity && <p className="map-management-picker-note">
          {applyDateChanged ? '操作日期已变更。请关闭预览后重新选择模板。' : isApplied ? '当天已套用此修订，可查看活动地图。' : applyEmpty
            ? '请先在模板中添加摊位，再套用到活动。'
            : isActivityTemplateApply
              ? applyMap
                ? `将以${activityIndependentTemplateLabel(modal.template.revision)}更新第${modal.dayNumber}天现场生效中的地图。打开时已自动核对现有任务的摊位匹配，没有冲突即可直接确认。`
                : '套用后，活动成员可在当天的现场使用此活动独立地图。'
              : applyMap
                ? `将从${teamTemplateLabel(modal.template.revision)}复制为本活动独立模板，并替换第${modal.dayNumber}天现场生效中的地图；后续修改本活动地图不会影响团队模板库。打开时已自动核对现有任务的摊位匹配，没有冲突即可直接确认。`
                : '套用后将从团队模板库复制为本活动独立模板，成员可在当天现场使用，后续修改与团队模板库互不影响。'}
        </p>}
        {checkingReplacement && <p className="map-management-replacement-status is-checking" role="status">
          <RefreshCw size={13} aria-hidden="true" />正在自动核对现有任务摊位匹配…
        </p>}
        {replacementPreview && (replacementGate.conflicts.length
          ? <div className="map-management-replacement-status is-blocked" role="alert">
            <p>以下 {replacementGate.conflicts.length} 个摊位无法按新地图编号唯一匹配，已暂停更新。请修正模板后重新核对。</p>
            <ul className="map-management-conflicts">{replacementGate.conflicts.map(code => <li key={code}>{code}</li>)}</ul>
          </div>
          : <p className="map-management-replacement-status is-clear" role="status">
            核对通过：已匹配 {replacementPreview.matched_count} 个有清单资料的摊位，新地图共 {replacementPreview.booth_count} 个摊位。
          </p>)}
        {localError}
        <div className="map-management-dialog-actions">
          {previewDeleteTarget && <button className="map-management-button map-management-danger map-management-dialog-delete" type="button" disabled={blocked}
            aria-label={`从团队删除地图模板 ${previewDeleteTarget.file.name}`}
            onClick={() => openModal({ kind: 'delete-template', template: previewDeleteTarget })}><Trash2 size={15} />删除模板</button>}
          <button className="map-management-button" type="button" disabled={blocked} onClick={closeModal}>关闭预览</button>
          {modal.kind === 'preview' && modal.activityDraft && canEdit && canEditActivity && onSaveActivityMapToLibrary && selectedHall &&
            <button className="map-management-button" type="button" disabled={blocked}
              onClick={() => {
                const draft = modal.template;
                setModal(undefined);
                openSaveToLibraryForActivityDraft(draft);
              }}><Upload size={15} />回存至模板库</button>}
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
              <Pencil size={15} />编辑活动地图
            </button>}
          {((modal.kind === 'preview' && !modal.activityDraft && canEdit && modal.editable !== false) ||
            (modal.kind === 'apply' && applyEmpty && canEdit && !isActivityTemplateApply)) &&
            <button className="map-management-button is-primary" type="button" disabled={blocked}
              onClick={() => void act(() => onEditTemplate(templates.find(row => row.id === modal.template.id) ?? modal.template), () => setModal(undefined))}>
              <Pencil size={15} />编辑模板
            </button>}
          {modal.kind === 'apply' && canEditActivity && !isApplied && !applyDateChanged && !applyEmpty && <>
            {replacing && replacementNeedsPinKey === replacementKey && onPinLegacyReplacement && !checkingReplacement && <button type="button" className="map-management-button"
              disabled={activityMutationDisabled} onClick={pinLegacyAndCheckReplacement}>加入本活动并核对</button>}
            {replacing && replacementNeedsPinKey !== replacementKey && onPreviewReplacement && !checkingReplacement && <button type="button" className="map-management-button"
              disabled={activityMutationDisabled} onClick={checkReplacement}>{replacementPreview ? '重新核对' : '核对摊位匹配'}</button>}
            {onApplyTemplate && <button type="button"
              className={`map-management-button is-primary${replacing && replacementGate.allowed ? ' is-ready' : ''}`}
              disabled={activityMutationDisabled || !replacementGate.allowed}
              onClick={() => {
                if (!replacementGate.allowed || (replacing && !(applyMap && replacementPreview))) return;
                void act(() => onApplyTemplate(modal.template, modal.hall, replacing && applyMap && replacementPreview
                  ? { map: applyMap, preview: replacementPreview } : undefined), () => { resetReplacementCheck(); setModal(undefined); });
              }}>
              {pending && !checkingReplacement
                ? isActivityTemplateApply
                  ? (replacing ? '正在更新…' : '正在套用…')
                  : (replacing ? '正在替换…' : '正在复制套用…')
                : (isActivityTemplateApply ? confirmApplyLabel(replacing) : confirmCopyApplyLabel(replacing))}
            </button>}
          </>}
        </div>
      </>}
    </Dialog>}
    {pending && <span className="map-management-processing" role="status">正在处理…</span>}
  </section>;
}

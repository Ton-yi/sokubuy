import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRight, Building2, CalendarDays, ChevronRight, Eye, FilePlus2, FolderOpen, ImagePlus, Layers3, Map as MapIcon, MessageCircle, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { boothHitPolygon, generateBoothUnits } from '../domain/booths.ts';
import type { MapTemplateFile } from '../domain/map-template-file.ts';
import type { CloudMapDraft } from '../lib/cloud-map-drafts.ts';
import { activityMapTemplateChoices } from '../lib/map-management.ts';
import type { AppliedActivityMapTemplate } from '../lib/activity-map-template-selection.ts';
import { activityDraftLabel, appliedUseOnDay, confirmApplyLabel, eventDayLabel, liveMapLabel, newerTeamTemplate, replacementCheckKey,
  replacementConfirmState, teamTemplateLabel } from '../lib/activity-map-template-ux.ts';
import type { EventMapRow, HallRow, MapReplacementPreview } from '../lib/event-maps.ts';
import { fieldMapCanvasSize } from '../lib/field-map-camera.ts';
import { operationId } from '../lib/id.ts';
import { mapEditorFraming, mapFitScale } from '../lib/map-editor-zoom.ts';
import type { Venue, VenueInput } from '../lib/venues.ts';
import ActivityMapTemplateTabs, { type ActivityTemplateRenderContext } from './ActivityMapTemplateTabs.tsx';
import MapBoothLabels from './MapBoothLabels.tsx';
import { useMapSvgSize } from './useMapSvgSize.ts';
import './map-management.css';

type VenueLabel = Pick<Venue, 'id' | 'name'>;

export type MapManagementActivityHall = {
  hall: HallRow;
  venue: VenueLabel;
  draft?: CloudMapDraft;
  published?: EventMapRow;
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
  halls: readonly MapManagementActivityHall[];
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
  onRemoveActivityVenue?: (venue: VenueLabel) => Promise<void>;
  onRemoveActivityHall?: (hall: HallRow) => Promise<void>;
  onRemoveActivityTemplate?: (template: CloudMapDraft) => Promise<void>;
  onOpenActivityDraft?: (draft: CloudMapDraft) => void | Promise<void>;
  onApplyTemplate?: (template: CloudMapDraft, hall: HallRow, replacement?: { map: EventMapRow; preview: MapReplacementPreview }) => Promise<void>;
  onUnapplyTemplate?: (hall: HallRow) => Promise<void>;
  onPreviewReplacement?: (template: CloudMapDraft, map: EventMapRow) => Promise<MapReplacementPreview>;
  onViewActivityMap?: (map: EventMapRow) => void | Promise<void>;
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
  | { kind: 'remove-activity-venue'; venue: VenueLabel }
  | { kind: 'remove-activity-hall'; hall: HallRow };

type Confirmation = { title: string; summary: string; label: string; execute?: () => Promise<void> };
type DeleteAction = { label: string; shortLabel?: string; onClick: () => void };

const blankVenue = { name: '', address: '', description: '' };
const draftCount = (file: MapTemplateFile) => file.cells.reduce((count, cell) => count + (cell.split === 'double' ? 2 : 1), 0);
const errorMessage = (error: unknown) => error instanceof Error ? error.message : '操作结果暂未确认，请重试。';
const templateKey = (template: CloudMapDraft) => `${template.id}:${template.revision}`;
const hallStatus = (row?: MapManagementActivityHall) => row?.published ? '已套用' : row?.draft ? '待套用草稿' : undefined;

/** Renders the saved geometry, including actual a/b split directions. No preview data is synthesized. */
export function MapGeometryPreview({ file, large = false }: { file: MapTemplateFile; large?: boolean }) {
  const shapes = useMemo(() => file.cells.flatMap((cell, index) => {
    try { return generateBoothUnits([cell], file.numbering).map(unit => ({ unit, key: `${index}:${unit.id}` })); }
    catch { return [{ unit: { id: cell.id, cellId: cell.id, prefix: cell.prefix, number: cell.number, suffix: '', code: '', hitArea: cell.geometry }, key: `${index}:raw` }]; }
  }), [file]);
  const [svgRef, svgSize] = useMapSvgSize(large);
  const canvas = useMemo(() => fieldMapCanvasSize(file.background), [file.background]);
  const { width, height } = canvas;
  const units = useMemo(() => shapes.map(({ unit }) => unit).filter(unit => unit.code), [shapes]);
  const cellLabelStyles = useMemo(() => Object.fromEntries(file.cells.flatMap(cell =>
    cell.labelStyle ? [[cell.id, cell.labelStyle] as const] : [])), [file.cells]);

  return <div className={`map-management-geometry${large ? ' is-large' : ''}`}>
    <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" aria-label={`${file.name}，${draftCount(file)} 个摊位`} role="img">
      <rect className="map-management-canvas" width={width} height={height} />
      {shapes.map(({ unit, key }) => {
        const area = unit.hitArea;
        const polygon = boothHitPolygon(area);
        return polygon ? <polygon key={key} className="map-management-booth" points={polygon.map(point => `${point.x * width},${point.y * height}`).join(' ')} />
          : <rect key={key} className="map-management-booth" x={area.x * width} y={area.y * height} width={area.width * width} height={area.height * height} />;
      })}
      {large && <MapBoothLabels units={units} canvas={canvas} numbering={file.numbering} labelStyle={file.labelStyle}
        cellLabelStyles={cellLabelStyles} zoom={mapEditorFraming} pixelsPerUnit={mapFitScale(svgSize, canvas)} />}
    </svg>
    {!file.cells.length && <span>空白地图 · 尚未添加摊位</span>}
  </div>;
}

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

function DeleteButton({ action, disabled }: { action: DeleteAction; disabled: boolean }) {
  return <button type="button" className="map-management-icon map-management-danger" disabled={disabled}
    aria-label={action.label} title={action.label} onClick={action.onClick}><Trash2 size={14} /></button>;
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

type RevisionUpdate = { from: number; to: number; dayLabel: string; onSync?: () => void };

function TemplateCard({ template, blocked, canEdit, onPreview, onEdit, deleteAction, apply, summary, uses, usesStale, update }: {
  template: CloudMapDraft; blocked: boolean; canEdit: boolean; onPreview: () => void; onEdit?: () => void; deleteAction?: DeleteAction;
  apply?: { label: string; onClick: () => void };
  summary?: string;
  uses?: string;
  usesStale?: boolean;
  update?: RevisionUpdate;
}) {
  return <article className={`map-management-template${update ? ' has-update' : ''}`}>
    {update && <div className="map-management-template-update" role="status">
      <RefreshCw size={14} aria-hidden="true" />
      <span><strong>模板已有新修订（修订 {update.from} → {update.to}）</strong>
        <small>{update.dayLabel}现场仍使用修订 {update.from}。保存团队模板不会自动改动现场地图。</small></span>
      {update.onSync && <button type="button" className="map-management-button is-primary" disabled={blocked} onClick={update.onSync}>
        <RefreshCw size={14} aria-hidden="true" />同步更新到本活动</button>}
    </div>}
    <button type="button" className="map-management-template-preview" disabled={blocked} onClick={onPreview} aria-label={`预览 ${template.file.name}`}>
      <MapGeometryPreview file={template.file} />
      <span className="map-management-template-copy"><strong>{template.file.name}</strong>
        <small>{draftCount(template.file)} 个摊位 · {summary ?? `修订 ${template.revision}`}</small>
        {uses && <small className={`map-management-template-live${usesStale ? ' is-stale' : ''}`}>{uses}</small>}
      </span>
    </button>
    <div className="map-management-template-actions">
      <button type="button" className="map-management-link" disabled={blocked} onClick={onPreview}><Eye size={14} />预览</button>
      {onEdit && canEdit && <button type="button" className="map-management-link" disabled={blocked} onClick={onEdit}><Pencil size={14} />编辑模板<ArrowRight size={13} /></button>}
      {deleteAction && <button type="button" className="map-management-link map-management-danger" disabled={blocked}
        aria-label={deleteAction.label} title={deleteAction.label} onClick={deleteAction.onClick}>
        <Trash2 size={14} aria-hidden="true" />{deleteAction.shortLabel ?? '删除'}
      </button>}
      {apply && <button type="button" className="map-management-button" disabled={blocked} onClick={apply.onClick}><ArrowRight size={14} />{apply.label}</button>}
    </div>
  </article>;
}

export default function MapManagement({ teamName, venues, halls, templates, appliedActivityTemplates = [], activity, renderBackgroundLibrary, venueChatEditor, loading = false, busy = false, error,
  canEdit = false, canEditActivity = canEdit, activityOnly = false, initialTab = 'venues', onRetry, onCreateVenue, onEditVenue, onCreateHall, onEditHall,
  onAttachVenue, onAttachHall, onCreateTemplate, onEditTemplate, onDeleteVenue, onDeleteHall, onDeleteTemplate, onOpenActivityDraft, onApplyTemplate, onUnapplyTemplate,
  onRemoveActivityVenue, onRemoveActivityHall, onRemoveActivityTemplate, onPreviewReplacement, onViewActivityMap, onBusyChange, onDialogOpenChange }: MapManagementProps) {
  const [tab, setTab] = useState(initialTab);
  const [venueId, setVenueId] = useState('');
  const [hallId, setHallId] = useState('');
  const [unassigned, setUnassigned] = useState(false);
  const [modal, setModal] = useState<ModalState>();
  const [venueInput, setVenueInput] = useState(blankVenue);
  const [hallName, setHallName] = useState('');
  const [replacementResult, setReplacementResult] = useState<{ key: string; preview: MapReplacementPreview }>();
  const [replacementChecking, setReplacementChecking] = useState<string>();
  const replacementRequest = useRef(0);
  const autoCheckedReplacement = useRef<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [auxiliaryPending, setAuxiliaryPending] = useState(false);
  const [actionError, setActionError] = useState('');
  const actionInFlight = useRef(false);
  const mounted = useRef(true);
  const venueAttempt = useRef<VenueInput | undefined>(undefined);
  const headingId = useId();
  const blocked = busy || loading || pending || auxiliaryPending;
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
  function isAppliedAt(template: CloudMapDraft, hall: HallRow, day: string | null) {
    return liveTemplateUses.some(use => use.eventDay === day && use.template.hallId === hall.id && templateKey(use.template) === templateKey(template));
  }
  const displayedTemplates = showUnassigned ? unassignedTemplates : templates.filter(template => selectedHall && template.hallId === selectedHall.id);
  const hallChoices = modal?.kind === 'pick-hall' ? halls.filter(hall => hall.venue_id === modal.venue.id) : [];
  const templateChoices = modal?.kind === 'pick-template' ? activityMapTemplateChoices(templates, halls, modal.hall.id).matching : [];
  const returnPicker = modal && 'picker' in modal ? modal.picker : undefined;
  const applyHall = modal?.kind === 'apply' ? modal.hall : undefined;
  const applyConfiguration = hallConfigurations.get(applyHall?.id ?? '');
  const applyMap = applyConfiguration?.published;
  const isApplied = modal?.kind === 'apply' && isAppliedAt(modal.template, modal.hall, modal.day);
  const applyEmpty = modal?.kind === 'apply' && !modal.template.file.cells.length;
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
  const roomEditor = canEditActivity && chatVenue && venueChatEditor?.venueIds.has(chatVenue.id)
    ? venueChatEditor.render(chatVenue.id, blocked, setAuxiliaryBusy) : null;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { onDialogOpenChange?.(!!modal); return () => onDialogOpenChange?.(false); }, [!!modal, onDialogOpenChange]);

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

  /** Runs the booth-match preview for the open apply modal. Results for a closed or switched modal are discarded. */
  function checkReplacement() {
    if (modal?.kind !== 'apply' || !applyMap || !replacementKey || !onPreviewReplacement || blocked || actionInFlight.current) return;
    const key = replacementKey, template = modal.template, map = applyMap;
    const request = ++replacementRequest.current;
    const current = () => mounted.current && replacementRequest.current === request;
    setReplacementResult(undefined);
    setReplacementChecking(key);
    void act(async () => {
      try {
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
  function chooseVenue(id: string) { setVenueId(id); setHallId(''); setUnassigned(false); }
  function chooseHall(id: string) { setHallId(id); setUnassigned(false); }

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

  function renderTemplate(template: CloudMapDraft, uses: readonly AppliedActivityMapTemplate[] = [], context?: ActivityTemplateRenderContext) {
    // In the activity view, cards may show an applied snapshot; editing always targets the team library's latest template.
    const teamTemplate = activityView ? templates.find(row => row.id === template.id) : template;
    const syncedTeamTemplate = teamTemplate && !('localOnly' in teamTemplate && teamTemplate.localOnly) ? teamTemplate : undefined;
    const sameHallTeamTemplate = teamTemplate && teamTemplate.hallId === template.hallId ? teamTemplate : undefined;
    const syncedHallTeamTemplate = syncedTeamTemplate && selectedHall && syncedTeamTemplate.hallId === selectedHall.id ? syncedTeamTemplate : undefined;
    const deleteTarget = activityView ? sameHallTeamTemplate : template;
    const editable = Boolean(teamTemplate);
    const deletable = Boolean(canEdit && deleteTarget && onDeleteTemplate && deleteTarget.revision > 0);
    const day = activity?.day ?? null;
    const appliedTab = activityView && context?.tab === 'applied';
    const dayUse = appliedUseOnDay(uses, day);
    const newer = appliedTab && dayUse ? newerTeamTemplate(dayUse.template, templates) : undefined;
    const applied = activityView && selectedHall && isAppliedAt(template, selectedHall, day);
    const applicable = activityView && Boolean(selectedHall) && canChooseActivityTemplate &&
      template.hallId === selectedHall.id && availableTeamTemplateIds.has(template.id) && Boolean(syncedHallTeamTemplate) && !applied && !newer;
    const usageDays = uses.map(use => {
      const number = activity?.days?.find(entry => entry.date === use.eventDay)?.number ?? (use.eventDay === day ? activity?.dayNumber : undefined);
      return liveMapLabel(eventDayLabel(number, use.eventDay), use.template.revision);
    });
    // Card thumbnail and 预览 stay strictly read-only so previewing never triggers addEventMapTemplate / replacement checks.
    const openPreview = () => openModal({ kind: 'preview', template, editable });
    const openApply = () => { if (applicable && selectedHall) previewActivityTemplate(template, selectedHall); };
    let deleteAction: DeleteAction | undefined;
    if (activityView && canEditActivity && onRemoveActivityTemplate && pendingTemplateIds.has(template.id) && !liveTemplateIds.has(template.id)) {
      deleteAction = { label: `从本活动移除地图草稿 ${template.file.name}`, shortLabel: '移除草稿', onClick: () => openModal({ kind: 'remove-activity-template', template }) };
    } else if (deletable && deleteTarget) {
      deleteAction = { label: `从团队删除地图模板 ${deleteTarget.file.name}`, shortLabel: '删除', onClick: () => openModal({ kind: 'delete-template', template: deleteTarget }) };
    }
    const canSync = Boolean(newer && selectedHall && newer.hallId === selectedHall.id && canChooseActivityTemplate && availableTeamTemplateIds.has(newer.id));
    const update: RevisionUpdate | undefined = newer && dayUse ? {
      from: dayUse.template.revision, to: newer.revision, dayLabel: currentDayLabel,
      onSync: canSync ? () => previewActivityTemplate(newer, selectedHall!) : undefined,
    } : undefined;
    const summary = activityView
      ? appliedTab
        ? sameHallTeamTemplate && sameHallTeamTemplate.revision !== template.revision
          ? `已套用修订 ${template.revision} · ${teamTemplateLabel(sameHallTeamTemplate.revision)}`
          : sameHallTeamTemplate ? teamTemplateLabel(sameHallTeamTemplate.revision) : `已套用修订 ${template.revision}`
        : teamTemplateLabel(template.revision)
      : undefined;
    const usesStale = Boolean(dayUse && syncedHallTeamTemplate && syncedHallTeamTemplate.revision > dayUse.template.revision);
    return <TemplateCard key={templateKey(template)} template={template} blocked={blocked} canEdit={canEdit && editable}
      onPreview={openPreview} onEdit={teamTemplate ? () => void act(() => onEditTemplate(teamTemplate)) : undefined}
      deleteAction={deleteAction}
      summary={summary}
      uses={usageDays.length ? usageDays.join('、') : undefined}
      usesStale={usesStale}
      update={update}
      apply={applicable ? { label: selectedConfiguration?.published ? '更新活动地图' : '套用到活动', onClick: openApply } : undefined} />;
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
          title: '从本活动移除会场', label: '确认从活动移除',
          summary: `移除「${modal.venue.name}」及其在本活动各举办日关联的展厅。会场和展厅仍保存在团队目录。`,
          execute: onRemoveActivityVenue ? () => onRemoveActivityVenue(modal.venue) : undefined,
        };
      case 'remove-activity-hall':
        return {
          title: '从本活动移除展厅', label: '确认从活动移除',
          summary: `移除「${modal.hall.name}」在本活动各举办日的关联。展厅仍保存在团队目录。`,
          execute: onRemoveActivityHall ? () => onRemoveActivityHall(modal.hall) : undefined,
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

  function previewLabelsForModal(): { text: string; tone?: 'team' | 'live' | 'stale' | 'draft' }[] {
    if (modal?.kind !== 'preview' && modal?.kind !== 'apply') return [];
    const template = modal.template;
    if (!activityView || !activity) return [{ text: `修订 ${template.revision}` }];
    if (modal.kind === 'preview' && modal.activityDraft) return [{ text: activityDraftLabel(currentDayLabel, template.revision), tone: 'draft' }];
    const labels: { text: string; tone?: 'team' | 'live' | 'stale' | 'draft' }[] = [];
    const team = templates.find(row => row.id === template.id && row.hallId === template.hallId);
    if (team) labels.push({ text: teamTemplateLabel(team.revision), tone: 'team' });
    if (!team || team.revision !== template.revision) labels.push({ text: `预览修订 ${template.revision}` });
    const live = modal.kind === 'apply' ? applyLiveUse
      : liveTemplateUses.find(use => use.eventDay === (activity.day ?? null) && use.template.id === template.id && use.template.hallId === template.hallId);
    if (live) {
      const sameTemplate = live.template.id === template.id;
      labels.push({ text: liveMapLabel(modal.kind === 'apply' ? eventDayLabel(modal.dayNumber, modal.day) : currentDayLabel, live.template.revision,
        sameTemplate ? undefined : live.template.file.name),
      tone: sameTemplate && live.template.revision === (team?.revision ?? template.revision) ? 'live' : 'stale' });
    }
    return labels;
  }
  const previewLabels = previewLabelsForModal();
  const previewDeleteTarget = modal?.kind === 'preview' && !modal.activityDraft && canEdit && onDeleteTemplate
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
          onChange={event => activity.onDayChange?.(event.currentTarget.value)}>
          {activity.days.map(({ date, number }) => <option key={date} value={date}>第{number}天 · {date}</option>)}
        </select>
      </label> : <span className="map-management-muted">第{activity.dayNumber}天{activity.day ? ` · ${activity.day}` : ' · 日期待定'}</span>)}
      {!activityOnly && activity && <nav className="map-management-tabs" aria-label="地图管理页面">
        <button type="button" aria-current={activeTab === 'venues' ? 'page' : undefined} disabled={blocked} onClick={() => { setTab('venues'); setActionError(''); }}><Building2 size={16} />会场管理</button>
        <button type="button" aria-current={activeTab === 'activity' ? 'page' : undefined} disabled={blocked} onClick={() => { setTab('activity'); setActionError(''); }}><MapIcon size={16} />活动地图</button>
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
              action={{ label: `从本活动移除会场 ${selectedVenue.name}`, onClick: () => openModal({ kind: 'remove-activity-venue', venue: selectedVenue }) }} />
              : selectedVenueDetails && onDeleteVenue && <DeleteButton disabled={blocked}
                action={{ label: `从团队删除会场 ${selectedVenueDetails.name}`, onClick: () => openModal({ kind: 'delete-venue', venue: selectedVenueDetails }) }} />)}
            {(activityView ? onAttachVenue : onCreateVenue) && <button className="map-management-icon" type="button" aria-label={activityView ? '添加会场到活动' : '新增会场'} disabled={blocked}
              onClick={() => openModal({ kind: activityView ? 'pick-venue' : 'venue' })}><Plus size={17} /></button>}
          </div>
        </div>
        <div className="map-management-navigation-list">{shownVenues.map(venue => {
          const venueHallCount = shownHalls.filter(hall => hall.venue_id === venue.id).length;
          return <button type="button" className="map-management-row" key={venue.id} aria-pressed={!showUnassigned && selectedVenue?.id === venue.id}
            disabled={blocked} onClick={() => chooseVenue(venue.id)}><Building2 size={17} />
            <span><strong>{venue.name}</strong><small>{venueHallCount} 个展厅</small></span>
            <ChevronRight size={14} /></button>;
        })}</div>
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
            const status = activityView ? hallStatus(hallConfigurations.get(hall.id)) : `${templates.filter(template => template.hallId === hall.id).length} 份模板`;
            return <button className="map-management-row" type="button" key={hall.id} aria-pressed={selectedHall?.id === hall.id}
              disabled={blocked} onClick={() => chooseHall(hall.id)}>
              <span><strong>{hall.name}</strong>{status && <small>{status}</small>}</span><ChevronRight size={14} />
            </button>;
          })}</div>
          {selectedVenue && !venueHalls.length && !loading && <p className="map-management-empty-copy">这个会场尚未添加展厅。</p>}
          {activityView && selectedConfiguration && <div className="map-management-hall-actions">
            {selectedConfiguration.published && onViewActivityMap && <button className="map-management-link" type="button" disabled={blocked}
              onClick={() => void act(() => onViewActivityMap(selectedConfiguration.published!))}><Eye size={14} />查看活动地图</button>}
            {selectedConfiguration.draft && !selectedConfiguration.published && <>
              <button className="map-management-link" type="button" disabled={blocked}
                onClick={() => openModal({ kind: 'preview', template: selectedConfiguration.draft!, activityDraft: true })}><Eye size={14} />预览活动草稿</button>
              {canEditActivity && onOpenActivityDraft && <button className="map-management-link" type="button" disabled={activityMutationDisabled}
                onClick={() => void act(() => onOpenActivityDraft(selectedConfiguration.draft!))}><Pencil size={14} />编辑活动草稿</button>}
              {canEditActivity && onUnapplyTemplate && selectedConfiguration.draft.source &&
                <button className="map-management-link map-management-danger" type="button" disabled={activityMutationDisabled} onClick={unapplyCurrentDraft}>放弃活动草稿</button>}
            </>}
          </div>}
        </>}
      </aside>
      <main className="map-management-main">
        <div className="map-management-main-heading">
          <div>
            <p className="map-management-breadcrumb">{showUnassigned ? '团队模板库' : [selectedVenue?.name, selectedHall?.name].filter(Boolean).join(' / ') || '团队模板库'}</p>
            <h3>{showUnassigned ? '未分配模板' : '地图模板'} {!activityView && <span>{displayedTemplates.length}</span>}</h3>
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
        {activityView && selectedHall ? <ActivityMapTemplateTabs key={selectedHall.id} hallId={selectedHall.id}
          currentDay={activity?.day ?? null} templates={templates} appliedTemplates={liveTemplateUses}
          loading={loading} disabled={blocked} renderTemplate={renderTemplate} />
          : displayedTemplates.length ? <div className="map-management-template-grid">{displayedTemplates.map(template => renderTemplate(template))}</div>
          : !loading && <div className="map-management-empty">
            <MapIcon size={28} /><strong>{showUnassigned ? '没有未分配的模板' : selectedHall ? '这个展厅还没有地图模板' : '请先选择展厅'}</strong>
            {selectedHall && canEdit && !showUnassigned && <p>可新建空白地图模板或上传底图。</p>}
          </div>}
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
            onClick={() => { if (confirmation.execute) void act(confirmation.execute, () => setModal(returnPicker)); }}>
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
          const applied = isAppliedAt(template, modal.hall, activity?.day ?? null);
          const applicable = canChooseActivityTemplate && availableTeamTemplateIds.has(template.id) && !applied;
          return <CatalogueOption key={templateKey(template)} name={template.file.name}
            detail={applied ? `${teamTemplateLabel(template.revision)} · ${liveMapLabel(currentDayLabel, template.revision)}` : teamTemplateLabel(template.revision)}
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
        <MapGeometryPreview file={modal.template.file} large />
        <div className="map-management-preview-meta">
          <span>{draftCount(modal.template.file)} 个摊位</span>
          {previewLabels.map(label => <span key={label.text} className={label.tone ? `map-management-revision-label is-${label.tone}` : undefined}>{label.text}</span>)}
          <span>{modal.template.file.background ? `底图 ${modal.template.file.background.width} × ${modal.template.file.background.height}` : '空白底图'}</span>
        </div>
        {modal.kind === 'apply' && canEditActivity && <p className="map-management-picker-note">
          {applyDateChanged ? '操作日期已变更。请关闭预览后重新选择模板。' : isApplied ? '当天已套用此修订，可查看活动地图。' : applyEmpty
            ? '请先在模板中添加摊位，再套用到活动。' : applyMap
              ? `将以${teamTemplateLabel(modal.template.revision)}替换第${modal.dayNumber}天现场生效中的地图。打开时已自动核对现有任务的摊位匹配，没有冲突即可直接确认。`
              : applyConfiguration?.draft
                ? '套用后活动成员可直接使用这张地图。要保留活动草稿的修改，请打开该草稿后套用。'
                : '套用后，活动成员可在当天的现场使用此展厅地图。'}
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
          {((modal.kind === 'preview' && (modal.activityDraft ? canEditActivity && onOpenActivityDraft : canEdit && modal.editable !== false)) ||
            (modal.kind === 'apply' && applyEmpty && canEdit)) &&
            <button className="map-management-button is-primary" type="button" disabled={blocked}
              onClick={() => void act(() => modal.kind === 'preview' && modal.activityDraft ? onOpenActivityDraft?.(modal.template)
                : onEditTemplate(templates.find(row => row.id === modal.template.id) ?? modal.template), () => setModal(undefined))}>
              <Pencil size={15} />编辑{modal.kind === 'preview' && modal.activityDraft ? '活动草稿' : '模板'}
            </button>}
          {modal.kind === 'apply' && canEditActivity && !isApplied && !applyDateChanged && !applyEmpty && <>
            {replacing && onPreviewReplacement && !checkingReplacement && <button type="button" className="map-management-button"
              disabled={activityMutationDisabled} onClick={checkReplacement}>{replacementPreview ? '重新核对' : '核对摊位匹配'}</button>}
            {onApplyTemplate && <button type="button"
              className={`map-management-button is-primary${replacing && replacementGate.allowed ? ' is-ready' : ''}`}
              disabled={activityMutationDisabled || !replacementGate.allowed}
              onClick={() => {
                if (!replacementGate.allowed || (replacing && !(applyMap && replacementPreview))) return;
                void act(() => onApplyTemplate(modal.template, modal.hall, replacing && applyMap && replacementPreview
                  ? { map: applyMap, preview: replacementPreview } : undefined), () => { resetReplacementCheck(); setModal(undefined); });
              }}>
              {pending && !checkingReplacement ? replacing ? '正在更新…' : '正在套用…' : confirmApplyLabel(replacing)}
            </button>}
          </>}
        </div>
      </>}
    </Dialog>}
    {pending && <span className="map-management-processing" role="status">正在处理…</span>}
  </section>;
}

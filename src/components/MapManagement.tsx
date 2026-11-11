import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRight, Building2, Check, ChevronRight, Eye, FilePlus2, FolderOpen, ImagePlus, Layers3, Map as MapIcon, MessageCircle, Pencil, Plus, RefreshCw, X } from 'lucide-react';
import { boothHitPolygon, boothLabelPoint, generateBoothUnits } from '../domain/booths.ts';
import type { MapTemplateFile } from '../domain/map-template-file.ts';
import type { CloudMapDraft } from '../lib/cloud-map-drafts.ts';
import { activityMapTemplateChoices } from '../lib/map-management.ts';
import type { EventMapRow, HallRow, MapReplacementPreview } from '../lib/event-maps.ts';
import { operationId } from '../lib/id.ts';
import type { Venue, VenueInput } from '../lib/venues.ts';
import './map-management.css';

export type MapManagementActivityHall = {
  hall: HallRow;
  venue: Pick<Venue, 'id' | 'name'>;
  draft?: CloudMapDraft;
  published?: EventMapRow;
};

export type MapManagementActivity = {
  id: string;
  name: string;
  dayNumber: number;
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
  activityTemplates?: readonly CloudMapDraft[];
  activity?: MapManagementActivity;
  venueChatEditor?: VenueChatEditor;
  loading?: boolean;
  busy?: boolean;
  error?: string;
  canEdit?: boolean;
  canEditActivity?: boolean;
  activityOnly?: boolean;
  initialTab?: 'venues' | 'activity' | 'templates';
  onRetry?: () => void | Promise<void>;
  onCreateVenue?: (input: VenueInput) => Promise<Venue>;
  onEditVenue?: (venue: Venue, input: VenueInput) => Promise<Venue>;
  onCreateHall?: (venue: Venue, name: string) => Promise<HallRow>;
  onEditHall?: (hall: HallRow, name: string) => Promise<HallRow>;
  onCreateTemplate?: (hall: HallRow | undefined, kind: 'blank' | 'image') => void | Promise<void>;
  onEditTemplate: (template: CloudMapDraft) => void | Promise<void>;
  onAddActivityHall?: (hall: HallRow) => Promise<void>;
  onAddActivityTemplate?: (template: CloudMapDraft) => Promise<void>;
  onCreateActivityDraft?: (hall: HallRow) => void | Promise<void>;
  onOpenActivityDraft?: (draft: CloudMapDraft) => void | Promise<void>;
  onApplyTemplate?: (template: CloudMapDraft, hall: HallRow) => Promise<void>;
  onPreviewReplacement?: (template: CloudMapDraft, map: EventMapRow) => Promise<MapReplacementPreview>;
  onReplacePublished?: (template: CloudMapDraft, map: EventMapRow, preview: MapReplacementPreview) => Promise<void>;
  onAssignTemplate?: (template: CloudMapDraft, hall: HallRow) => Promise<CloudMapDraft>;
  onViewPublished?: (map: EventMapRow) => void | Promise<void>;
  onBusyChange?: (busy: boolean) => void;
  onDialogOpenChange?: (open: boolean) => void;
};

type ModalState =
  | { kind: 'venue'; venue?: Venue }
  | { kind: 'venue-chat'; venue: Pick<Venue, 'id' | 'name'> }
  | { kind: 'hall'; venue: Venue; hall?: HallRow }
  | { kind: 'preview'; template: CloudMapDraft; activityDraft?: boolean; activityTemplate?: boolean }
  | { kind: 'pick'; target: MapManagementActivityHall }
  | { kind: 'activity-template'; returnTo?: MapManagementActivityHall }
  | { kind: 'add-hall' };

const blankVenue = { name: '', address: '', description: '' };
const draftCount = (file: MapTemplateFile) => file.cells.reduce((count, cell) => count + (cell.split === 'double' ? 2 : 1), 0);
const errorMessage = (error: unknown) => error instanceof Error ? error.message : '操作结果暂未确认，请重试。';
const nameOrder = new Intl.Collator('zh-CN', { numeric: true });
const compareNamedRows = (a: { name: string; id: string }, b: { name: string; id: string }) =>
  nameOrder.compare(a.name, b.name) || a.id.localeCompare(b.id);
const templateKey = (template: CloudMapDraft) => `${template.id}:${template.revision}`;

/** Renders the saved geometry, including actual a/b split directions. No preview data is synthesized. */
export function MapGeometryPreview({ file, large = false }: { file: MapTemplateFile; large?: boolean }) {
  const shapes = useMemo(() => file.cells.flatMap((cell, index) => {
    try { return generateBoothUnits([cell], file.numbering).map(unit => ({ unit, key: `${index}:${unit.id}` })); }
    catch { return [{ unit: { id: cell.id, cellId: cell.id, prefix: cell.prefix, number: cell.number, suffix: '', code: '', hitArea: cell.geometry }, key: `${index}:raw` }]; }
  }), [file]);
  const width = 1000;
  const ratio = file.background ? file.background.width / file.background.height : 1.5;
  const height = width / ratio;
  const size = Math.max(width, height);

  return <div className={`map-management-geometry${large ? ' is-large' : ''}`}>
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" aria-label={`${file.name}，${draftCount(file)} 个摊位`} role="img">
      <rect className="map-management-canvas" width={width} height={height} />
      {shapes.map(({ unit, key }) => {
        const area = unit.hitArea;
        const polygon = boothHitPolygon(area);
        const center = boothLabelPoint(area);
        const fontSize = Math.min(area.width * width / Math.max(unit.code.length * .62, 2), area.height * height * .3, size * .022);
        return <g key={key}>
          {polygon ? <polygon className="map-management-booth" points={polygon.map(point => `${point.x * width},${point.y * height}`).join(' ')} />
            : <rect className="map-management-booth" x={area.x * width} y={area.y * height} width={area.width * width} height={area.height * height} />}
          {large && fontSize >= size * .006 && <text x={center.x * width} y={center.y * height} fontSize={fontSize} textAnchor="middle" dominantBaseline="central">{unit.code}</text>}
        </g>;
      })}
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

function TemplateCard({ template, blocked, canEdit, selected, onPreview, onEdit }: {
  template: CloudMapDraft; blocked: boolean; canEdit: boolean; selected?: boolean; onPreview: () => void; onEdit?: () => void;
}) {
  return <article className={`map-management-template${selected ? ' is-selected' : ''}`}>
    <button type="button" className="map-management-template-preview" disabled={blocked} onClick={onPreview} aria-label={`预览 ${template.file.name}`} aria-pressed={selected === undefined ? undefined : selected}>
      <MapGeometryPreview file={template.file} />
      <span className="map-management-template-copy"><strong>{template.file.name}</strong><small>{draftCount(template.file)} 个摊位 · 修订 {template.revision}</small></span>
    </button>
    <div className="map-management-template-actions">
      <button type="button" className="map-management-link" disabled={blocked} onClick={onPreview}><Eye size={14} />预览</button>
      {onEdit && canEdit && <button type="button" className="map-management-link" disabled={blocked} onClick={onEdit}><Pencil size={14} />编辑模板<ArrowRight size={13} /></button>}
    </div>
  </article>;
}

export default function MapManagement({ teamName, venues, halls, templates, activityTemplates = [], activity, venueChatEditor, loading = false, busy = false, error,
  canEdit = false, canEditActivity = canEdit, activityOnly = false, initialTab = 'venues', onRetry, onCreateVenue, onEditVenue, onCreateHall, onEditHall,
  onCreateTemplate, onEditTemplate, onAddActivityHall, onCreateActivityDraft, onOpenActivityDraft, onApplyTemplate,
  onPreviewReplacement, onReplacePublished, onViewPublished, onAssignTemplate, onBusyChange, onDialogOpenChange, onAddActivityTemplate }: MapManagementProps) {
  const [tab, setTab] = useState(initialTab);
  const [venueId, setVenueId] = useState('');
  const [hallId, setHallId] = useState('');
  const [unassigned, setUnassigned] = useState(false);
  const [modal, setModal] = useState<ModalState>();
  const [venueInput, setVenueInput] = useState(blankVenue);
  const [hallName, setHallName] = useState('');
  const [candidateId, setCandidateId] = useState('');
  const [replacementPreview, setReplacementPreview] = useState<MapReplacementPreview>();
  const [sourceHallId, setSourceHallId] = useState('');
  const [pending, setPending] = useState(false);
  const [chatPending, setChatPending] = useState(false);
  const [actionError, setActionError] = useState('');
  const actionInFlight = useRef(false);
  const mounted = useRef(true);
  const venueAttempt = useRef<VenueInput | undefined>(undefined);
  const headingId = useId();
  const blocked = busy || loading || pending || chatPending;
  const selectedVenue = venues.find(venue => venue.id === venueId) ?? venues[0];
  const venueHalls = halls.filter(hall => hall.venue_id === selectedVenue?.id);
  const selectedHall = venueHalls.find(hall => hall.id === hallId) ?? venueHalls[0];
  const hallIds = new Set(halls.map(hall => hall.id));
  const unassignedTemplates = templates.filter(template => !template.hallId || !hallIds.has(template.hallId));
  const displayedTemplates = unassigned ? unassignedTemplates : templates.filter(template => !!selectedHall && template.hallId === selectedHall.id);
  const activeTab = activity ? tab === 'templates' && canEditActivity ? 'templates' : activityOnly || tab === 'activity' ? 'activity' : 'venues' : 'venues';
  const addedHallIds = new Set(activity?.halls.map(row => row.hall.id) ?? []);
  const availableHalls = halls.filter(hall => !addedHallIds.has(hall.id));
  const venueGroups = activity?.halls.reduce<Map<string, { venue: Pick<Venue, 'id' | 'name'>; rows: MapManagementActivityHall[] }>>((groups, row) => {
    const group = groups.get(row.venue.id);
    if (group) group.rows.push(row); else groups.set(row.venue.id, { venue: row.venue, rows: [row] });
    return groups;
  }, new Map());
  const pickerTarget = modal?.kind === 'pick' ? activity?.halls.find(row => row.hall.id === modal.target.hall.id) : undefined;
  const pinned = new Set(activityTemplates.map(templateKey));
  const sources = templates.filter(template => !template.eventId && template.revision > 0 && !('localOnly' in template && template.localOnly) &&
    !pinned.has(templateKey(template)) && (template.hallId ? hallIds.has(template.hallId) : Boolean(onAssignTemplate)));
  const candidates = modal?.kind === 'activity-template' ? sources : activityMapTemplateChoices(activityTemplates, halls, pickerTarget?.hall.id ?? '').matching;
  const candidate = candidates.find(template => templateKey(template) === candidateId);
  const sourceHall = halls.find(hall => hall.id === sourceHallId);
  const candidateNeedsAssignment = modal?.kind === 'activity-template' && Boolean(candidate && !candidate.hallId);
  const chatVenue = modal?.kind === 'venue' || modal?.kind === 'venue-chat' ? modal.venue : undefined;
  const setChatBusy = useCallback((saving: boolean) => {
    setChatPending(saving);
    onBusyChange?.(saving);
  }, [onBusyChange]);
  const roomEditor = canEditActivity && chatVenue && venueChatEditor?.venueIds.has(chatVenue.id)
    ? venueChatEditor.render(chatVenue.id, blocked, setChatBusy) : null;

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

  function openModal(next: ModalState) {
    if (blocked) return;
    setActionError('');
    setCandidateId('');
    setReplacementPreview(undefined);
    setSourceHallId('');
    if (next.kind === 'venue') setVenueInput(next.venue ? { name: next.venue.name, address: next.venue.address ?? '', description: next.venue.description ?? '' } : blankVenue);
    if (next.kind === 'hall') setHallName(next.hall?.name ?? '');
    setModal(next);
  }
  function closeModal() { if (!blocked) { setModal(undefined); setActionError(''); } }
  function chooseVenue(id: string) { setVenueId(id); setHallId(''); setUnassigned(false); }
  function chooseHall(id: string) { setHallId(id); setUnassigned(false); }
  function pickTemplate(row: MapManagementActivityHall) { openModal({ kind: 'pick', target: row }); }

  function submitVenue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEdit || modal?.kind !== 'venue' || (!modal.venue && !onCreateVenue) || (modal.venue && !onEditVenue)) return;
    const editing = modal.venue;
    const input = { name: venueInput.name.trim(), address: venueInput.address.trim(), description: venueInput.description.trim() };
    if (!input.name) return;
    const previous = venueAttempt.current;
    const request = previous?.name === input.name && previous.address === input.address && previous.description === input.description && (!editing || previous.id === editing.id)
      ? previous : { id: editing?.id ?? operationId(), ...input };
    venueAttempt.current = request;
    void act(async () => {
      const venue = editing ? await onEditVenue!(editing, request) : await onCreateVenue!(request);
      if (mounted.current) { chooseVenue(venue.id); setVenueInput(blankVenue); venueAttempt.current = undefined; }
    }, () => setModal(undefined));
  }

  function submitHall(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEdit || modal?.kind !== 'hall' || !hallName.trim() || (!modal.hall && !onCreateHall) || (modal.hall && !onEditHall)) return;
    const venue = modal.venue;
    const editing = modal.hall;
    void act(async () => {
      const hall = editing ? await onEditHall!(editing, hallName.trim()) : await onCreateHall!(venue, hallName.trim());
      if (mounted.current) { setVenueId(venue.id); chooseHall(hall.id); setHallName(''); }
    }, () => setModal(undefined));
  }

  const localError = actionError && <p className="map-management-error" role="alert">{actionError}</p>;
  const mutationDisabled = blocked || !canEdit;
  const activityMutationDisabled = blocked || !canEditActivity;

  return <section className="map-management" aria-labelledby={headingId} aria-busy={loading || pending || chatPending}>
    <header className="map-management-header">
      <div className="map-management-brand"><Layers3 size={21} aria-hidden="true" /><div><h2 id={headingId}>地图工作区</h2><p>StallRun · {teamName}</p></div></div>
      <nav className="map-management-tabs" aria-label="地图管理页面">
        {!activityOnly && <button type="button" aria-current={activeTab === 'venues' ? 'page' : undefined} disabled={blocked} onClick={() => { setTab('venues'); setActionError(''); }}><Building2 size={16} />会场管理</button>}
        {activity && <>
          <button type="button" aria-current={activeTab === 'activity' ? 'page' : undefined} disabled={blocked} onClick={() => { setTab('activity'); setActionError(''); }}><MapIcon size={16} />当天地图</button>
          {canEditActivity && <button type="button" aria-current={activeTab === 'templates' ? 'page' : undefined} disabled={blocked} onClick={() => { setTab('templates'); setActionError(''); }}><Layers3 size={16} />活动地图模板</button>}
        </>}
      </nav>
    </header>
    {error && <div className="map-management-feedback"><p className="map-management-error" role="alert">{error}</p>{onRetry && <button className="map-management-link" type="button" disabled={blocked} onClick={() => void act(onRetry)}><RefreshCw size={14} />重新读取</button>}</div>}
    {loading && <p className="map-management-feedback map-management-muted" role="status">正在读取会场、展厅与地图…</p>}
    {!modal && localError && <div className="map-management-feedback">{localError}</div>}
    {!canEdit && !activityOnly && <p className="map-management-permission">当前账号可以查看团队地图模板。团队管理者可以编辑。</p>}
    {activeTab === 'venues' ? <div className="map-management-columns">
      <aside className="map-management-column map-management-venues" aria-label="会场列表">
        <div className="map-management-column-heading"><h3>会场 <span>{venues.length}</span></h3><div className="map-management-heading-icons">{!unassigned && canEdit && selectedVenue && onEditVenue && <button className="map-management-icon" type="button" aria-label={`修改会场 ${selectedVenue.name}`} disabled={blocked} onClick={() => openModal({ kind: 'venue', venue: selectedVenue })}><Pencil size={14} /></button>}{canEdit && onCreateVenue && <button className="map-management-icon" type="button" aria-label="新增会场" disabled={blocked} onClick={() => openModal({ kind: 'venue' })}><Plus size={17} /></button>}</div></div>
        <div className="map-management-navigation-list">{venues.map(venue => <button type="button" className="map-management-row" key={venue.id} aria-pressed={!unassigned && selectedVenue?.id === venue.id} disabled={blocked} onClick={() => chooseVenue(venue.id)}><Building2 size={17} /><span><strong>{venue.name}</strong><small>{halls.filter(hall => hall.venue_id === venue.id).length} 个展厅</small></span><ChevronRight size={14} /></button>)}</div>
        {!venues.length && !loading && <p className="map-management-empty-copy">还没有会场。先创建会场，再添加展厅。</p>}
        <button type="button" className="map-management-unassigned" aria-pressed={unassigned} disabled={blocked} onClick={() => setUnassigned(true)}><FolderOpen size={16} /><span>未分配模板</span><small>{unassignedTemplates.length}</small></button>
      </aside>
      <aside className="map-management-column map-management-halls" aria-label="展厅列表">
        <div className="map-management-column-heading"><h3>展厅 <span>{unassigned ? '—' : venueHalls.length}</span></h3><div className="map-management-heading-icons">{!unassigned && canEdit && selectedVenue && selectedHall && onEditHall && <button className="map-management-icon" type="button" aria-label={`修改展厅 ${selectedHall.name}`} disabled={blocked} onClick={() => openModal({ kind: 'hall', venue: selectedVenue, hall: selectedHall })}><Pencil size={14} /></button>}{!unassigned && canEdit && selectedVenue && onCreateHall && <button className="map-management-icon" type="button" aria-label={`为${selectedVenue.name}新增展厅`} disabled={blocked} onClick={() => openModal({ kind: 'hall', venue: selectedVenue })}><Plus size={17} /></button>}</div></div>
        {unassigned ? <p className="map-management-empty-copy">这些模板还没有关联到现有展厅。打开编辑器可补充所属会场与展厅。</p> : <>
          <p className="map-management-column-subtitle">{selectedVenue?.name ?? '请先创建会场'}</p>
          <div className="map-management-navigation-list">{venueHalls.map(hall => <button className="map-management-row" type="button" key={hall.id} aria-pressed={selectedHall?.id === hall.id} disabled={blocked} onClick={() => chooseHall(hall.id)}><span><strong>{hall.name}</strong><small>{templates.filter(template => template.hallId === hall.id).length} 份模板</small></span><ChevronRight size={14} /></button>)}</div>
          {!venueHalls.length && !loading && <p className="map-management-empty-copy">这个会场尚未添加展厅。</p>}
        </>}
      </aside>
      <main className="map-management-main">
        <div className="map-management-main-heading"><div><p className="map-management-breadcrumb">{unassigned ? '团队模板库' : selectedVenue ? <>{selectedVenue.name}{selectedHall && <> / {selectedHall.name}</>}</> : '团队模板库'}</p><h3>{unassigned ? '未分配模板' : '地图模板'} <span>{displayedTemplates.length}</span></h3></div>
          {canEdit && onCreateTemplate && <div className="map-management-actions"><button className="map-management-button" type="button" disabled={mutationDisabled} onClick={() => void act(() => onCreateTemplate(unassigned ? undefined : selectedHall, 'image'))}><ImagePlus size={15} />上传底图</button><button className="map-management-button is-primary" type="button" disabled={mutationDisabled} onClick={() => void act(() => onCreateTemplate(unassigned ? undefined : selectedHall, 'blank'))}><FilePlus2 size={15} />{unassigned || !selectedHall ? '未归档空白模板' : '空白模板'}</button></div>}
        </div>
        {displayedTemplates.length ? <div className="map-management-template-grid">{displayedTemplates.map(template => <TemplateCard key={template.id} template={template} blocked={blocked} canEdit={canEdit} onPreview={() => openModal({ kind: 'preview', template })} onEdit={() => void act(() => onEditTemplate(template))} />)}</div>
          : !loading && <div className="map-management-empty"><MapIcon size={28} /><strong>{unassigned ? '没有未分配的模板' : selectedHall ? '这个展厅还没有地图模板' : '选择一个展厅开始制作地图'}</strong><p>{unassigned ? '团队模板都已关联到展厅。' : selectedHall ? '上传场馆底图，或使用空白底图创建第一份模板。' : '会场、展厅和地图模板分别管理，后续可用于不同活动。'}</p></div>}
        <p className="map-management-footnote">团队模板可在活动的不同日期复用，每次套用会生成独立草稿。</p>
      </main>
    </div> : activity && (activeTab === 'templates' ? <div className="map-management-activity">
      <div className="map-management-main-heading"><div><p className="map-management-breadcrumb">{activity.name}</p><h3>活动地图模板 <span>{activityTemplates.length}</span></h3></div>
        {canEditActivity && onAddActivityTemplate && <button type="button" className="map-management-button is-primary" disabled={activityMutationDisabled} onClick={() => openModal({ kind: 'activity-template' })}><Plus size={15} />加入已有模板</button>}
      </div>
      {activityTemplates.length ? <div className="map-management-template-grid">{activityTemplates.map(template => <TemplateCard key={templateKey(template)} template={template} blocked={blocked} canEdit={false}
        onPreview={() => openModal({ kind: 'preview', template, activityTemplate: true })} />)}</div> : !loading && <p className="map-management-empty-copy">这场活动还没有地图模板。加入模板后，各举办日都可使用同一修订。</p>}
    </div> : <div className="map-management-activity">
      <div className="map-management-main-heading"><div><p className="map-management-breadcrumb">{activity.name}</p><h3>第{activity.dayNumber}天地图配置</h3></div><div className="map-management-actions"><span className="map-management-completion">{activity.halls.filter(row => row.draft || row.published).length} / {activity.halls.length} 个展厅已配置</span>{canEditActivity && onAddActivityHall && <button type="button" className="map-management-button is-primary" disabled={activityMutationDisabled || !availableHalls.length} onClick={() => openModal({ kind: 'add-hall' })}><Plus size={15} />加入展厅</button>}</div></div>
      {venueGroups && [...venueGroups.values()].sort((a, b) => compareNamedRows(a.venue, b.venue)).map(group => <section className="map-management-venue-group" key={group.venue.id} aria-label={group.venue.name}>
        <div className="map-management-group-heading">
          <h4><Building2 size={17} />{group.venue.name}</h4>
          <div className="map-management-actions">
            <span className="map-management-completion">{group.rows.length} 个展厅</span>
            {canEditActivity && venueChatEditor?.venueIds.has(group.venue.id) && <button type="button" className="map-management-link"
              aria-label={`编辑${group.venue.name}场馆聊天室`} disabled={activityMutationDisabled} onClick={() => openModal({ kind: 'venue-chat', venue: group.venue })}>
              <MessageCircle size={15} />场馆聊天室
            </button>}
          </div>
        </div>
        <div className="map-management-activity-grid">{[...group.rows].sort((a, b) => compareNamedRows(a.hall, b.hall)).map(row => <article className="map-management-activity-card" key={row.hall.id}>
          <div className="map-management-card-heading"><h4>{row.hall.name}</h4><span className="map-management-status" data-status={row.published ? 'published' : row.draft ? 'draft' : 'missing'}>{row.published ? '已发布' : row.draft ? '独立草稿' : '未配置'}</span></div>
          {row.draft && !row.published ? <button type="button" className="map-management-activity-preview" disabled={blocked} aria-label={`预览 ${row.draft.file.name}`} onClick={() => openModal({ kind: 'preview', template: row.draft!, activityDraft: true })}><MapGeometryPreview file={row.draft.file} /></button> : <div className="map-management-activity-placeholder">{row.published ? <><Check size={24} /><span>活动地图已发布</span></> : <><MapIcon size={24} /><span>尚未配置地图</span></>}</div>}
          <div className="map-management-activity-copy"><strong>{row.published?.name ?? row.draft?.file.name ?? '为这个展厅准备地图'}</strong><p>{row.published ? `已发布地图${row.published.template ? ` · 版本 ${row.published.template.version}` : ''}` : row.draft ? `${draftCount(row.draft.file)} 个摊位 · 当天地图草稿` : '可套用本活动对应展厅的模板。'}</p></div>
          <div className="map-management-activity-actions">{row.published ? <>{onViewPublished && <button className="map-management-button" type="button" disabled={blocked} onClick={() => void act(() => onViewPublished(row.published!))}><Eye size={15} />查看已发布地图</button>}
            {canEditActivity && onPreviewReplacement && onReplacePublished && <button className="map-management-button" type="button" disabled={activityMutationDisabled} onClick={() => pickTemplate(row)}><Layers3 size={15} />更换已发布地图</button>}
          </> : <>
            {row.draft && onOpenActivityDraft && canEditActivity && <button className="map-management-button is-primary" type="button" disabled={activityMutationDisabled} onClick={() => void act(() => onOpenActivityDraft(row.draft!))}><Pencil size={15} />编辑活动草稿</button>}
            {canEditActivity && onApplyTemplate && <button className="map-management-button" type="button" disabled={activityMutationDisabled} onClick={() => pickTemplate(row)}><Layers3 size={15} />{row.draft ? '更换模板' : '选择模板'}</button>}
            {!row.draft && canEditActivity && onCreateActivityDraft && <button className="map-management-link" type="button" disabled={activityMutationDisabled} onClick={() => void act(() => onCreateActivityDraft(row.hall))}><Plus size={14} />从空白开始</button>}
          </>}</div>
        </article>)}</div>
      </section>)}
      {!activity.halls.length && !loading && <div className="map-management-empty"><Building2 size={28} /><strong>当天尚未加入展厅</strong><p>{availableHalls.length ? '加入已有展厅，再为每个展厅选择地图模板。' : '先在会场管理中创建会场和展厅，再加入举办日。'}</p></div>}
    </div>)}
    {modal && <Dialog title={modal.kind === 'venue-chat' ? '场馆聊天室' : modal.kind === 'venue' ? modal.venue ? '修改会场资料' : '新增会场' : modal.kind === 'hall' ? modal.hall ? '修改展厅名称' : '新增展厅' : modal.kind === 'preview' ? modal.template.file.name : modal.kind === 'pick' ? pickerTarget?.published ? '更换已发布地图' : '选择当天地图使用的模板' : modal.kind === 'activity-template' ? '加入活动地图模板' : '加入已有展厅'}
      subtitle={modal.kind === 'venue-chat' ? [venueChatEditor?.dayLabel, modal.venue.name].filter(Boolean).join(' · ') : modal.kind === 'hall' ? modal.venue.name : modal.kind === 'pick' ? `${modal.target.venue.name} / ${modal.target.hall.name}` : modal.kind === 'preview' ? modal.template.location ? `${modal.template.location.venueName} / ${modal.template.location.hallName}` : '未分配模板' : undefined}
      blocked={blocked} onClose={closeModal}>
      {modal.kind === 'venue-chat' && roomEditor}
      {modal.kind === 'venue' && <form className="map-management-form" onSubmit={submitVenue}>
        <label>会场名称<input autoFocus required maxLength={200} value={venueInput.name} disabled={blocked} onChange={event => setVenueInput({ ...venueInput, name: event.currentTarget.value })} placeholder="例如 東京ビッグサイト" /></label>
        <label>地址<input maxLength={300} value={venueInput.address} disabled={blocked} onChange={event => setVenueInput({ ...venueInput, address: event.currentTarget.value })} /></label>
        <label>说明<textarea rows={3} maxLength={2000} value={venueInput.description} disabled={blocked} onChange={event => setVenueInput({ ...venueInput, description: event.currentTarget.value })} /></label>
        {localError}<div className="map-management-dialog-actions"><button className="map-management-button" type="button" disabled={blocked} onClick={closeModal}>取消</button><button className="map-management-button is-primary" type="submit" disabled={mutationDisabled || !venueInput.name.trim()}>{pending ? '正在保存…' : '保存会场'}</button></div>
      </form>}
      {modal.kind === 'venue' && roomEditor && <section className="map-management-venue-chat">
        <h4>场馆聊天室</h4>
        <p className="map-management-muted">{venueChatEditor?.dayLabel}</p>
        {roomEditor}
      </section>}
      {modal.kind === 'hall' && <form className="map-management-form" onSubmit={submitHall}>
        <label>展厅名称<input autoFocus required maxLength={200} value={hallName} disabled={blocked} onChange={event => setHallName(event.currentTarget.value)} placeholder="例如 東１２３" /></label>
        <p className="map-management-muted">展厅属于「{modal.venue.name}」。地图将通过展厅 ID 关联。</p>
        {localError}<div className="map-management-dialog-actions"><button className="map-management-button" type="button" disabled={blocked} onClick={closeModal}>取消</button><button className="map-management-button is-primary" type="submit" disabled={mutationDisabled || !hallName.trim()}>{pending ? '正在保存…' : '保存展厅'}</button></div>
      </form>}
      {modal.kind === 'preview' && <><MapGeometryPreview file={modal.template.file} large /><div className="map-management-preview-meta"><span>{draftCount(modal.template.file)} 个摊位</span><span>修订 {modal.template.revision}</span><span>{modal.template.file.background ? `底图 ${modal.template.file.background.width} × ${modal.template.file.background.height}` : '空白底图'}</span></div>{localError}<div className="map-management-dialog-actions"><button className="map-management-button" type="button" disabled={blocked} onClick={closeModal}>关闭预览</button>{!modal.activityTemplate && (modal.activityDraft ? canEditActivity && onOpenActivityDraft : canEdit) && <button className="map-management-button is-primary" type="button" disabled={blocked} onClick={() => void act(() => modal.activityDraft ? onOpenActivityDraft?.(modal.template) : onEditTemplate(modal.template), () => setModal(undefined))}><Pencil size={15} />编辑{modal.activityDraft ? '活动草稿' : '模板'}</button>}</div></>}
      {(modal.kind === 'pick' || modal.kind === 'activity-template') && <>
          <p className="map-management-picker-note">{modal.kind === 'activity-template' ? '选择要加入活动的模板修订。加入后可在多个举办日使用。'
            : pickerTarget?.published ? '选择对应展厅的模板，先核对现有清单的摊位匹配。确认后更新当天地图。'
              : '选择活动模板并预览，确认后会生成当天的地图草稿。'}</p>
          {candidates.length ? <div className="map-management-picker-layout">
            <div className="map-management-picker-list">
              {candidates.map(template => <TemplateCard key={templateKey(template)} template={template} canEdit={false} blocked={blocked}
                selected={candidateId === templateKey(template)} onPreview={() => { setCandidateId(templateKey(template)); setReplacementPreview(undefined); setActionError(''); }} />)}
            </div>
            <div className="map-management-picker-preview">{candidate ? <>
              <h4>{candidate.file.name}</h4><MapGeometryPreview file={candidate.file} large />
              <p className="map-management-muted">{draftCount(candidate.file)} 个摊位 · 修订 {candidate.revision}</p>
              {candidateNeedsAssignment && <label className="map-management-picker-assignment">归档到展厅<select value={sourceHallId} disabled={blocked} onChange={event => setSourceHallId(event.currentTarget.value)}>
                <option value="">选择展厅</option>{halls.map(hall => <option key={hall.id} value={hall.id}>{venues.find(venue => venue.id === hall.venue_id)?.name} / {hall.name}</option>)}
              </select></label>}
            </> : <div className="map-management-empty"><Eye size={25} /><p>选择模板以预览地图。</p></div>}</div>
          </div> : <div className="map-management-empty"><Layers3 size={26} /><strong>{modal.kind === 'activity-template' ? '暂无可加入的团队模板修订' : '这个展厅还没有活动模板'}</strong>
            <p>{modal.kind === 'activity-template' ? '可在会场管理制作并保存新的团队模板。' : '先将对应展厅的团队模板加入活动。'}</p></div>}
          {pickerTarget?.draft && !pickerTarget.published && <p className="map-management-picker-note">套用将更新当天地图草稿，请先确认已保存需要保留的修改。</p>}
          {replacementPreview && <p className="map-management-picker-note" role="status">
            {replacementPreview.blocked.length
              ? <>以下摊位无法按新地图编号唯一匹配，请修正模板后重新核对。<br />{replacementPreview.blocked.join('、')}</>
              : `已核对 ${replacementPreview.matched_count} 个有清单资料的摊位，新地图共 ${replacementPreview.booth_count} 个摊位。`}
          </p>}
          {localError}<div className="map-management-dialog-actions">
            <button type="button" className="map-management-button" disabled={blocked} onClick={closeModal}>取消</button>
            {modal.kind === 'pick' && onAddActivityTemplate && <button type="button" className="map-management-button" disabled={activityMutationDisabled}
              onClick={() => openModal({ kind: 'activity-template', returnTo: modal.target })}>加入活动模板</button>}
            {modal.kind === 'activity-template' ? <button type="button" className="map-management-button is-primary"
              disabled={activityMutationDisabled || !candidate || !onAddActivityTemplate || (candidateNeedsAssignment && (!sourceHall || !onAssignTemplate))}
              onClick={() => {
                if (!candidate || !onAddActivityTemplate) return;
                void act(async () => {
                  const template = candidateNeedsAssignment && sourceHall && onAssignTemplate ? await onAssignTemplate(candidate, sourceHall) : candidate;
                  await onAddActivityTemplate(template);
                }, () => modal.returnTo ? openModal({ kind: 'pick', target: modal.returnTo }) : setModal(undefined));
              }}>{pending ? '正在加入…' : candidateNeedsAssignment ? '归档并加入活动' : '加入活动'}</button> : pickerTarget?.published ? <>
              <button type="button" className={`map-management-button${replacementPreview ? '' : ' is-primary'}`}
                disabled={activityMutationDisabled || !candidate || !onPreviewReplacement}
                onClick={() => {
                  if (!candidate || !onPreviewReplacement || !pickerTarget.published) return;
                  const map = pickerTarget.published;
                  void act(async () => { setReplacementPreview(await onPreviewReplacement(candidate, map)); });
                }}>{replacementPreview ? '重新核对' : '核对摊位匹配'}</button>
              {replacementPreview && !replacementPreview.blocked.length && <button type="button" className="map-management-button is-primary"
                disabled={activityMutationDisabled || !candidate || !onReplacePublished}
                onClick={() => {
                  if (!candidate || !onReplacePublished || !pickerTarget.published) return;
                  const map = pickerTarget.published;
                  void act(() => onReplacePublished(candidate, map, replacementPreview), () => setModal(undefined));
                }}>确认更换</button>}
            </> :
              <button type="button" className="map-management-button is-primary" disabled={activityMutationDisabled || !candidate || !pickerTarget || !onApplyTemplate}
                onClick={() => { if (candidate && pickerTarget && !pickerTarget.published && onApplyTemplate) void act(() => onApplyTemplate(candidate, pickerTarget.hall), () => setModal(undefined)); }}>
                {pending ? '正在套用…' : '确认套用'}</button>}
          </div>
      </>}
      {modal.kind === 'add-hall' && <>
        <p className="map-management-picker-note">选择「{activity?.name}」第{activity?.dayNumber}天使用的展厅。</p>
        <div className="map-management-add-halls">{venues.map(venue => {
          const rows = availableHalls.filter(hall => hall.venue_id === venue.id);
          return !!rows.length && <section key={venue.id}><h4><Building2 size={16} />{venue.name}</h4>{rows.map(hall => <div className="map-management-add-hall" key={hall.id}><span>{hall.name}</span><button type="button" className="map-management-button" disabled={activityMutationDisabled || !onAddActivityHall} onClick={() => { if (onAddActivityHall) void act(() => onAddActivityHall(hall)); }}><Plus size={14} />加入当天</button></div>)}</section>;
        })}</div>
        {!availableHalls.length && <p className="map-management-empty-copy">所有已有展厅都已加入当天。可到会场管理创建更多展厅。</p>}
        {localError}<div className="map-management-dialog-actions"><button type="button" className="map-management-button" disabled={blocked} onClick={closeModal}>完成</button></div>
      </>}
    </Dialog>}
    {pending && <span className="map-management-processing" role="status">正在处理…</span>}
  </section>;
}

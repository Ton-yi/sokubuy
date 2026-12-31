import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ClipboardList, Cloud, FileJson, FileUp, MapPin, RefreshCw, ScanLine } from 'lucide-react';
import type { SupportedLocale } from '../i18n/index.ts';
import { getTasksTranslator, useTasksMessages } from '../i18n/tasks.ts';
import { normalizeBoothText } from '../domain/booths.ts';
import { openBoothInfoUrl, resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import { loadBuiltInCloudDemandFile, readCloudDemandFile, type CloudDemandFile } from '../lib/cloud-demand-file.ts';
import {
  applyAllOccupiedHalfAlignments,
  applyOccupiedHalfAlignmentAction,
  buildCloudDemandPreviewDocument,
  buildOccupiedHalfAlignmentPlan,
  commitCloudDemand,
  filterPendingOccupiedHalfPlan,
  loadCloudDemandTasks,
  previewCloudDemand,
  serializeCloudDemandOverrides,
  type CloudDemandBoothRewrite,
  type CloudDemandMatch,
  type CloudDemandPreview,
  type CloudDemandPreviewRow,
  type CloudDemandTask,
  type FieldDemandImage,
  type OccupiedHalfAlignmentAction,
  type OccupiedHalfAlignmentPlan,
  type OccupiedHalfConflictInfo,
} from '../lib/cloud-demand.ts';
import { loadEventBooths, loadEventMaps, type EventBoothRow, type EventMapRow } from '../lib/event-maps.ts';
import { taskBoothPhoto, taskCatalogImages, taskProductImages } from '../lib/field-task-images.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { FieldImageGallery } from './FieldPhotoGallery.tsx';
import { FieldDemandGallery } from './FieldTaskLocationEditor.tsx';
import './cloud-demand.css';

interface ActivityProps {
  client: SupabaseClient;
  teamId: string;
  eventId: string;
}

interface Props extends ActivityProps {
  userId: string;
  eventName: string;
  day?: string | null;
  dayNumber?: number;
  dayCount?: number;
  canManage: boolean;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onDraftChange?: (open: boolean) => void;
}

type Draft = { name: string; document: CloudDemandFile };
type Overrides = ReadonlyMap<string, CloudDemandMatch>;
type Rewrites = ReadonlyMap<string, CloudDemandBoothRewrite>;
type Review = { result: CloudDemandPreview; overrides: Overrides; rewrites: Rewrites; tasksSynced?: boolean };
type ReadState = { rows: CloudDemandTask[]; error?: string };

const STATUS_KEYS = {
  ready: 'cdiStatusImportable',
  duplicate: 'cdiStatusImported',
  unmatched: 'cdiStatusUnmatched',
  ambiguous: 'cdiStatusNeedsConfirm',
  conflict: 'cdiStatusConflict',
} as const;
const TASK_STATUS_KEYS = {
  assigned: 'cdiExecAssigned',
  en_route: 'cdiExecEnRoute',
  queuing: 'cdiExecQueuing',
  buying: 'cdiExecBuying',
  done: 'cdiExecDone',
} as const;
const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY', maximumFractionDigits: 0 });
const locationSort = new Intl.Collator('ja-JP', { numeric: true });
const budget = (amount: number | null, locale: SupportedLocale = 'zh-CN') =>
  amount === null ? getTasksTranslator(locale)('cdiNoPriceLimit') : yen.format(amount);
const locationLabel = (
  { day, eventDay, venueName, hallName, boothCode }: Omit<CloudDemandMatch, 'eventBoothId'>,
  locale: SupportedLocale = 'zh-CN',
) =>
  [day ? getTasksTranslator(locale)('commonDayNumbered', { index: day }) : undefined, eventDay, venueName, hallName, boothCode].filter(Boolean).join(' · ');
const errorMessage = (cause: unknown, fallback: string) => cause instanceof Error ? cause.message : fallback;

export function DemandPreviewLocations({ row, selected }: { row: CloudDemandPreviewRow; selected?: CloudDemandMatch }) {
  const { locale, t } = useTasksMessages();
  const match = selected ?? row.candidates?.find(candidate => candidate.eventBoothId === row.eventBoothId);
  return <>
    <p>{t('cdiOriginalBoothPrefix')} {locationLabel(row, locale)}</p>
    {match && <p>{t(selected ? 'cdiManualMatch' : 'cdiAutoMatch')} · {locationLabel({ ...match, day: row.day }, locale)}</p>}
  </>;
}

function mapLabel(map: EventMapRow) {
  return [map.event_day, map.hall?.venue?.name, map.hall?.name ?? map.name].filter(Boolean).join(' · ');
}

function BoothPicker({ client, teamId, eventId, day, dayNumber, onChoose }: ActivityProps & {
  day?: string | null;
  dayNumber?: number | null;
  onChoose: (booth: CloudDemandMatch) => void;
}) {
  const { t } = useTasksMessages();
  const tRef = useRef(t);
  tRef.current = t;
  const id = useId();
  const [maps, setMaps] = useState<EventMapRow[]>();
  const [selectedMap, setSelectedMap] = useState('');
  const [booths, setBooths] = useState<EventBoothRow[]>();
  const [selectedBooth, setSelectedBooth] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    void loadEventMaps(client, teamId, eventId, request.signal, false, { includeOrder: true }).then(rows => {
      if (!request.signal.aborted) setMaps(day === undefined ? rows : rows.filter(row => (row.event_day ?? null) === day));
    }).catch(() => {
      if (!request.signal.aborted) setError(tRef.current('cdiMapsLoadError'));
    });
    return () => request.abort();
  }, [client, teamId, eventId, day, reload]);

  useEffect(() => {
    if (!selectedMap) return;
    const request = new AbortController();
    void loadEventBooths(client, teamId, eventId, selectedMap, request.signal).then(rows => {
      if (!request.signal.aborted) setBooths(rows);
    }).catch(() => {
      if (!request.signal.aborted) setError(tRef.current('cdiBoothsLoadError'));
    });
    return () => request.abort();
  }, [client, teamId, eventId, selectedMap, reload]);

  const map = maps?.find(row => row.id === selectedMap);
  const booth = booths?.find(row => row.id === selectedBooth);
  const normalizedQuery = normalizeBoothText(query).trim().toLowerCase();
  const filtered = booths?.filter(row => normalizeBoothText(row.code).toLowerCase().includes(normalizedQuery));
  return <div className="cloud-demand-picker">
    {error && <p className="cloud-demand-error" role="alert">{error} <button className="text-button" type="button" onClick={() => {
      setError(''); setReload(value => value + 1);
    }}>{t('cdiReloadBtn')}</button></p>}
    {!maps && !error && <p role="status">{t('cdiLoadingMaps')}</p>}
    {maps?.length === 0 && <p>{t('cdiApplyMapFirst')}</p>}
    {!!maps?.length && <label htmlFor={id + '-map'}>{t('cdiDayVenueHallLabel')}
      <select id={id + '-map'} value={selectedMap} onChange={event => {
        setSelectedMap(event.currentTarget.value); setBooths(undefined); setSelectedBooth(''); setQuery(''); setError('');
      }}>
        <option value="">{t('cdiSelectHallOption')}</option>
        {maps.map(row => <option key={row.id} value={row.id}>{mapLabel(row)}</option>)}
      </select>
    </label>}
    {selectedMap && !booths && !error && <p role="status">{t('cdiLoadingBooths')}</p>}
    {booths && <>
      <label htmlFor={id + '-search'}>{t('cdiFindBoothCodeLabel')}
        <input id={id + '-search'} type="search" placeholder={t('cdiFindBoothCodePlaceholder')} value={query} onChange={event => {
          setQuery(event.currentTarget.value); setSelectedBooth('');
        }} />
      </label>
      <label htmlFor={id + '-booth'}>{t('cdiEventBoothLabel')}
        <select id={id + '-booth'} value={selectedBooth} onChange={event => setSelectedBooth(event.currentTarget.value)}>
          <option value="">{t(filtered?.length ? 'cdiSelectBoothOption' : 'cdiNoMatchingBoothOption')}</option>
          {filtered?.map(row => <option key={row.id} value={row.id}>{row.code}</option>)}
        </select>
      </label>
      <button type="button" className="secondary" disabled={!map || !booth} onClick={() => {
        if (map && booth) onChoose({
          eventBoothId: booth.id, day: dayNumber, eventDay: map.event_day,
          venueName: map.hall?.venue?.name ?? '', hallName: map.hall?.name ?? map.name, boothCode: booth.code,
        });
      }}>{t('cdiUseThisBoothBtn')}</button>
    </>}
  </div>;
}

function httpsLink(value: string | null | undefined) {
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : undefined;
  } catch { return undefined; }
}

function SharedImageGroup({ images, label, scope }: { images: readonly FieldDemandImage[]; label: string; scope?: FieldTaskLocationScope }) {
  const available = images.flatMap(image => {
    if (image.path) return scope ? [image] : [];
    const url = httpsLink(image.url);
    return url ? [{ ...image, url }] : [];
  });
  if (!available.length) return null;
  if (scope) return <div className="cloud-demand-image-group">
    <strong>{label}</strong>
    <FieldDemandGallery {...scope} images={available} label={label} />
  </div>;
  return <div className="cloud-demand-image-links">
    <span>{label}</span>
    <FieldImageGallery images={available} label={label} className="cloud-demand-image-link-buttons" textButtons />
  </div>;
}

function SharedDemandDetails({ row, scope }: { row: CloudDemandTask; scope?: FieldTaskLocationScope }) {
  const { t } = useTasksMessages();
  const [open, setOpen] = useState(false);
  const boothUrl = resolveBoothInfoUrl(row);
  const boothPhoto = taskBoothPhoto(row);
  const catalogImages = taskCatalogImages(row);
  const productImages = taskProductImages(row);
  if (!(row.note || row.boothCustomerNote || row.importedOrderNote?.images.length || row.orderNoteImages?.length || catalogImages.length || productImages.length || boothPhoto || boothUrl)) return null;
  return <details className="cloud-demand-details" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('cdiNotesAndRefHeading')}</summary>
    {row.note && <p>{t('cdiDemandNotePrefix')} {row.note}</p>}
    {row.boothCustomerNote && <p>{t('cdiBoothCustomerNotePrefix')} {row.boothCustomerNote}</p>}
    {open && <>
      <SharedImageGroup scope={scope} images={[...(row.importedOrderNote?.images ?? []), ...(row.orderNoteImages ?? [])]} label={t('mpfOrderNoteImagesLabel')} />
      <SharedImageGroup images={catalogImages} label={t('tbsCatalogImageLabel')} scope={scope} />
      <SharedImageGroup images={productImages} label={t('mpfProductImagesLabel')} scope={scope} />
      {boothPhoto && <SharedImageGroup images={[boothPhoto]} label={t('tmBoothPhotoLabel')} scope={scope} />}
    </>}
    {boothUrl && <a
      href={boothUrl}
      target="_blank"
      rel="noopener noreferrer"
      onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openBoothInfoUrl(boothUrl);
      }}
    >{t('cdiOpenBoothUrlArrow')}</a>}
  </details>;
}

export function SharedDemandTasks({ rows, scope }: { rows: readonly CloudDemandTask[]; scope?: FieldTaskLocationScope }) {
  const { locale, t } = useTasksMessages();
  const [mapId, setMapId] = useState('');
  const id = useId();
  const halls = useMemo(() => new Map(rows.map(row => [row.eventMapId, [row.eventDay, row.venueName, row.hallName].filter(Boolean).join(' · ')])), [rows]);
  const orderedHalls = [...halls].sort((left, right) => locationSort.compare(left[1], right[1]));
  const currentHall = halls.has(mapId) ? mapId : '';
  const selectedRows = currentHall ? rows.filter(row => row.eventMapId === currentHall) : rows;
  const groups = new Map<string, CloudDemandTask[]>();
  for (const row of selectedRows) {
    const group = groups.get(row.eventMapId) ?? [];
    group.push(row);
    groups.set(row.eventMapId, group);
  }
  return <>
    {halls.size > 1 && <label className="cloud-demand-hall-filter" htmlFor={id}>{t('cdiViewHallLabel')}
      <select id={id} value={currentHall} onChange={event => setMapId(event.currentTarget.value)}>
        <option value="">{t('tmFiltAllHalls')}</option>
        {orderedHalls.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>}
    {orderedHalls.filter(([groupId]) => groups.has(groupId)).map(([groupId, name]) => {
      const items = groups.get(groupId)!.sort((left, right) => locationSort.compare(left.boothCode, right.boothCode) || locationSort.compare(left.customerName, right.customerName));
      return <section className="cloud-demand-hall" key={groupId} aria-label={name}>
        <h4><MapPin size={14} aria-hidden="true" />{name} <small>{t('recCountItems', { items: items.length })}</small></h4>
        <ul className="cloud-demand-rows">
          {items.map(row => <li key={row.taskId} className="cloud-demand-row">
            <div className="cloud-demand-row-head"><span>{row.boothCode} · {row.customerName} <code>{row.customerRef}</code></span><small>{t(TASK_STATUS_KEYS[row.executionStatus])}</small></div>
            <strong>{row.itemName}</strong>
            <p>{t('cdiQtyAndMaxPrice', { qty: row.quantityRequested, max: budget(row.maxUnitPriceMinor, locale) })}</p>
            <SharedDemandDetails row={row} scope={scope} />
          </li>)}
        </ul>
      </section>;
    })}
  </>;
}

function formatOccupiedHalfHint(
  info: OccupiedHalfConflictInfo,
  locale: SupportedLocale,
  t: ReturnType<typeof useTasksMessages>['t'],
) {
  if (info.direction === 'joined_to_single') {
    if (info.occupiedHalves.length === 1) {
      return t('cdiConflictOccupiedHalfToSingle', {
        existingCode: info.occupiedHalves[0]!.boothCode,
        importCode: info.importingBoothCode,
      });
    }
    if (info.occupiedHalves.length > 1) {
      return t('cdiConflictOccupiedBothHalves', {
        existingCodes: info.occupiedHalves.map(half => half.boothCode).join(locale === 'en' ? ', ' : '、'),
        importCode: info.importingBoothCode,
      });
    }
    return t('cdiConflictOccupiedHalfUnknownSingle', { importCode: info.importingBoothCode });
  }
  if (info.existingJoined) {
    if (info.collidesInBatch) {
      return t('cdiConflictOccupiedHalfBatchCollision', {
        existingCode: info.existingJoined.boothCode,
        importCode: info.importingBoothCode,
      });
    }
    return t('cdiConflictOccupiedHalfToJoined', {
      existingCode: info.existingJoined.boothCode,
      importCode: info.importingBoothCode,
    });
  }
  return t('cdiConflictOccupiedHalfUnknownJoined', { importCode: info.importingBoothCode });
}

export interface CloudDemandPreviewReviewProps extends ActivityProps {
  review: Review;
  draftDocument?: CloudDemandFile;
  existingTasks: readonly CloudDemandTask[];
  overrides: Overrides;
  rewrites: Rewrites;
  picker?: string;
  controlsDisabled: boolean;
  onSelectBooth: (boothRef: string, booth: CloudDemandMatch) => void;
  onClearAdjustment: (boothRef: string) => void;
  onApplyOccupiedHalfAction: (action: OccupiedHalfAlignmentAction) => void;
  onAlignAllOccupiedHalf: (plan: OccupiedHalfAlignmentPlan) => void;
  onTogglePicker: (externalRequestId: string) => void;
  onConfirm: () => void;
}

export function CloudDemandPreviewReview({
  client, teamId, eventId, review, draftDocument, existingTasks, overrides, rewrites,
  picker, controlsDisabled, onSelectBooth, onClearAdjustment, onApplyOccupiedHalfAction,
  onAlignAllOccupiedHalf, onTogglePicker, onConfirm,
}: CloudDemandPreviewReviewProps) {
  const { locale, t } = useTasksMessages();
  const rows = review.result.rows;
  const readyCount = rows.filter(row => row.status === 'ready').length;
  const duplicateCount = rows.filter(row => row.status === 'duplicate').length;
  const choiceChanged = review.overrides !== overrides || review.rewrites !== rewrites;
  const occupiedHalfPlan = useMemo(
    () => buildOccupiedHalfAlignmentPlan(rows, review.tasksSynced === false ? [] : existingTasks),
    [rows, existingTasks, review.tasksSynced],
  );
  const bulkOccupiedHalfPlan = useMemo(
    () => filterPendingOccupiedHalfPlan(occupiedHalfPlan, review.overrides, review.rewrites, overrides, rewrites),
    [occupiedHalfPlan, review.overrides, review.rewrites, overrides, rewrites],
  );
  const originalBoothCodeByRef = useMemo(
    () => new Map(draftDocument?.booths.map(booth => [booth.boothRef, booth.boothCode]) ?? []),
    [draftDocument],
  );

  return <div className="cloud-demand-review">
    <h3>{t('cdiPreviewHeading')}</h3>
    <p role="status">{t('cdiPreviewSummary', { total: rows.length, importable: readyCount, imported: duplicateCount, attention: rows.length - readyCount - duplicateCount })}</p>
    {bulkOccupiedHalfPlan.alignableBoothCount > 0 && <div className="cloud-demand-actions">
      <button
        type="button"
        className="primary"
        disabled={controlsDisabled}
        onClick={() => onAlignAllOccupiedHalf(bulkOccupiedHalfPlan)}
      >
        {t('cdiAlignAllOccupiedHalfBtn', { count: bulkOccupiedHalfPlan.alignableBoothCount })}
      </button>
    </div>}
    <ol className="cloud-demand-rows" aria-label={t('cdiRowPreviewAria')}>
      {rows.map(row => {
        const selected = overrides.get(row.boothRef);
        const rewritten = rewrites.get(row.boothRef);
        const effectiveSelected = selected ?? rewritten?.match;
        const needsChoice = row.status === 'unmatched' || row.status === 'ambiguous';
        const occupiedHalfInfo = occupiedHalfPlan.byExternalRequestId.get(row.externalRequestId);
        const isOccupiedHalf = Boolean(occupiedHalfInfo);
        const alignAction = isOccupiedHalf ? occupiedHalfPlan.actionsByBoothRef.get(row.boothRef) : undefined;
        const originalBoothCode = rewritten ? originalBoothCodeByRef.get(row.boothRef) : undefined;
        const displayRow = originalBoothCode ? { ...row, boothCode: originalBoothCode } : row;
        return <li key={row.externalRequestId} className="cloud-demand-row">
          <div className="cloud-demand-row-head"><span>{row.customerName} · {row.externalRequestId}</span><small data-status={row.status}>{t(STATUS_KEYS[row.status])}</small></div>
          <strong>{row.itemName}</strong>
          <p>{t('cdiQtyAndMaxPrice', { qty: row.quantityRequested, max: budget(row.maxUnitPriceMinor, locale) })}</p>
          <DemandPreviewLocations row={displayRow} selected={effectiveSelected} />
          {occupiedHalfInfo
            ? <p className="cloud-demand-error">{formatOccupiedHalfHint(occupiedHalfInfo, locale, t)}</p>
            : row.status === 'conflict' && <p className="cloud-demand-error">{t('cdiConflictHint')}</p>}
          {needsChoice && (row.candidates?.length ?? 0) > 0 && <div className="cloud-demand-candidates">
            {row.candidates.map(candidate => <button key={candidate.eventBoothId} className="secondary" type="button" disabled={controlsDisabled} onClick={() => onSelectBooth(row.boothRef, { ...candidate, day: row.day })}>
              {locationLabel({ ...candidate, day: row.day }, locale)}
            </button>)}
          </div>}
          {(needsChoice || isOccupiedHalf || effectiveSelected) && <div className="cloud-demand-actions">
            {alignAction && <button
              className="secondary"
              type="button"
              disabled={controlsDisabled}
              onClick={() => onApplyOccupiedHalfAction(alignAction)}
            >
              {alignAction.kind === 'override_half'
                ? t('cdiAlignUseExistingHalf', { boothCode: alignAction.target.boothCode })
                : t('cdiAlignUseExistingJoined', { boothCode: alignAction.boothCode })}
            </button>}
            <button className="text-button" type="button" disabled={controlsDisabled} aria-expanded={picker === row.externalRequestId}
              onClick={() => onTogglePicker(row.externalRequestId)}>{t('cdiManualPickBooth')}</button>
            {effectiveSelected && <button className="text-button" type="button" disabled={controlsDisabled} onClick={() => onClearAdjustment(row.boothRef)}>
              {t('cdiCancelManualPick')}
            </button>}
          </div>}
          {!controlsDisabled && picker === row.externalRequestId && <BoothPicker client={client} teamId={teamId} eventId={eventId}
            day={row.eventDay} dayNumber={row.day} onChoose={match => onSelectBooth(row.boothRef, match)} />}
        </li>;
      })}
    </ol>
    {choiceChanged && <p>{t('cdiBoothSelectionDirtyHint')}</p>}
    {rows.length > 0 && duplicateCount === rows.length && !choiceChanged && <p>{t('cdiAllAlreadyImported')}</p>}
    {readyCount > 0 && <button type="button" className="primary" disabled={controlsDisabled || !review.result.canCommit || choiceChanged} onClick={onConfirm}>
      {t('cdiConfirmImportBtn', { count: readyCount })}
    </button>}
  </div>;
}

export default function CloudDemandImport({ client, teamId, eventId, userId, eventName, day, dayNumber, dayCount = 0,
  canManage, disabled, onBusyChange, onDraftChange }: Props) {
  const { t } = useTasksMessages();
  const tRef = useRef(t);
  tRef.current = t;
  const heading = useId();
  const [draft, setDraft] = useState<Draft>();
  const [review, setReview] = useState<Review>();
  const [overrides, setOverrides] = useState<Overrides>(new Map());
  const [rewrites, setRewrites] = useState<Rewrites>(new Map());
  const [picker, setPicker] = useState<string>();
  const [assignLegacyDay, setAssignLegacyDay] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [taskState, setTaskState] = useState<ReadState>();
  const [taskLoading, setTaskLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const action = useRef<AbortController | undefined>(undefined);
  const taskReadSeq = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const callbacks = useRef({ onBusyChange, onDraftChange });
  callbacks.current = { onBusyChange, onDraftChange };
  const hasDraft = Boolean(draft);
  const controlsDisabled = Boolean(busy || disabled);
  const needsLegacyDay = dayCount > 1 && Boolean(draft?.document.booths.some(booth => booth.day === undefined && booth.eventDay === undefined));
  const clearDraft = () => { setDraft(undefined); setReview(undefined); setOverrides(new Map()); setRewrites(new Map()); setPicker(undefined); setAssignLegacyDay(false); };
  const refreshTasks = () => setReload(value => value + 1);

  useEffect(() => {
    setReview(undefined);
    setOverrides(new Map());
    setRewrites(new Map());
    setPicker(undefined);
    setAssignLegacyDay(false);
    setError('');
    setNotice('');
  }, [day, dayNumber, dayCount]);

  useEffect(() => {
    const request = new AbortController();
    const seq = ++taskReadSeq.current;
    setTaskLoading(true);
    void loadCloudDemandTasks(client, teamId, eventId, request.signal, userId).then(rows => {
      if (!request.signal.aborted && taskReadSeq.current === seq) {
        setTaskState({ rows });
        setReview(current => current && current.tasksSynced === false ? { ...current, tasksSynced: true } : current);
      }
    }).catch(cause => {
      if (!request.signal.aborted && taskReadSeq.current === seq) {
        setTaskState({ rows: [], error: errorMessage(cause, tRef.current('cdiLoadTodosError')) });
      }
    }).finally(() => {
      if (!request.signal.aborted && taskReadSeq.current === seq) setTaskLoading(false);
    });
    return () => request.abort();
  }, [client, teamId, eventId, userId, reload]);

  useEffect(() => {
    callbacks.current.onDraftChange?.(hasDraft);
    return () => callbacks.current.onDraftChange?.(false);
  }, [hasDraft]);

  useEffect(() => {
    const input = fileInput.current;
    const finishPicker = () => callbacks.current.onBusyChange?.(false);
    input?.addEventListener('cancel', finishPicker);
    return () => input?.removeEventListener('cancel', finishPicker);
  }, [canManage]);

  useEffect(() => {
    return () => {
      action.current?.abort();
      callbacks.current.onBusyChange?.(false);
    };
  }, []);

  async function run(label: string, operation: (signal: AbortSignal) => Promise<void>) {
    if (action.current) return;
    const request = new AbortController();
    action.current = request;
    callbacks.current.onBusyChange?.(true);
    setBusy(label); setError(''); setNotice('');
    try { await operation(request.signal); }
    catch (cause) {
      if (!request.signal.aborted) setError(errorMessage(cause, t('cdiOpFailedRetry')));
    } finally {
      if (action.current === request) action.current = undefined;
      if (!request.signal.aborted) { setBusy(''); callbacks.current.onBusyChange?.(false); }
    }
  }

  async function readDraft(name: string, load: (signal: AbortSignal) => Promise<CloudDemandFile>) {
    await run(t('cdiReadingFile'), async signal => {
      const document = await load(signal);
      if (signal.aborted) return;
      setDraft({ name, document }); setReview(undefined); setOverrides(new Map()); setRewrites(new Map()); setPicker(undefined); setAssignLegacyDay(false);
    });
  }

  function preview(selected: Overrides = overrides, selectedRewrites: Rewrites = rewrites) {
    if (!draft || !canManage || (needsLegacyDay && (!assignLegacyDay || dayNumber === undefined))) return;
    const document = buildCloudDemandPreviewDocument(draft.document, {
      legacyDayNumber: needsLegacyDay ? dayNumber : undefined,
      rewrites: selectedRewrites,
      preservedBoothRefs: selected.size > 0 ? new Set(selected.keys()) : undefined,
    });
    void run(t('cdiCheckingBooths'), async signal => {
      const result = await previewCloudDemand(
        client, teamId, eventId, document, serializeCloudDemandOverrides(selected), signal,
      );
      if (signal.aborted) return;
      const hasOccupiedHalf = result.rows.some(row => row.status === 'conflict' && row.conflictReason === 'occupied_half');
      let tasksSynced = !hasOccupiedHalf;
      if (hasOccupiedHalf) {
        const seq = ++taskReadSeq.current;
        try {
          const freshTasks = await loadCloudDemandTasks(client, teamId, eventId, signal, userId);
          if (signal.aborted) return;
          if (taskReadSeq.current === seq) {
            setTaskState({ rows: freshTasks });
            setTaskLoading(false);
          }
          tasksSynced = true;
        } catch {
          if (signal.aborted) return;
          if (taskReadSeq.current === seq) setTaskLoading(false);
          tasksSynced = false;
        }
      }
      setReview({ result, overrides: selected, rewrites: selectedRewrites, tasksSynced });
      setPicker(undefined);
    });
  }

  function confirm() {
    if (!review?.result.canCommit || review.overrides !== overrides || review.rewrites !== rewrites || !canManage) return;
    void run(t('cdiWritingCloud'), async signal => {
      const result = await commitCloudDemand(client, teamId, eventId, review.result.batchId, signal);
      if (signal.aborted) return;
      clearDraft();
      setNotice(t('cdiImportedResultToast', { added: result.added, duplicates: result.duplicates }));
      refreshTasks();
    });
  }

  function selectBooth(ref: string, booth: CloudDemandMatch) {
    setOverrides(current => new Map(current).set(ref, booth));
    setRewrites(current => {
      if (!current.has(ref)) return current;
      const next = new Map(current);
      next.delete(ref);
      return next;
    });
    setPicker(undefined);
  }

  function clearBoothAdjustment(ref: string) {
    setOverrides(current => {
      if (!current.has(ref)) return current;
      const next = new Map(current);
      next.delete(ref);
      return next;
    });
    setRewrites(current => {
      if (!current.has(ref)) return current;
      const next = new Map(current);
      next.delete(ref);
      return next;
    });
  }

  function applySingleOccupiedHalfAction(alignAction: OccupiedHalfAlignmentAction) {
    const next = applyOccupiedHalfAlignmentAction(alignAction, overrides, rewrites);
    setOverrides(next.overrides);
    setRewrites(next.rewrites);
    setPicker(undefined);
  }

  function alignAllOccupiedHalfAndPreview(plan: OccupiedHalfAlignmentPlan) {
    if (action.current || !draft || !canManage || (needsLegacyDay && (!assignLegacyDay || dayNumber === undefined))) return;
    const next = applyAllOccupiedHalfAlignments(plan, overrides, rewrites);
    setOverrides(next.overrides);
    setRewrites(next.rewrites);
    setPicker(undefined);
    preview(next.overrides, next.rewrites);
  }

  const choiceChanged = Boolean(review && (review.overrides !== overrides || review.rewrites !== rewrites));
  const visibleTasks = taskState?.rows.filter(row => day === undefined || (row.eventDay ?? null) === day) ?? [];
  const dayLabel = dayNumber === undefined
    ? ''
    : t('cdiDayMetaSuffix', { dayNumber, dateParen: day ? `（${day}）` : '' });

  return <section className="panel cloud-demand" aria-labelledby={heading}>
    <header className="cloud-demand-heading">
      <span className="eyebrow"><Cloud size={14} aria-hidden="true" /> CLOUD / V2</span>
      <h2 id={heading}>{t(dayNumber === undefined ? 'cdiHeadingAll' : 'cdiHeadingDay')}</h2>
      <p>{eventName}{dayLabel}</p>
    </header>
    {canManage && <div className="cloud-demand-import">
      <h3>{t('cdiImportV2Heading')}</h3>
      <p>{t('cdiImportV2DescBefore')} <code>day</code>{t('cdiImportV2DescMid')} <code>1</code> {t('cdiImportV2DescAfter')}</p>
      <div className="cloud-demand-actions">
        <button className="secondary" type="button" disabled={controlsDisabled} onClick={() => {
          if (!fileInput.current) return;
          callbacks.current.onBusyChange?.(true);
          try { fileInput.current.click(); }
          catch { callbacks.current.onBusyChange?.(false); setError(t('cdiFilePickerError')); }
        }}><FileUp size={15} aria-hidden="true" />{t('cdiChooseV2Json')}</button>
        <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void readDraft(file.name, () => readCloudDemandFile(file));
          else callbacks.current.onBusyChange?.(false);
        }} />
        <button className="secondary" type="button" disabled={controlsDisabled} onClick={() => void readDraft(t('cdiSampleLabel', { dayLabel }), async signal => {
          const document = await loadBuiltInCloudDemandFile(signal);
          return !dayNumber || dayNumber === 1 ? document : { ...document, booths: document.booths.map(booth => ({ ...booth, day: dayNumber })),
            requests: document.requests.map(row => ({ ...row, externalRequestId: `${row.externalRequestId}/day-${dayNumber}` })) };
        })}>
          <FileJson size={15} aria-hidden="true" />{dayNumber === undefined ? t('cdiLoadSampleAll') : t('cdiLoadSampleDay', { dayNumber })}
        </button>
      </div>
      {draft && <>
        <p className="cloud-demand-source">{draft.name} · {t('cdiDemandRowsCount', { count: draft.document.requests.length })}</p>
        {needsLegacyDay && (dayNumber === undefined
          ? <p className="cloud-demand-error" role="alert">{t('cdiNeedDayOrFileDay')}</p>
          : <label><input type="checkbox" checked={assignLegacyDay} disabled={controlsDisabled} onChange={event => {
            setAssignLegacyDay(event.currentTarget.checked); setReview(undefined); setOverrides(new Map()); setRewrites(new Map()); setPicker(undefined);
          }} />{t('cdiFillMissingDayHint', { dayNumber })}</label>)}
        <div className="cloud-demand-actions">
          <button className="primary" type="button" disabled={controlsDisabled || (needsLegacyDay && !assignLegacyDay)} onClick={() => preview()}><ScanLine size={15} aria-hidden="true" />
            {t(choiceChanged ? 'cdiApplyAndRePreview' : review ? 'cdiRePreview' : 'cdiCheckAndPreview')}
          </button>
          <button className="text-button" type="button" disabled={controlsDisabled} onClick={() => { clearDraft(); setError(''); }}>{t('cdiClearCurrentList')}</button>
        </div>
      </>}
      {busy && <p role="status" className="cloud-demand-feedback">{busy}</p>}
      {error && <p role="alert" className="cloud-demand-error">{error}</p>}
      {notice && <p role="status" className="cloud-demand-success">{notice}</p>}
      {review && <CloudDemandPreviewReview
        client={client}
        teamId={teamId}
        eventId={eventId}
        review={review}
        draftDocument={draft?.document}
        existingTasks={taskState?.rows ?? []}
        overrides={overrides}
        rewrites={rewrites}
        picker={picker}
        controlsDisabled={controlsDisabled}
        onSelectBooth={selectBooth}
        onClearAdjustment={clearBoothAdjustment}
        onApplyOccupiedHalfAction={applySingleOccupiedHalfAction}
        onAlignAllOccupiedHalf={alignAllOccupiedHalfAndPreview}
        onTogglePicker={externalRequestId => setPicker(value => value === externalRequestId ? undefined : externalRequestId)}
        onConfirm={confirm}
      />}
    </div>}
    <div className="cloud-demand-tasks">
      <div className="cloud-demand-tasks-heading">
        <h3><ClipboardList size={17} aria-hidden="true" />{t(dayNumber === undefined ? 'cdiSharedTodosAll' : 'cdiSharedTodosDay')} {taskState && !taskState.error && <small>{t('recCountItems', { items: visibleTasks.length })}</small>}</h3>
        <button type="button" className="secondary" disabled={taskLoading} onClick={refreshTasks}><RefreshCw size={14} aria-hidden="true" />{t('cdiRefreshSharedTodos')}</button>
      </div>
      {taskLoading && <p role="status">{t('cdiLoadingCloudTodos')}</p>}
      {taskState?.error && <p role="alert" className="cloud-demand-error">{taskState.error}</p>}
      {taskState && !taskState.error && (visibleTasks.length > 0
        ? <SharedDemandTasks rows={visibleTasks} scope={{ client, teamId, eventId, userId }} />
        : !taskLoading && <p>{t(dayNumber === undefined ? 'cdiNoTodosEvent' : 'cdiNoTodosDay')}</p>)}
    </div>
  </section>;
}

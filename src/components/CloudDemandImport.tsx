import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ClipboardList, Cloud, FileJson, FileUp, MapPin, RefreshCw, ScanLine } from 'lucide-react';
import { normalizeBoothText } from '../domain/booths.ts';
import { openBoothInfoUrl, resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import { loadBuiltInCloudDemandFile, readCloudDemandFile, type CloudDemandFile } from '../lib/cloud-demand-file.ts';
import { commitCloudDemand, loadCloudDemandTasks, previewCloudDemand, type FieldDemandImage, type CloudDemandMatch, type CloudDemandPreview, type CloudDemandPreviewRow, type CloudDemandTask } from '../lib/cloud-demand.ts';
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
type Review = { result: CloudDemandPreview; overrides: Overrides };
type ReadState = { rows: CloudDemandTask[]; error?: string };

const statuses = { ready: '可导入', duplicate: '已导入', unmatched: '未匹配', ambiguous: '待确认', conflict: '内容冲突' };
const taskStatuses = { assigned: '待处理', en_route: '前往中', queuing: '排队中', buying: '购买中', done: '已记录' };
const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY', maximumFractionDigits: 0 });
const locationSort = new Intl.Collator('ja-JP', { numeric: true });
const budget = (amount: number | null) => amount === null ? '未设上限' : yen.format(amount);
const locationLabel = ({ day, eventDay, venueName, hallName, boothCode }: Omit<CloudDemandMatch, 'eventBoothId'>) =>
  [day ? `第 ${day} 天` : undefined, eventDay, venueName, hallName, boothCode].filter(Boolean).join(' · ');
const errorMessage = (cause: unknown, fallback: string) => cause instanceof Error ? cause.message : fallback;

export function DemandPreviewLocations({ row, selected }: { row: CloudDemandPreviewRow; selected?: CloudDemandMatch }) {
  const match = selected ?? row.candidates?.find(candidate => candidate.eventBoothId === row.eventBoothId);
  return <>
    <p>原始摊位 · {locationLabel(row)}</p>
    {match && <p>{selected ? '手动选择' : '匹配摊位'} · {locationLabel({ ...match, day: row.day })}</p>}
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
      if (!request.signal.aborted) setError('无法读取活动地图。');
    });
    return () => request.abort();
  }, [client, teamId, eventId, day, reload]);

  useEffect(() => {
    if (!selectedMap) return;
    const request = new AbortController();
    void loadEventBooths(client, teamId, eventId, selectedMap, request.signal).then(rows => {
      if (!request.signal.aborted) setBooths(rows);
    }).catch(() => {
      if (!request.signal.aborted) setError('无法读取该展厅的摊位。');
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
    }}>重新读取</button></p>}
    {!maps && !error && <p role="status">正在读取活动地图…</p>}
    {maps?.length === 0 && <p>请先为这场活动的展厅套用地图。</p>}
    {!!maps?.length && <label htmlFor={id + '-map'}>日期、会场和展厅
      <select id={id + '-map'} value={selectedMap} onChange={event => {
        setSelectedMap(event.currentTarget.value); setBooths(undefined); setSelectedBooth(''); setQuery(''); setError('');
      }}>
        <option value="">请选择展厅</option>
        {maps.map(row => <option key={row.id} value={row.id}>{mapLabel(row)}</option>)}
      </select>
    </label>}
    {selectedMap && !booths && !error && <p role="status">正在读取摊位…</p>}
    {booths && <>
      <label htmlFor={id + '-search'}>查找摊位编号
        <input id={id + '-search'} type="search" placeholder="例如 A-07a" value={query} onChange={event => {
          setQuery(event.currentTarget.value); setSelectedBooth('');
        }} />
      </label>
      <label htmlFor={id + '-booth'}>活动摊位
        <select id={id + '-booth'} value={selectedBooth} onChange={event => setSelectedBooth(event.currentTarget.value)}>
          <option value="">{filtered?.length ? '请选择摊位' : '无符合条件的摊位'}</option>
          {filtered?.map(row => <option key={row.id} value={row.id}>{row.code}</option>)}
        </select>
      </label>
      <button type="button" className="secondary" disabled={!map || !booth} onClick={() => {
        if (map && booth) onChoose({
          eventBoothId: booth.id, day: dayNumber, eventDay: map.event_day,
          venueName: map.hall?.venue?.name ?? '', hallName: map.hall?.name ?? map.name, boothCode: booth.code,
        });
      }}>使用此摊位</button>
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
  const [open, setOpen] = useState(false);
  const boothUrl = resolveBoothInfoUrl(row);
  const boothPhoto = taskBoothPhoto(row);
  const catalogImages = taskCatalogImages(row);
  const productImages = taskProductImages(row);
  if (!(row.note || row.boothCustomerNote || row.importedOrderNote?.images.length || row.orderNoteImages?.length || catalogImages.length || productImages.length || boothPhoto || boothUrl)) return null;
  return <details className="cloud-demand-details" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>备注与参考资料</summary>
    {row.note && <p>需求备注 · {row.note}</p>}
    {row.boothCustomerNote && <p>该客户在本摊位的备注 · {row.boothCustomerNote}</p>}
    {open && <>
      <SharedImageGroup scope={scope} images={[...(row.importedOrderNote?.images ?? []), ...(row.orderNoteImages ?? [])]} label="订单备注图" />
      <SharedImageGroup images={catalogImages} label="品书图" scope={scope} />
      <SharedImageGroup images={productImages} label="商品图" scope={scope} />
      {boothPhoto && <SharedImageGroup images={[boothPhoto]} label="摊位图" scope={scope} />}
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
    >打开摊位链接 ↗</a>}
  </details>;
}

export function SharedDemandTasks({ rows, scope }: { rows: readonly CloudDemandTask[]; scope?: FieldTaskLocationScope }) {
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
    {halls.size > 1 && <label className="cloud-demand-hall-filter" htmlFor={id}>查看展厅
      <select id={id} value={currentHall} onChange={event => setMapId(event.currentTarget.value)}>
        <option value="">全部展厅</option>
        {orderedHalls.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>}
    {orderedHalls.filter(([groupId]) => groups.has(groupId)).map(([groupId, name]) => {
      const items = groups.get(groupId)!.sort((left, right) => locationSort.compare(left.boothCode, right.boothCode) || locationSort.compare(left.customerName, right.customerName));
      return <section className="cloud-demand-hall" key={groupId} aria-label={name}>
        <h4><MapPin size={14} aria-hidden="true" />{name} <small>{items.length} 项</small></h4>
        <ul className="cloud-demand-rows">
          {items.map(row => <li key={row.taskId} className="cloud-demand-row">
            <div className="cloud-demand-row-head"><span>{row.boothCode} · {row.customerName} <code>{row.customerRef}</code></span><small>{taskStatuses[row.executionStatus]}</small></div>
            <strong>{row.itemName}</strong>
            <p>数量 {row.quantityRequested} · 单价上限 {budget(row.maxUnitPriceMinor)}</p>
            <SharedDemandDetails row={row} scope={scope} />
          </li>)}
        </ul>
      </section>;
    })}
  </>;
}

export default function CloudDemandImport({ client, teamId, eventId, userId, eventName, day, dayNumber, dayCount = 0,
  canManage, disabled, onBusyChange, onDraftChange }: Props) {
  const heading = useId();
  const [draft, setDraft] = useState<Draft>();
  const [review, setReview] = useState<Review>();
  const [overrides, setOverrides] = useState<Overrides>(new Map());
  const [picker, setPicker] = useState<string>();
  const [assignLegacyDay, setAssignLegacyDay] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [taskState, setTaskState] = useState<ReadState>();
  const [taskLoading, setTaskLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const action = useRef<AbortController | undefined>(undefined);
  const fileInput = useRef<HTMLInputElement>(null);
  const callbacks = useRef({ onBusyChange, onDraftChange });
  callbacks.current = { onBusyChange, onDraftChange };
  const hasDraft = Boolean(draft);
  const controlsDisabled = Boolean(busy || disabled);
  const needsLegacyDay = dayCount > 1 && Boolean(draft?.document.booths.some(booth => booth.day === undefined && booth.eventDay === undefined));
  const clearDraft = () => { setDraft(undefined); setReview(undefined); setOverrides(new Map()); setPicker(undefined); setAssignLegacyDay(false); };
  const refreshTasks = () => setReload(value => value + 1);

  useEffect(() => {
    setReview(undefined);
    setOverrides(new Map());
    setPicker(undefined);
    setAssignLegacyDay(false);
    setError('');
    setNotice('');
  }, [day, dayNumber, dayCount]);

  useEffect(() => {
    const request = new AbortController();
    setTaskLoading(true);
    void loadCloudDemandTasks(client, teamId, eventId, request.signal, userId).then(rows => {
      if (!request.signal.aborted) setTaskState({ rows });
    }).catch(cause => {
      if (!request.signal.aborted) setTaskState({ rows: [], error: errorMessage(cause, '暂时无法读取共享待办。') });
    }).finally(() => {
      if (!request.signal.aborted) setTaskLoading(false);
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
      if (!request.signal.aborted) setError(errorMessage(cause, '操作暂时无法完成，请重试。'));
    } finally {
      if (action.current === request) action.current = undefined;
      if (!request.signal.aborted) { setBusy(''); callbacks.current.onBusyChange?.(false); }
    }
  }

  async function readDraft(name: string, load: (signal: AbortSignal) => Promise<CloudDemandFile>) {
    await run('正在读取清单…', async signal => {
      const document = await load(signal);
      if (signal.aborted) return;
      setDraft({ name, document }); setReview(undefined); setOverrides(new Map()); setPicker(undefined); setAssignLegacyDay(false);
    });
  }

  function preview() {
    if (!draft || !canManage || (needsLegacyDay && (!assignLegacyDay || dayNumber === undefined))) return;
    const selected = overrides;
    const document = needsLegacyDay ? { ...draft.document, booths: draft.document.booths.map(booth =>
      booth.day === undefined && booth.eventDay === undefined ? { ...booth, day: dayNumber } : booth) } : draft.document;
    void run('正在核对摊位…', async signal => {
      const result = await previewCloudDemand(client, teamId, eventId, document,
        Object.fromEntries([...selected].map(([ref, { eventBoothId, joinedBoothBId }]) =>
          [ref, joinedBoothBId ? { eventBoothId, joinedBoothBId } : eventBoothId])), signal);
      if (signal.aborted) return;
      setReview({ result, overrides: selected }); setPicker(undefined);
    });
  }

  function confirm() {
    if (!review?.result.canCommit || review.overrides !== overrides || !canManage) return;
    void run('正在写入云端…', async signal => {
      const result = await commitCloudDemand(client, teamId, eventId, review.result.batchId, signal);
      if (signal.aborted) return;
      clearDraft();
      setNotice(`已写入云端，新增 ${result.added} 项共享待办，跳过 ${result.duplicates} 条已导入需求。`);
      refreshTasks();
    });
  }

  function selectBooth(ref: string, booth: CloudDemandMatch) {
    setOverrides(current => new Map(current).set(ref, booth));
    setPicker(undefined);
  }

  const rows = review?.result.rows ?? [];
  const readyCount = rows.filter(row => row.status === 'ready').length;
  const duplicateCount = rows.filter(row => row.status === 'duplicate').length;
  const choiceChanged = Boolean(review && review.overrides !== overrides);
  const visibleTasks = taskState?.rows.filter(row => day === undefined || (row.eventDay ?? null) === day) ?? [];
  const dayLabel = dayNumber === undefined ? '' : ` · 第 ${dayNumber} 天${day ? `（${day}）` : ''}`;

  return <section className="panel cloud-demand" aria-labelledby={heading}>
    <header className="cloud-demand-heading">
      <span className="eyebrow"><Cloud size={14} aria-hidden="true" /> CLOUD / V2</span>
      <h2 id={heading}>{dayNumber === undefined ? '云端需求与共享待办' : '当日购买清单'}</h2>
      <p>{eventName}{dayLabel}</p>
    </header>
    {canManage && <div className="cloud-demand-import">
      <h3>导入 v2 清单</h3>
      <p>在每个摊位填写 <code>day</code>，例如 <code>1</code> 代表活动第 1 天。预览会按当天已套用地图的摊位匹配。</p>
      <div className="cloud-demand-actions">
        <button className="secondary" type="button" disabled={controlsDisabled} onClick={() => {
          if (!fileInput.current) return;
          callbacks.current.onBusyChange?.(true);
          try { fileInput.current.click(); }
          catch { callbacks.current.onBusyChange?.(false); setError('无法打开文件选择器，请重试。'); }
        }}><FileUp size={15} aria-hidden="true" />选择 v2 JSON</button>
        <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void readDraft(file.name, () => readCloudDemandFile(file));
          else callbacks.current.onBusyChange?.(false);
        }} />
        <button className="secondary" type="button" disabled={controlsDisabled} onClick={() => void readDraft(`東京ビッグサイト · v2 测试清单${dayLabel}`, async signal => {
          const document = await loadBuiltInCloudDemandFile(signal);
          return !dayNumber || dayNumber === 1 ? document : { ...document, booths: document.booths.map(booth => ({ ...booth, day: dayNumber })),
            requests: document.requests.map(row => ({ ...row, externalRequestId: `${row.externalRequestId}/day-${dayNumber}` })) };
        })}>
          <FileJson size={15} aria-hidden="true" />{dayNumber === undefined ? '加载 v2 测试清单' : `加载第 ${dayNumber} 天测试清单`}
        </button>
      </div>
      {draft && <>
        <p className="cloud-demand-source">{draft.name} · {draft.document.requests.length} 条需求</p>
        {needsLegacyDay && (dayNumber === undefined
          ? <p className="cloud-demand-error" role="alert">请先选择导入日期，或在文件中补齐各摊位的日序。</p>
          : <label><input type="checkbox" checked={assignLegacyDay} disabled={controlsDisabled} onChange={event => {
            setAssignLegacyDay(event.currentTarget.checked); setReview(undefined); setOverrides(new Map()); setPicker(undefined);
          }} />将旧清单中缺少日序的摊位补为第 {dayNumber} 天</label>)}
        <div className="cloud-demand-actions">
          <button className="primary" type="button" disabled={controlsDisabled || (needsLegacyDay && !assignLegacyDay)} onClick={preview}><ScanLine size={15} aria-hidden="true" />
            {choiceChanged ? '应用选择并重新预览' : review ? '重新预览' : '核对并预览'}
          </button>
          <button className="text-button" type="button" disabled={controlsDisabled} onClick={() => { clearDraft(); setError(''); }}>清除当前清单</button>
        </div>
      </>}
      {busy && <p role="status" className="cloud-demand-feedback">{busy}</p>}
      {error && <p role="alert" className="cloud-demand-error">{error}</p>}
      {notice && <p role="status" className="cloud-demand-success">{notice}</p>}
      {review && <div className="cloud-demand-review">
        <h3>摊位匹配预览</h3>
        <p role="status">共 {rows.length} 条 · 可导入 {readyCount} · 已导入 {duplicateCount} · 待核对 {rows.length - readyCount - duplicateCount}</p>
        <ol className="cloud-demand-rows" aria-label="逐行预览">
          {rows.map(row => {
            const selected = overrides.get(row.boothRef);
            const needsChoice = row.status === 'unmatched' || row.status === 'ambiguous';
            return <li key={row.externalRequestId} className="cloud-demand-row">
              <div className="cloud-demand-row-head"><span>{row.customerName} · {row.externalRequestId}</span><small data-status={row.status}>{statuses[row.status]}</small></div>
              <strong>{row.itemName}</strong>
              <p>数量 {row.quantityRequested} · 单价上限 {budget(row.maxUnitPriceMinor)}</p>
              <DemandPreviewLocations row={row} selected={selected} />
              {row.status === 'conflict' && <p className="cloud-demand-error">客户、需求或摊位资料与云端记录不同。请核对源清单。</p>}
              {needsChoice && (row.candidates?.length ?? 0) > 0 && <div className="cloud-demand-candidates">
                {row.candidates.map(candidate => <button key={candidate.eventBoothId} className="secondary" type="button" disabled={controlsDisabled} onClick={() => selectBooth(row.boothRef, { ...candidate, day: row.day })}>
                  {locationLabel({ ...candidate, day: row.day })}
                </button>)}
              </div>}
              {(needsChoice || selected) && <div className="cloud-demand-actions">
                <button className="text-button" type="button" disabled={controlsDisabled} aria-expanded={picker === row.externalRequestId}
                  onClick={() => setPicker(value => value === row.externalRequestId ? undefined : row.externalRequestId)}>手动选择摊位</button>
                {selected && <button className="text-button" type="button" disabled={controlsDisabled} onClick={() => setOverrides(current => {
                  const next = new Map(current); next.delete(row.boothRef); return next;
                })}>取消此手动选择</button>}
              </div>}
              {!controlsDisabled && picker === row.externalRequestId && <BoothPicker client={client} teamId={teamId} eventId={eventId}
                day={row.eventDay} dayNumber={row.day} onChoose={match => selectBooth(row.boothRef, match)} />}
            </li>;
          })}
        </ol>
        {choiceChanged && <p>摊位选择已修改。应用选择并重新预览后可确认。</p>}
        {rows.length > 0 && duplicateCount === rows.length && !choiceChanged && <p>这些需求均已导入。</p>}
        {readyCount > 0 && <button type="button" className="primary" disabled={controlsDisabled || !review.result.canCommit || choiceChanged} onClick={confirm}>
          确认云端导入 {readyCount} 条
        </button>}
      </div>}
    </div>}
    <div className="cloud-demand-tasks">
      <div className="cloud-demand-tasks-heading">
        <h3><ClipboardList size={17} aria-hidden="true" />{dayNumber === undefined ? '活动共享待办' : '当日共享待办'} {taskState && !taskState.error && <small>{visibleTasks.length} 项</small>}</h3>
        <button type="button" className="secondary" disabled={taskLoading} onClick={refreshTasks}><RefreshCw size={14} aria-hidden="true" />刷新共享待办</button>
      </div>
      {taskLoading && <p role="status">正在读取云端待办…</p>}
      {taskState?.error && <p role="alert" className="cloud-demand-error">{taskState.error}</p>}
      {taskState && !taskState.error && (visibleTasks.length > 0
        ? <SharedDemandTasks rows={visibleTasks} scope={{ client, teamId, eventId, userId }} />
        : !taskLoading && <p>{dayNumber === undefined ? '本活动' : '当天'}还没有共享待办。</p>)}
    </div>
  </section>;
}

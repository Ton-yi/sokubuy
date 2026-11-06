import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { liveQuery } from 'dexie';
import { ArrowLeft, Check, CheckCircle2, ChevronRight, ClipboardList, CloudOff, ListChecks, Map as MapIcon, MapPin, Minus, Plus, Search, X } from 'lucide-react';
import { DEMO_ACTORS } from '../data/demo.ts';
import { type Command, type PurchaseRecord, type PurchaseRequest, type WorkbenchState } from '../domain/index.ts';
import { commitDemo, loadDemo, saveFieldRehearsalRequest, type ActivityRehearsal } from '../lib/demo-store.ts';
import { buildFieldBooths, findFieldRecords, parseFieldPurchase, purchaseDraft } from '../lib/field-view.ts';
import { operationId } from '../lib/id.ts';
import type { EventMapRow } from '../lib/event-maps.ts';
import type { FixtureHall, FixtureImage } from '../lib/fixture-rehearsal.ts';
import EventMapSelector from './EventMapSelector.tsx';
import FieldMapCanvas, { type FieldMapBackground } from './FieldMapCanvas.tsx';
import { useSwipe } from './useSwipe.ts';
import './field-page.css';

type Tab = 'map' | 'tasks' | 'differences';
type Draft = ReturnType<typeof purchaseDraft>;
type DraftEntry = { value: Draft; initial: string; recordId: string | null };
type CommandInput = Command extends infer C ? C extends Command ? Omit<C, 'opId' | 'expectedVersion'> : never : never;
export interface FieldActivity extends ActivityRehearsal {
  eventName: string;
  venueName?: string;
  hallName: string;
  background?: FieldMapBackground;
}
type Props = {
  onBack: () => void;
  activity?: FieldActivity;
  maps?: readonly EventMapRow[];
  onMapChange?: (id: string) => void;
  mapListNotice?: ReactNode;
  fixture?: { hall: FixtureHall; generation: number };
};
const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });
const money = (amount: number | null) => amount === null ? '待补价' : yen.format(amount);
const resultLabels = { not_recorded: '待记录', purchased: '全部买到', partial: '部分买到', unavailable: '无货', cancelled: '已取消' };
const executionLabels = { assigned: '已领取', en_route: '前往中', queuing: '排队中', buying: '购买中', done: '已记录' };
const dirty = (entry: DraftEntry) => JSON.stringify(entry.value) !== entry.initial;
// Retain local-preview input when hash-history navigation remounts this screen.
// Saved purchase facts still live only in demo-store; a hard unload warns below.
const retainedDrafts = new Map<string, Record<string, DraftEntry>>();

function Sheet({ title, close, restoreTo, children }: { title: string; close: () => void; restoreTo: HTMLElement | SVGElement | null; children: ReactNode }) {
  const panel = useRef<HTMLElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;
  const dismissSwipe = useSwipe({
    axis: 'vertical',
    captureOnStart: true,
    onSwipe: direction => { if (direction === 'down') closeRef.current(); },
    onOffset: ({ y }) => { if (panel.current) panel.current.style.transform = `translateY(${Math.max(0, Math.min(y, 360))}px)`; },
  });
  useEffect(() => {
    const previous = restoreTo ?? document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel.current?.querySelector<HTMLButtonElement>('button')?.focus();
    function keydown(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); closeRef.current(); }
      if (event.key !== 'Tab') return;
      const controls = [...(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),a[href],summary,[tabindex="0"]') ?? [])].filter(item => item.getClientRects().length);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    document.addEventListener('keydown', keydown);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', keydown);
      if ((previous instanceof HTMLElement || previous instanceof SVGElement) && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return <div className="field-backdrop" onClick={close}>
    <section className="field-sheet" ref={panel} role="dialog" aria-modal="true" aria-labelledby="field-sheet-title" onClick={event => event.stopPropagation()}>
      <div className="field-sheet-grip" {...dismissSwipe}>
        <div className="field-sheet-handle" />
        <header><div><small>摊位详情 · 下滑收起</small><h2 id="field-sheet-title">{title}</h2></div><button data-no-swipe className="field-icon-button" onClick={close} aria-label="关闭摊位详情"><X size={21} /></button></header>
      </div>
      {children}
    </section>
  </div>;
}

function FixtureImages({ images, label }: { images: readonly FixtureImage[]; label: string }) {
  if (!images.length) return null;
  return <div className="field-fixture-images" role="group" aria-label={label}>
    {images.map(({ url, alt }, index) => <a key={`${url}:${index}`} href={url} target="_blank" rel="noreferrer">
      <img src={url} alt={alt || `${label} ${index + 1}`} loading="lazy" />
    </a>)}
  </div>;
}

export default function FieldPage(props: Props) {
  const scope = props.fixture ? `fixture:${props.fixture.generation}:${props.fixture.hall.map.id}`
    : props.activity ? `activity:${props.activity.scope}:${props.activity.map.id}` : 'demo';
  return <FieldWorkbench key={scope} scope={scope} {...props} />;
}

function FieldWorkbench({ onBack, activity, scope, maps, onMapChange, mapListNotice, fixture }: Props & { scope: string }) {
  const [state, setState] = useState<WorkbenchState | null>(null);
  const [tab, setTab] = useState<Tab>('map');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'pending' | 'recorded'>('all');
  const [zoom, setZoom] = useState(1);
  const maxZoom = activity ? 8 : 2.5;
  const [boothCode, setBoothCode] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, DraftEntry>>(() => retainedDrafts.get(scope) ?? {});
  const currentDrafts = useRef(drafts);
  currentDrafts.current = drafts;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [savedMessage, setSavedMessage] = useState('');
  const pending = useRef(false);
  const mounted = useRef(false);
  const viewport = useRef<HTMLDivElement>(null);
  const sheetOpener = useRef<HTMLElement | SVGElement | null>(null);
  useEffect(() => () => {
    const dirtyDrafts = Object.fromEntries(Object.entries(currentDrafts.current).filter(([, draft]) => dirty(draft)));
    if (Object.keys(dirtyDrafts).length) retainedDrafts.set(scope, dirtyDrafts);
    else retainedDrafts.delete(scope);
  }, [scope]);
  const tabScroll = useRef<Record<Tab, number>>({ map: 0, tasks: 0, differences: 0 });

  useLayoutEffect(() => { window.scrollTo({ top: tabScroll.current[tab] }); }, [tab]);

  useEffect(() => {
    if (!savedMessage) return;
    const timer = setTimeout(() => setSavedMessage(''), 5000);
    return () => clearTimeout(timer);
  }, [savedMessage]);

  useEffect(() => {
    mounted.current = true;
    const subscription = liveQuery(() => loadDemo(activity)).subscribe({
      next: next => { if (mounted.current) setState(current => !current || next.revision >= current.revision ? next : current); },
      error: () => { if (mounted.current) setError('无法读取本机数据，请确认浏览器允许保存本站数据。'); },
    });
    return () => { mounted.current = false; subscription.unsubscribe(); };
  }, [activity]);

  const draftCount = Object.values(drafts).filter(dirty).length;
  const hasDraft = draftCount > 0;
  useEffect(() => {
    function beforeUnload(event: BeforeUnloadEvent) { if (hasDraft) { event.preventDefault(); event.returnValue = ''; } }
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [hasDraft]);

  const records = useMemo(() => state ? findFieldRecords(state) : new Map<string, PurchaseRecord>(), [state]);
  const allBooths = useMemo(() => state ? buildFieldBooths(state, 'all', '') : [], [state]);
  const boothsByCode = useMemo(() => new Map(allBooths.map(booth => [booth.code, booth])), [allBooths]);
  const requestCount = useCallback((code: string) => boothsByCode.get(code)?.requests.length ?? 0, [boothsByCode]);
  const booths = useMemo(() => state ? buildFieldBooths(state, filter, query) : [], [state, filter, query]);
  const selectedBooth = boothCode ? boothsByCode.get(boothCode) : undefined;
  const request = selectedBooth?.requests.find(row => row.id === requestId) ?? selectedBooth?.requests[0];
  const requestMeta = request && fixture?.hall.requestsById.get(request.id);
  const boothMeta = boothCode ? fixture?.hall.boothsByCode.get(boothCode) : undefined;
  const unitLabel = requestMeta?.unitLabel ?? '件';
  const task = state?.tasks.find(row => row.requestId === request?.id);
  const record = request ? records.get(request.id) : undefined;
  const entry = request ? drafts[request.id] : undefined;
  const frozen = state?.settlements.some(snapshot => snapshot.status === 'finalized') ?? false;
  const runner = activity ? { ...DEMO_ACTORS.runner, eventId: activity.map.eventId } : DEMO_ACTORS.runner;
  const mine = task?.assignedTo === runner.id;
  const other = Boolean(task?.assignedTo && !mine);
  const stale = Boolean(entry && (record?.id ?? null) !== entry.recordId);
  const zeroQuantity = Boolean(entry && /^0+$/.test(entry.value.quantity.normalize('NFKC').trim()));
  useEffect(() => {
    if (!request || entry) return;
    const value = purchaseDraft(request, record);
    setDrafts(current => current[request.id] ? current : { ...current,
      [request.id]: { value, initial: JSON.stringify(value), recordId: record?.id ?? null } });
  }, [request, record, entry]);
  const viewSwipe = useSwipe({
    axis: 'horizontal',
    ignoreSelector: '.field-map-viewport,.field-map-tools,.field-filters,.field-map-picker',
    onSwipe: direction => {
      const tabs: Tab[] = ['map', 'tasks', 'differences'];
      const next = tabs[tabs.indexOf(tab) + (direction === 'left' ? 1 : -1)];
      if (next) chooseTab(next);
    },
  });
  let parsed: ReturnType<typeof parseFieldPurchase> | null = null;
  if (entry && request) { try { parsed = parseFieldPurchase(entry.value, request.quantityRequested); } catch { /* Incomplete inputs remain editable. */ } }

  const openBooth = useCallback((code: string, opener?: HTMLElement | SVGElement, id?: string) => {
    sheetOpener.current = opener ?? (document.activeElement instanceof HTMLElement || document.activeElement instanceof SVGElement ? document.activeElement : null);
    setBoothCode(code); setMessage(''); setSavedMessage(''); setError('');
    setRequestId(id ?? null);
  }, []);
  function closeSheet() {
    if (pending.current) return;
    setBoothCode(null); setMessage(''); setError('');
  }
  function chooseTab(next: Tab) {
    if (tab === next) return;
    tabScroll.current[tab] = window.scrollY;
    setTab(next);
  }
  function back() {
    if (pending.current || (hasDraft && !window.confirm('还有未保存的现场输入。确定离开现场界面吗？'))) return;
    onBack();
  }
  function changeMap(id: string) {
    if (pending.current || (hasDraft && !window.confirm('当前地图有未保存输入，切回时会恢复。确定切换地图吗？'))) return;
    onMapChange?.(id);
  }
  function edit(change: Partial<Draft>) {
    if (!request || !entry) return;
    setDrafts(current => ({ ...current, [request.id]: { ...current[request.id], value: { ...current[request.id].value, ...change } } }));
    setError(''); setMessage('');
  }
  function stepQuantity(step: number) {
    if (!entry) return;
    const value = entry.value.quantity.normalize('NFKC').trim();
    const next = Math.max(0, (/^\d+$/.test(value) ? Number(value) : 0) + step);
    if (!Number.isSafeInteger(next)) { setError('数量超出可安全保存的范围。'); return; }
    edit({ quantity: String(next) });
  }
  function loadLatest() {
    if (!request || !entry || (dirty(entry) && !window.confirm('载入最新记录会替换当前未保存的输入，确定吗？'))) return;
    const value = purchaseDraft(request, record);
    setDrafts(current => ({ ...current, [request.id]: { value, initial: JSON.stringify(value), recordId: record?.id ?? null } }));
    setError(''); setMessage('已载入这项需求的最新记录。');
  }
  async function update(work: (current: WorkbenchState) => Promise<WorkbenchState>, onSuccess: (next: WorkbenchState) => void) {
    if (!state || pending.current) return;
    pending.current = true; setBusy(true); setError(''); setMessage('');
    try {
      const next = await work(state);
      if (!mounted.current) return;
      setState(current => !current || next.revision >= current.revision ? next : current);
      onSuccess(next);
    } catch (cause) {
      if (!mounted.current) return;
      setError((cause instanceof Error ? cause.message : '暂时无法保存。') + ' 当前输入已保留。');
      try { const next = await loadDemo(activity); if (mounted.current) setState(current => !current || next.revision >= current.revision ? next : current); } catch { /* Keep the visible state and draft if storage is unavailable. */ }
    } finally { pending.current = false; if (mounted.current) setBusy(false); }
  }
  function run(input: CommandInput, savedDraft?: Draft) {
    return update(current => commitDemo({ ...input, opId: operationId(), expectedVersion: current.revision } as Command, runner, activity), next => {
      if (input.type === 'record_purchase' && request && savedDraft) {
        const saved = findFieldRecords(next).get(request.id);
        setDrafts(current => ({ ...current, [request.id]: { value: savedDraft, initial: JSON.stringify(savedDraft), recordId: saved?.id ?? null } }));
        setSavedMessage(`${request.boothCode} · ${record ? '已保存更正' : '已保存'}${input.quantity > 0 && input.unitPriceJpy === null ? ' · 单价待补' : ''}`);
        setBoothCode(null);
      } else {
        setMessage('已领取，可以记录现场结果。');
      }
    });
  }
  function addRehearsal() {
    if (!activity || !selectedBooth) return;
    const { code } = selectedBooth;
    return update(() => saveFieldRehearsalRequest(activity, code), () => setMessage('演练需求已添加。'));
  }
  function save(event: React.FormEvent) {
    event.preventDefault();
    if (!request || !entry || !task || frozen || !mine || (record && !dirty(entry))) return;
    if (stale) { setError('其他页面已更新这项记录，请先核对并载入最新记录。当前输入已保留。'); return; }
    try {
      const value = parseFieldPurchase(entry.value, request.quantityRequested);
      void run({ type: 'record_purchase', taskId: task.id, recordId: operationId(), ...value, reason: entry.value.reason, note: record?.note ?? '', occurredAt: new Date().toISOString() }, entry.value);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '请检查数量与单价。'); }
  }
  const tone = useCallback((code: string) => {
    const booth = boothsByCode.get(code);
    if (!booth?.requests.length) return 'empty';
    if (booth.recorded === booth.requests.length) return 'recorded';
    return booth.tasks.some(row => row.assignedTo === runner.id) ? 'mine' : 'pending';
  }, [boothsByCode, runner.id]);
  function stepZoom(direction: -1 | 1) {
    setZoom(value => {
      const step = activity && (direction === 1 ? value >= 2 : value > 2) ? .5 : .25;
      return Math.max(1, Math.min(maxZoom, value + direction * step));
    });
  }

  return <div className="field-page">
    <div className="field-frame" inert={boothCode !== null}>
      <header className="field-topbar"><button className="field-icon-button" aria-label={fixture ? '返回需求导入' : activity ? '返回活动工作区' : '返回工作台'} onClick={back}><ArrowLeft size={21} /></button><div><h1>现场操作 <span>{fixture ? 'v2 测试清单' : '本机演练'}</span></h1><p>{activity ? `${activity.eventName} · ${activity.map.name}` : state?.map.name ?? '正在打开演练…'}</p></div><span className="field-device"><CloudOff size={15} />仅此设备</span></header>
      <main className="field-main" {...viewSwipe}>
        {activity && maps && maps.length > 1 && <div className="field-map-picker">
          <EventMapSelector maps={maps} selectedMapId={activity.map.id} disabled={busy} onChange={changeMap} />
        </div>}
        {mapListNotice}
        {state ? <>
          <div className="field-progress"><span><strong>{records.size}</strong> / {state.requests.length} 项已记录</span><span aria-live="polite">{draftCount ? `${draftCount} 项输入尚未保存` : frozen ? '已结算冻结' : '实际数量与价格均可调整'}</span><div><i style={{ width: `${state.requests.length ? records.size / state.requests.length * 100 : 0}%` }} /></div></div>
          <section className="field-map-section" aria-label="活动地图" hidden={tab !== 'map'}>
            <div className="field-map-tools"><div><MapPin size={15} /><span>{activity ? [activity.venueName, activity.hallName, fixture ? '测试地图' : '已发布'].filter(Boolean).join(' · ') : '东展厅 · 示例'}</span></div><div><button className="field-icon-button" aria-label="缩小地图" disabled={zoom <= 1} onClick={() => stepZoom(-1)}><Minus size={19} /></button><button className="field-fit" onClick={() => { setZoom(1); viewport.current?.scrollTo({ top: 0, left: 0 }); }}>{Math.round(zoom * 100)}%</button><button className="field-icon-button" aria-label="放大地图" disabled={zoom >= maxZoom} onClick={() => stepZoom(1)}><Plus size={19} /></button></div></div>
            <div className="field-map-viewport" ref={viewport}>
              <FieldMapCanvas map={state.map} zoom={zoom} published={Boolean(activity)} background={activity?.background}
                tone={tone} requestCount={requestCount} open={openBooth} />
            </div>
            <div className="field-map-legend"><span><i className="pending" />待记录</span><span><i className="mine" />我在处理</span><span><i className="recorded" />已记录</span><span><i className="empty" />无需求</span></div>
            <p className="field-map-help">{activity && !state.requests.length ? '点摊位添加一项本机演练需求' : '拖动浏览地图 · 左右滑动底栏切换视图'}</p>
          </section><section className="field-task-section" hidden={tab !== 'tasks'}>
            <label className="field-search"><Search size={18} /><input aria-label="搜索摊位或商品" placeholder="搜索摊位或商品" value={query} onChange={event => setQuery(event.target.value)} /></label>
            <div className="field-filters" aria-label="筛选需求">{([['all', '全部'], ['pending', '待记录'], ['recorded', '已记录']] as const).map(([value, label]) => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}</div>
            <div className="field-task-list">{booths.filter(booth => booth.requests.length).map(booth => <button key={booth.code} className={`field-task-card ${tone(booth.code)}`} onClick={event => openBooth(booth.code, event.currentTarget)}><div><strong>{booth.code}</strong><span>{booth.recorded === booth.requests.length ? '已记录' : `${booth.requests.length - booth.recorded} 项待记录`}</span></div><h2>{booth.requests.map(row => row.itemName).join(' / ')}</h2><p>{booth.requests.length} 项需求{fixture ? ` · ${new Set(booth.requests.map(row => fixture.hall.requestsById.get(row.id)?.customerRef)).size} 位客户` : ` · 原需 ${Number.isSafeInteger(booth.quantity) ? `${booth.quantity} 件` : '超出可显示范围'}`}<ChevronRight size={18} /></p></button>)}</div>
            {!booths.some(booth => booth.requests.length) && <div className="field-empty"><Search size={26} /><h2>没有符合条件的需求</h2><p>换个摊位号、商品名或筛选试试。</p></div>}
          </section>
          <section className="field-differences" hidden={tab !== 'differences'}>
            <div className="field-section-heading"><h2>原需求与现场结果</h2><p>未记录的需求会保留在这里。</p></div>
            {state.requests.map(row => {
              const meta = fixture?.hall.requestsById.get(row.id);
              const unit = meta?.unitLabel ?? '件';
              const actual = records.get(row.id);
              const delta = actual ? actual.quantity - row.quantityRequested : 0;
              const over = actual && actual.quantity > 0 && actual.unitPriceJpy !== null && row.maxUnitPriceJpy !== null
                ? Math.max(0, actual.unitPriceJpy - row.maxUnitPriceJpy) : 0;
              return <button className="field-difference-card" key={row.id} onClick={event => openBooth(row.boothCode, event.currentTarget, row.id)}>
                <div><strong>{row.boothCode}</strong><span>{actual ? resultLabels[actual.result] : '尚未记录'}</span></div>
                {meta && <p className="field-fixture-customer">{meta.customerName} · {meta.customerRef}</p>}
                <h3>{row.itemName}</h3>
                <dl><div><dt>原需求</dt><dd>{row.quantityRequested} {unit}<span>单价上限 {row.maxUnitPriceJpy === null ? '未设' : money(row.maxUnitPriceJpy)}</span></dd></div>
                  <div><dt>实际记录</dt><dd>{actual ? `${actual.quantity} ${unit}` : '—'}<span>{actual ? actual.unitPriceJpy === null ? '单价待补' : `${money(actual.unitPriceJpy)} / ${unit}` : '等待录入'}</span></dd></div></dl>
                {actual && <p className={delta || over ? 'field-delta' : 'field-matched'}>{delta === 0 ? '数量一致' : `${delta < 0 ? '少' : '多'} ${Math.abs(delta)} ${unit}`}{over > 0 ? ` · 每${unit}超预算 ${money(over)}` : ''}<b>{money(actual.totalJpy)}</b></p>}
              </button>;
            })}
          </section>
        </> : <div className="field-empty"><MapPin size={28} /><h2>{error ? '暂时无法打开演练' : '正在读取本机数据…'}</h2><p>{error || '需求和已保存的记录会一同恢复。'}</p></div>}
      </main>
      <nav className="field-bottom-nav" aria-label="现场导航" {...viewSwipe}>{([['map', MapIcon, '地图'], ['tasks', ClipboardList, '待办'], ['differences', ListChecks, '对照']] as const).map(([value, Icon, label]) => <button key={value} aria-current={tab === value ? 'page' : undefined} onClick={() => chooseTab(value)}><Icon size={22} /><span>{label}</span></button>)}</nav>
      <div className="field-saved-notice" role="status" aria-live="polite" aria-atomic="true">{savedMessage && <p><CheckCircle2 size={18} />{savedMessage}</p>}</div>
    </div>
    {boothCode !== null && <Sheet title={boothCode} close={closeSheet} restoreTo={sheetOpener.current}>
      {boothMeta && (boothMeta.images.length > 0 || boothMeta.url) && <details className="field-fixture-booth">
        <summary>摊位资料</summary>
        <FixtureImages images={boothMeta.images} label="摊位图片" />
        {boothMeta.url && <a href={boothMeta.url} target="_blank" rel="noreferrer">摊位信息示例链接 ↗</a>}
      </details>}
      {selectedBooth?.requests.length ? <>
        {selectedBooth.requests.length > 1 && <div className="field-request-switch" aria-label="摊位内需求">{selectedBooth.requests.map(row => {
          const meta = fixture?.hall.requestsById.get(row.id);
          return <button key={row.id} aria-pressed={row.id === request?.id} onClick={() => setRequestId(row.id)} disabled={busy}>
            {meta && <small>{meta.customerName} · {meta.customerRef}</small>}{row.itemName}
          </button>;
        })}</div>}
        {request && entry && task && <div className="field-detail">
          {requestMeta && <p className="field-fixture-customer">{requestMeta.customerName} · {requestMeta.customerRef}</p>}
          <h3>{request.itemName}</h3>
          {request.note && <p className="field-request-note">{request.note}</p>}
          {requestMeta?.boothCustomerNote && <p className="field-fixture-note"><strong>客户在此摊位的备注</strong>{requestMeta.boothCustomerNote}</p>}
          {requestMeta && <FixtureImages images={requestMeta.images} label="购买需求图片" />}
          <div className="field-original"><span>原需求 <strong>{request.quantityRequested} {unitLabel}</strong></span><span>单价上限 <strong>{request.maxUnitPriceJpy === null ? '未设置' : money(request.maxUnitPriceJpy)}</strong></span></div>
          {frozen && <p className="field-notice">此演练已结算冻结，现场记录只供查看。</p>}
          {other && <p className="field-notice">这项需求由其他示例成员负责，请勿重复处理。</p>}
          {!task.assignedTo && !frozen ? <div className="field-claim"><p>先明确负责人，再记录购买结果。</p><button className="field-primary" disabled={busy} onClick={() => run({ type: 'claim_task', taskId: task.id, online: true })}>{busy ? '正在领取…' : '领取这项需求'}<ChevronRight size={18} /></button></div> : <form onSubmit={save}>
            <div className="field-ownership"><CheckCircle2 size={15} />{mine ? '我在处理' : '其他示例成员'} · {executionLabels[task.executionStatus]}</div>
            {stale && <div className="field-notice">这项记录已在其他页面更新。当前输入已保留。<button type="button" onClick={loadLatest} disabled={busy}>载入最新记录</button></div>}
            <fieldset disabled={busy || frozen || other}>
              <div className="field-quick-actions"><button type="button" onClick={() => edit({ quantity: String(request.quantityRequested) })}>全部数量</button><button type="button" onClick={() => edit({ quantity: '0', zeroResult: 'unavailable' })} aria-pressed={zeroQuantity && entry.value.zeroResult === 'unavailable'}>无货</button><button type="button" onClick={() => edit({ quantity: '0', zeroResult: 'cancelled' })} aria-pressed={zeroQuantity && entry.value.zeroResult === 'cancelled'}>记为取消</button></div>
              <div className="field-entry-grid"><label>实际数量<div className="field-stepper"><button type="button" aria-label="减少购买数量" onClick={() => stepQuantity(-1)}><Minus size={18} /></button><input aria-label="实际购买数量" inputMode="numeric" pattern="[0-9０-９]*" value={entry.value.quantity} onChange={event => edit({ quantity: event.target.value })} required /><button type="button" aria-label="增加购买数量" onClick={() => stepQuantity(1)}><Plus size={18} /></button></div></label><label>实际单价 / 日元（选填）<div className="field-price"><span>¥</span><input aria-label="实际单价" inputMode="numeric" pattern="[0-9０-９]*" placeholder="可留空" value={entry.value.price} onChange={event => edit({ price: event.target.value })}  /></div></label></div>
              <label className="field-reason">现场说明（选填）<input value={entry.value.reason} onChange={event => edit({ reason: event.target.value })} placeholder="限购、价格变化，或其他备注" maxLength={500} /></label>
            </fieldset>
            {parsed && <div className="field-result-preview"><div><span>{resultLabels[parsed.result]}</span><strong>{money(parsed.quantity === 0 ? 0 : parsed.unitPriceJpy === null ? null : parsed.quantity * parsed.unitPriceJpy)}</strong></div><p>{parsed.quantity === request.quantityRequested ? '数量与需求一致' : `${parsed.quantity < request.quantityRequested ? '少' : '多'} ${Math.abs(parsed.quantity - request.quantityRequested)} ${unitLabel}`}{parsed.quantity > 0 && parsed.unitPriceJpy !== null && request.maxUnitPriceJpy !== null && parsed.unitPriceJpy > request.maxUnitPriceJpy ? ` · 每${unitLabel}超预算 ${money(parsed.unitPriceJpy - request.maxUnitPriceJpy)}` : ''}</p></div>}
            <div className="field-save-area"><button type="submit" className="field-primary" disabled={busy || frozen || other || stale || Boolean(record && !dirty(entry))}>{busy ? '正在保存…' : frozen ? '已结算冻结' : record && !dirty(entry) ? '已保存' : record ? '保存更正记录' : '保存现场记录'}<Check size={19} /></button><small>单价与说明均可留空 · 仅保存在此设备</small></div>
          </form>}
          <div className="field-feedback" aria-live="polite">{error && <p className="field-error" role="alert">{error}</p>}{message && <p className="field-success" role="status"><CheckCircle2 size={17} />{message}</p>}</div>
        </div>}
      </> : <div className="field-empty"><MapPin size={26} /><h3>这个摊位暂无购买需求</h3>{activity && !fixture && selectedBooth ? <>
        <p>添加一项演练需求，试走领取、录入与对照。演练记录仅保存在此设备。</p>
        <button type="button" className="field-primary field-add-rehearsal" disabled={busy} onClick={addRehearsal}>
          <Plus size={18} />{busy ? '正在添加…' : '添加演练需求'}
        </button>
        {error && <p className="field-error" role="alert">{error}</p>}
      </> : <p>可在工作台导入清单，再回到地图查看。</p>}</div>}
    </Sheet>}
  </div>;
}

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Building2, Plus, RefreshCw } from 'lucide-react';
import { operationId } from '../lib/id.ts';
import type { Venue, VenueHistoryEvent, VenueInput } from '../lib/venues.ts';
import './venue-management.css';

interface Props {
  teamName: string;
  canCreate: boolean;
  venues: Venue[] | undefined;
  loadError: string;
  onRetry: () => void;
  onCreate: (input: VenueInput) => Promise<Venue>;
  loadHistory: (id: string, signal: AbortSignal) => Promise<VenueHistoryEvent[]>;
  historyRevision?: string;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onOpenChange: (open: boolean) => void;
}

type History = { status: 'loading' | 'error' } | { status: 'ready'; events: VenueHistoryEvent[] };
const emptyInput = { name: '', address: '', description: '' };
const eventLabels: Record<string, string> = {
  draft: '准备中', prepared: '已准备', active: '进行中', settling: '核对中', closed: '已结束', archived: '已归档',
};
const eventDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeZone: 'Asia/Tokyo' });

function VenueHistory({ venueId, loadHistory, historyRevision }: Pick<Props, 'loadHistory' | 'historyRevision'> & { venueId: string }) {
  const [history, setHistory] = useState<History>({ status: 'loading' });
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    void loadHistory(venueId, request.signal).then(events => {
      if (!request.signal.aborted) setHistory({ status: 'ready', events });
    }).catch(() => {
      if (!request.signal.aborted) setHistory({ status: 'error' });
    });
    return () => request.abort();
  }, [loadHistory, refresh, venueId, historyRevision]);

  return <div className="venue-history">
    <h3>活动履历</h3>
    {history.status === 'loading' && <p className="venue-muted" role="status">正在读取活动履历…</p>}
    {history.status === 'error' && <div>
      <p className="venue-muted" role="alert">活动履历暂时无法读取。</p>
      <button className="text-button" type="button" onClick={() => {
        setHistory({ status: 'loading' });
        setRefresh(value => value + 1);
      }}><RefreshCw size={14} />重试读取履历</button>
    </div>}
    {history.status === 'ready' && (history.events.length ? <ul className="venue-history-list">
      {history.events.map(event => <li key={event.id}>
        <strong>{event.name}</strong>
        <span>{event.starts_at && <><time dateTime={event.starts_at}>{eventDate.format(new Date(event.starts_at))}</time> · </>}{eventLabels[event.status] ?? event.status}</span>
      </li>)}
    </ul> : <p className="venue-muted">暂无关联活动。活动使用这个会场的地图后，会出现在这里。</p>)}
  </div>;
}

export default function VenueManagement({ teamName, canCreate, venues, loadError, onRetry, onCreate, loadHistory, historyRevision, disabled, onBusyChange, onOpenChange }: Props) {
  const formId = useId();
  const headingId = useId();
  const [selectedId, setSelectedId] = useState('');
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState(emptyInput);
  const [submitting, setSubmitting] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [notice, setNotice] = useState('');
  const inFlight = useRef(false);
  const attempt = useRef<VenueInput | null>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const focusAfterClose = useRef(false);
  const selected = venues?.find(venue => venue.id === selectedId) ?? venues?.[0];
  const blocked = disabled || submitting;
  const createBlocked = blocked || !venues;

  useEffect(() => () => onOpenChange(false), [onOpenChange]);

  useEffect(() => {
    if (!open && !blocked && focusAfterClose.current) {
      focusAfterClose.current = false;
      createButton.current?.focus();
    }
  }, [blocked, open]);

  function toggleForm() {
    if (open) focusAfterClose.current = true;
    setOpen(!open);
    onOpenChange(!open);
    setSaveError('');
    setNotice('');
  }

  async function saveVenue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = input.name.trim();
    const address = input.address.trim();
    const description = input.description.trim();
    if (!canCreate || createBlocked || inFlight.current || !name) return;

    const previous = attempt.current;
    const request = previous?.name === name && previous.address === address && previous.description === description
      ? previous : { id: operationId(), name, address, description };
    attempt.current = request;
    inFlight.current = true;
    setSubmitting(true);
    setSaveError('');
    onBusyChange(true);
    try {
      const venue = await onCreate(request);
      attempt.current = null;
      focusAfterClose.current = true;
      setSelectedId(venue.id);
      setInput(emptyInput);
      setOpen(false);
      onOpenChange(false);
      setNotice(`已创建「${venue.name}」。可以到下方的地图模板选择这个会场并添加展厅。`);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : '会场创建结果暂未确认，请重试保存。');
    } finally {
      inFlight.current = false;
      setSubmitting(false);
      onBusyChange(false);
    }
  }

  return <section className="panel venue-management" aria-labelledby={headingId}>
    <div className="venue-management-heading">
      <div>
        <h2 id={headingId}><Building2 size={20} />会场管理</h2>
        <p className="venue-muted">「{teamName}」的会场资料与活动履历。</p>
      </div>
      {canCreate && <button ref={createButton} className="primary" type="button" aria-expanded={open} aria-controls={formId} disabled={createBlocked} onClick={toggleForm}>
        {!open && <Plus size={16} />}{open ? '收起表单' : '创建会场'}
      </button>}
    </div>
    {open && canCreate && <form id={formId} className="venue-form" aria-label="创建会场" onSubmit={event => void saveVenue(event)}>
      <div className="venue-form-row">
        <label>会场名称（必填）<input autoFocus required maxLength={200} placeholder="例如，东京国际展示场" value={input.name} disabled={blocked} onChange={event => setInput({ ...input, name: event.currentTarget.value })} /></label>
        <label>地点<input maxLength={300} placeholder="城市、地址或交通位置" value={input.address} disabled={blocked} onChange={event => setInput({ ...input, address: event.currentTarget.value })} /></label>
      </div>
      <label>简介<textarea rows={3} maxLength={2000} placeholder="会场说明或到场提示" value={input.description} disabled={blocked} onChange={event => setInput({ ...input, description: event.currentTarget.value })} /></label>
      {saveError && <p className="environment-error" role="alert">{saveError}</p>}
      <div className="environment-form-actions">
        <button className="primary" type="submit" disabled={createBlocked || !input.name.trim()}>{submitting ? '正在保存…' : '保存会场'}</button>
        <button className="text-button" type="button" disabled={submitting} onClick={toggleForm}>取消</button>
      </div>
    </form>}
    {notice && <p className="environment-message" role="status">{notice}</p>}
    {loadError && <div className="venue-read-error">
      <p className="environment-error" role="alert">{loadError}</p>
      <button className="text-button" type="button" disabled={blocked} onClick={onRetry}><RefreshCw size={14} />重试读取会场</button>
    </div>}
    {selected ? <>
      <label className="venue-list-picker">查看会场<select value={selected.id} onChange={event => setSelectedId(event.currentTarget.value)}>
        {venues?.map(venue => <option key={venue.id} value={venue.id}>{venue.name}</option>)}
      </select></label>
      <div className="venue-details">
        <div>
          <h3>{selected.name}</h3>
          <dl>
            <dt>地点</dt><dd>{selected.address ?? '未填写'}</dd>
            <dt>简介</dt><dd className="venue-description">{selected.description ?? '未填写'}</dd>
          </dl>
        </div>
        <VenueHistory key={selected.id} venueId={selected.id} loadHistory={loadHistory} historyRevision={historyRevision} />
      </div>
    </> : !loadError && (venues ? <div className="venue-empty">
      <p>这个团队还没有会场。</p>
      {!canCreate && <p className="venue-muted">团队拥有者或管理员可以创建会场。</p>}
    </div> : <p className="venue-muted venue-loading" role="status">正在读取会场…</p>)}
  </section>;
}

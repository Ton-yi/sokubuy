import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ImagePlus, Plus, X } from 'lucide-react';
import type { FieldDemandImage } from '../lib/cloud-demand.ts';
import { imageInputEvents } from '../lib/image-input-events.ts';
import type { TaskEntryCatalog, TaskEntryDraft } from '../lib/task-entry.ts';
import { Button } from '../ui/index.ts';
import { TaskBoothInput, TaskEntryCombobox, useTaskBoothInput } from './TaskBoothInput.tsx';
import './task-entry.css';

type Props = {
  catalog: TaskEntryCatalog;
  initialDay?: string | null;
  initialHallId?: string;
  initialBoothId?: string;
  initialJoinedBoothCode?: string;
  lockedDays?: readonly (string | null)[];
  renderCatalogImages?: (images: readonly FieldDemandImage[]) => ReactNode;
  onSave: (draft: TaskEntryDraft, signal: AbortSignal) => Promise<void>;
  onClose: () => void;
};

type DraftImage = { id: number; file: File };
type Product = { id: number; name: string; price: string; quantity: string; cap: string; productImages: DraftImage[] };
type BoothDraft = { text: string; original: string; catalogImages: DraftImage[]; version: string | null };

const imageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const maxImages = 10;
const maxProducts = 50;
const blankProduct = (id: number): Product => ({ id, name: '', price: '', quantity: '1', cap: '', productImages: [] });

function ImagePicker({ label, onFiles }: { label: string; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return <>
    <button type="button" className="task-entry-icon" aria-label={label} title={label} onClick={() => input.current?.click()}>
      <ImagePlus size={15} aria-hidden="true" />
    </button>
    <input ref={input} type="file" accept={imageTypes.join(',')} multiple hidden onChange={event => {
      onFiles(Array.from(event.currentTarget.files ?? []));
      event.currentTarget.value = '';
    }} />
  </>;
}

function DraftImagePreview({ image, onRemove }: { image: DraftImage; onRemove: () => void }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const next = URL.createObjectURL(image.file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [image]);
  const name = image.file.name || '粘贴的图片';
  return <li title={name}>
    {url && !failed ? <img src={url} alt={name} onError={() => setFailed(true)} /> : <span>{name}</span>}
    <button type="button" className="task-entry-icon" aria-label={`移除图片 ${name}`} onClick={onRemove}>
      <X size={12} aria-hidden="true" />
    </button>
  </li>;
}

function DraftImages({ images, onRemove }: { images: DraftImage[]; onRemove: (id: number) => void }) {
  if (!images.length) return null;
  return <ul className="task-entry-images">
    {images.map(image => <DraftImagePreview key={image.id} image={image} onRemove={() => onRemove(image.id)} />)}
  </ul>;
}

function amount(raw: string, label: string, min: number, max = Number.MAX_SAFE_INTEGER) {
  const text = raw.normalize('NFKC').trim();
  if (!text && !min) return null;
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`请填写有效的${label}。`);
  }
  return value;
}

export default function TaskEntryPanel({ catalog, initialDay, initialHallId, initialBoothId, initialJoinedBoothCode, lockedDays,
  renderCatalogImages, onSave, onClose }: Props) {
  const firstHall = catalog.halls.find(hall => hall.id === initialHallId && (initialDay === undefined || hall.day === initialDay)
    && (!initialBoothId || hall.booths.some(booth => booth.id === initialBoothId)))
    ?? (initialBoothId ? catalog.halls.find(hall => hall.booths.some(booth => booth.id === initialBoothId)) : undefined);
  const firstOpenDay = catalog.days.findIndex(date => !lockedDays?.includes(date));
  const [day, setDay] = useState(initialDay !== undefined && catalog.days.includes(initialDay) ? initialDay
    : firstHall ? firstHall.day : catalog.days[Math.max(0, firstOpenDay)] ?? null);
  const halls = catalog.halls.filter(hall => hall.day === day);
  const [hallId, setHallId] = useState(firstHall?.id ?? (halls.length === 1 ? halls[0].id : ''));
  const hall = halls.find(current => current.id === hallId);
  const firstBooth = firstHall?.booths.find(booth => booth.id === initialBoothId);
  const boothField = useTaskBoothInput(hall?.booths, {
    code: initialJoinedBoothCode ?? firstBooth?.code,
    boothId: firstBooth?.id,
    partnerId: initialJoinedBoothCode ? firstBooth?.joinedBooth?.boothIds[1] : undefined,
  }, undefined, hall?.numbering);
  const { booth, joined: joinedMatch, selected: selectedBooth, boothName, existingBoothName,
    nameChangeUnconfirmed, error: boothWarning } = boothField;
  const boothNote = selectedBooth?.note;
  const catalogImages = selectedBooth?.catalogImages ?? boothNote?.images ?? [];
  const boothUploadCount = boothNote?.images?.length ?? 0;
  const boothNoteKey = joinedMatch ? `${joinedMatch.left.id}/${joinedMatch.right.id}` : booth?.id;
  const [orderNote, setOrderNote] = useState('');
  const [orderPictures, setOrderPictures] = useState<DraftImage[]>([]);
  const [customer, setCustomer] = useState('');
  const [products, setProducts] = useState<Product[]>([blankProduct(0)]);
  const [priority, setPriority] = useState<TaskEntryDraft['priority']>('normal');
  const [boothDrafts, setBoothDrafts] = useState<Record<string, BoothDraft>>({});
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const request = useRef<AbortController>(undefined);
  const nextId = useRef(1);
  const notesId = useId();
  const normalizedCustomer = customer.normalize('NFKC').trim().toLowerCase();
  const customers = [...new Set(catalog.customers)].filter(name => name.normalize('NFKC').toLowerCase().includes(normalizedCustomer));
  const previousDraft = boothNoteKey ? boothDrafts[boothNoteKey] : undefined;
  const changedBooth = !!previousDraft && (previousDraft.text.trim() !== previousDraft.original.trim() || previousDraft.catalogImages.length > 0);
  const sameNoteVersion = previousDraft?.version === (boothNote?.version ?? null);
  const boothDraft = changedBooth || sameNoteVersion ? previousDraft : undefined;
  const noteConflict = changedBooth && !sameNoteVersion;
  const locked = lockedDays?.includes(day) ?? false;
  const unavailable = !catalog.canAdd || locked || hall?.canAdd === false || !catalog.days.length;
  useEffect(() => () => request.current?.abort(), []);

  function changeHall(id: string) {
    setHallId(id);
    boothField.reset();
  }

  function updateProduct(id: number, changes: Partial<Product>) {
    setProducts(previous => previous.map(product => product.id === id ? { ...product, ...changes } : product));
  }

  function updateBoothDraft(changes: Partial<Pick<BoothDraft, 'text' | 'catalogImages'>>) {
    if (!boothNoteKey || boothWarning) return;
    const base = boothNote?.text ?? '';
    setBoothDrafts(previous => ({ ...previous, [boothNoteKey]: {
      ...(boothDraft ?? { text: base, original: base, catalogImages: [], version: boothNote?.version ?? null }), ...changes,
    } }));
  }

  function reconcileNote(keepText: boolean) {
    if (!boothNoteKey || !boothDraft || boothWarning) return;
    const latest = boothNote?.text ?? '';
    setBoothDrafts(previous => ({ ...previous, [boothNoteKey]: {
      ...boothDraft, text: keepText ? boothDraft.text : latest, original: latest, version: boothNote?.version ?? null,
    } }));
    setError('');
  }

  function addImages(files: File[], current: DraftImage[], update: (images: DraftImage[]) => void, existing = 0) {
    if (!files.length || request.current) return;
    if (existing + current.length + files.length > maxImages) {
      setError(`每处最多可保存 ${maxImages} 张图片。`);
      return;
    }
    if (files.some(file => !imageTypes.includes(file.type) || file.size < 1 || file.size > 10 * 1024 * 1024)) {
      setError('请选择 10 MB 以内的 JPEG、PNG、WebP 或 HEIC 图片。');
      return;
    }
    setError('');
    update([...current, ...files.map(file => ({ id: nextId.current++, file }))]);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || unavailable || boothWarning) return;
    setSaved('');
    setError('');
    if (!booth || !boothNoteKey) { setError('请选择所选展厅地图上的摊位。'); return; }
    if (nameChangeUnconfirmed) { setError('请先确认更新社团名。'); return; }
    if (!customer.trim()) { setError('请填写客户名。'); return; }
    if (noteConflict) { setError('摊位资料有更新，请核对后继续。'); return; }
    if (boothDraft?.catalogImages.length && boothUploadCount + boothDraft.catalogImages.length > maxImages) {
      setError(`品书图最多可保存 ${maxImages} 张，请移除多余的待上传图片。`);
      return;
    }
    const keepOpen = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'continue';
    const lifetime = new AbortController();
    try {
      const items = products.map((product, index) => {
        const name = product.name.trim();
        if (!name) throw new Error(`请填写第 ${index + 1} 项商品的名称。`);
        return { name, referenceUnitPriceMinor: amount(product.price, `第 ${index + 1} 项商品的参考单价`, 0),
          quantity: amount(product.quantity, `第 ${index + 1} 项商品的需求数量`, 1, 1_000_000)!,
          maxUnitPriceMinor: amount(product.cap, `第 ${index + 1} 项商品的单价上限`, 0),
          productImages: product.productImages.map(image => image.file) };
      });
      const draftNote = boothDraft && changedBooth ? { text: boothDraft.text.trim(), version: boothDraft.version } : undefined;
      const newCatalogImages = boothDraft?.catalogImages.map(image => image.file);
      request.current = lifetime;
      setBusy(true);
      await onSave({ boothId: booth.id, ...(joinedMatch ? { joinedBoothId: joinedMatch.right.id } : {}),
        ...(boothName !== undefined ? { boothName, expectedBoothName: existingBoothName } : {}),
        customerName: customer.trim(), priority, boothNote: draftNote,
        ...(orderNote.trim() || orderPictures.length ? { orderNote: { text: orderNote.trim(), images: orderPictures.map(image => image.file) } } : {}),
        ...(newCatalogImages?.length ? { catalogImages: newCatalogImages } : {}), items }, lifetime.signal);
      if (lifetime.signal.aborted) return;
      if (!keepOpen) { onClose(); return; }
      boothField.confirm('');
      setProducts([blankProduct(nextId.current++)]);
      setOrderNote('');
      setOrderPictures([]);
      setBoothDrafts(previous => {
        const next = { ...previous };
        delete next[boothNoteKey];
        return next;
      });
      setPriority('normal');
      setAdvanced(false);
      setSaved('已添加，可以继续录入。');
      requestAnimationFrame(() => form.current?.querySelector<HTMLInputElement>('[data-product-name]')?.focus());
    } catch (cause) {
      if (!lifetime.signal.aborted) setError(cause instanceof Error ? cause.message : '暂时无法保存任务。');
    } finally {
      request.current = undefined;
      if (!lifetime.signal.aborted) setBusy(false);
    }
  }

  const addCatalogImages = (files: File[]) => addImages(files, boothDraft?.catalogImages ?? [],
    images => updateBoothDraft({ catalogImages: images }), boothUploadCount);
  const saveDisabled = busy || unavailable || noteConflict || !!boothWarning || nameChangeUnconfirmed || !hall?.booths.length;

  return <form ref={form} className="task-entry" noValidate onSubmit={submit} onChange={() => { if (saved) setSaved(''); }}>
    <header className="task-entry-heading">
      <h2>添加任务</h2>
      <button type="button" className="task-entry-icon" aria-label="关闭添加任务" title="关闭" disabled={busy} onClick={onClose}>
        <X size={17} aria-hidden="true" />
      </button>
    </header>
    <fieldset disabled={busy || !catalog.canAdd} className="task-entry-fields">
      <div className="task-entry-location">
        <label>举办日<select value={day ?? ''} disabled={!catalog.days.length} onChange={event => {
          const date = event.currentTarget.value || null;
          const availableHalls = catalog.halls.filter(current => current.day === date);
          setDay(date);
          changeHall(availableHalls.length === 1 ? availableHalls[0].id : '');
        }}>
          {!catalog.days.length && <option value="">暂无举办日</option>}
          {catalog.days.map((date, index) => <option key={date ?? 'undated'} value={date ?? ''}>
            {date ? `第 ${index + 1} 天 · ${date}` : '未指定日期'}{lockedDays?.includes(date) ? ' · 已结算' : ''}
          </option>)}
        </select></label>
        <label>展厅<select value={hallId} onChange={event => changeHall(event.currentTarget.value)} disabled={!halls.length}>
          <option value="">{halls.length ? '选择展厅' : '暂无已套用地图'}</option>
          {halls.map(current => <option key={current.id} value={current.id}>{current.venueName ? `${current.venueName} · ${current.name}` : current.name}</option>)}
        </select></label>
      </div>
      {locked && <p className="task-entry-hint" role="status">这一天已经结算，请选择其他举办日。</p>}
      <TaskBoothInput field={boothField} disabled={busy || !hall || locked} onChange={() => setError('')} />
      <TaskEntryCombobox label="客户" value={customer} maxLength={200} placeholder="输入或选择客户名" disabled={busy || locked}
        suggestions={customers.map(name => ({ key: name, label: name }))}
        emptyText="输入客户名可新增"
        newValueHint={customer.trim() && !customers.includes(customer.trim()) ? `保存时添加「${customer.trim()}」` : undefined}
        onChange={setCustomer} onChoose={option => setCustomer(option.label)} />
      <div className="task-entry-products">
        {products.map((product, index) => {
          const nameId = `${notesId}-product-${product.id}`;
          const addProductImages = (files: File[]) => addImages(files, product.productImages, productImages => updateProduct(product.id, { productImages }));
          return <section className="task-entry-product" key={product.id} aria-label={`商品 ${index + 1}`}>
            <div className="task-entry-product-title">
              <label htmlFor={nameId}>{products.length === 1 ? '商品' : `商品 ${index + 1}`}</label>
              <ImagePicker label={`上传商品图 · 第 ${index + 1} 项`} onFiles={addProductImages} />
              {products.length > 1 && <button type="button" className="task-entry-icon task-entry-remove-product" aria-label={`移除商品 ${index + 1}`}
                title="移除商品" onClick={() => setProducts(previous => previous.filter(current => current.id !== product.id))}>
                <X size={14} aria-hidden="true" />
              </button>}
            </div>
            <div className="task-entry-name" {...imageInputEvents(addProductImages)}>
              <input id={nameId} data-product-name value={product.name} placeholder="输入商品名" maxLength={300}
                onChange={event => updateProduct(product.id, { name: event.currentTarget.value })} />
              <button type="button" className="task-entry-quick" onClick={() => updateProduct(product.id, { name: '新作' })}>新作</button>
            </div>
            <DraftImages images={product.productImages}
              onRemove={id => updateProduct(product.id, { productImages: product.productImages.filter(image => image.id !== id) })} />
            <div className="task-entry-pricing">
              <label>参考单价（日元）<input inputMode="numeric" value={product.price} maxLength={20} placeholder="可留空"
                onChange={event => updateProduct(product.id, { price: event.currentTarget.value })} /></label>
              <span aria-hidden="true">×</span>
              <label>需求数量<input inputMode="numeric" value={product.quantity} maxLength={10}
                onChange={event => updateProduct(product.id, { quantity: event.currentTarget.value })} /></label>
              {index === products.length - 1 && <button type="button" className="task-entry-add-product" aria-label="添加商品" title="添加商品"
                disabled={products.length >= maxProducts} onClick={() => {
                  const next = blankProduct(nextId.current++);
                  setProducts(previous => [...previous, next]);
                  requestAnimationFrame(() => document.getElementById(`${notesId}-product-${next.id}`)?.focus());
                }}><Plus size={17} aria-hidden="true" /></button>}
            </div>
          </section>;
        })}
      </div>
      <div className="task-entry-note" {...imageInputEvents(files => addImages(files, orderPictures, setOrderPictures))}>
        <label>客户订单备注<textarea rows={2} maxLength={2000} value={orderNote} onChange={event => setOrderNote(event.target.value)} /></label>
        <ImagePicker label="上传订单备注图" onFiles={files => addImages(files, orderPictures, setOrderPictures)} />
        <DraftImages images={orderPictures} onRemove={id => setOrderPictures(previous => previous.filter(image => image.id !== id))} />
      </div>
      <div className="task-entry-note">
        <label htmlFor={notesId}>摊位备注</label>
        <div className="task-entry-note-input" {...imageInputEvents(addCatalogImages)}>
          <textarea id={notesId} rows={3} value={boothDraft?.text ?? boothNote?.text ?? ''} maxLength={2000} disabled={!booth || !!boothWarning}
            placeholder="同摊任务共享，粘贴或拖入的图片会加入品书图" onChange={event => updateBoothDraft({ text: event.currentTarget.value })} />
          {booth && !boothWarning && <ImagePicker label="上传品书图" onFiles={addCatalogImages} />}
        </div>
        {(catalogImages.length > 0 || !!boothDraft?.catalogImages.length) && <section className="task-entry-catalog-images" aria-label="品书图">
          <strong>品书图</strong>
          {catalogImages.length > 0 && renderCatalogImages?.(catalogImages)}
          <DraftImages images={boothDraft?.catalogImages ?? []}
            onRemove={id => updateBoothDraft({ catalogImages: boothDraft?.catalogImages.filter(image => image.id !== id) ?? [] })} />
        </section>}
        {noteConflict && !boothWarning && <div className="task-entry-note-conflict" role="status">
          <strong>摊位资料有更新</strong>
          <p>{boothNote?.text || '当前共享备注为空。'}</p>
          <div>
            <button type="button" className="secondary" onClick={() => reconcileNote(true)}>保留我的备注</button>
            <button type="button" className="secondary" onClick={() => reconcileNote(false)}>采用最新备注</button>
          </div>
        </div>}
      </div>
      <details className="task-entry-advanced" open={advanced} onToggle={event => setAdvanced(event.currentTarget.open)}>
        <summary>更多设置</summary>
        <div className="task-entry-advanced-fields">
          <label>优先级<select value={priority} onChange={event => setPriority(event.currentTarget.value as TaskEntryDraft['priority'])}>
            <option value="normal">普通</option><option value="high">高</option><option value="low">低</option>
          </select></label>
          {products.map((product, index) => <label key={product.id}>
            {products.length === 1 ? '单价上限（日元）' : `${product.name.trim() || `商品 ${index + 1}`} · 单价上限（日元）`}
            <input inputMode="numeric" maxLength={20} value={product.cap} placeholder="可留空"
              onChange={event => updateProduct(product.id, { cap: event.currentTarget.value })} />
          </label>)}
        </div>
      </details>
    </fieldset>
    {error && <p className="task-management-inline-error" role="alert">{error}</p>}
    {saved && <p className="task-entry-hint" role="status">{saved}</p>}
    <div className="task-entry-actions">
      <Button type="submit" variant="primary" size="sm" scene="crisp" loading={busy} disabled={saveDisabled}>
        {busy ? '正在添加…' : '添加任务'}
      </Button>
      <Button type="submit" variant="secondary" size="sm" scene="crisp" value="continue" disabled={saveDisabled}>
        添加并继续
      </Button>
    </div>
  </form>;
}

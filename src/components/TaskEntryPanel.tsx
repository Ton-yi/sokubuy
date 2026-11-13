import { useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent, type ReactNode } from 'react';
import { ChevronDown, ImagePlus, Plus, X } from 'lucide-react';
import type { FieldDemandImage } from '../lib/cloud-demand.ts';
import { splitTaskEntryBoothInput, taskEntryBoothCandidates } from '../lib/task-entry-booth.ts';
import type { TaskEntryBooth, TaskEntryCatalog, TaskEntryDraft } from '../lib/task-entry.ts';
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
type Suggestion = { key: string; label: string };

const imageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const maxImages = 10;
const maxProducts = 50;
const maxBoothName = 200;
const blankProduct = (id: number): Product => ({ id, name: '', price: '', quantity: '1', cap: '', productImages: [] });

function EntryCombobox({ label, labelEnd, message, hideOptions, value, onChange, onChoose, onConfirm,
  suggestions, placeholder, emptyText, newValueHint, maxLength, disabled }: {
  label: string;
  labelEnd?: ReactNode;
  message?: string;
  hideOptions?: boolean;
  value: string;
  onChange: (value: string) => void;
  onChoose: (option: Suggestion) => void;
  onConfirm?: () => void;
  suggestions: readonly Suggestion[];
  placeholder: string;
  emptyText: string;
  newValueHint?: string;
  maxLength: number;
  disabled?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const choices = suggestions.slice(0, 80);
  const focusedOption = choices[active];
  const expanded = open && !disabled && !hideOptions;

  function choose(option: Suggestion) {
    onChoose(option);
    setOpen(false);
    setActive(-1);
  }

  useEffect(() => {
    if (expanded && focusedOption) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [expanded, focusedOption?.key, active, id]);

  return <div className="task-entry-combo">
    <div className="task-entry-combo-heading"><label htmlFor={`${id}-input`}>{label}</label>{labelEnd}</div>
    <div className="task-entry-combo-input" data-options-hidden={hideOptions || undefined}>
      <input ref={input} id={`${id}-input`} value={value} role="combobox" aria-autocomplete={hideOptions ? 'none' : 'list'} aria-expanded={expanded}
        aria-controls={expanded ? `${id}-list` : undefined} aria-activedescendant={expanded && focusedOption ? `${id}-${active}` : undefined}
        aria-invalid={message ? true : undefined} aria-describedby={message ? `${id}-message` : undefined}
        autoComplete="off" placeholder={placeholder} maxLength={maxLength} disabled={disabled}
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onChange={event => {
          onChange(event.currentTarget.value);
          setActive(-1);
          setOpen(true);
        }} onBlur={() => {
          onConfirm?.();
          setOpen(false);
          setActive(-1);
        }} onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (!hideOptions && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            const down = event.key === 'ArrowDown';
            setOpen(true);
            if (choices.length) setActive(previous => !expanded || previous < 0 ? down ? 0 : choices.length - 1
              : (previous + (down ? 1 : -1) + choices.length) % choices.length);
          } else if (expanded && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            setActive(-1);
          } else if ((expanded || hideOptions) && event.key === 'Enter') {
            event.preventDefault();
            if (expanded && focusedOption) choose(focusedOption);
            else {
              onConfirm?.();
              setOpen(false);
            }
          }
        }} />
      {!hideOptions && <button type="button" className="task-entry-combo-arrow" tabIndex={-1} aria-label={`显示${label}列表`} disabled={disabled}
        onMouseDown={event => event.preventDefault()} onClick={() => {
          if (expanded) setOpen(false);
          else {
            input.current?.focus();
            setOpen(true);
          }
          setActive(-1);
        }}><ChevronDown size={15} aria-hidden="true" /></button>}
    </div>
    {message && <p className="task-entry-booth-warning" id={`${id}-message`} role="status">{message}</p>}
    {expanded && <div className="task-entry-options">
      <ul id={`${id}-list`} role="listbox" aria-label={`${label}选项`}>
        {choices.map((option, index) => <li key={option.key} id={`${id}-${index}`} role="option" aria-selected={index === active}
          onMouseDown={event => event.preventDefault()} onClick={() => choose(option)}>{option.label}</li>)}
      </ul>
      {newValueHint ? <p role="status">{newValueHint}</p> : choices.length === 0 && <p role="status">{emptyText}</p>}
    </div>}
  </div>;
}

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

function imageEvents(onFiles: (files: File[]) => void) {
  return {
    onPaste(event: ClipboardEvent) {
      const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
      if (!files.length) return;
      event.preventDefault();
      onFiles(files);
    },
    onDragOver(event: DragEvent) {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    },
    onDrop(event: DragEvent) {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      onFiles(Array.from(event.dataTransfer.files));
    },
  };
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
  const [boothQuery, setBoothQuery] = useState(initialJoinedBoothCode ?? firstBooth?.code ?? '');
  const [chosenBooth, setChosenBooth] = useState(() => firstBooth ? {
    id: firstBooth.id,
    partnerId: initialJoinedBoothCode ? firstBooth.joinedBooth?.boothIds[1] : undefined,
  } : undefined);
  const boothInput = splitTaskEntryBoothInput(boothQuery);
  const { match, joined, joinedRequested, suggestions } = useMemo(() => taskEntryBoothCandidates(hall?.booths ?? [], boothInput.code), [hall?.booths, boothInput.code]);
  const joinedMatch = joined && (!chosenBooth || (joined.left.id === chosenBooth.id
    && (!chosenBooth.partnerId || joined.right.id === chosenBooth.partnerId))) ? joined : undefined;
  const booth = joinedRequested ? joinedMatch?.left : chosenBooth ? hall?.booths.find(current => current.id === chosenBooth.id) : match;
  const selectedBooth = joinedMatch ? joinedMatch.left.joinedBooth : booth;
  const boothNote = selectedBooth?.note;
  const catalogImages = selectedBooth?.catalogImages ?? boothNote?.images ?? [];
  const boothUploadCount = boothNote?.images?.length ?? 0;
  const boothNoteKey = joinedMatch ? `${joinedMatch.left.id}/${joinedMatch.right.id}` : booth?.id;
  const existingBoothName = (joinedMatch ? joinedMatch.left.joinedBooth?.boothName : booth?.boothName) ?? null;
  const { boothName } = boothInput;
  const nameTooLong = boothName !== undefined && [...boothName].length > maxBoothName;
  const nameChangeKey = existingBoothName && boothName && boothName !== existingBoothName
    ? JSON.stringify([boothNoteKey, existingBoothName, boothName]) : undefined;
  const [confirmedNameChange, setConfirmedNameChange] = useState<string>();
  const nameChangeUnconfirmed = nameChangeKey && nameChangeKey !== confirmedNameChange;
  const occupiedHalves = joinedMatch ? [joinedMatch.left, joinedMatch.right].filter(half => half.hasIndependentTasks) : [];
  const boothWarning = joinedRequested
    ? !joinedMatch ? '同一个双格内需要有 a、b 两个半摊，请核对摊位号。'
      : occupiedHalves.length ? `${occupiedHalves.map(half => half.code).join('、')} 已有独立任务，无法合摊。` : undefined
    : booth?.joinedBooth?.hasTasks ? `${booth.code} 已归入合摊 ${booth.joinedBooth.code}，请输入 ${booth.joinedBooth.code}。` : undefined;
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

  function confirmBooth(suffix = boothInput.suffix) {
    if (!booth) return;
    setChosenBooth({ id: booth.id, partnerId: joinedMatch?.right.id });
    setBoothQuery((joinedMatch?.code ?? booth.code) + suffix);
  }

  function changeHall(id: string) {
    setHallId(id);
    setChosenBooth(undefined);
    setBoothQuery('');
    setConfirmedNameChange(undefined);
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
    if (nameTooLong) { setError(`社团名最多 ${maxBoothName} 个字符。`); return; }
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
        ...(newCatalogImages?.length ? { catalogImages: newCatalogImages } : {}), items }, lifetime.signal);
      if (lifetime.signal.aborted) return;
      if (!keepOpen) { onClose(); return; }
      confirmBooth('');
      setConfirmedNameChange(undefined);
      setProducts([blankProduct(nextId.current++)]);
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
  const saveDisabled = busy || unavailable || noteConflict || !!boothWarning || nameTooLong || !!nameChangeUnconfirmed || !hall?.booths.length;
  const displayedBoothName = booth && !boothWarning ? boothName ?? existingBoothName : undefined;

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
      <EntryCombobox label="摊位" value={boothQuery} maxLength={81 + 2 * maxBoothName} placeholder="例如 F-08 青空工房" disabled={busy || !hall || locked}
        labelEnd={<>
          {displayedBoothName && <span className="task-entry-booth-name" title={displayedBoothName}>{displayedBoothName}</span>}
          {joinedMatch && !boothWarning && <span className="task-entry-joined-tag"
            title={`${joinedMatch.left.code} ＋ ${joinedMatch.right.code}`}>合摊</span>}
        </>}
        hideOptions={joinedRequested || (!!booth && !!boothInput.suffix)}
        message={boothWarning ?? (nameTooLong ? `社团名最多 ${maxBoothName} 个字符。` : undefined)}
        suggestions={suggestions.map(option => ({ key: option.id, label: option.code }))} emptyText="没有匹配的摊位"
        onChange={value => {
          setBoothQuery(value);
          if (splitTaskEntryBoothInput(value).code !== boothInput.code) setChosenBooth(undefined);
          setConfirmedNameChange(undefined);
          setError('');
        }}
        onChoose={option => { setChosenBooth({ id: option.key, partnerId: undefined }); setBoothQuery(option.label + boothInput.suffix); setError(''); }}
        onConfirm={confirmBooth} />
      {displayedBoothName && nameChangeUnconfirmed && <div className="task-entry-booth-name-confirm">
        <p><span>现有社团名</span><strong>{existingBoothName}</strong></p>
        <button type="button" className="secondary" onClick={() => { setConfirmedNameChange(nameChangeKey); setError(''); }}>确认随任务更新</button>
      </div>}
      <EntryCombobox label="客户" value={customer} maxLength={200} placeholder="输入或选择客户名" disabled={busy || locked}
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
            <div className="task-entry-name" {...imageEvents(addProductImages)}>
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
      <div className="task-entry-note">
        <label htmlFor={notesId}>摊位备注</label>
        <div className="task-entry-note-input" {...imageEvents(addCatalogImages)}>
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
      <button type="submit" className="primary" disabled={saveDisabled}>{busy ? '正在添加…' : '添加任务'}</button>
      <button type="submit" className="secondary" value="continue" disabled={saveDisabled}>添加并继续</button>
    </div>
  </form>;
}

import { ImageHdToggle } from './ImageHdToggle.tsx';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ImagePlus, X } from 'lucide-react';
import type { FieldOperation } from '../lib/field-operations.ts';
import type { FieldJoinedBooth } from '../lib/field-joined-booths.ts';
import { checkDemandImageInput, createDemandImagePreparer, demandImagePath, uploadPreparedDemandImage, type FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { operationId } from '../lib/id.ts';
import type { FieldActivity } from './FieldPage.tsx';
import { fieldInteger } from '../lib/field-money.ts';
import './field-temporary-order.css';

type SelectedImage = { file: File; id: string; preview: string };
type AddCommand = Extract<FieldOperation, { type: 'add' }>;

export default function FieldTemporaryOrder({ client, teamId, eventId, userId, activity, boothCode, joinedBooths, busy, onSave }: FieldTaskLocationScope & {
  activity: FieldActivity; boothCode?: string; busy: boolean;
  joinedBooths: ReadonlyMap<string, FieldJoinedBooth>;
  onSave: (command: AddCommand) => Promise<boolean>;
}) {
  const booths = useMemo(() => {
    const joinedByHalf = new Map<string, FieldJoinedBooth>();
    for (const joined of joinedBooths.values()) {
      for (const half of joined.halves) joinedByHalf.set(half.id, joined);
    }
    return activity.map.units.flatMap(unit => {
      const joined = joinedByHalf.get(unit.id);
      if (!joined) return [{ id: unit.id, code: unit.code }];
      return joined.code === boothCode && unit.id === joined.halves[0].id ? [{ id: joined.id, code: joined.code }] : [];
    });
  }, [activity.map.units, boothCode, joinedBooths]);
  const [boothId, setBoothId] = useState(booths.find(booth => booth.code === boothCode)?.id ?? '');
  const currentBoothId = booths.some(booth => booth.id === boothId) ? boothId : '';
  const scope = { client, teamId, eventId, userId };
  const [taskId] = useState(operationId);
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [images, setImages] = useState<SelectedImage[]>([]);
  const [hdImages, setHdImages] = useState(false);
  const [getPrepared] = useState(createDemandImagePreparer);
  const input = useRef<HTMLInputElement>(null);
  const urls = useRef(new Set<string>());
  const uploaded = useRef(new Set<string>());
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const previews = urls.current;
    return () => { request.current?.abort(); for (const url of previews) URL.revokeObjectURL(url); previews.clear(); };
  }, []);

  function choose(files: File[]) {
    if (!files.length) return;
    try {
      if (files.length + images.length > 10) throw new Error('一个商品最多添加 10 张图片。');
      Array.from(files).forEach(checkDemandImageInput);
      const next = files.map(file => {
        const preview = URL.createObjectURL(file);
        urls.current.add(preview);
        return { file, id: operationId(), preview };
      });
      setImages(current => [...current, ...next]);
      setError('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '无法添加商品图。'); }
  }
  function remove(image: SelectedImage) {
    urls.current.delete(image.preview);
    URL.revokeObjectURL(image.preview);
    setImages(current => current.filter(item => item.id !== image.id));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || busy) return;
    const values = new FormData(event.currentTarget);
    const count = fieldInteger(String(values.get('quantity') ?? ''), 1_000_000);
    const price = String(values.get('price') ?? '').trim();
    const limit = String(values.get('limit') ?? '').trim();
    const reference = price ? fieldInteger(price) : null;
    const maximum = limit ? fieldInteger(limit) : null;
    const name = String(values.get('item') ?? '').trim();
    if (!currentBoothId || !name || !count || (price && reference === null) || (limit && maximum === null)) {
      setError('请选择摊位、填写商品名，并核对金额和数量。');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setUploading(true);
    setError('');
    try {
      const command: AddCommand = { type: 'add', boothId: currentBoothId, itemName: name, quantity: count, unitPriceMinor: maximum,
        customerName: String(values.get('customer') ?? '').trim() || '现场追加', note: String(values.get('note') ?? '').trim() };
      if (reference !== null) command.referenceUnitPriceMinor = reference;
      if (images.length) {
        const booth = Array.from(joinedBooths.values()).find(joined => joined.id === currentBoothId)?.halves[0].id ?? currentBoothId;
        const uploads = [];
        for (const image of images) {
          const prepared = await getPrepared(image.file, controller.signal, 'default', { hd: hdImages });
          const filename = demandImagePath(scope, taskId, prepared, image.id).split('/').at(-1);
          const path = [teamId, eventId, booth, 'field', taskId, filename].join('/');
          uploads.push({ path, prepared });
        }
        for (const { path, prepared } of uploads) {
          if (!uploaded.current.has(path)) {
            await uploadPreparedDemandImage(scope, path, prepared, controller.signal);
            uploaded.current.add(path);
          }
        }
        command.productImages = uploads.map(upload => upload.path);
        command.temporaryTaskId = taskId;
      }
      controller.signal.throwIfAborted();
      if (!await onSave(command)) uploaded.current.clear();
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '追加订单尚未确认，请重试。');
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setUploading(false);
    }
  }
  return <form className="live-field-form field-temporary-order" data-field-sheet-keyboard-first onSubmit={submit}>
    <fieldset disabled={busy || uploading}>
      <label>摊位 · {activity.hallName}<select value={currentBoothId} onChange={event => setBoothId(event.target.value)} required>
        <option value="">选择摊位</option>{booths.map(booth => <option key={booth.id} value={booth.id}>{booth.code}</option>)}
      </select></label>
      {boothId && !currentBoothId && <p className="field-notice" role="status">选中的摊位已更新，请重新选择。可从地图打开合摊后追加订单。</p>}
      <div className="field-temporary-product">
        <label>商品名<input name="item" maxLength={300} required /></label>
        <button type="button" className="field-icon-button" aria-label="添加商品图" onClick={() => input.current?.click()}><ImagePlus size={21} /></button>
        <input hidden ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" multiple aria-label="选择商品图"
          onChange={event => { choose(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ''; }} />
      </div>
      {images.length > 0 && <ul className="field-temporary-images" aria-label="已选商品图">{images.map((image, index) =>
        <li key={image.id}><img src={image.preview} alt={`商品图 ${index + 1}`} /><button type="button" aria-label={`移除商品图 ${index + 1}`}
          onClick={() => remove(image)}><X size={14} /></button></li>)}</ul>}
      {images.length > 0 && <ImageHdToggle scene="expressive" pressed={hdImages} disabled={busy || uploading}
        onPressedChange={hd => {
          setHdImages(hd);
          setImages(current => current.map(image => ({ ...image, id: operationId() })));
        }} />}
      <div className="field-entry-grid">
        <label>商品金额（日元／件）<input name="price" inputMode="numeric" placeholder="参考单价" /></label>
        <label>数量<input name="quantity" inputMode="numeric" defaultValue="1" required /></label>
      </div>
      <label>单价上限（日元）<input name="limit" inputMode="numeric" placeholder="可留空" /></label>
      <label>客户<input name="customer" maxLength={200} placeholder="现场追加" /></label>
      <label>需求说明<textarea name="note" rows={2} maxLength={2000} /></label>
      {error && <p className="field-error" role="alert">{error}</p>}
      <button className="field-primary">{busy ? '正在添加…' : uploading ? '正在保存…' : '添加到共享待办'}</button>
    </fieldset>
  </form>;
}

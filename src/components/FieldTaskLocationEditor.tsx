import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import type { FieldDemandImage } from '../lib/cloud-demand.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { demandImagePath, saveTaskLocation, signDemandImages, uploadDemandImage,
  type FieldTaskLocationCommand, type FieldTaskLocationScope, type LocationTask } from '../lib/field-task-location.ts';
import { operationId } from '../lib/id.ts';
import './field-task-location.css';

type Props = FieldTaskLocationScope & {
  items: LocationTask[];
  sourceDay: string | null;
  dates: readonly string[];
  boothCode?: string;
  images?: readonly FieldDemandImage[];
  lockLocation?: boolean;
  lockedDates?: readonly (string | null)[];
  allowRemove?: boolean;
  saveDisabled?: boolean;
  onSaved: (type: FieldTaskLocationCommand['type']) => void;
  onCancel: () => void;
};
type ImageSelection = { value: string; file?: File; label: string };

export function FieldDemandGallery({ images, client, teamId, eventId, userId, label = '图片', empty }:
  FieldTaskLocationScope & { images: readonly FieldDemandImage[]; label?: string; empty?: string }) {
  const [result, setResult] = useState<{ key: string; images?: FieldDemandImage[]; error?: string }>();
  const imageKey = JSON.stringify(images);
  const scopeKey = JSON.stringify([teamId, eventId, userId, imageKey]);
  const currentResult = result?.key === scopeKey ? result : undefined;
  const external = images.filter(image => !image.path);
  const resolved = currentResult?.images ?? (external.length ? external : undefined);
  const error = currentResult?.error;
  useEffect(() => {
    const request = new AbortController();
    const current = JSON.parse(imageKey) as FieldDemandImage[];
    if (!current.some(image => image.path)) return;
    void signDemandImages({ client, teamId, eventId, userId }, current, request.signal).then(images => {
      if (!request.signal.aborted) setResult({ key: scopeKey, images });
    }).catch(cause => {
      if (!request.signal.aborted) setResult({ key: scopeKey, error: cause instanceof Error ? cause.message : '图片暂时无法打开。' });
    });
    return () => request.abort();
  }, [scopeKey, imageKey, client, teamId, eventId, userId]);
  if (!images.length) return <p className="field-shared-empty">{empty ?? `这项任务还没有${label}。`}</p>;
  return <>
    {error && <p role="alert" className="field-error">{error}</p>}
    {!resolved && !error && <p role="status">正在读取{label}…</p>}
    {resolved?.length === 0 && <p className="field-shared-empty">暂时无法打开这组{label}。</p>}
    <div className="live-field-gallery">{resolved?.map((image, index) => <a key={image.path ?? image.url + index}
      href={image.url} target="_blank" rel="noreferrer"><img src={image.url} alt={image.alt || `${label} ${index + 1}`} loading="lazy" referrerPolicy="no-referrer" /></a>)}</div>
  </>;
}

export default function FieldTaskLocationEditor({ items, sourceDay, dates, boothCode, images, allowRemove, lockLocation, lockedDates, saveDisabled,
  client, teamId, eventId, userId, onSaved, onCancel }: Props) {
  const scope = { client, teamId, eventId, userId };
  const [initialItems] = useState(items);
  const [day, setDay] = useState(sourceDay ?? '');
  const [code, setCode] = useState(boothCode ?? '');
  const [pictures, setPictures] = useState<ImageSelection[]>(() => (images ?? []).map((image, index) => ({
    value: image.path ?? image.url, label: image.alt || `商品图 ${index + 1}`,
  })));
  const [picturesChanged, setPicturesChanged] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<{ payload: string; id: string }>(undefined);
  const stale = initialItems.length !== items.length || initialItems.some((item, index) =>
    items[index]?.taskId !== item.taskId || items[index]?.version !== item.version);
  const changed = (!lockLocation && (day !== (sourceDay ?? '') || code.trim() !== (boothCode ?? ''))) || picturesChanged;
  const targetLocked = !lockLocation && day !== (sourceDay ?? '') && Boolean(lockedDates?.includes(day || null));
  const withinLimit = initialItems.length > 0 && initialItems.length <= 100;

  useEffect(() => () => request.current?.abort(), []);

  function choose(files: FileList | null) {
    if (!files?.length) return;
    try {
      if (pictures.length + files.length > 10) throw new Error('每项商品最多保留 10 张商品图。');
      const additions = [...files].map(file => ({ file, value: demandImagePath(scope, initialItems[0].taskId, file, operationId()), label: file.name }));
      setPictures(previous => [...previous, ...additions]);
      setPicturesChanged(true);
      setError('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '无法添加这张图片。'); }
  }

  async function submit(type: FieldTaskLocationCommand['type']) {
    if (saveDisabled || request.current || !withinLimit || (stale && !attempt.current) || (type === 'remove' && lockLocation)
      || (type === 'relocate' && (!changed || targetLocked || (!lockLocation && boothCode !== undefined && !code.trim())))) return;
    const command: FieldTaskLocationCommand = { type, items: initialItems };
    if (type === 'relocate') {
      if (!lockLocation && day !== (sourceDay ?? '')) command.targetDay = day || null;
      if (!lockLocation && boothCode !== undefined && code.trim() !== boothCode) command.boothCode = code.trim();
      if (picturesChanged) {
        command.productImages = pictures.map(image => image.value);
        if (!('targetDay' in command) && !('boothCode' in command)) command.type = 'images';
      }
    }
    const payload = JSON.stringify(command);
    if (stale && attempt.current?.payload !== payload) return;
    const id = attempt.current?.payload === payload ? attempt.current.id : operationId();
    attempt.current = { payload, id };
    const lifetime = new AbortController();
    request.current = lifetime;
    setBusy(true);
    setError('');
    try {
      if (type === 'relocate' && picturesChanged) {
        for (const image of pictures) {
          if (image.file) await withFieldRequestDeadline(lifetime.signal, signal => uploadDemandImage(scope, image.value, image.file!, signal));
        }
      }
      await withFieldRequestDeadline(lifetime.signal, signal => saveTaskLocation(scope, command, id, signal));
      if (!lifetime.signal.aborted) onSaved(type);
    } catch (cause) {
      if (!lifetime.signal.aborted) setError(cause instanceof Error ? cause.message : '暂时无法保存。');
    } finally {
      request.current = undefined;
      if (!lifetime.signal.aborted) setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit('relocate');
  }

  return <form className="live-field-form field-task-location-editor" onSubmit={save}>
    {items.length > 1 && <p className="field-notice">将调整 {items.length} 项任务。</p>}
    {!withinLimit && <p role="alert" className="field-error">每次最多调整 100 项任务。</p>}
    {lockLocation && <p className="field-notice">此任务的摊位与日期受结算保护。需要调整时请到「对照」。</p>}
    {!lockLocation && boothCode !== undefined && <label>摊位号<input value={code} onChange={event => setCode(event.target.value)}
      maxLength={80} required disabled={busy || removing || stale} /></label>}
    {!lockLocation && dates.some(date => date !== sourceDay) && <label>活动日<select value={day} onChange={event => setDay(event.target.value)}
      disabled={busy || removing || stale}>
      {sourceDay === null && <option value="">未指定日期</option>}
      {dates.map((date, index) => <option key={date} value={date} disabled={date !== sourceDay && lockedDates?.includes(date)}>
        第 {index + 1} 天 · {date}{date !== sourceDay && lockedDates?.includes(date) ? ' · 已结算' : ''}</option>)}
    </select></label>}
    {images && <section className="field-task-location-pictures" aria-label="商品图">
      <strong>商品图</strong>
      <FieldDemandGallery {...scope} images={images} label="商品图" />
      {pictures.length > 0 && <ul>{pictures.map((picture, index) => <li key={picture.value + index}>
        <span>{picture.label}</span><button type="button" className="field-icon-button" aria-label={`移除 ${picture.label}`}
          disabled={busy || removing || stale} onClick={() => {
            setPictures(previous => previous.filter((_, current) => current !== index));
            setPicturesChanged(true);
          }}><Trash2 size={16} /></button>
      </li>)}</ul>}
      <label className="secondary field-task-location-file"><ImagePlus size={16} />上传商品图
        <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" multiple disabled={busy || removing || stale}
          onChange={event => { choose(event.target.files); event.target.value = ''; }} />
      </label>
    </section>}
    {stale && <p className="field-notice" role="status">任务有更新。若上次保存结果未知，可重试原提交。</p>}
    {error && <p className="field-error" role="alert">{error}</p>}
    {removing ? <div className="field-task-location-remove">
      <p>删除这个摊位的 {items.length} 项任务？购买与操作历史仍可追溯。</p>
      <button type="button" className="secondary" disabled={saveDisabled || busy || (stale && !attempt.current)} onClick={() => void submit('remove')}>确认删除</button>
      <button type="button" className="text-button" disabled={busy} onClick={() => setRemoving(false)}>取消删除</button>
    </div> : <div className="live-field-detail-actions">
      <button type="submit" className="field-primary" disabled={saveDisabled || busy || !changed || targetLocked || !withinLimit || (stale && !attempt.current)}>
        {busy ? '正在保存…' : '保存调整'}</button>
      <button type="button" className="secondary" disabled={busy} onClick={onCancel}>返回</button>
      {allowRemove && !lockLocation && <button type="button" className="text-button field-task-location-delete" disabled={saveDisabled || busy || !withinLimit || stale}
        onClick={() => setRemoving(true)}>删除摊位</button>}
    </div>}
  </form>;
}

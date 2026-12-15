import { ImageHdToggle } from './ImageHdToggle.tsx';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import type { FieldDemandImage } from '../lib/cloud-demand.ts';
import type { FieldImageGalleryEntry } from '../lib/field-image-gallery.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { checkDemandImageInput, createDemandImagePreparer, demandImagePath, precompressDemandImage, saveTaskLocation, signDemandImages, uploadPreparedDemandImages,
  type FieldTaskLocationCommand, type FieldTaskLocationScope, type LocationTask } from '../lib/field-task-location.ts';
import { operationId } from '../lib/id.ts';
import { INLINE_DELETE_CONFIRM_TIMEOUT_MS } from '../lib/inline-confirm.ts';
import FieldImageViewer from './FieldImageViewer.tsx';
import { FieldGalleryThumbnail } from './FieldPhotoGallery.tsx';
import { useInlineConfirm } from './useInlineConfirm.ts';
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
  removeBlockedReason?: string;
  saveDisabled?: boolean;
  onSaved: (type: FieldTaskLocationCommand['type']) => void;
  onCancel: () => void;
  onDirtyChange?: (dirty: boolean) => void;
};
type ImageSelection = { value: string; file?: File; label: string };

export function LocationBoothInput({ initialCode, code, onChange, disabled }: {
  initialCode: string; code: string; onChange: (value: string) => void; disabled: boolean;
}) {
  return <label>摊位号<input value={code} onChange={event => onChange(event.target.value)}
    maxLength={Math.max(160, initialCode.length)} pattern={code === initialCode ? undefined : '.{1,80}'}
    title="摊位号最多 80 个字符" required disabled={disabled} /></label>;
}

export function FieldDemandGallery({ images, client, teamId, eventId, userId, label = '图片', empty }:
  FieldTaskLocationScope & { images: readonly FieldDemandImage[]; label?: string; empty?: string }) {
  const imageKey = JSON.stringify(images);
  const scope = useMemo(() => ({ client, teamId, eventId, userId }), [client, teamId, eventId, userId]);
  const source = useMemo(() => ({ scope, imageKey }), [scope, imageKey]);
  const [result, setResult] = useState<{ source: typeof source; images?: FieldDemandImage[]; error?: string }>();
  const [opening, setOpening] = useState<{ source: typeof source; id: string; trigger: HTMLButtonElement }>();
  const currentResult = result?.source === source ? result : undefined;
  const external = images.filter(image => !image.path);
  const resolved = currentResult?.images ?? (external.length ? external : undefined);
  const error = currentResult?.error;
  useEffect(() => {
    const request = new AbortController();
    const current = JSON.parse(source.imageKey) as FieldDemandImage[];
    if (!current.some(image => image.path)) return;
    void signDemandImages(source.scope, current, request.signal).then(images => {
      if (!request.signal.aborted) setResult({ source, images });
    }).catch(cause => {
      if (!request.signal.aborted) setResult({ source, error: cause instanceof Error ? cause.message : '图片暂时无法打开。' });
    });
    return () => request.abort();
  }, [source]);
  if (!images.length) return <p className="field-shared-empty">{empty ?? `这项任务还没有${label}。`}</p>;
  const kind = label === '品书图' ? 'catalog' : label === '摊位图' ? 'booth' : 'product';
  const entries = images.map((image, index): FieldImageGalleryEntry => ({ id: String(index), kind, label: `${label} ${index + 1}`, image }));
  const signedUrls = new Map(resolved?.flatMap(image => image.path ? [[image.path, image.url] as const] : []));
  const thumbnails = entries.flatMap(entry => {
    const url = entry.image.path ? signedUrls.get(entry.image.path) : entry.image.url;
    return url ? [{ entry, url }] : [];
  });
  return <>
    {error && <p role="alert" className="field-error">{error}</p>}
    {!resolved && !error && <p role="status">正在读取{label}…</p>}
    {resolved?.length === 0 && <p className="field-shared-empty">暂时无法打开这组{label}。</p>}
    {thumbnails.length > 0 && <div className="live-field-gallery" role="group" aria-label={label}>{thumbnails.map(({ entry, url }) => <FieldGalleryThumbnail
      key={entry.id} url={url} resource={{ scope, bucket: 'stallrun-demand-images', path: entry.image.path }} label={entry.image.alt || entry.label} onClick={event => {
        setOpening({ source, id: entry.id, trigger: event.currentTarget });
      }} />)}</div>}
    {opening?.source === source && <FieldImageViewer scope={scope} entries={entries}
      initialImageId={opening.id} onClose={() => setOpening(undefined)} restoreTo={opening.trigger} />}
  </>;
}

export default function FieldTaskLocationEditor({ items, sourceDay, dates, boothCode, images, allowRemove, removeBlockedReason, lockLocation, lockedDates, saveDisabled,
  client, teamId, eventId, userId, onSaved, onCancel, onDirtyChange }: Props) {
  const scope = { client, teamId, eventId, userId };
  const [initialItems] = useState(items);
  const [day, setDay] = useState(sourceDay ?? '');
  const [code, setCode] = useState(boothCode ?? '');
  const [pictures, setPictures] = useState<ImageSelection[]>(() => (images ?? []).map((image, index) => ({
    value: image.path ?? image.url, label: image.alt || `商品图 ${index + 1}`,
  })));
  const [picturesChanged, setPicturesChanged] = useState(false);
  const [hdImages, setHdImages] = useState(false);
  const [getPrepared] = useState(createDemandImagePreparer);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<{ payload: string; id: string }>(undefined);
  const stale = initialItems.length !== items.length || initialItems.some((item, index) =>
    items[index]?.taskId !== item.taskId || items[index]?.version !== item.version);
  const changed = (!lockLocation && (day !== (sourceDay ?? '') || code.trim() !== (boothCode ?? ''))) || picturesChanged;
  const targetLocked = !lockLocation && day !== (sourceDay ?? '') && Boolean(lockedDates?.includes(day || null));
  const withinLimit = initialItems.length > 0 && initialItems.length <= 100;
  const deleteDisabled = saveDisabled || busy || !withinLimit || (stale && !attempt.current) || Boolean(removeBlockedReason);
  const deleteConfirm = useInlineConfirm({
    disabled: deleteDisabled || !allowRemove || Boolean(lockLocation),
    timeoutMs: INLINE_DELETE_CONFIRM_TIMEOUT_MS,
    targetRef: deleteButtonRef,
    onConfirm: () => { void submit('remove'); },
  });

  useEffect(() => { onDirtyChange?.(changed); }, [onDirtyChange, changed]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  useEffect(() => () => request.current?.abort(), []);

  function choose(files: FileList | null) {
    if (!files?.length) return;
    try {
      if (pictures.length + files.length > 10) throw new Error('每项商品最多保留 10 张商品图。');
      Array.from(files).forEach(checkDemandImageInput);
      Array.from(files).forEach(file => { void precompressDemandImage(file, { profile: 'default', hd: hdImages }); });
      const additions = [...files].map(file => ({ file, value: operationId(), label: file.name }));
      setPictures(previous => [...previous, ...additions]);
      setPicturesChanged(true);
      setError('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '无法添加这张图片。'); }
  }

  async function submit(type: FieldTaskLocationCommand['type']) {
    if (saveDisabled || request.current || !withinLimit || (stale && !attempt.current) || (type === 'remove' && (lockLocation || Boolean(removeBlockedReason)))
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
        const entries = await Promise.all(pictures.map(async picture => {
          if (!picture.file) return picture.value;
          const file = await getPrepared(picture.file, lifetime.signal, 'default', { hd: hdImages });
          return { path: demandImagePath(scope, initialItems[0].taskId, file, picture.value), file };
        }));
        await uploadPreparedDemandImages(scope, entries.filter(item => typeof item !== 'string'), lifetime.signal);
        command.productImages = entries.map(item => typeof item === 'string' ? item : item.path);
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
    {!lockLocation && boothCode !== undefined && <LocationBoothInput initialCode={boothCode} code={code}
      onChange={setCode} disabled={busy || stale} />}
    {!lockLocation && dates.some(date => date !== sourceDay) && <label>活动日<select value={day} onChange={event => setDay(event.target.value)}
      disabled={busy || stale}>
      {sourceDay === null && <option value="">未指定日期</option>}
      {dates.map((date, index) => <option key={date} value={date} disabled={date !== sourceDay && lockedDates?.includes(date)}>
        第 {index + 1} 天 · {date}{date !== sourceDay && lockedDates?.includes(date) ? ' · 已结算' : ''}</option>)}
    </select></label>}
    {images && <section className="field-task-location-pictures" aria-label="商品图">
      <strong>商品图</strong>
      <FieldDemandGallery {...scope} images={images} label="商品图" />
      {pictures.length > 0 && <ul>{pictures.map((picture, index) => <li key={picture.value + index}>
        <span>{picture.label}</span><button type="button" className="field-icon-button" aria-label={`移除 ${picture.label}`}
          disabled={busy || stale} onClick={() => {
            setPictures(previous => previous.filter((_, current) => current !== index));
            setPicturesChanged(true);
          }}><Trash2 size={16} /></button>
      </li>)}</ul>}
      {pictures.some(image => image.file) && <ImageHdToggle scene="expressive" pressed={hdImages} disabled={busy || stale}
        onPressedChange={hd => {
          for (const image of pictures) if (image.file) void precompressDemandImage(image.file, { profile: 'default', hd });
          setHdImages(hd);
          setPictures(current => current.map(image => image.file ? { ...image, value: operationId() } : image));
        }} />}
      <label className="secondary field-task-location-file"><ImagePlus size={16} />上传商品图
        <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" multiple disabled={busy || stale}
          onChange={event => { choose(event.target.files); event.target.value = ''; }} />
      </label>
    </section>}
    {stale && <p className="field-notice" role="status">任务有更新。若上次保存结果未知，可重试原提交。</p>}
    {error && <p className="field-error" role="alert">{error}</p>}
    {allowRemove && !lockLocation && removeBlockedReason && <p className="field-notice" role="status">{removeBlockedReason}</p>}
    <div className="live-field-detail-actions">
      <button type="submit" className="field-primary" disabled={saveDisabled || busy || !changed || targetLocked || !withinLimit || (stale && !attempt.current)}>
        {busy ? '正在保存…' : '保存调整'}</button>
      <button type="button" className="secondary" disabled={busy} onClick={onCancel}>返回</button>
      {allowRemove && !lockLocation && <button
        ref={deleteButtonRef}
        type="button"
        className="text-button field-task-location-delete"
        data-confirm-delete={deleteConfirm.armed ? 'true' : undefined}
        disabled={deleteDisabled}
        title={removeBlockedReason || (deleteConfirm.armed ? `再次点击确认删除这个摊位的 ${items.length} 项任务` : undefined)}
        onBlur={deleteConfirm.disarm}
        onKeyDown={event => {
          if (event.key === 'Escape' && deleteConfirm.armed) {
            event.preventDefault();
            event.stopPropagation();
            deleteConfirm.disarm();
          }
        }}
        onClick={deleteConfirm.press}
      >{deleteConfirm.armed ? '确认删除' : '删除摊位'}</button>}
    </div>
  </form>;
}

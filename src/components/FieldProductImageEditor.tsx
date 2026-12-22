import { isConflictCode } from '../lib/conflict-code.ts';
import { ImageHdToggle } from './ImageHdToggle.tsx';
import FieldCachedImage from './FieldCachedImage.tsx';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import type { FieldBoothProductGroup } from '../lib/field-booth-todos.ts';
import { useFieldImageSource, type FieldImageGalleryEntry } from '../lib/field-image-gallery.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { taskProductImages } from '../lib/field-task-images.ts';
import { checkDemandImageInput, createDemandImagePreparer, demandImagePath, precompressDemandImage, uploadPreparedDemandImages, type FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { operationId } from '../lib/id.ts';
import { mapRequestBearer } from '../lib/map-request-auth.ts';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-task-location.css';

type Props = {
  scope: FieldTaskLocationScope;
  product: FieldBoothProductGroup;
  boothVersions: Readonly<Record<string, string>>;
  disabled?: boolean;
  onSaved: () => void;
  onCancel: () => void;
};
type Addition = { id: string; taskId: string; file: File; url: string };

function snapshot(product: FieldBoothProductGroup, versions: Props['boothVersions'], productImgLabel: string) {
  const entries = new Map<string, FieldImageGalleryEntry>();
  const observed = { ...versions };
  const rows = product.rows.map(row => {
    // A newer field snapshot can arrive before its demand images. Pair edits with the image source revision.
    if (row.taskVersion) observed[row.taskId] = row.taskVersion;
    const paths = new Set<string>();
    for (const image of taskProductImages(row)) {
      const id = image.path || image.url;
      if (!id) continue;
      paths.add(id);
      if (!entries.has(id)) entries.set(id, { id, kind: 'product', label: `${productImgLabel} ${entries.size + 1}`, image });
    }
    return { id: row.taskId, paths: [...paths] };
  }).sort((a,b) => a.id.localeCompare(b.id));
  return { entries: [...entries.values()], rows, versions: observed, boothId: product.rows[0]?.eventBoothId,
    day: product.rows[0]?.eventDay ?? null };
}

export default function FieldProductImageEditor(props: Props) {
  const { scope, product } = props;
  const identity = [scope.teamId, scope.eventId, scope.userId, product.rows[0]?.eventBoothId, product.rows[0]?.eventDay, product.key];
  return <ProductImageForm key={JSON.stringify(identity)} {...props} />;
}

function ProductImageForm({ scope, product, boothVersions, disabled, onSaved, onCancel }: Props) {
  const { t } = useFieldDeepMessages();
  const [initial] = useState(() => snapshot(product, boothVersions, t('boothProductImageLabel')));
  const signed = useFieldImageSource(scope, initial.entries);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const [added, setAdded] = useState<Addition[]>([]);
  const [hdImages, setHdImages] = useState(false);
  const [getPrepared] = useState(createDemandImagePreparer);
  const [opening, setOpening] = useState<{ id: string; trigger: HTMLButtonElement }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lifetime = useRef<AbortController>(undefined);
  const urls = useRef(new Set<string>());
  const attempt = useRef<{ payload: string; id: string }>(undefined);
  useEffect(() => () => { lifetime.current?.abort(); for (const url of urls.current) URL.revokeObjectURL(url); }, []);
  const stale = Object.keys(initial.versions).length !== Object.keys(boothVersions).length ||
    Object.entries(initial.versions).some(([id, version]) => !version || boothVersions[id] !== version);
  const entries: ImageViewerEntry[] = [...signed.images.filter(image => !removed.has(image.id)),
    ...added.map(item => ({ id: item.id, url: item.url, label: item.file.name }))];
  const changes = useMemo(() => {
    const result: Record<string, string[]> = {};
    for (const row of initial.rows) {
      const kept = row.paths.filter(id => !removed.has(id));
      const additions = added.filter(image => image.taskId === row.id);
      if (kept.length !== row.paths.length || additions.length) result[row.id] = [...kept, ...additions.map(image => image.id)];
    }
    return result;
  }, [initial, removed, added]);

  function choose(files: FileList | null) {
    if (!files?.length) return;
    const capacity = initial.rows.map(row => ({ id: row.id, available: 10 - (changes[row.id]?.length ?? row.paths.length) }));
    try {
      Array.from(files).forEach(checkDemandImageInput);
      const selected = [...files].map(file => {
        const target = capacity.find(row => row.available > 0);
        if (!target) throw new Error(t('prodImgLimitError'));
        target.available--;
        return { taskId: target.id, file, id: operationId() };
      });
      selected.forEach(item => { void precompressDemandImage(item.file, { profile: 'default', hd: hdImages }); });
      const extra = selected.map(item => {
        const url = URL.createObjectURL(item.file);
        urls.current.add(url);
        return { ...item, url };
      });
      setAdded(previous => [...previous, ...extra]);
      setError('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : t('prodImgPickError')); }
  }

  function remove(id: string) {
    const fresh = added.find(item => item.id === id);
    if (fresh) {
      URL.revokeObjectURL(fresh.url);
      urls.current.delete(fresh.url);
      setAdded(previous => previous.filter(item => item.id !== id));
    } else setRemoved(previous => new Set(previous).add(id));
    setError('');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (disabled || lifetime.current || !initial.boothId || !Object.keys(changes).length) return;
    const payload = JSON.stringify(changes);
    if (stale && attempt.current?.payload !== payload) return;
    const id = attempt.current?.payload === payload ? attempt.current.id : operationId();
    attempt.current = { id, payload };
    const request = new AbortController();
    lifetime.current = request;
    setBusy(true);
    setError('');
    try {
      const uploads = await Promise.all(added.map(async item => {
        const file = await getPrepared(item.file, request.signal, 'default', { hd: hdImages });
        return { id: item.id, path: demandImagePath(scope, item.taskId, file, item.id), file };
      }));
      const paths = new Map(uploads.map(item => [item.id, item.path]));
      const verified = await uploadPreparedDemandImages(scope, uploads, request.signal);
      const savedImages = Object.fromEntries(Object.entries(changes).map(([taskId, images]) =>
        [taskId, images.map(image => paths.get(image) ?? image)]));
      await withFieldRequestDeadline(request.signal, async signal => {
        const bearer = verified ?? await mapRequestBearer(scope.client, scope.userId, signal);
        const { data, error } = await scope.client.rpc('save_field_product_images', { p_team_id: scope.teamId, p_event_id: scope.eventId,
          p_expected_user_id: scope.userId, p_operation_id: id, p_booth_id: initial.boothId, p_event_day: initial.day,
          p_product_key: [product.name, product.unitPriceMinor, product.unitLabel], p_versions: initial.versions, p_images: savedImages,
        }).setHeader('Authorization', bearer).abortSignal(signal);
        await mapRequestBearer(scope.client, scope.userId, signal);
        if (error?.code === '42501') throw new Error(t('prodImgNoAccess'));
        if (isConflictCode(error?.code)) throw new Error(t('prodImgConflict'));
        if (error?.code === '23514') throw new Error(t('prodImgDayLocked'));
        if (error || data?.operationId !== id || data.boothId !== initial.boothId) throw new Error(t('prodImgSaveUnconfirmed'));
      });
      if (!request.signal.aborted) onSaved();
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : t('prodImgSaveError'));
    } finally {
      lifetime.current = undefined;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return <form className="live-field-form field-task-location-editor" aria-label={t('prodImgFormAria', { name: product.name })} onSubmit={save}>
    <section className="field-task-location-pictures" aria-label={t('boothProductImageLabel')}>
      <strong>{t('prodImgTitle', { name: product.name })}</strong>
      {entries.length ? <ul className="booth-product-image-list">{entries.map(entry => <li key={entry.id}>
        <button type="button" className="booth-product-image-preview" aria-label={t('boothViewLabel', { label: entry.label })}
          onClick={event => setOpening({ id: entry.id, trigger: event.currentTarget })}>
          {entry.url && <FieldCachedImage resource={entry.resource} src={entry.url} loading="lazy" referrerPolicy="no-referrer" alt="" />}<span>{entry.label}</span>
        </button>
        <button type="button" className="field-icon-button" disabled={disabled || busy || stale}
          aria-label={t('boothRemoveLabel', { label: entry.label })} onClick={() => remove(entry.id)}><Trash2 size={16} /></button>
      </li>)}</ul> : <p className="field-shared-empty">{t('prodImgEmpty')}</p>}
      {added.length > 0 && <ImageHdToggle scene="expressive" pressed={hdImages} disabled={disabled || busy || stale}
        onPressedChange={hd => {
          for (const image of added) void precompressDemandImage(image.file, { profile: 'default', hd });
          setHdImages(hd);
          setAdded(current => current.map(image => ({ ...image, id: operationId() })));
        }} />}
      <label className="secondary field-task-location-file"><ImagePlus size={16} />{t('prodImgUpload')}
        <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" multiple disabled={disabled || busy || stale}
          onChange={event => { choose(event.target.files); event.target.value = ''; }} /></label>
    </section>
    {stale && <p className="field-notice" role="status">{t('prodImgStaleNotice')}</p>}
    {error && <p className="field-error" role="alert">{error}</p>}
    <div className="live-field-detail-actions"><button className="field-primary" type="submit"
      disabled={disabled || busy || !Object.keys(changes).length || (stale && attempt.current?.payload !== JSON.stringify(changes))}>
      {busy ? t('prodImgSaving') : t('prodImgSaveBtn')}</button>
      <button className="secondary" type="button" disabled={busy} onClick={onCancel}>{t('prodImgBackBtn')}</button></div>
    {opening && <FieldImageViewer entries={entries} initialImageId={opening.id} restoreTo={opening.trigger}
      onRetry={signed.retry} onClose={() => setOpening(undefined)} />}
  </form>;
}

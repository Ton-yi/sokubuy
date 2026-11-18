import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import type { CloudDemandTask, FieldDemandImage } from '../lib/cloud-demand.ts';
import { fieldBoothProductGroups, fieldBoothTodoKey } from '../lib/field-booth-todos.ts';
import { loadBoothPurchaseNotePhotos } from '../lib/field-booth-purchase.ts';
import { buildFieldImageGallery, useFieldImageSource, type FieldImageGalleryEntry } from '../lib/field-image-gallery.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { loadFieldPhotos, type FieldPhoto } from '../lib/field-photos.ts';
import { taskProductImages } from '../lib/field-task-images.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
import { FieldImageGallery } from './FieldPhotoGallery.tsx';
import { fieldMoney } from './FieldPurchaseEditor.tsx';
import './field-booth-detail-sections.css';

type Props = { scope: FieldTaskLocationScope; rows: readonly CloudDemandTask[] };
type Opening = { id: string; trigger: HTMLButtonElement };
type Photos = { dedicated: readonly FieldPhoto[]; notes: readonly FieldPhoto[] };
type PhotoResult = { photos?: Photos; error?: string; loading: boolean; retry: () => void };
const BoothPhotos = createContext<PhotoResult | null>(null);

function demandEntries(images: readonly FieldDemandImage[], label: string): FieldImageGalleryEntry[] {
  const entries = new Map<string, FieldImageGalleryEntry>();
  for (const image of images) {
    const id = image.path ? 'path:' + image.path : image.url ? 'url:' + image.url : '';
    if (id && !entries.has(id)) entries.set(id, { id, image, kind: 'product', label: label + ' ' + (entries.size + 1) });
  }
  return [...entries.values()];
}

function photoEntries(photos: readonly FieldPhoto[], label: string): ImageViewerEntry[] {
  return photos.map(({ id, url }, index) => ({ id, url, label: label + ' ' + (index + 1) }));
}

export function FieldBoothDetailMedia({ scope: { client, teamId, eventId, userId }, rows, revision, children }:
  Props & { revision?: string | number; children: ReactNode }) {
  const idsKey = JSON.stringify([...new Set(rows.map(row => row.taskId))].sort());
  const request = useMemo(() => ({ client, teamId, eventId, userId, ids: JSON.parse(idsKey) as string[], revision }),
    [client, teamId, eventId, userId, idsKey, revision]);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ request: typeof request; photos?: Photos; error?: string }>();
  const retry = useCallback(() => setAttempt(index => index + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    async function readDedicated(): Promise<FieldPhoto[]> {
      const result: FieldPhoto[] = [];
      // Existing field photos live in task-specific folders. Bound the number of simultaneous reads.
      for (let index = 0; index < request.ids.length; index += 6) {
        controller.signal.throwIfAborted();
        const batch = request.ids.slice(index, index + 6);
        const pages = await withFieldRequestDeadline(controller.signal, signal =>
          Promise.all(batch.map(taskId => loadFieldPhotos(client, { teamId, eventId, userId, taskId }, signal))));
        result.push(...pages.flat());
      }
      return result;
    }
    void Promise.allSettled([
      readDedicated(),
      withFieldRequestDeadline(controller.signal, signal => loadBoothPurchaseNotePhotos(client, { teamId, eventId, userId }, request.ids, signal)),
    ]).then(([dedicated, notes]) => {
      if (controller.signal.aborted) return;
      const unavailable = [dedicated.status === 'rejected' && '实拍图', notes.status === 'rejected' && '购买备注图'].filter(Boolean);
      setResult({ request, photos: { dedicated: dedicated.status === 'fulfilled' ? dedicated.value : [],
        notes: notes.status === 'fulfilled' ? notes.value : [] },
        error: unavailable.length ? '暂时无法读取' + unavailable.join('、') + '。' : undefined });
    });
    return () => controller.abort();
  }, [request, client, teamId, eventId, userId, attempt]);
  const current = result?.request === request ? result : undefined;
  const booth = rows[0] ? fieldBoothTodoKey(rows[0]) : null;
  return <BoothPhotos.Provider key={JSON.stringify([teamId, eventId, userId, booth])} value={{ ...current, loading: !current, retry }}>
    {children}
  </BoothPhotos.Provider>;
}

export function FieldRecordedPurchasePhotos() {
  const media = useContext(BoothPhotos);
  return <FieldImageGallery images={media?.photos?.notes ?? []} label="购买备注图" className="booth-purchase-photos"
    empty={null} onRetry={media?.retry} />;
}

export function FieldBoothProducts({ rows, scope }: Props) {
  const products = useMemo(() => fieldBoothProductGroups(rows).map(product => ({ ...product,
    images: demandEntries(product.rows.flatMap(row => taskProductImages(row)), '商品图') })), [rows]);
  const [opening, setOpening] = useState<{ productKey: string; trigger: HTMLButtonElement }>();
  const selected = opening && products.find(product => product.key === opening.productKey);
  return <section className="booth-detail-products" aria-label="商品明细">
    <table><thead><tr><th scope="col">商品名</th><th scope="col">参考单价</th><th scope="col">需要数</th></tr></thead>
      <tbody>{products.map(product => <tr key={product.key}><td>{product.images.length
        ? <button type="button" data-no-swipe onClick={event => setOpening({ productKey: product.key, trigger: event.currentTarget })}>
          {product.name}</button> : product.name}</td>
        <td>{fieldMoney(product.unitPriceMinor)}</td><td>× {product.quantity}{product.unitLabel}</td></tr>)}</tbody>
    </table>
    {!products.length && <p className="field-shared-empty">此摊位暂无商品需求。</p>}
    {opening && selected?.images.length ? <FieldImageViewer scope={scope} entries={selected.images}
      restoreTo={opening.trigger} onClose={() => setOpening(undefined)} /> : null}
  </section>;
}

export function FieldBoothNotes({ rows, scope, purchaseNotes = [] }: Props & { purchaseNotes?: readonly string[] }) {
  const media = useContext(BoothPhotos);
  const notes = [...new Set([...rows.flatMap(row => [row.boothTaskNote?.text, row.boothCustomerNote, row.note]), ...purchaseNotes]
    .flatMap(note => note?.trim() ? [note.trim()] : []))].join('\n');
  const noteEntries = useMemo(() => demandEntries(rows.flatMap(row => row.boothTaskNote?.images ?? []), '备注图'), [rows]);
  const signed = useFieldImageSource(scope, noteEntries);
  const entries: ImageViewerEntry[] = [...signed.images, ...photoEntries(media?.photos?.notes ?? [], '购买备注图')];
  const [opening, setOpening] = useState<Opening>();
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const body = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const node = body.current;
    if (!node || expanded) return;
    const measure = () => setOverflows(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [notes, expanded]);
  if (!notes && !entries.length) return null;
  return <section className="booth-detail-notes" aria-label="备注" data-expanded={expanded || undefined}>
    <div className="booth-detail-note-head">
      <h3>备注</h3>
      {entries.length > 0 && <div className="booth-detail-note-images" aria-label="备注图片" dir="rtl">{entries.map((entry, index) =>
        <button type="button" className="booth-detail-note-thumb" data-no-swipe dir="ltr" key={entry.id}
          data-first={index === 0 || undefined} aria-label={'查看' + entry.label}
          onClick={event => setOpening({ id: entry.id, trigger: event.currentTarget })}>
          {entry.url ? <img src={entry.url} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <ImageIcon size={14} />}
        </button>)}</div>}
    </div>
    {notes && <p className="booth-detail-note-text" ref={body}>{notes}</p>}
    {(overflows || expanded) && <button type="button" className="booth-detail-note-toggle" aria-expanded={expanded}
      aria-label={expanded ? '收起备注' : '展开全部备注'} onClick={() => setExpanded(value => !value)} />}
    {opening && <FieldImageViewer entries={entries} initialImageId={opening.id} restoreTo={opening.trigger}
      onRetry={() => { signed.retry(); media?.retry(); }} onClose={() => setOpening(undefined)} />}
  </section>;
}

export function FieldBoothImages({ rows, scope }: Props) {
  const media = useContext(BoothPhotos);
  const demand = useMemo(() => buildFieldImageGallery(rows), [rows]);
  const signed = useFieldImageSource(scope, demand);
  const actual = media?.photos && (media.photos.dedicated.length ? media.photos.dedicated : media.photos.notes);
  const entries = [...signed.images, ...photoEntries(actual ?? [], '实拍图')];
  const [opening, setOpening] = useState<Opening>();
  const [size, setSize] = useState<{ id: string; ratio: number }>();
  const referenceId = entries[0]?.id;
  const style = size && size.id === referenceId ? { '--booth-image-ratio': size.ratio } as CSSProperties : undefined;
  return entries.length || media?.error || media?.loading ? <section className="booth-detail-images" aria-label="图片">
    {entries.length > 0 && <div className="booth-detail-image-strip" style={style} role="group" aria-label="品书图、摊位图和实拍图" data-no-swipe>
      {entries.map((entry, index) => <button type="button" key={entry.id} aria-label={'查看' + entry.label}
        onClick={event => setOpening({ id: entry.id, trigger: event.currentTarget })}>
        {entry.url ? <img src={entry.url} alt={entry.alt || entry.label} loading={index ? 'lazy' : 'eager'}
          referrerPolicy="no-referrer" onLoad={index === 0 ? event => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            if (naturalWidth && naturalHeight) setSize({ id: entry.id, ratio: naturalWidth / naturalHeight });
          } : undefined} /> : <span>{entry.label}</span>}
      </button>)}
    </div>}
    {media?.loading && !entries.length && <p className="field-shared-empty" role="status">正在读取图片…</p>}
    {media?.error && <p className="field-error" role="status">{media.error} <button type="button" className="text-button" onClick={media.retry}>重试</button></p>}
    {opening && <FieldImageViewer entries={entries} initialImageId={opening.id} restoreTo={opening.trigger}
      onRetry={() => { signed.retry(); media?.retry(); }} onClose={() => setOpening(undefined)} />}
  </section> : null;
}

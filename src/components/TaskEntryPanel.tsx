import type { SupabaseClient } from '@supabase/supabase-js';
import { allowedPrioritiesForEventMode, type EventPriorityMode } from '../domain/priority.ts';
import { checkDemandImageInput } from '../lib/field-task-location.ts';
import { ImageHdToggle } from './ImageHdToggle.tsx';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMobileSheetHost } from './MobileBottomSheet.tsx';
import { ImagePlus, Plus, X } from 'lucide-react';
import { extractBoothInfoUrlFromPaste, normalizeBoothInfoUrl, resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import { mergeBoothExistingProducts, type BoothExistingProductSource } from '../lib/booth-product-catalog.ts';
import type { FieldDemandImage } from '../lib/cloud-demand.ts';
import { imageInputEvents } from '../lib/image-input-events.ts';
import type { TaskEntryCatalog, TaskEntryDraft } from '../lib/task-entry.ts';
import { customerNameKey, readLastSelectedCustomerName, sortCustomerCandidates, writeLastSelectedCustomerName, type CustomerSelectionScope } from '../lib/customer-selection-memory.ts';
import { taskEntryAmount } from '../lib/task-management-stage-8l.ts';
import { isTaskEntryDraftDirty } from '../lib/task-management-ux.ts';
import type { TweetAiAuthScope } from '../lib/tweet-ai-autofill.ts';
import {
  buildTaskEntryProductsFromAi,
  detectTweetUrlFromInput,
  mergeBoothNoticeIntoNote,
  mergePurchaseLimitsIntoOrderNote,
  resolveBoothNameApplyAction,
  resolveCatalogBoothStateForAi,
  resolveEntryTargetLocationFromAi,
} from '../lib/tweet-ai-entry-adapters.ts';
import { Button } from '../ui/index.ts';
import BoothInfoUrlPopover from './BoothInfoUrlPopover.tsx';
import BoothProductNameCombobox from './BoothProductNameCombobox.tsx';
import { TaskBoothInput, TaskEntryCombobox, useTaskBoothInput } from './TaskBoothInput.tsx';
import TaskPriorityPicker from './TaskPriorityPicker.tsx';
import TweetAiAutofillPanel, {
  TweetAiHeaderTrigger,
  TweetUrlQuickTrigger,
  type TweetAiApplyPayload,
  type TweetAiBoothContext,
} from './TweetAiAutofillPanel.tsx';
import './task-entry.css';

type Props = {
  priorityMode?: EventPriorityMode;
  catalog: TaskEntryCatalog;
  scope?: CustomerSelectionScope & { client?: SupabaseClient };
  customerTaskCounts?: ReadonlyMap<string, number>;
  initialDay?: string | null;
  initialHallId?: string;
  initialBoothId?: string;
  initialJoinedBoothCode?: string;
  initialAiPrefill?: TweetAiApplyPayload | null;
  lockedDays?: readonly (string | null)[];
  renderCatalogImages?: (images: readonly FieldDemandImage[]) => ReactNode;
  onSave: (draft: TaskEntryDraft, signal: AbortSignal) => Promise<void>;
  onClose: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** 表单内当前选定的位置（活动日、展厅、摊位、合摊号）变化时回报，供外层判断快捷新增是否为同一目标。 */
  onTargetChange?: (target: TaskEntryTarget) => void;
  /** 供外层注入当前摊位的实时内存任务商品，用于刚保存但目录尚未重载时立即出现在下拉候选中。 */
  getExtraBoothProducts?: (target: { boothId: string; joinedBoothId?: string; partnerBoothId?: string }) => readonly BoothExistingProductSource[];
  /** 当桌面版通过内嵌 AI 确认弹窗填入表单后回调，供外层清空顶部快捷栏。 */
  onAiApplied?: () => void;
};

export type TaskEntryTarget = { day: string | null; hallId?: string; boothId?: string; joinedBoothCode?: string };

type DraftImage = { id: number; file: File };
type Product = { id: number; name: string; price: string; quantity: string; cap: string; productImages: DraftImage[]; productImagesHd?: boolean };
type BoothDraft = { text: string; original: string; catalogImages: DraftImage[]; version: string | null };
type BoothUrlDraft = { value: string | null; original: string | null };

const imageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const maxImages = 10;
const maxProducts = 50;
const blankProduct = (id: number): Product => ({ id, name: '', price: '', quantity: '1', cap: '', productImages: [] });

function shortDayDate(date: string): string {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(date);
  return match ? `${match[1]}/${match[2]}` : date;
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

function DraftImages({ images, onRemove, children }: { images: DraftImage[]; children?: ReactNode; onRemove: (id: number) => void }) {
  if (!images.length) return null;
  return <ul className="task-entry-images">
    {images.map(image => <DraftImagePreview key={image.id} image={image} onRemove={() => onRemove(image.id)} />)}
    {children && <li className="task-entry-images__toggle">{children}</li>}
  </ul>;
}

export default function TaskEntryPanel({ priorityMode = 'three_tier', catalog, scope, customerTaskCounts, initialDay, initialHallId, initialBoothId, initialJoinedBoothCode, initialAiPrefill, lockedDays,
  renderCatalogImages, onSave, onClose, onDirtyChange, onTargetChange, getExtraBoothProducts, onAiApplied }: Props) {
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
    nameChangeUnconfirmed, locationError: boothLocationError, nameError: boothNameError, error: boothWarning } = boothField;
  const boothNote = selectedBooth?.note;
  const catalogImages = selectedBooth?.catalogImages ?? boothNote?.images ?? [];
  const boothUploadCount = boothNote?.images?.length ?? 0;
  const boothNoteKey = joinedMatch ? `${joinedMatch.left.id}/${joinedMatch.right.id}` : booth?.id;
  const existingBoothInfoUrl = resolveBoothInfoUrl(selectedBooth);
  const boothExistingProducts = useMemo(() => {
    if (!booth || boothLocationError) return [];
    const catalogItems = selectedBooth?.existingProducts ?? [];
    const extraItems = getExtraBoothProducts?.({
      boothId: booth.id,
      joinedBoothId: joinedMatch?.left.joinedBooth?.id,
      partnerBoothId: joinedMatch?.right.id,
    }) ?? [];
    return mergeBoothExistingProducts({ catalogProducts: [...catalogItems, ...extraItems] });
  }, [booth, boothLocationError, selectedBooth?.existingProducts, getExtraBoothProducts, joinedMatch?.left.joinedBooth?.id, joinedMatch?.right.id]);
  const [orderNote, setOrderNote] = useState('');
  const [orderNoteImagesHd, setOrderNoteImagesHd] = useState(false);
  const [orderPictures, setOrderPictures] = useState<DraftImage[]>([]);
  const [lastSelectedCustomer, setLastSelectedCustomer] = useState(() => scope ? readLastSelectedCustomerName(scope) : '');
  function rememberCustomer(name: string) {
    if (scope) writeLastSelectedCustomerName(scope, name);
    setLastSelectedCustomer(name.trim());
  }
  const [customer, setCustomer] = useState('');
  const [baselineCustomer, setBaselineCustomer] = useState('');
  const [products, setProducts] = useState<Product[]>([blankProduct(0)]);
  const [selectedPriority, setPriority] = useState<TaskEntryDraft['priority']>('normal');
  const options = allowedPrioritiesForEventMode(priorityMode);
  const priority = options.includes(selectedPriority) ? selectedPriority : 'normal';
  const [boothDrafts, setBoothDrafts] = useState<Record<string, BoothDraft>>({});
  const [boothUrlDrafts, setBoothUrlDrafts] = useState<Record<string, BoothUrlDraft>>({});
  const [urlPulseKey, setUrlPulseKey] = useState(0);
  const [urlAnnouncement, setUrlAnnouncement] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');
  const [aiInitialUrl, setAiInitialUrl] = useState<string | null>(null);
  const [aiAutoOpenKey, setAiAutoOpenKey] = useState(0);
  const [aiExpanded, setAiExpanded] = useState(false);
  const [aiHasDraft, setAiHasDraft] = useState(false);
  const [dismissedTriggerUrl, setDismissedTriggerUrl] = useState<string | null>(null);
  const [aiNotice, setAiNotice] = useState('');
  const [pendingAiCircleName, setPendingAiCircleName] = useState<{ key: string; value: string } | null>(null);
  const initialAiAppliedRef = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const mobileSheet = useMobileSheetHost(form);
  const request = useRef<AbortController>(undefined);
  const urlToastTimer = useRef<number>(undefined);
  const nextId = useRef(1);
  const orderNotesId = useId();
  const notesId = useId();
  const circleId = useId();
  const aiScope = useMemo<TweetAiAuthScope | null>(() => (
    scope?.client ? { kind: 'member', teamId: scope.teamId, eventId: scope.eventId } : null
  ), [scope?.client, scope?.teamId, scope?.eventId]);
  const aiBoothContext = useMemo<TweetAiBoothContext>(() => ({
    days: catalog.days,
    halls: catalog.halls.map(item => ({
      id: item.id,
      day: item.day,
      name: item.name,
      venueName: item.venueName,
      canAdd: item.canAdd,
    })),
    resolveBoothState: (query: { eventDay: string | null; hallId: string | null; boothCode: string | null }) =>
      resolveCatalogBoothStateForAi(catalog.halls, query),
  }), [catalog]);
  const normalizedCustomer = customer.normalize('NFKC').trim().toLowerCase();
  const rankedCustomers = useMemo(() => sortCustomerCandidates(catalog.customers, customerTaskCounts ?? new Map(), lastSelectedCustomer),
    [catalog.customers, customerTaskCounts, lastSelectedCustomer]);
  const customers = rankedCustomers.filter(name => name.normalize('NFKC').toLowerCase().includes(normalizedCustomer));
  const previousDraft = boothNoteKey ? boothDrafts[boothNoteKey] : undefined;
  const changedBooth = !!previousDraft && (previousDraft.text.trim() !== previousDraft.original.trim() || previousDraft.catalogImages.length > 0);
  const sameNoteVersion = previousDraft?.version === (boothNote?.version ?? null);
  const boothDraft = changedBooth || sameNoteVersion ? previousDraft : undefined;
  const noteConflict = changedBooth && !sameNoteVersion;
  const boothUrlDraft = boothNoteKey ? boothUrlDrafts[boothNoteKey] : undefined;
  const supportsBoothInfoUrl = Boolean(booth && Object.hasOwn(booth, 'boothInfoUrl'));
  const currentBoothInfoUrl = boothUrlDraft ? boothUrlDraft.value : existingBoothInfoUrl;
  const boothUrlChanged = Boolean(supportsBoothInfoUrl && boothUrlDraft && boothUrlDraft.value !== boothUrlDraft.original);
  const locked = lockedDays?.includes(day) ?? false;
  const unavailable = !catalog.canAdd || locked || hall?.canAdd === false || !catalog.days.length;
  const detectedQuickTweetUrl = useMemo(() => (
    detectTweetUrlFromInput(currentBoothInfoUrl)?.canonicalUrl
    ?? detectTweetUrlFromInput(boothField.circleNameValue)?.canonicalUrl
    ?? null
  ), [currentBoothInfoUrl, boothField.circleNameValue]);
  const quickTriggerUrl = detectedQuickTweetUrl && detectedQuickTweetUrl !== dismissedTriggerUrl
    ? detectedQuickTweetUrl
    : null;
  const hasDraft = Boolean(boothNameError) || isTaskEntryDraftDirty({
    customer,
    baselineCustomer,
    products,
    priority,
    orderNote,
    orderPictures,
    boothName,
    existingBoothName,
    boothDrafts,
    boothUrlDrafts,
  });
  const onDirtyChangeRef = useRef(onDirtyChange);
  useEffect(() => { onDirtyChangeRef.current = onDirtyChange; });
  useEffect(() => { onDirtyChangeRef.current?.(hasDraft); }, [hasDraft]);
  const onTargetChangeRef = useRef(onTargetChange);
  useEffect(() => { onTargetChangeRef.current = onTargetChange; });
  const liveBoothId = booth?.id;
  const liveJoinedCode = joinedMatch?.code;
  useEffect(() => {
    onTargetChangeRef.current?.({ day, hallId: hallId || undefined, boothId: liveBoothId, joinedBoothCode: liveJoinedCode });
  }, [day, hallId, liveBoothId, liveJoinedCode]);
  useEffect(() => () => {
    request.current?.abort();
    if (urlToastTimer.current !== undefined) window.clearTimeout(urlToastTimer.current);
    onDirtyChangeRef.current?.(false);
  }, []);

  useEffect(() => {
    if (!pendingAiCircleName || !boothNoteKey || boothLocationError || boothNoteKey !== pendingAiCircleName.key) return;
    boothField.setCircleName(pendingAiCircleName.value);
    setPendingAiCircleName(null);
  }, [boothNoteKey, boothLocationError, pendingAiCircleName]);

  function applyAiPayload(payload: TweetAiApplyPayload) {
    setError('');
    setSaved('');
    setAiNotice('');
    const notices: string[] = [];
    const resolved = resolveEntryTargetLocationFromAi(catalog.halls, payload, {
      lockedDays,
      requireCanAdd: true,
    });

    let targetKey: string | null = null;
    let targetExistingName: string | null = null;
    let targetExistingUrl: string | null = null;
    let targetExistingNoteText = '';
    let targetExistingNoteVersion: string | null = null;
    let targetHasCatalogImages = false;
    let targetCatalogUploadCount = 0;
    let targetSupportsUrl = false;

    if (resolved.matched && resolved.hallId && resolved.boothCode) {
      setDay(resolved.day);
      setHallId(resolved.hallId);
      boothField.reset(resolved.boothCode);
      targetKey = resolved.boothNoteKey;
      targetExistingName = resolved.existingBoothName;
      targetExistingUrl = resolved.existingBoothInfoUrl;
      targetExistingNoteText = resolved.existingBoothNoteText;
      targetExistingNoteVersion = resolved.existingBoothNoteVersion;
      targetHasCatalogImages = resolved.hasCatalogImages;
      targetCatalogUploadCount = resolved.existingCatalogUploadCount;
      targetSupportsUrl = resolved.supportsBoothInfoUrl;
    } else {
      if (resolved.lockedDayBlocked) {
        notices.push('AI 识别到的活动日已结算，未能自动切换日期，请手动选择可用日期与摊位。');
      } else if (resolved.hallId) {
        setDay(resolved.day);
        setHallId(resolved.hallId);
        boothField.reset();
        if (payload.boothCode) {
          notices.push(`AI 识别到摊位「${payload.boothCode}」，未在当前地图中匹配，请手动核对摊位号。`);
        }
      } else if (resolved.day !== null && catalog.days.includes(resolved.day)) {
        setDay(resolved.day);
        const availableHalls = catalog.halls.filter(current => current.day === resolved.day);
        setHallId(availableHalls.length === 1 ? availableHalls[0].id : '');
        boothField.reset();
        if (payload.boothCode) {
          notices.push(`AI 识别到摊位「${payload.boothCode}」，请手动选择展厅与摊位。`);
        }
      } else {
        if (payload.boothCode) {
          notices.push(`AI 识别到摊位「${payload.boothCode}」，未在可用展厅地图中匹配，请手动核对位置。`);
        }
        if (booth && !boothLocationError && boothNoteKey) {
          targetKey = boothNoteKey;
          targetExistingName = existingBoothName;
          targetExistingUrl = existingBoothInfoUrl;
          targetExistingNoteText = boothNote?.text ?? '';
          targetExistingNoteVersion = boothNote?.version ?? null;
          targetHasCatalogImages = catalogImages.length > 0;
          targetCatalogUploadCount = boothUploadCount;
          targetSupportsUrl = supportsBoothInfoUrl;
        }
      }
    }

    if (targetKey) {
      const nextCircleName = resolveBoothNameApplyAction({
        existingBoothName: targetExistingName,
        aiCircleName: payload.circleName,
        mode: 'member',
      });
      if (nextCircleName !== null) {
        setPendingAiCircleName({ key: targetKey, value: nextCircleName });
      } else {
        setPendingAiCircleName(null);
      }

      if (targetSupportsUrl && payload.boothInfoUrl?.trim()) {
        const normalizedUrl = normalizeBoothInfoUrl(payload.boothInfoUrl);
        if (normalizedUrl) {
          const urlKey = targetKey;
          const originalUrl = targetExistingUrl;
          setBoothUrlDrafts(previous => {
            const existing = previous[urlKey];
            const original = existing ? existing.original : originalUrl;
            return { ...previous, [urlKey]: { value: normalizedUrl, original } };
          });
        }
      }

      const validCatalogFiles: File[] = [];
      if (payload.uploadCatalogImages && payload.catalogImageFiles.length > 0 && !targetHasCatalogImages) {
        for (const file of payload.catalogImageFiles) {
          if (targetCatalogUploadCount + validCatalogFiles.length >= maxImages) break;
          try {
            checkDemandImageInput(file);
            validCatalogFiles.push(file);
          } catch {
            // Skip invalid image files safely without blocking form autofill.
          }
        }
      }

      const draftKey = targetKey;
      const baseNoteText = targetExistingNoteText;
      const baseNoteVersion = targetExistingNoteVersion;
      if (payload.boothNotice?.trim() || validCatalogFiles.length > 0) {
        setBoothDrafts(previous => {
          const existing = previous[draftKey];
          const currentDraft: BoothDraft = existing ?? {
            text: baseNoteText,
            original: baseNoteText,
            catalogImages: [],
            version: baseNoteVersion,
          };
          const nextText = mergeBoothNoticeIntoNote(currentDraft.text, payload.boothNotice);
          const remaining = Math.max(0, maxImages - targetCatalogUploadCount - currentDraft.catalogImages.length);
          const addedCatalogImages: DraftImage[] = validCatalogFiles
            .slice(0, remaining)
            .map(file => ({ id: nextId.current++, file }));
          return {
            ...previous,
            [draftKey]: {
              ...currentDraft,
              text: nextText,
              catalogImages: addedCatalogImages.length
                ? [...currentDraft.catalogImages, ...addedCatalogImages]
                : currentDraft.catalogImages,
            },
          };
        });
      }
    } else {
      setPendingAiCircleName(null);
    }

    if (payload.products.length > 0) {
      const { products: nextProducts, truncatedCount } = buildTaskEntryProductsFromAi(
        products,
        payload.products,
        () => nextId.current++,
        maxProducts,
      );
      if (truncatedCount > 0) {
        notices.push(`单次最多录入 ${maxProducts} 项商品，已带入前 ${nextProducts.length} 项。`);
      }
      setProducts(nextProducts);
      setOrderNote(previous => mergePurchaseLimitsIntoOrderNote(previous, payload.products));
    }

    setAiNotice(notices.length ? notices.join(' ') : '已将 AI 识别结果填入表单草稿，请核对后点击「添加任务」。');
  }

  useEffect(() => {
    if (!initialAiPrefill || initialAiAppliedRef.current) return;
    initialAiAppliedRef.current = true;
    applyAiPayload(initialAiPrefill);
  }, [initialAiPrefill]);

  function changeHall(id: string) {
    setPendingAiCircleName(null);
    setHallId(id);
    boothField.reset();
  }

  function selectDay(date: string | null) {
    if (date === day) return;
    setPendingAiCircleName(null);
    const availableHalls = catalog.halls.filter(current => current.day === date);
    setDay(date);
    changeHall(availableHalls.length === 1 ? availableHalls[0].id : '');
    setError('');
  }

  function triggerUrlFeedback() {
    setUrlPulseKey(previous => previous + 1);
    setUrlAnnouncement('已自动识别并收纳摊位链接');
    if (urlToastTimer.current !== undefined) window.clearTimeout(urlToastTimer.current);
    urlToastTimer.current = window.setTimeout(() => {
      setUrlAnnouncement('');
      urlToastTimer.current = undefined;
    }, 3200);
  }

  function updateBoothInfoUrl(next: string | null) {
    if (!boothNoteKey || boothLocationError) return;
    setBoothUrlDrafts(previous => {
      const existing = previous[boothNoteKey];
      const original = existing ? existing.original : existingBoothInfoUrl;
      return { ...previous, [boothNoteKey]: { value: next, original } };
    });
  }

  function updateProduct(id: number, changes: Partial<Product>) {
    setProducts(previous => previous.map(product => product.id === id ? { ...product, ...changes } : product));
  }

  function updateBoothDraft(changes: Partial<Pick<BoothDraft, 'text' | 'catalogImages'>>) {
    if (!boothNoteKey || boothLocationError) return;
    const base = boothNote?.text ?? '';
    setBoothDrafts(previous => ({ ...previous, [boothNoteKey]: {
      ...(boothDraft ?? { text: base, original: base, catalogImages: [], version: boothNote?.version ?? null }), ...changes,
    } }));
  }

  function reconcileNote(keepText: boolean) {
    if (!boothNoteKey || !boothDraft || boothLocationError) return;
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
    try { files.forEach(checkDemandImageInput); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '请选择有效的图片文件。'); return; }
    setError('');
    update([...current, ...files.map(file => ({ id: nextId.current++, file }))]);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current || unavailable || boothWarning) return;
    setSaved('');
    setError('');
    setAiNotice('');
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
        return { name, referenceUnitPriceMinor: taskEntryAmount(product.price, `第 ${index + 1} 项商品的参考单价`, 0),
          quantity: taskEntryAmount(product.quantity, `第 ${index + 1} 项商品的需求数量`, 1, 1_000_000)!,
          maxUnitPriceMinor: taskEntryAmount(product.cap, `第 ${index + 1} 项商品的单价上限`, 0),
          productImagesHd: product.productImagesHd, productImages: product.productImages.map(image => image.file) };
      });
      const draftNote = boothDraft && changedBooth ? { text: boothDraft.text.trim(), version: boothDraft.version } : undefined;
      const newCatalogImages = boothDraft?.catalogImages.map(image => image.file);
      request.current = lifetime;
      setBusy(true);
      await onSave({ boothId: booth.id, ...(joinedMatch ? { joinedBoothId: joinedMatch.right.id } : {}),
        ...(boothName !== undefined ? { boothName, expectedBoothName: existingBoothName } : {}),
        ...(boothUrlChanged ? { boothInfoUrl: boothUrlDraft!.value } : {}),
        customerName: customer.trim(), priority, boothNote: draftNote,
        ...(orderNote.trim() || orderPictures.length ? { orderNote: { text: orderNote.trim(), hd: orderNoteImagesHd, images: orderPictures.map(image => image.file) } } : {}),
        ...(newCatalogImages?.length ? { catalogImages: newCatalogImages } : {}), items }, lifetime.signal);
      if (lifetime.signal.aborted) return;
      rememberCustomer(customer);
      if (!keepOpen) { onDirtyChangeRef.current?.(false); onClose(); return; }
      setBaselineCustomer(customer.trim());
      boothField.confirm('');
      boothField.clearCircleName();
      setProducts([blankProduct(nextId.current++)]);
      setOrderNote('');
      setOrderPictures([]);
      setOrderNoteImagesHd(false);
      setBoothDrafts(previous => {
        const next = { ...previous };
        delete next[boothNoteKey];
        return next;
      });
      setBoothUrlDrafts(previous => {
        const next = { ...previous };
        delete next[boothNoteKey];
        return next;
      });
      setPriority('normal');
      setAdvanced(false);
      setPendingAiCircleName(null);
      setAiNotice('');
      setSaved('已添加，可以继续录入。');
      requestAnimationFrame(() => form.current?.querySelector<HTMLInputElement>('[data-product-name]')?.focus());
    } catch (cause) {
      if (!lifetime.signal.aborted) setError(cause instanceof Error ? cause.message : '暂时无法保存任务。');
    } finally {
      request.current = undefined;
      if (!lifetime.signal.aborted) setBusy(false);
    }
  }

  const addOrderPictures = (files: File[]) => addImages(files, orderPictures, setOrderPictures);
  const addCatalogImages = (files: File[]) => addImages(files, boothDraft?.catalogImages ?? [],
    images => updateBoothDraft({ catalogImages: images }), boothUploadCount);
  const circleDisabled = busy || !catalog.canAdd || !booth || Boolean(boothLocationError) || locked;
  const saveDisabled = busy || unavailable || noteConflict || !!boothWarning || nameChangeUnconfirmed || !hall?.booths.length;
  const singleDay = catalog.days.length === 1 ? catalog.days[0] : undefined;
  const singleDayLocked = singleDay !== undefined && (lockedDays?.includes(singleDay) ?? false);

  const aiTrigger = aiScope && catalog.canAdd && (
    <TweetAiHeaderTrigger expanded={aiExpanded} hasDraft={aiHasDraft} disabled={busy || !catalog.canAdd}
      scene={mobileSheet.scene} onClick={() => setAiExpanded(prev => !prev)} />
  );
  return <div className="task-entry-shell">
    {mobileSheet.actionSlot && createPortal(aiTrigger, mobileSheet.actionSlot)}
    {(!mobileSheet.inSheet || catalog.days.length > 0) && <header className="task-entry-heading">
      <div className="task-entry-heading-lead">
        {(!mobileSheet.inSheet || catalog.days.length === 1) && <div className="task-entry-heading-title-row">
          {!mobileSheet.inSheet && <h2>添加任务</h2>}
          {catalog.days.length === 0 && <span className="task-entry-day-single">暂无举办日</span>}
          {catalog.days.length === 1 && (
            <span
              className="task-entry-day-single"
              data-locked={singleDayLocked || undefined}
              title={singleDayLocked ? '已结算' : undefined}
            >
              <span className="task-entry-day-chip-index ui-num">{singleDay ? '第1天' : '未定'}</span>
              {singleDay && <span className="task-entry-day-chip-date ui-mono">{shortDayDate(singleDay)}</span>}
              {singleDayLocked && <span className="task-entry-day-chip-lock" aria-label="已结算">· 已结算</span>}
            </span>
          )}
        </div>}
        {catalog.days.length > 1 && (
          <div className="task-entry-day-chips" role="radiogroup" aria-label="举办日">
            {catalog.days.map((date, index) => {
              const dayLocked = lockedDays?.includes(date) ?? false;
              const selected = date === day;
              return (
                <button
                  key={date ?? 'undated'}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className="task-entry-day-chip"
                  data-selected={selected || undefined}
                  data-locked={dayLocked || undefined}
                  disabled={busy || !catalog.canAdd || (dayLocked && !selected)}
                  title={dayLocked ? '已结算' : undefined}
                  onClick={() => selectDay(date)}
                >
                  <span className="task-entry-day-chip-index ui-num">{date ? `第${index + 1}天` : '未定'}</span>
                  {date && <span className="task-entry-day-chip-date ui-mono">{shortDayDate(date)}</span>}
                  {dayLocked && <span className="task-entry-day-chip-lock" aria-label="已结算">●</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
      {!mobileSheet.inSheet && <div className="task-entry-heading-actions">
        {aiTrigger}
        <button type="button" className="task-entry-icon" aria-label="关闭添加任务" title="关闭" disabled={busy} onClick={onClose}>
          <X size={17} aria-hidden="true" />
        </button>
      </div>}
    </header>}
    {aiScope && catalog.canAdd && (
      <TweetAiAutofillPanel
        client={scope?.client ?? null}
        scope={aiScope}
        initialTweetUrl={aiInitialUrl}
        autoOpenKey={aiAutoOpenKey}
        expanded={aiExpanded}
        onExpandedChange={setAiExpanded}
        hideCollapsedBar
        onDraftStateChange={setAiHasDraft}
        boothContext={aiBoothContext}
        allowCatalogImageUpload={catalog.canAdd}
        confirmInModal={!mobileSheet.inSheet}
        confirmLabel={!mobileSheet.inSheet ? '确认并填入表单' : undefined}
        scene={mobileSheet.scene}
        compact
        disabled={busy || !catalog.canAdd}
        onApply={payload => {
          applyAiPayload(payload);
          onAiApplied?.();
        }}
      />
    )}
    {aiNotice && <p className="task-entry-hint" role="status">{aiNotice}</p>}
    <form ref={form} className="task-entry" noValidate onSubmit={submit} onChange={() => { if (saved) setSaved(''); }}>
    <fieldset disabled={busy || !catalog.canAdd} className="task-entry-fields">
      {locked && <p className="task-entry-hint" role="status">这一天已经结算，请选择其他举办日。</p>}
      <div className="task-entry-location-row">
        <label className="task-entry-hall-field">展厅<select value={hallId} onChange={event => changeHall(event.currentTarget.value)} disabled={!halls.length || locked}>
          <option value="">{halls.length ? '选择展厅' : '暂无已套用地图'}</option>
          {halls.map(current => <option key={current.id} value={current.id}>{current.venueName ? `${current.venueName} · ${current.name}` : current.name}</option>)}
        </select></label>
        <div className="task-entry-booth-field">
          <TaskBoothInput field={boothField} disabled={busy || !hall || locked} hideCircleNamePreview hideNameConfirm onChange={() => { setPendingAiCircleName(null); setError(''); }} />
        </div>
      </div>
      <div className="task-entry-circle-row">
        <div className="task-entry-circle-heading">
          <label htmlFor={circleId}>社团名</label>
          <BoothInfoUrlPopover
            value={currentBoothInfoUrl}
            disabled={circleDisabled || !supportsBoothInfoUrl}
            pulseKey={urlPulseKey}
            announcement={urlAnnouncement}
            onChange={next => {
              if (!supportsBoothInfoUrl) return;
              updateBoothInfoUrl(next);
              const tweet = detectTweetUrlFromInput(next);
              if (tweet && dismissedTriggerUrl === tweet.canonicalUrl) setDismissedTriggerUrl(null);
              setError('');
            }}
          />
        </div>
        <input
          id={circleId}
          value={booth && !boothLocationError ? boothField.circleNameValue : ''}
          maxLength={200}
          disabled={circleDisabled}
          placeholder={booth && !boothLocationError
            ? (supportsBoothInfoUrl ? '输入社团名，可直接粘贴摊位链接' : '输入社团名（迁移后可直接粘贴链接）')
            : '选摊位后填写，可直接粘贴摊位链接'}
          aria-invalid={boothNameError ? true : undefined}
          onChange={event => {
            setPendingAiCircleName(null);
            boothField.setCircleName(event.currentTarget.value);
            setError('');
          }}
          onPaste={event => {
            if (circleDisabled || !supportsBoothInfoUrl) return;
            const pasted = event.clipboardData.getData('text');
            const extracted = extractBoothInfoUrlFromPaste(pasted);
            if (!extracted) return;
            event.preventDefault();
            updateBoothInfoUrl(extracted.url);
            const tweet = detectTweetUrlFromInput(extracted.url);
            if (tweet && dismissedTriggerUrl === tweet.canonicalUrl) setDismissedTriggerUrl(null);
            if (extracted.remainingText) {
              const currentText = boothField.circleNameValue;
              const start = event.currentTarget.selectionStart ?? currentText.length;
              const end = event.currentTarget.selectionEnd ?? currentText.length;
              const nextName = currentText.slice(0, start) + extracted.remainingText + currentText.slice(end);
              boothField.setCircleName(nextName);
            }
            setError('');
            triggerUrlFeedback();
          }}
        />
        {aiScope && quickTriggerUrl && (
          <TweetUrlQuickTrigger
            tweetUrl={quickTriggerUrl}
            disabled={busy || !catalog.canAdd || locked}
            scene={mobileSheet.scene}
            compact
            onTrigger={(canonicalUrl: string) => {
              setAiInitialUrl(canonicalUrl);
              setAiAutoOpenKey(previous => previous + 1);
            }}
            onDismiss={() => setDismissedTriggerUrl(quickTriggerUrl)}
          />
        )}
        {boothNameError && <p className="task-entry-booth-warning" role="status">{boothNameError}</p>}
        {booth && !boothLocationError && existingBoothName && !boothField.circleNameValue.trim() && (
          <p className="task-entry-hint">留空将保留现有社团名「{existingBoothName}」。</p>
        )}
        {booth && !boothLocationError && boothName && nameChangeUnconfirmed && (
          <div className="task-entry-booth-name-confirm">
            <p><span>现有社团名</span><strong>{existingBoothName}</strong></p>
            <button type="button" className="secondary" disabled={busy || locked} onClick={() => {
              boothField.confirmName();
              setError('');
            }}>确认随任务更新</button>
          </div>
        )}
      </div>
      <TaskEntryCombobox label="客户" value={customer} maxLength={200} placeholder="输入或选择客户名" disabled={busy || locked}
        suggestions={customers.map(name => ({ key: name, label: name }))}
        emptyText="输入客户名可新增"
        newValueHint={customer.trim() && !rankedCustomers.some(name => customerNameKey(name) === customerNameKey(customer)) ? `保存时添加「${customer.trim()}」` : undefined}
        onChange={setCustomer} onChoose={option => { setCustomer(option.label); rememberCustomer(option.label); }} />
      <TaskPriorityPicker mode={priorityMode} value={priority} disabled={busy || locked} onChange={setPriority} />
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
              <BoothProductNameCombobox
                id={nameId}
                value={product.name}
                products={boothExistingProducts}
                placeholder="输入商品名"
                maxLength={300}
                disabled={busy || !catalog.canAdd}
                onChange={name => updateProduct(product.id, { name })}
                onSelectProduct={item => updateProduct(product.id, { name: item.name,
                  ...(item.referenceUnitPriceMinor != null ? { price: String(item.referenceUnitPriceMinor) } : {}) })}
              />
              <button type="button" className="task-entry-quick" onClick={() => updateProduct(product.id, { name: '新作' })}>新作</button>
            </div>
            <DraftImages images={product.productImages}
              onRemove={id => updateProduct(product.id, { productImages: product.productImages.filter(image => image.id !== id) })}>
              <ImageHdToggle scene="crisp" pressed={Boolean(product.productImagesHd)} disabled={busy}
                onPressedChange={productImagesHd => updateProduct(product.id, { productImagesHd })} />
            </DraftImages>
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
      <div className="task-entry-note" {...imageInputEvents(addOrderPictures, busy || !catalog.canAdd)}>
        <label htmlFor={orderNotesId}>客户订单备注</label>
        <div className="task-entry-note-input">
          <textarea id={orderNotesId} rows={2} maxLength={2000} value={orderNote}
            placeholder="粘贴或拖入的图片会加入订单备注图"
            onChange={event => setOrderNote(event.currentTarget.value)} />
          <ImagePicker label="上传订单备注图" onFiles={addOrderPictures} />
        </div>
        <DraftImages images={orderPictures} onRemove={id => setOrderPictures(previous => previous.filter(image => image.id !== id))}>
          <ImageHdToggle scene="crisp" pressed={orderNoteImagesHd} onPressedChange={setOrderNoteImagesHd} disabled={busy} />
        </DraftImages>
      </div>
      <div className="task-entry-note">
        <label htmlFor={notesId}>摊位备注</label>
        <div className="task-entry-note-input" {...imageInputEvents(addCatalogImages, busy || !catalog.canAdd || !booth || !!boothLocationError)}>
          <textarea id={notesId} rows={3} value={boothDraft?.text ?? boothNote?.text ?? ''} maxLength={2000} disabled={!booth || !!boothLocationError}
            placeholder="同摊任务共享，粘贴或拖入的图片会加入品书图" onChange={event => updateBoothDraft({ text: event.currentTarget.value })} />
          {booth && !boothLocationError && <ImagePicker label="上传品书图" onFiles={addCatalogImages} />}
        </div>
        {(catalogImages.length > 0 || !!boothDraft?.catalogImages.length) && <section className="task-entry-catalog-images" aria-label="品书图">
          <strong>品书图</strong>
          {catalogImages.length > 0 && renderCatalogImages?.(catalogImages)}
          <DraftImages images={boothDraft?.catalogImages ?? []}
            onRemove={id => updateBoothDraft({ catalogImages: boothDraft?.catalogImages.filter(image => image.id !== id) ?? [] })} />
        </section>}
        {noteConflict && !boothLocationError && <div className="task-entry-note-conflict" role="status">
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
  </form>
  </div>;
}

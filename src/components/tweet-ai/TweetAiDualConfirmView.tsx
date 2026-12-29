import { useId, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, ArrowRightLeft, Check, ChevronDown, Crop, Info, Lock, MapPin, Minus, Plus, Trash2, X } from 'lucide-react';
import type { SupportedLocale } from '../../i18n/index.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';
import type { AppearanceScene } from '../../lib/appearance.ts';
import {
  mapProductCropOverlays,
  parseAiPriceMinor,
  stepQuantityText,
  summarizeAiConfirmSelection,
} from '../../lib/tweet-ai-confirm-summary.ts';
import { Button, DialogBody, DialogFooter } from '../../ui/index.ts';
import FieldImageViewer from '../FieldImageViewer.tsx';
import {
  encodeCrossDayHallValue, formatShortDay,
  type EditableProductRow, type SourceCatalogImage, type TweetAiBoothCandidate, type TweetAiBoothContext,
} from './autofill-model.ts';
import { TweetAiBoothNoteField } from './TweetAiBoothNoteField.tsx';

const ZH_COPY = {
  facts: '识别到的摊位信息', factsPending: '尚未识别到摊位信息，请在下方补充', poster: '来源海报',
  posterHint: '点编号框调整裁切，点图片其余位置放大查看', add: '手动新增商品', freeTag: '免费', unpricedTag: '未定价',
  openPoster: (label: string) => `放大来源海报：${label}`, showPoster: (label: string) => `切换来源海报：${label}`,
  hotbox: (index: number, name: string) => `#${index} ${name}：调整裁切`, pieces: (count: string) => `×${count} 件`,
  less: (name: string) => `减少数量：${name}`, more: (name: string) => `增加数量：${name}`,
  free: (count: number) => `${count} 项免费`, unpriced: (count: number) => `${count} 项未定价`,
};
type MicroCopy = typeof ZH_COPY;
const JA_COPY: MicroCopy = {
  facts: '読み取ったスペース情報', factsPending: 'スペース情報を読み取れませんでした。下の欄で補ってください', poster: '元のお品書き',
  posterHint: '番号枠で切り抜きを調整、それ以外の部分で拡大表示', add: '商品を手動で追加', freeTag: '無料', unpricedTag: '価格未定',
  openPoster: label => `元のお品書きを拡大：${label}`, showPoster: label => `元のお品書きを切り替え：${label}`,
  hotbox: (index, name) => `#${index} ${name}：切り抜きを調整`, pieces: count => `×${count} 点`,
  less: name => `数量を減らす：${name}`, more: name => `数量を増やす：${name}`,
  free: count => `無料 ${count} 件`, unpriced: count => `価格未定 ${count} 件`,
};
const EN_COPY: MicroCopy = {
  facts: 'Recognized booth details', factsPending: 'No booth details recognized. Fill them in below', poster: 'Source poster',
  posterHint: 'Select a numbered box to adjust its crop, or the image to enlarge it', add: 'Add item manually', freeTag: 'Free', unpricedTag: 'No price',
  openPoster: label => `Enlarge source poster: ${label}`, showPoster: label => `Show source poster: ${label}`,
  hotbox: (index, name) => `#${index} ${name}: adjust crop`, pieces: count => `×${count} pcs`,
  less: name => `Decrease quantity: ${name}`, more: name => `Increase quantity: ${name}`,
  free: count => `${count} free`, unpriced: count => `${count} without price`,
};
const microCopy = (locale: SupportedLocale): MicroCopy => (locale === 'ja' ? JA_COPY : locale === 'en' ? EN_COPY : ZH_COPY);

type SetText = (value: string) => void;
type RowHandler = (row: EditableProductRow | null) => void;

export type TweetAiDualProductActions = {
  onPatch: (id: number, patch: Partial<EditableProductRow>) => void;
  onOpenCropModal: (id: number) => void; onRemoveCrop: (id: number) => void;
  onDelete: (row: EditableProductRow) => void; onAdd: () => void; onToggleAll: () => void;
};

export type TweetAiDualConfirmViewProps = {
  layout: 'modal' | 'inline'; mode: 'full' | 'booth_metadata_only'; scene?: AppearanceScene;
  applying: boolean; disabled?: boolean; confirmReady?: boolean;
  fillIfEmptyHint?: boolean; hideReferencePrice?: boolean; requireTaskProducts?: boolean;
  confirmLabel?: string; croppingCount: number; applyError: string | null;
  directSubmitLabel?: string; applyToFormLabel?: string; onDirectSubmit?: () => void;
  booth: {
    context?: TweetAiBoothContext;
    days: readonly (string | null)[];
    halls: readonly { id: string; day: string | null; name: string; venueName?: string }[];
    day: string | null; hallId: string; hallName?: string | null;
    code: string; circleName: string; infoUrl: string;
    notice: string; includeNotice: boolean; hideNotice?: boolean;
    matched: boolean; existingName?: string | null; existingInfoUrl?: string | null;
    autoSwitchedHallName?: string | null;
    candidates?: readonly TweetAiBoothCandidate[];
    onSelectCandidate?: (candidate: TweetAiBoothCandidate) => void;
    onDayChange: SetText; onHallChange: SetText; onCodeChange: SetText; onCircleNameChange: SetText;
    onInfoUrlChange: SetText; onNoticeChange: SetText; onIncludeNoticeChange: (included: boolean) => void;
  };
  crossDayControls?: ReactNode;
  catalog: {
    images: readonly SourceCatalogImage[]; totalCount: number; targetHasImages: boolean;
    checkbox: { checked: boolean; disabled: boolean }; hint?: string | null;
    /** `<TweetAiCatalogImages>`: owns exclusion and the original-image viewer for each tile. */
    strip: ReactNode;
    onUploadChange: (upload: boolean) => void; onRestoreAll: () => void;
  };
  products: {
    rows: readonly EditableProductRow[]; canCrop: boolean; listId?: string;
    /** `null` renders `editor` in place of the built-in cards and makes crop boxes display-only. */
    actions: TweetAiDualProductActions | null; editor?: ReactNode;
  };
  onDiscard: () => void; onCancel?: () => void; onConfirm: () => void;
};

function ProductCard({ row, index, copy, locked, canCrop, listId, hidePrice, highlighted, actions, onHover, onFocusRow }: {
  row: EditableProductRow; index: number; copy: MicroCopy; locked: boolean; canCrop: boolean; listId?: string;
  hidePrice: boolean; highlighted: boolean; actions: TweetAiDualProductActions; onHover: RowHandler; onFocusRow: RowHandler;
}) {
  const { t } = useTasksMessages();
  const name = row.name || t('teMcProductIndexed', { index: index + 1 });
  const parsedPrice = parseAiPriceMinor(row.priceText);
  const priceTag = parsedPrice === null ? copy.unpricedTag : parsedPrice === 0 ? copy.freeTag : null;
  const patch = (next: Partial<EditableProductRow>) => actions.onPatch(row.id, next);
  const step = (delta: 1 | -1) => patch({ quantityText: stepQuantityText(row.quantityText, delta) });
  return (
    <li className="tweet-ai-item-card" data-product-id={row.id} data-selected={row.selected ? '' : undefined}
      data-highlighted={highlighted ? '' : undefined} onPointerEnter={() => onHover(row)} onPointerLeave={() => onHover(null)}
      onFocus={() => onFocusRow(row)} onBlur={() => onFocusRow(null)}>
      <label className="tweet-ai-product-check">
        <input type="checkbox" checked={row.selected} disabled={locked} aria-label={t('aiCheckProductAria', { name: row.name || index + 1 })}
          onChange={event => patch({ selected: event.currentTarget.checked })} />
      </label>
      <div className="tweet-ai-item-thumb-slot">
        {row.cropping ? (
          <div className="tweet-ai-item-thumb" data-state="loading" role="img" aria-label={t('aiCroppingThumbTitle')}><span className="tweet-ai-spinner" /></div>
        ) : row.croppedPreviewUrl ? <>
          <button type="button" className="tweet-ai-item-thumb" title={t('aiAdjustCropTitle')} aria-label={t('aiAdjustCropAria', { name })}
            disabled={locked || !canCrop} onClick={() => actions.onOpenCropModal(row.id)}>
            <img src={row.croppedPreviewUrl} alt={name} />
            <span className="tweet-ai-item-thumb-crop" aria-hidden="true"><Crop size={12} /></span>
          </button>
          <button type="button" className="tweet-ai-item-thumb-remove" title={t('aiRemoveCropTitle')} aria-label={t('aiRemoveCropAria', { name })}
            disabled={locked} onClick={() => actions.onRemoveCrop(row.id)}><X size={12} aria-hidden="true" /></button>
        </> : canCrop ? (
          <button type="button" className="tweet-ai-item-thumb" data-state="empty" title={t('aiManualCropTitle')}
            aria-label={t('aiManualCropAria', { name })} disabled={locked} onClick={() => actions.onOpenCropModal(row.id)}>
            <Crop size={16} aria-hidden="true" /><span>{t('aiManualCropShort')}</span>
          </button>
        ) : <div className="tweet-ai-item-thumb" data-state="none" title={t('aiTextOnlyNoThumb')}><span>{t('aiNoThumbShort')}</span></div>}
        <span className="tweet-ai-item-ordinal ui-num" aria-hidden="true">#{index + 1}</span>
      </div>
      <div className="tweet-ai-product-fields">
        <div className="tweet-ai-product-name-row">
          <input type="text" className="tweet-ai-product-name-input" list={listId} value={row.name} maxLength={200} disabled={locked}
            placeholder={t('aiProductNamePlaceholder')} aria-label={t('aiProductNameAria', { index: index + 1 })}
            onChange={event => patch({ name: event.currentTarget.value })} />
          <button type="button" className="tweet-ai-row-delete" aria-label={t('aiDeleteProductAria', { index: index + 1 })}
            title={t('aiDeleteProductTitle')} disabled={locked} onClick={() => actions.onDelete(row)}><Trash2 size={14} aria-hidden="true" /></button>
        </div>
        <div className="tweet-ai-item-metrics">
          {!hidePrice && (
            <label className="tweet-ai-mini-field tweet-ai-item-price">
              <span>{t('commonReferenceUnitPrice')}{priceTag && <em>{priceTag}</em>}</span>
              <input type="number" inputMode="numeric" min={0} step={1} className="ui-num" value={row.priceText} disabled={locked}
                placeholder={t('aiRefPriceShortPlaceholder')} onChange={event => patch({ priceText: event.currentTarget.value })} />
            </label>
          )}
          <label className="tweet-ai-mini-field tweet-ai-item-limit">
            <span>{t('aiLimitNoteLabel')}</span>
            <input type="text" value={row.purchaseLimitText} maxLength={120} disabled={locked} placeholder={t('aiLimitNotePlaceholder')}
              onChange={event => patch({ purchaseLimitText: event.currentTarget.value })} />
          </label>
          <div className="tweet-ai-stepper" role="group" aria-label={t('aiQtyShortLabel')}>
            <button type="button" aria-label={copy.less(name)} disabled={locked || Number(row.quantityText) <= 1}
              onClick={() => step(-1)}><Minus size={15} aria-hidden="true" /></button>
            <input type="number" inputMode="numeric" min={1} max={1000000} step={1} className="ui-num" value={row.quantityText}
              disabled={locked} aria-label={t('aiQtyShortLabel')} onChange={event => patch({ quantityText: event.currentTarget.value })} />
            <button type="button" aria-label={copy.more(name)} disabled={locked} onClick={() => step(1)}><Plus size={15} aria-hidden="true" /></button>
          </div>
        </div>
      </div>
    </li>
  );
}

/** Day label numbered by its position in `days`; a day outside the list keeps its date without a wrong number. */
function dayLabel(day: string | null, days: readonly (string | null)[], locale: SupportedLocale): string | null {
  if (!day) return null;
  const index = days.indexOf(day);
  return index >= 0 ? formatShortDay(day, index, locale) : day.replace(/^\d{4}-(\d{2})-(\d{2})$/, '$1/$2');
}

const joinFacts = (...facts: readonly (string | null | undefined)[]) => facts.map(fact => fact?.trim()).filter(Boolean).join(' · ');

function BoothCandidates({ booth, locked }: { booth: TweetAiDualConfirmViewProps['booth']; locked: boolean }) {
  const { locale, t } = useTasksMessages();
  if (booth.context?.lockLocation || booth.matched || !booth.candidates?.length) return null;
  const placeOf = (candidate: TweetAiBoothCandidate, venue?: string | null) =>
    joinFacts(dayLabel(candidate.eventDay, booth.days, locale), venue, candidate.hallName);
  const textOf = (candidate: TweetAiBoothCandidate) => joinFacts(placeOf(candidate), candidate.boothCode, candidate.existingBoothName);
  // Two venues can use the same hall name on one day: only then does the chip spell out its venue.
  const needsVenue = (candidate: TweetAiBoothCandidate) => booth.candidates?.some(other => other !== candidate && (
    textOf(other) === textOf(candidate)
    || (placeOf(other) === placeOf(candidate) && other.venueName?.trim() !== candidate.venueName?.trim())));
  return (
    <div className="tweet-ai-candidates" role="group" aria-label={t('aiBoothCandidatesHint')}>
      <span className="tweet-ai-candidates-hint" aria-hidden="true">{t('aiBoothCandidatesHint')}</span>
      {booth.candidates.map(candidate => {
        const venue = needsVenue(candidate) ? candidate.venueName?.trim() : null;
        const place = placeOf(candidate, venue);
        const name = candidate.existingBoothName?.trim();
        return (
          <button type="button" className="tweet-ai-candidate-chip" data-with-venue={venue ? '' : undefined} disabled={locked}
            key={[candidate.eventDay, candidate.venueName ?? '', candidate.hallId, candidate.joinedBoothId ?? candidate.boothId, candidate.boothCode].join('|')}
            aria-label={joinFacts(place, candidate.boothCode, name)}
            title={joinFacts(placeOf(candidate, candidate.venueName), candidate.boothCode, name)}
            onClick={() => booth.onSelectCandidate?.(candidate)}>
            {place && <span className="tweet-ai-candidate-place">{place}</span>}
            <strong className="ui-num">{candidate.boothCode}</strong>
            {name && <span className="tweet-ai-candidate-name">{name}</span>}
          </button>
        );
      })}
    </div>
  );
}

function BoothFields({ booth, locked, fillHint }: { booth: TweetAiDualConfirmViewProps['booth']; locked: boolean; fillHint: boolean }) {
  const { locale, t } = useTasksMessages();
  // With no day chosen the list spans every day, where hall names repeat: tag each option with its day.
  const crossDay = booth.day === null && booth.days.filter(Boolean).length > 1;
  const hallValue = (hall: { id: string; day: string | null }) => (crossDay ? encodeCrossDayHallValue(hall.day, hall.id) : hall.id);
  const selectedHall = booth.halls.find(hall => hallValue(hall) === booth.hallId) ?? booth.halls.find(hall => hall.id === booth.hallId);
  return (
    <div className="tweet-ai-confirm-section">
      <div className="tweet-ai-section-head"><h4>{t('aiBoothCircleSection')}</h4></div>
      {!booth.context?.lockLocation && (
        <div className="tweet-ai-location-grid">
          {booth.days.length > 1 && (
            <label className="tweet-ai-confirm-field tweet-ai-location-day">
              <span>{t('aiEventDayLabel')}</span>
              <select value={booth.day ?? '__none__'} disabled={locked} onChange={event => booth.onDayChange(event.currentTarget.value)}>
                {!booth.days.includes(null) && booth.day === null && <option value="__none__">{t('aiChooseDayOption')}</option>}
                {booth.days.map((day, index) => (
                  <option key={day ?? '__none__'} value={day ?? '__none__'}>{formatShortDay(day, index, locale)}</option>
                ))}
              </select>
            </label>
          )}
          {booth.halls.length > 1 && (
            <label className="tweet-ai-confirm-field tweet-ai-location-hall">
              <span>{t('aiHallLabel')}</span>
              <select value={selectedHall ? hallValue(selectedHall) : ''} disabled={locked}
                onChange={event => booth.onHallChange(event.currentTarget.value)}>
                <option value="">{t('aiChooseHallOption')}</option>
                {booth.halls.map(hall => (
                  <option key={`${hall.day ?? '__none__'}:${hall.id}`} value={hallValue(hall)}>
                    {joinFacts(crossDay ? dayLabel(hall.day, booth.days, locale) : null, hall.venueName, hall.name)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="tweet-ai-confirm-field tweet-ai-location-code">
            <span>{t('aiBoothCodeLabel')}</span>
            <input type="text" value={booth.code} maxLength={40} disabled={locked} placeholder={t('aiBoothCodePlaceholder')}
              onChange={event => booth.onCodeChange(event.currentTarget.value)} />
          </label>
        </div>
      )}
      <BoothCandidates booth={booth} locked={locked} />
      <div className="tweet-ai-meta-grid">
        <label className="tweet-ai-confirm-field">
          <span>{t('aiCircleNameLabel')}</span>
          <input type="text" value={booth.circleName} maxLength={200} disabled={locked} placeholder={t('aiCircleNamePlaceholder')}
            onChange={event => booth.onCircleNameChange(event.currentTarget.value)} />
          {fillHint && booth.existingName && <span className="tweet-ai-fill-hint">{t('aiKeepExistingCircleHint', { name: booth.existingName })}</span>}
        </label>
        <label className="tweet-ai-confirm-field">
          <span>{t('aiBoothInfoUrlLabel')}</span>
          <input type="text" value={booth.infoUrl} maxLength={2048} disabled={locked} placeholder={t('aiBoothInfoUrlPlaceholder')}
            onChange={event => booth.onInfoUrlChange(event.currentTarget.value)} />
          {fillHint && booth.existingInfoUrl && <span className="tweet-ai-fill-hint">{t('aiKeepExistingUrlHint')}</span>}
        </label>
      </div>
      {!booth.hideNotice && <TweetAiBoothNoteField value={booth.notice} onChange={booth.onNoticeChange}
        included={booth.includeNotice} onInclude={booth.onIncludeNoticeChange} disabled={locked} />}
    </div>
  );
}

export function TweetAiDualConfirmView(props: TweetAiDualConfirmViewProps) {
  const { layout, mode, scene, applying, booth, catalog, products, croppingCount, applyError } = props;
  const { fillIfEmptyHint = false, hideReferencePrice = false, requireTaskProducts = true } = props;
  const { locale, t } = useTasksMessages();
  const copy = microCopy(locale);
  const stageId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const [posterOpen, setPosterOpen] = useState(false);
  const [hoverId, setHoverId] = useState<number | null>(null);
  const [focusId, setFocusId] = useState<number | null>(null);
  const modal = layout === 'modal';
  const locked = Boolean(props.disabled) || applying;
  const showProducts = mode !== 'booth_metadata_only';
  const lockLocation = Boolean(booth.context?.lockLocation);
  const { actions } = products;
  const rows = showProducts ? products.rows : [];
  const summary = summarizeAiConfirmSelection(rows);
  const highlightId = hoverId ?? focusId;
  const labelOf = (image: SourceCatalogImage) => image.label || t('aiCatalogImageIndexed', { index: image.index + 1 });
  const activeImage = catalog.images.find(image => image.index === activeIndex) ?? catalog.images[0];
  const overlays = activeImage ? mapProductCropOverlays(rows, activeImage.index) : [];
  const removedCount = catalog.totalCount - catalog.images.length;

  // A card whose crop lives on another poster brings that poster forward, so its #N box is visible.
  const trackRow = (row: EditableProductRow | null, setId: (id: number | null) => void) => {
    setId(row?.id ?? null);
    const imageIndex = row?.cropBox?.imageIndex;
    if (catalog.images.some(image => image.index === imageIndex)) setActiveIndex(imageIndex ?? null);
  };
  const revealCard = (id: number) => listRef.current?.querySelector(`[data-product-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });

  const hallText = booth.halls.find(hall => hall.id === booth.hallId)?.name ?? booth.hallName;
  const factText = lockLocation
    ? joinFacts(`${t('aiTargetBoothPrefix')}${booth.context?.lockedLocationLabel || booth.code || t('aiCurrentEditingBooth')}`, booth.circleName)
    : joinFacts(dayLabel(booth.day, booth.days, locale), hallText, booth.code, booth.circleName);
  const direct = showProducts && summary.selectedItemCount > 0 ? props.onDirectSubmit : undefined;
  const baseLabel = props.confirmLabel ?? t(!showProducts ? 'aiApplyBoothOnlyBtn' : modal ? 'aiConfirmAndFillBtn' : 'aiApplyInlineBtn');
  const confirmText = croppingCount > 0 ? t('aiCroppingProgress', { count: croppingCount })
    : direct ? `${props.directSubmitLabel ?? baseLabel} (${summary.selectedItemCount})`
    : summary.selectedItemCount > 0 ? t('aiConfirmWithCount', { label: baseLabel, count: summary.selectedItemCount }) : baseLabel;

  const poster = activeImage && (
    <div className="tweet-ai-dual-poster" data-open={posterOpen ? '' : undefined}>
      <button type="button" className="tweet-ai-poster-bar" aria-expanded={posterOpen} aria-controls={stageId} onClick={() => setPosterOpen(open => !open)}>
        <img src={activeImage.previewUrl} alt="" /><span>{copy.poster}</span><ChevronDown size={16} aria-hidden="true" />
      </button>
      <div id={stageId} className="tweet-ai-poster-body">
        <div className="tweet-ai-poster-stage">
          <div className="tweet-ai-poster-frame">
            <img src={activeImage.previewUrl} alt={labelOf(activeImage)} />
            <button type="button" className="tweet-ai-poster-zoom" aria-label={copy.openPoster(labelOf(activeImage))} onClick={() => setViewing(activeImage.index)} />
            {overlays.map(overlay => (
              <button key={overlay.productId} type="button" className="tweet-ai-poster-hotbox" disabled={locked || !actions}
                aria-label={copy.hotbox(overlay.displayIndex, overlay.name || t('teMcProductIndexed', { index: overlay.displayIndex }))} data-static={actions ? undefined : ''}
                data-selected={overlay.selected ? '' : undefined} data-highlighted={highlightId === overlay.productId ? '' : undefined}
                style={{
                  left: `${overlay.leftPct}%`, top: `${overlay.topPct}%`, width: `${overlay.widthPct}%`, height: `${overlay.heightPct}%`,
                  // Smaller boxes stack above larger ones so nested crops stay reachable.
                  zIndex: 1 + overlays.filter(other => other.widthPct * other.heightPct > overlay.widthPct * overlay.heightPct).length,
                }}
                onPointerEnter={event => { setHoverId(overlay.productId); if (modal && event.pointerType === 'mouse') revealCard(overlay.productId); }}
                onPointerLeave={() => setHoverId(null)} onFocus={() => setFocusId(overlay.productId)} onBlur={() => setFocusId(null)}
                onClick={() => actions?.onOpenCropModal(overlay.productId)}>
                <span className="ui-num" aria-hidden="true">#{overlay.displayIndex}</span>
              </button>
            ))}
          </div>
        </div>
        {catalog.images.length > 1 && (
          <div className="tweet-ai-poster-switcher" role="group" aria-label={copy.poster}>
            {catalog.images.map(image => (
              <button key={image.index} type="button" aria-label={copy.showPoster(labelOf(image))} aria-pressed={image.index === activeImage.index}
                onClick={() => setActiveIndex(image.index)}><img src={image.previewUrl} alt="" /></button>
            ))}
          </div>
        )}
        {actions && overlays.length > 0 && <p className="tweet-ai-poster-hint">{copy.posterHint}</p>}
      </div>
    </div>
  );

  const surface = (
    <div className="tweet-ai-dual" data-layout={layout} data-single={showProducts ? undefined : ''}>
      <div className="tweet-ai-dual-source">
        <div className="tweet-ai-fact-capsule" role="group" aria-label={copy.facts}>
          {lockLocation ? <Lock size={15} aria-hidden="true" /> : <MapPin size={15} aria-hidden="true" />}
          <strong>{factText || copy.factsPending}</strong>
          {!lockLocation && booth.autoSwitchedHallName && (
            <span key={booth.autoSwitchedHallName} className="tweet-ai-hall-switched" role="status">
              <ArrowRightLeft size={12} aria-hidden="true" /><span>{t('aiAutoSwitchedHall', { hall: booth.autoSwitchedHallName })}</span>
            </span>
          )}
          {!lockLocation && booth.code.trim() && <span className={`tweet-ai-match-badge${booth.matched ? ' tweet-ai-match-badge--ok' : ''}`}>
            {t(booth.matched ? 'aiMatchedExistingBooth' : 'aiUseCurrentLocation')}</span>}
        </div>
        {poster}
        {(catalog.totalCount > 0 || catalog.targetHasImages) && (
          <div className="tweet-ai-confirm-section">
            <div className="tweet-ai-section-head">
              <h4>{t('aiCatalogOriginalsHeading')}</h4>
              <div className="tweet-ai-section-tools">
                {removedCount > 0 && <button type="button" className="tweet-ai-inline-link" disabled={locked}
                  onClick={catalog.onRestoreAll}>{t('aiRestoreExcludedBtn', { count: removedCount })}</button>}
                <label className="tweet-ai-checkbox-line" data-disabled={catalog.checkbox.disabled ? '' : undefined}>
                  <input type="checkbox" checked={catalog.checkbox.checked} disabled={locked || catalog.checkbox.disabled}
                    onChange={event => catalog.onUploadChange(event.currentTarget.checked)} />
                  <span>{t('aiUploadCatalogCheckbox')}{!catalog.checkbox.disabled && activeImage ? t('aiCatalogCountParen', { count: catalog.images.length }) : ''}</span>
                </label>
              </div>
            </div>
            {catalog.strip}
            {catalog.hint ? <p className="tweet-ai-catalog-reason" role="status"><Info size={13} aria-hidden="true" /><span>{catalog.hint}</span></p>
              : fillIfEmptyHint ? <p className="tweet-ai-fill-hint">{t('aiCatalogEmptyOnlyHint')}</p> : null}
          </div>
        )}
        <BoothFields booth={booth} locked={locked} fillHint={fillIfEmptyHint} />
        {props.crossDayControls}
      </div>
      {showProducts && <div className="tweet-ai-dual-main">
        {!actions ? products.editor : <>
          <div className="tweet-ai-section-head">
            <div className="tweet-ai-section-title-group">
              <h4>{t('aiProductsSectionHeading')}</h4>
              <span className="tweet-ai-count-pill ui-num">
                {!requireTaskProducts && !summary.selectedItemCount ? t('commonPureBoothTask')
                  : t('aiSelectedProductsCount', { selected: summary.selectedItemCount, total: rows.length })}
              </span>
            </div>
            {rows.length > 0 && <button type="button" className="tweet-ai-inline-link" disabled={locked}
              onClick={actions.onToggleAll}>{t(rows.every(row => row.selected) ? 'aiDeselectAll' : 'aiSelectAll')}</button>}
          </div>
          {rows.length > 0 && <p className="tweet-ai-limit-notice"><Info size={12} aria-hidden="true" /><span>{t('aiProductsNoteHint')}</span></p>}
          {rows.length === 0 ? <div className="tweet-ai-products-empty">{t('aiNoProductsRecognized')}</div> : (
            <ul ref={listRef} className="tweet-ai-product-list">
              {rows.map((row, index) => (
                <ProductCard key={row.id} row={row} index={index} copy={copy} locked={locked} canCrop={products.canCrop} listId={products.listId}
                  hidePrice={hideReferencePrice} highlighted={highlightId === row.id} actions={actions}
                  onHover={next => trackRow(next, setHoverId)} onFocusRow={next => trackRow(next, setFocusId)} />
              ))}
            </ul>
          )}
          <button type="button" className="tweet-ai-item-add" disabled={locked} onClick={actions.onAdd}><Plus size={15} aria-hidden="true" /><span>{copy.add}</span></button>
        </>}
      </div>}
    </div>
  );

  const footer = <>
    {applyError && <div className="tweet-ai-status-banner tweet-ai-status-banner--danger tweet-ai-dual-error" role="alert">
      <AlertTriangle size={15} aria-hidden="true" /><span>{applyError}</span>
    </div>}
    <div className="tweet-ai-live-summary" aria-live="polite">
      {showProducts && <div className="tweet-ai-live-total">
        <strong className="ui-num">{copy.pieces(summary.totalQuantity.toLocaleString('en-US'))}{!hideReferencePrice && ` · ¥${summary.totalYen.toLocaleString('en-US')}`}</strong>
        {!hideReferencePrice && summary.unpricedItemCount > 0 && <span data-tone="warn">{copy.unpriced(summary.unpricedItemCount)}</span>}
        {!hideReferencePrice && summary.freeItemCount > 0 && <span data-tone="ok">{copy.free(summary.freeItemCount)}</span>}
      </div>}
      <span className="tweet-ai-confirm-footer-summary ui-num">
        {showProducts ? t('aiFooterSelectedItems', { selected: summary.selectedItemCount, total: rows.length }) : t('aiFooterBoothInfoOnly')}
        {catalog.checkbox.checked && activeImage ? t('aiFooterCatalogCount', { count: catalog.images.length }) : ''}
      </span>
    </div>
    <div className="tweet-ai-confirm-dialog-footer-actions">
      <Button variant={modal ? 'ghost' : 'secondary'} size="sm" scene={scene} className="tweet-ai-confirm-discard-btn"
        disabled={applying} onClick={props.onDiscard}>{t('aiDiscardDraftBtn')}</Button>
      {props.onCancel && <Button variant="secondary" size="sm" scene={scene} disabled={applying} onClick={props.onCancel}>{t('commonCancel')}</Button>}
      {direct && <Button variant="secondary" size="sm" scene={scene}
        disabled={locked || croppingCount > 0 || props.confirmReady === false} onClick={props.onConfirm}>
        {props.applyToFormLabel ?? t('aiApplyInlineBtn')}
      </Button>}
      <Button variant="primary" size="sm" scene={scene} loading={applying || croppingCount > 0}
        disabled={locked || croppingCount > 0 || props.confirmReady === false} onClick={direct ?? props.onConfirm}>
        {!applying && croppingCount === 0 && <Check size={14} aria-hidden="true" />}<span>{confirmText}</span>
      </Button>
    </div>
  </>;
  const viewer = viewing !== null && <FieldImageViewer initialImageId={String(viewing)} onClose={() => setViewing(null)}
    entries={catalog.images.map(image => ({ id: String(image.index), url: image.previewUrl, label: labelOf(image) }))} />;
  return modal ? <>
    <DialogBody className="tweet-ai-confirm-dialog-body">{surface}</DialogBody>
    <DialogFooter className="tweet-ai-confirm-dialog-footer">{footer}</DialogFooter>{viewer}
  </> : <div className="tweet-ai-dual-shell">
    {surface}
    <div className="tweet-ai-confirm-footer tweet-ai-dual-inline-footer">{footer}</div>{viewer}
  </div>;
}

import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ChevronDown, ImagePlus, Plus, X } from 'lucide-react';
import { extractBoothInfoUrlFromPaste } from '../../lib/booth-info-url.ts';
import {
  CUSTOMER_PORTAL_DEMAND_IMAGE_ACCEPT, CUSTOMER_PORTAL_MAX_CATALOG_IMAGES,
} from '../../lib/customer-portal.ts';
import { imageInputEvents } from '../../lib/image-input-events.ts';
import { Button } from '../../ui/index.ts';
import { PortalDemandImageField } from '../PortalDemandImages.tsx';
import { mergeBoothExistingProducts } from '../../lib/booth-product-catalog.ts';
import BoothProductNameCombobox from '../BoothProductNameCombobox.tsx';
import ProductQuickPresetBar from '../ProductQuickPresetBar.tsx';
import { TaskEntryCombobox } from '../TaskBoothInput.tsx';
import TweetAiAutofillPanel, {
  TweetAiHeaderTrigger, TweetUrlQuickTrigger, type TweetAiApplyPayload,
} from '../TweetAiAutofillPanel.tsx';
import { blankProduct } from '../../lib/customer-portal-mobile.ts';
import {
  type AddDemandFormProps, MAX_PRODUCTS, noDay, dayLabel, softAmount, demandPreviewItems,
} from './portal-model.ts';
import { formatPortalScopeSummaryText, formatScopeHallName } from './portal-scope.ts';
import { PortalPricingBlock } from './PortalDemandEditor.tsx';
import { BoothInfoLink } from './PortalTaskDetails.tsx';
import { useAddDemandDraft } from './useAddDemandDraft.ts';
import { applyPortalDemandAi, directSubmitPortalDemandAi, submitPortalDemand } from './add-demand-actions.ts';
import { portalPriorityLabel, portalPriorityShortLabel, usePortalMessages } from '../../i18n/portal.ts';
import { usePriorityDisplayStyle } from '../../lib/priority-display-style.ts';

type LocationHall = { id: string; name: string; venueName: string };

/** A day or hall with a single possible value needs no selector; `halls` are the open halls of the current day. */
export function resolveAddDemandLocationVisibility(input: {
  dayOptions: readonly (string | null)[];
  halls: readonly LocationHall[];
  allowedHalls?: readonly LocationHall[] | null;
}): { hideDaySelect: boolean; hideHallSelect: boolean } {
  return {
    hideDaySelect: input.dayOptions.length <= 1,
    hideHallSelect: input.allowedHalls?.length === 1 || input.halls.length <= 1,
  };
}

export function AddDemandForm(props: AddDemandFormProps) {
  const { locale, t } = usePortalMessages();
  const displayCode = useBoothCodeDisplay();
  const priorityDisplay = usePriorityDisplayStyle();
  const {
    scene: portalScene, compact, client, draft, existingTasks, productQuickPresets, fieldPolicy,
    effectiveAi, allowedPriorities, days, allowedEventDays, allowedHalls, target, actions, onClose, detectSourceUrl,
  } = props;
  const state = useAddDemandDraft(props);
  const {
    formId, shell, mobileSheet, boothInput, catalogFileInput, feedback, usableHalls, dayOptions, day,
    halls, hallId, hall, field, priority, setPriority, note, setNote, demandImages, setDemandImages,
    draftBoothName, setDraftBoothName, draftBoothInfoUrl, setDraftBoothInfoUrl, pendingCatalogFiles,
    catalogFileError, aiInitialUrl, setAiInitialUrl, aiAutoOpenKey, setAiAutoOpenKey, aiExpanded,
    setAiExpanded, aiHasDraft, setAiHasDraft, dismissedTriggerUrl, setDismissedTriggerUrl, setUploading,
    products, setProducts, error, setError, nextId, locked, formLocked, selected, showRef, showMax,
    showPriority, showNote, fillState, aiScope, aiBoothContext, quickTriggerUrl, clearPendingBoothMetadata,
    selectDay, selectHall, updateProduct, removeProduct, removeProductCroppedImage, addPendingCatalogFiles,
    removePendingCatalogFile, feedbackTone, hasScopeRestriction,
  } = state;
  const scopeSummaryText = hasScopeRestriction ? formatPortalScopeSummaryText({ allowedEventDays, allowedHalls }, days, locale) : '';
  const handleAiApply = (payload: TweetAiApplyPayload) => applyPortalDemandAi(props, state, payload, displayCode);
  const submit = (event: FormEvent<HTMLFormElement>) => submitPortalDemand(props, state, event);

  const boothName = fillState.existingBoothName;
  const boothInfoUrl = fillState.existingBoothInfoUrl;
  const boothExistingProducts = useMemo(() => {
    if (!field.booth || field.locationError) return [];
    const ownRows = (existingTasks ?? []).filter(item => {
      if (field.joined) {
        if (item.joinedBoothIds) {
          return item.joinedBoothIds.includes(field.joined.left.id) && item.joinedBoothIds.includes(field.joined.right.id);
        }
        return Boolean(selected && item.eventBoothId === selected.id);
      }
      return !item.joinedBoothIds && item.eventBoothId === field.booth?.id;
    });
    return mergeBoothExistingProducts({
      catalogProducts: selected?.existingProducts ?? [],
      rows: ownRows,
      hideReferencePrice: !showRef,
      allowMaxPriceFallback: false,
    });
  }, [field.booth, field.joined, field.locationError, selected, existingTasks, showRef]);
  const visibility = resolveAddDemandLocationVisibility({ dayOptions, halls, allowedHalls });
  const hideDaySelect = visibility.hideDaySelect && (dayOptions.length === 0 || dayOptions.includes(day));
  // Never hide the hall selector while `hall` is still unresolved (e.g. a restored unselected draft or
  // mid-refresh scope narrowing before effect reconciliation), otherwise the booth input stays disabled.
  const hideHallSelect = visibility.hideHallSelect && (
    halls.length === 0
    || (halls.length === 1 ? Boolean(hall) : hall?.id === allowedHalls?.[0]?.id)
  );
  const locationHall = hall ?? halls[0] ?? allowedHalls?.[0];
  const inlineLocation = [
    hideDaySelect && day ? dayLabel(day, days, locale) : '',
    hideHallSelect && locationHall ? formatScopeHallName(locationHall) || t('addUnnamedHall') : '',
  ].filter(Boolean).join(' · ');

  const boothFillParts = [
    fillState.canFillBoothName ? t('boothFillPartCircle') : '',
    fillState.canFillBoothInfoUrl ? t('boothFillPartLink') : '',
    fillState.canFillCatalogImages ? t('boothFillPartCatalog') : '',
  ].filter(Boolean);
  const hasFillableBoothMeta = boothFillParts.length > 0;
  const [fillA = '', fillB = '', fillC = ''] = boothFillParts;
  const boothFillLabel = fillC ? t('boothFillToggleThree', { a: fillA, b: fillB, c: fillC })
    : fillB ? t('boothFillToggleTwo', { a: fillA, b: fillB }) : t('boothFillToggleOne', { a: fillA });
  const hasPendingBoothMeta = Boolean(
    (fillState.canFillBoothName && draftBoothName.trim())
    || (fillState.canFillBoothInfoUrl && draftBoothInfoUrl.trim())
    || (fillState.canFillCatalogImages && pendingCatalogFiles.length > 0),
  );
  const boothFillKey = field.joined ? `${field.joined.left.id}:${field.joined.right.id}` : field.booth?.id ?? '';
  const [boothFillExpanded, setBoothFillExpanded] = useState(() => hasPendingBoothMeta);
  const boothFillNeedsAttention = hasPendingBoothMeta || Boolean(catalogFileError);
  useEffect(() => {
    if (boothFillNeedsAttention) setBoothFillExpanded(true);
  }, [boothFillNeedsAttention]);
  // Another booth starts collapsed again, unless AI already filled in something for it.
  const lastBoothFillKey = useRef(boothFillKey);
  useEffect(() => {
    if (lastBoothFillKey.current === boothFillKey) return;
    lastBoothFillKey.current = boothFillKey;
    setBoothFillExpanded(hasPendingBoothMeta);
  }, [boothFillKey, hasPendingBoothMeta]);

  const singleProduct = products.length === 1;
  // Four or five tiers share one row, so they use the short wording; the full one stays in the title.
  const standardPriority = priorityDisplay.style.preset === 'standard';
  const shortPriorityLabels = standardPriority && allowedPriorities.length >= 4;
  const catalogInputEvents = imageInputEvents(addPendingCatalogFiles, formLocked || !fillState.canFillCatalogImages);
  const aiTrigger = aiScope && usableHalls.length > 0 && (
    <TweetAiHeaderTrigger expanded={aiExpanded} hasDraft={aiHasDraft} disabled={formLocked}
      scene={portalScene} onClick={() => setAiExpanded(prev => !prev)} />
  );
  return <div className="customer-portal-detail customer-portal-detail--add" data-ui-scene={portalScene} ref={shell}>
    {mobileSheet.actionSlot && createPortal(aiTrigger, mobileSheet.actionSlot)}
    {!compact && <header className="customer-portal-detail__head">
      <div className="customer-portal-detail__head-main">
        <h2 id={`${formId}-title`} className="customer-portal-detail__title">{t('addTitle')}</h2>
        {hasScopeRestriction && <p className="customer-portal-detail__scope-caption"><span>{t('addScopeBannerTitle')}</span><span>{scopeSummaryText}</span></p>}
      </div>
      <div className="customer-portal-detail__head-actions">
        {aiTrigger}
        <Button variant="ghost" size="icon" scene={portalScene} className="customer-portal-detail__close size-8" aria-label={t('addCloseAria')} disabled={formLocked} onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </Button>
      </div>
    </header>}
    {compact && hasScopeRestriction && <p className="customer-portal-detail__scope-caption customer-portal-detail__scope-caption--compact"><span>{t('addScopeBannerTitle')}</span><span>{scopeSummaryText}</span></p>}
    {feedback && (feedbackTone === 'warn'
      ? <div className="customer-portal-detail__scope-warn" role="status"><AlertTriangle size={14} aria-hidden="true" /><span>{feedback}</span></div>
      : <p className="customer-portal-detail__hint" role="status">{feedback}</p>)}
    {!usableHalls.length ? <p className="customer-portal-detail__hint" role="status">{t('addNoUsableHalls')}</p> : <>
      {aiScope && (
        <TweetAiAutofillPanel
          aiBoothNoteEnabled={props.aiBoothNoteEnabled}
          client={client}
          scope={aiScope}
          initialTweetUrl={aiInitialUrl}
          autoOpenKey={aiAutoOpenKey}
          expanded={aiExpanded}
          onExpandedChange={setAiExpanded}
          hideCollapsedBar
          onDraftStateChange={setAiHasDraft}
          boothContext={aiBoothContext}
          allowCatalogImageUpload={effectiveAi.allowCatalogImageUpload}
          catalogUploadDisabledReason={!effectiveAi.allowCatalogImageUpload ? t('addCatalogUploadDisabled') : undefined}
          fillIfEmptyHint
          hideReferencePrice={!showRef}
          hideBoothNotice={!showNote}
          scene={portalScene}
          compact={compact}
          disabled={formLocked}
          defaultExpanded={Boolean(target.aiExpanded)}
          onApply={handleAiApply}
          onDirectSubmit={payload => directSubmitPortalDemandAi(props, state, payload)}
          canDirectSubmit={state.canDirectSubmitAi}
          directSubmitLabel={t('aiDirectSubmitBtn')}
          applyToFormLabel={t('aiFillFormAdjustBtn')}
        />
      )}
      <form className="customer-portal-detail__form" onSubmit={submit} aria-label={compact ? t('addTitle') : undefined}
        aria-labelledby={compact ? undefined : `${formId}-title`} noValidate>
      <fieldset className="customer-portal-detail__fieldset" disabled={locked}>
        <legend>{t('addBoothLegend')}</legend>
        {(!hideDaySelect || !hideHallSelect) && <div className="customer-portal-detail__grid" data-columns={hideDaySelect || hideHallSelect ? '1' : '2'}>
          {!hideDaySelect && <label className="customer-portal-detail__field">
            <span>{t('filterDayLabel')}</span>
            <select value={day ?? noDay} onChange={event => selectDay(event.currentTarget.value)}>
              {dayOptions.map(value => <option key={value ?? noDay} value={value ?? noDay}>{dayLabel(value, days, locale)}</option>)}
            </select>
          </label>}
          {!hideHallSelect && <label className="customer-portal-detail__field">
            <span>{t('filterHallLabel')}</span>
            <select value={hallId} onChange={event => selectHall(event.currentTarget.value)}>
              <option value="" disabled>{t('addHallPlaceholder')}</option>
              {halls.map(item => <option key={item.id} value={item.id}>{formatScopeHallName(item) || t('addUnnamedHall')}</option>)}
            </select>
          </label>}
        </div>}
        <div ref={boothInput} className="customer-portal-detail__booth-input">
          <TaskEntryCombobox label={t('addBoothCodeLabel')} value={field.value} maxLength={40} required disabled={!hall || locked}
            placeholder={!hall ? t('addBoothSelectHallFirst') : hall.boothsLoaded === false ? t('addBoothLoading') : t('addBoothPlaceholder')} emptyText={t('addBoothEmptyText')}
            hideOptions={field.hideOptions} message={field.locationError}
            labelEnd={<>
              {field.joined && !field.locationError && <span className="task-entry-joined-tag"
                title={`${displayCode(field.joined.left.code)} ＋ ${displayCode(field.joined.right.code)}`}>{t('joinedBoothTag')}</span>}
              {inlineLocation && <span className="customer-portal-detail__location-inline ui-num">{`· ${inlineLocation}`}</span>}
            </>}
            suggestions={field.suggestions}
            onChange={value => {
              field.change(value);
              clearPendingBoothMetadata();
              setError('');
            }}
            onChoose={option => {
              field.choose(option);
              clearPendingBoothMetadata();
              setError('');
            }}
            onConfirm={field.confirm} />
        </div>
        {field.booth && !field.locationError && <div className="customer-portal-detail__booth-info" aria-live="polite">
          <span className="ui-mono">{displayCode(field.code)}</span>
          {boothInfoUrl ? <BoothInfoLink url={boothInfoUrl} label={boothName || t('addBoothInfoLinkFallback')} />
            : <span>{boothName || t('addCircleUnregistered')}</span>}
        </div>}
        {field.booth && !field.locationError && hasFillableBoothMeta && <div className="customer-portal-detail__booth-meta" data-open={boothFillExpanded || undefined}>
          <button type="button" className="customer-portal-detail__booth-fill-toggle" aria-expanded={boothFillExpanded}
            aria-controls={`${formId}-booth-fill`}
            onClick={() => setBoothFillExpanded(previous => !previous)}>
            <Plus size={13} aria-hidden="true" />
            <span>{boothFillLabel}</span>
            {boothFillExpanded ? <small>{t('boothFillCollapseBtn')}</small>
              : hasPendingBoothMeta && <small data-tone="pending">{t('boothFillPendingTag')}</small>}
            <ChevronDown size={14} aria-hidden="true" />
          </button>
          <div id={`${formId}-booth-fill`} className="customer-portal-detail__booth-fill-collapse"
            data-open={boothFillExpanded ? 'true' : 'false'} aria-hidden={!boothFillExpanded} inert={!boothFillExpanded}>
            <div className="customer-portal-detail__booth-fill-clip"><div className="customer-portal-detail__booth-fill">
            {fillState.canFillBoothName && (
              <label className="customer-portal-detail__field">
                <span>{t('addFillCircleLabel')}</span>
                <input
                  value={draftBoothName}
                  maxLength={200}
                  placeholder={t('addFillCirclePlaceholder')}
                  onChange={event => { setDraftBoothName(event.currentTarget.value); setError(''); }}
                  onPaste={event => {
                    const pasted = event.clipboardData.getData('text');
                    const extracted = extractBoothInfoUrlFromPaste(pasted);
                    if (!extracted) return;
                    const source = detectSourceUrl(extracted.url);
                    if (source && dismissedTriggerUrl === source.canonicalUrl) setDismissedTriggerUrl(null);
                    if (fillState.canFillBoothInfoUrl) {
                      event.preventDefault();
                      setDraftBoothInfoUrl(extracted.url);
                      if (extracted.remainingText) {
                        const targetEl = event.currentTarget;
                        const start = targetEl.selectionStart ?? draftBoothName.length;
                        const end = targetEl.selectionEnd ?? draftBoothName.length;
                        setDraftBoothName(draftBoothName.slice(0, start) + extracted.remainingText + draftBoothName.slice(end));
                      }
                      setError('');
                    }
                  }}
                />
              </label>
            )}
            {fillState.canFillBoothInfoUrl && (
              <label className="customer-portal-detail__field">
                <span>{t('addFillUrlLabel')}</span>
                <input
                  type="url"
                  inputMode="url"
                  value={draftBoothInfoUrl}
                  maxLength={2048}
                  placeholder={t('addFillUrlPlaceholder')}
                  onChange={event => {
                    const nextVal = event.currentTarget.value;
                    setDraftBoothInfoUrl(nextVal);
                    const source = detectSourceUrl(nextVal);
                    if (source && dismissedTriggerUrl === source.canonicalUrl) setDismissedTriggerUrl(null);
                    setError('');
                  }}
                />
              </label>
            )}
            {quickTriggerUrl && (
              <TweetUrlQuickTrigger
                tweetUrl={quickTriggerUrl}
                disabled={formLocked}
                scene={portalScene}
                compact={compact}
                onTrigger={(canonicalUrl: string) => {
                  setAiInitialUrl(canonicalUrl);
                  setAiAutoOpenKey(previous => previous + 1);
                }}
                onDismiss={() => setDismissedTriggerUrl(quickTriggerUrl)}
              />
            )}
            {fillState.canFillCatalogImages && (
              <div className="customer-portal-detail__catalog-stage" {...catalogInputEvents}>
                <div className="customer-portal-detail__catalog-head">
                  <span>{t('addCatalogStageLabel', { max: CUSTOMER_PORTAL_MAX_CATALOG_IMAGES })}</span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    scene={portalScene}
                    disabled={formLocked || pendingCatalogFiles.length >= CUSTOMER_PORTAL_MAX_CATALOG_IMAGES}
                    onClick={() => catalogFileInput.current?.click()}
                  >
                    <ImagePlus size={13} aria-hidden="true" />{t('addCatalogChooseBtn')}
                  </Button>
                  <input
                    ref={catalogFileInput}
                    type="file"
                    accept={CUSTOMER_PORTAL_DEMAND_IMAGE_ACCEPT}
                    multiple
                    hidden
                    disabled={formLocked || pendingCatalogFiles.length >= CUSTOMER_PORTAL_MAX_CATALOG_IMAGES}
                    onChange={event => {
                      const files = Array.from(event.currentTarget.files ?? []);
                      event.currentTarget.value = '';
                      addPendingCatalogFiles(files);
                    }}
                  />
                </div>
                {catalogFileError && <p className="customer-portal-detail__error" role="alert">{catalogFileError}</p>}
                {pendingCatalogFiles.length > 0 && (
                  <ul className="customer-portal-detail__local-thumbs" aria-label={t('addCatalogPendingAria')}>
                    {pendingCatalogFiles.map((image, idx) => (
                      <li key={image.id}>
                        <img src={image.previewUrl} alt={t('addCatalogPendingAlt', { index: idx + 1 })} />
                        <button
                          type="button"
                          aria-label={t('addCatalogPendingRemoveAria', { index: idx + 1 })}
                          disabled={formLocked}
                          onClick={() => removePendingCatalogFile(image.id)}
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            </div></div>
          </div>
        </div>}
      </fieldset>

      <fieldset className="customer-portal-detail__fieldset" disabled={locked}>
        <legend>{t('addProductsLegend')}</legend>
        <ol className="customer-portal-detail__products">
          {products.map((product, index) => {
            const price = softAmount(product.price);
            const cap = softAmount(product.cap);
            const capWarning = showRef && showMax && price != null && cap != null && cap < price;
            const croppedImages = product.croppedImages ?? [];
            return <li key={product.id} className="customer-portal-detail__product" data-single={singleProduct || undefined}>
              {!singleProduct && <div className="customer-portal-detail__product-head">
                <strong className="ui-num">{t('addProductHeading', { index: index + 1 })}</strong>
                <Button variant="ghost" size="sm" scene={portalScene} disabled={locked} aria-label={t('addProductRemoveAria', { index: index + 1 })}
                  onClick={() => removeProduct(product.id)}>
                  <X size={13} aria-hidden="true" />{t('removeBtn')}
                </Button>
              </div>}
              <div className="customer-portal-detail__field">
                <div className="customer-portal-detail__field-head">
                  <label htmlFor={`${formId}-product-name-${product.id}`}>{t('fieldItemName')}<span className="customer-portal-detail__req" aria-hidden="true">*</span></label>
                  {productQuickPresets.length > 0 && (
                    <ProductQuickPresetBar
                      value={product.name}
                      presets={productQuickPresets}
                      onChange={value => updateProduct(product.id, { name: value })}
                      disabled={locked}
                      canManage={false}
                      scene={portalScene}
                      compact={portalScene === 'crisp'}
                      maxLength={300}
                    />
                  )}
                </div>
                <BoothProductNameCombobox
                  id={`${formId}-product-name-${product.id}`}
                  value={product.name}
                  products={boothExistingProducts}
                  hideReferencePrice={!showRef}
                  placeholder={t('productNamePlaceholder')}
                  maxLength={300}
                  required
                  disabled={locked}
                  onChange={value => updateProduct(product.id, { name: value })}
                  onSelectProduct={item => updateProduct(product.id, {
                    name: item.name,
                    ...(showRef && item.referenceUnitPriceMinor != null ? { price: String(item.referenceUnitPriceMinor) } : {}),
                  })}
                />
              </div>
              {croppedImages.length > 0 && (
                <div className="customer-portal-detail__cropped-row">
                  <small className="customer-portal-detail__hint">{t('addCroppedHint')}</small>
                  <ul className="customer-portal-detail__local-thumbs" aria-label={t('addCroppedAria', { index: index + 1 })}>
                    {croppedImages.map((image, imgIdx) => (
                      <li key={image.id}>
                        <img src={image.previewUrl} alt={t('addCroppedAlt', { index: index + 1, imgIndex: imgIdx + 1 })} />
                        <button
                          type="button"
                          aria-label={t('addCroppedRemoveAria', { index: index + 1, imgIndex: imgIdx + 1 })}
                          disabled={formLocked}
                          onClick={() => removeProductCroppedImage(product.id, image.id)}
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <PortalPricingBlock refMode={fieldPolicy.referenceUnitPriceMinor} maxMode={fieldPolicy.maxUnitPriceMinor}
                quantityValue={product.quantity} onQuantityChange={value => updateProduct(product.id, { quantity: value })}
                refValue={product.price} onRefChange={value => updateProduct(product.id, { price: value })}
                maxValue={product.cap} onMaxChange={value => updateProduct(product.id, { cap: value })}
                capWarning={capWarning} optionalPlaceholder={t('optionalPlaceholder')} />
              {capWarning && <p className="customer-portal-detail__warn" role="status">{t('capLowerWarning')}</p>}
            </li>;
          })}
        </ol>
        <Button variant="ghost" size="sm" scene={portalScene} className="customer-portal-detail__add-product" disabled={locked || products.length >= MAX_PRODUCTS}
          onClick={() => setProducts(previous => [...previous, blankProduct(nextId.current++)])}>
          <Plus size={13} aria-hidden="true" />{t('addAnotherProductBtn')}
        </Button>
      </fieldset>

      {showPriority && <fieldset className="customer-portal-detail__radio-group" disabled={locked}>
        <legend>
          {t('fieldPriority')}
          {fieldPolicy.priority === 'required' && <span className="customer-portal-detail__req" aria-hidden="true">*</span>}
        </legend>
        <div className="customer-portal-detail__radio-options" data-count={allowedPriorities.length}>
          {allowedPriorities.map(value => {
            const tierDisplay = priorityDisplay.resolveTier(value, { locale });
            const fullLabel = standardPriority ? portalPriorityLabel(value, locale) : tierDisplay.label;
            const labelText = shortPriorityLabels ? portalPriorityShortLabel(value, locale) : fullLabel;
            return <label key={value} title={fullLabel} data-tier={value} data-tone={tierDisplay.tone} data-checked={priority === value || undefined}>
              <input type="radio" name={`${formId}-priority`} value={value} checked={priority === value} onChange={() => { setPriority(value); setError(''); }} />
              <span>{labelText}</span>
            </label>;
          })}
        </div>
      </fieldset>}
      <PortalDemandImageField idPrefix={formId} showNote={showNote} noteRequired={fieldPolicy.note === 'required'}
        noteValue={note} onNoteChange={value => { setNote(value); setError(''); }}
        notePlaceholder={fieldPolicy.note === 'required' ? t('notePlaceholderRequired') : t('notePlaceholderAddOptional')}
        images={demandImages} onImagesChange={updater => { setDemandImages(updater); setError(''); }} draft={draft}
        scope={{ mode: 'add', ...(field.booth && !field.locationError ? { boothId: field.booth.id } : {}) }}
        upload={actions.uploadDemandImage} discard={actions.discardDemandImages} reportError={actions.reportError}
        signedUrls={actions.signedUrls} failedPaths={actions.failedImagePaths} onImageError={actions.onImageError}
        onRetry={actions.onRetryImage} onPreview={index => actions.onOpenPreview(t('fieldDemandImages'), demandPreviewItems(demandImages, locale), index)}
        onUploadingChange={setUploading} disabled={locked} multiProductHint={products.length > 1 && demandImages.length > 0} />
      {error && <p className="customer-portal-detail__error" role="alert">{error}</p>}
      <div className="customer-portal-detail__actions customer-portal-detail__add-actions">
        <Button variant="ghost" size="md" scene={portalScene} disabled={formLocked} onClick={onClose}>{t('cancelBtn')}</Button>
        <Button type="submit" variant="primary" size="md" scene={portalScene} loading={locked} disabled={formLocked}>
          {locked ? t('submittingBtn') : t('submitDemandBtn')}
        </Button>
        <Button type="submit" value="continue" variant="secondary" size="md" scene={portalScene} disabled={formLocked}>{t('submitContinueBtn')}</Button>
      </div>
      </form>
    </>}
  </div>;
}

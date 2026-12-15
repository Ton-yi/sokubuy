import { PRIORITY_LABELS as priorityLabels } from '../../domain/priority.ts';
import { useMemo, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ImagePlus, Plus, X } from 'lucide-react';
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
import { PortalPricingBlock } from './PortalDemandEditor.tsx';
import { BoothInfoLink } from './PortalTaskDetails.tsx';
import { useAddDemandDraft } from './useAddDemandDraft.ts';
import { applyPortalDemandAi, submitPortalDemand } from './add-demand-actions.ts';

export function AddDemandForm(props: AddDemandFormProps) {
  const {
    scene: portalScene, compact, client, draft, existingTasks, productQuickPresets, fieldPolicy,
    effectiveAi, allowedPriorities, days, target, actions, onClose, detectSourceUrl,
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
    removePendingCatalogFile,
  } = state;
  const handleAiApply = (payload: TweetAiApplyPayload) => applyPortalDemandAi(props, state, payload);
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
  const catalogInputEvents = imageInputEvents(addPendingCatalogFiles, formLocked || !fillState.canFillCatalogImages);
  const aiTrigger = aiScope && usableHalls.length > 0 && (
    <TweetAiHeaderTrigger expanded={aiExpanded} hasDraft={aiHasDraft} disabled={formLocked}
      scene={portalScene} onClick={() => setAiExpanded(prev => !prev)} />
  );
  return <div className="customer-portal-detail customer-portal-detail--add" data-ui-scene={portalScene} ref={shell}>
    {mobileSheet.actionSlot && createPortal(aiTrigger, mobileSheet.actionSlot)}
    {!compact && <header className="customer-portal-detail__head">
      <h2 id={`${formId}-title`} className="customer-portal-detail__title">新增需求</h2>
      <div className="customer-portal-detail__head-actions">
        {aiTrigger}
        <Button variant="ghost" size="icon" scene={portalScene} className="customer-portal-detail__close size-8" aria-label="关闭新增需求" disabled={formLocked} onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </Button>
      </div>
    </header>}
    {feedback && <p className="customer-portal-detail__hint" role="status">{feedback}</p>}
    {!usableHalls.length ? <p className="customer-portal-detail__hint" role="status">目前没有可新增需求的展厅或活动日。</p> : <>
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
          catalogUploadDisabledReason={!effectiveAi.allowCatalogImageUpload ? '主办团队未开放客户补空品书图' : undefined}
          fillIfEmptyHint
          hideReferencePrice={!showRef}
          hideBoothNotice={!showNote}
          scene={portalScene}
          compact={compact}
          disabled={formLocked}
          defaultExpanded={Boolean(target.aiExpanded)}
          onApply={handleAiApply}
        />
      )}
      <form className="customer-portal-detail__form" onSubmit={submit} aria-label={compact ? '新增需求' : undefined}
        aria-labelledby={compact ? undefined : `${formId}-title`} noValidate>
      <fieldset className="customer-portal-detail__fieldset" disabled={locked}>
        <legend>摊位</legend>
        <div className="customer-portal-detail__grid" data-columns="2">
          <label className="customer-portal-detail__field">
            <span>活动日</span>
            <select value={day ?? noDay} onChange={event => selectDay(event.currentTarget.value)}>
              {dayOptions.map(value => <option key={value ?? noDay} value={value ?? noDay}>{dayLabel(value, days)}</option>)}
            </select>
          </label>
          <label className="customer-portal-detail__field">
            <span>展厅</span>
            <select value={hallId} onChange={event => selectHall(event.currentTarget.value)}>
              <option value="" disabled>请选择展厅</option>
              {halls.map(item => <option key={item.id} value={item.id}>{[item.venueName, item.name].filter(Boolean).join(' · ') || '未命名展厅'}</option>)}
            </select>
          </label>
        </div>
        <div ref={boothInput} className="customer-portal-detail__booth-input">
          <TaskEntryCombobox label="摊位编号" value={field.value} maxLength={40} required disabled={!hall || locked}
            placeholder={!hall ? '请先选择展厅' : hall.boothsLoaded === false ? '正在加载当天摊位列表…' : '例如 A-01、A-01a 或合摊 A-01ab'} emptyText="没有匹配的摊位"
            hideOptions={field.hideOptions} message={field.locationError}
            labelEnd={field.joined && !field.locationError ? <span className="task-entry-joined-tag"
              title={`${field.joined.left.code} ＋ ${field.joined.right.code}`}>合摊</span> : undefined}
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
          <span className="ui-mono">{field.code}</span>
          {boothInfoUrl ? <BoothInfoLink url={boothInfoUrl} label={boothName || '摊位资讯链接'} />
            : <span>{boothName || '未登记社团名'}</span>}
        </div>}
        {field.booth && !field.locationError && (fillState.canFillBoothName || fillState.canFillBoothInfoUrl || effectiveAi.allowCatalogImageUpload) && (
          <div className="customer-portal-detail__booth-fill">
            {fillState.canFillBoothName && (
              <label className="customer-portal-detail__field">
                <span>补充社团名（空缺时补录）</span>
                <input
                  value={draftBoothName}
                  maxLength={200}
                  placeholder="选填；粘贴推文链接将自动识别"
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
                <span>补充摊位链接（空缺时补录）</span>
                <input
                  type="url"
                  inputMode="url"
                  value={draftBoothInfoUrl}
                  maxLength={2048}
                  placeholder="选填；例如 https://x.com/… 推文或主页链接"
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
            {fillState.hasCatalogImages ? (
              <p className="customer-portal-detail__hint" role="status">此摊位已有品书图，不重复追加。</p>
            ) : effectiveAi.allowCatalogImageUpload ? (
              <div className="customer-portal-detail__catalog-stage" {...catalogInputEvents}>
                <div className="customer-portal-detail__catalog-head">
                  <span>补充品书图（最多 {CUSTOMER_PORTAL_MAX_CATALOG_IMAGES} 张，提交时上传）</span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    scene={portalScene}
                    disabled={formLocked || pendingCatalogFiles.length >= CUSTOMER_PORTAL_MAX_CATALOG_IMAGES}
                    onClick={() => catalogFileInput.current?.click()}
                  >
                    <ImagePlus size={13} aria-hidden="true" />选择品书图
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
                  <ul className="customer-portal-detail__local-thumbs" aria-label="待提交品书图">
                    {pendingCatalogFiles.map((image, idx) => (
                      <li key={image.id}>
                        <img src={image.previewUrl} alt={`待提交品书图 ${idx + 1}`} />
                        <button
                          type="button"
                          aria-label={`移除待提交品书图 ${idx + 1}`}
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
            ) : null}
          </div>
        )}
        <p className="customer-portal-detail__hint">已有社团名、摊位链接与品书图由主办团队维护，不会覆盖；空缺项可在提交需求时同步补录。</p>
      </fieldset>

      <fieldset className="customer-portal-detail__fieldset" disabled={locked}>
        <legend>商品</legend>
        <ol className="customer-portal-detail__products">
          {products.map((product, index) => {
            const price = softAmount(product.price);
            const cap = softAmount(product.cap);
            const capWarning = showRef && showMax && price != null && cap != null && cap < price;
            const croppedImages = product.croppedImages ?? [];
            return <li key={product.id} className="customer-portal-detail__product">
              <div className="customer-portal-detail__product-head">
                <strong className="ui-num">商品 {index + 1}</strong>
                {products.length > 1 && <Button variant="ghost" size="sm" scene={portalScene} disabled={locked} aria-label={`移除商品 ${index + 1}`}
                  onClick={() => removeProduct(product.id)}>
                  <X size={13} aria-hidden="true" />移除
                </Button>}
              </div>
              <div className="customer-portal-detail__field">
                <div className="customer-portal-detail__field-head">
                  <label htmlFor={`${formId}-product-name-${product.id}`}>商品名称<span className="customer-portal-detail__req" aria-hidden="true">*</span></label>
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
                  placeholder="输入或选择商品名"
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
                  <small className="customer-portal-detail__hint">单品裁切图（提交时随此商品上传）</small>
                  <ul className="customer-portal-detail__local-thumbs" aria-label={`商品 ${index + 1} 单品裁切图`}>
                    {croppedImages.map((image, imgIdx) => (
                      <li key={image.id}>
                        <img src={image.previewUrl} alt={`商品 ${index + 1} 裁切图 ${imgIdx + 1}`} />
                        <button
                          type="button"
                          aria-label={`移除商品 ${index + 1} 裁切图 ${imgIdx + 1}`}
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
                capWarning={capWarning} optionalPlaceholder="选填" />
              {capWarning && <p className="customer-portal-detail__warn" role="status">单价上限低于参考单价，请确认。</p>}
            </li>;
          })}
        </ol>
        <Button variant="secondary" size="sm" scene={portalScene} disabled={locked || products.length >= MAX_PRODUCTS}
          onClick={() => setProducts(previous => [...previous, blankProduct(nextId.current++)])}>
          <Plus size={13} aria-hidden="true" />再加一项商品
        </Button>
      </fieldset>

      {showPriority && <fieldset className="customer-portal-detail__radio-group" disabled={locked}>
        <legend>
          优先级
          {fieldPolicy.priority === 'required' && <span className="customer-portal-detail__req" aria-hidden="true">*</span>}
        </legend>
        {allowedPriorities.map(value => <label key={value} data-tier={value} data-checked={priority === value || undefined}>
          <input type="radio" name={`${formId}-priority`} value={value} checked={priority === value} onChange={() => { setPriority(value); setError(''); }} />
          <span>{priorityLabels[value]}</span>
        </label>)}
      </fieldset>}
      <PortalDemandImageField idPrefix={formId} showNote={showNote} noteRequired={fieldPolicy.note === 'required'}
        noteValue={note} onNoteChange={value => { setNote(value); setError(''); }}
        notePlaceholder={fieldPolicy.note === 'required' ? '必填：给主办团队的补充说明；粘贴或拖入的图片会加入需求附图' : '给主办团队的补充说明（选填）；粘贴或拖入的图片会加入需求附图'}
        images={demandImages} onImagesChange={updater => { setDemandImages(updater); setError(''); }} draft={draft}
        scope={{ mode: 'add', ...(field.booth && !field.locationError ? { boothId: field.booth.id } : {}) }}
        upload={actions.uploadDemandImage} discard={actions.discardDemandImages} reportError={actions.reportError}
        signedUrls={actions.signedUrls} failedPaths={actions.failedImagePaths} onImageError={actions.onImageError}
        onRetry={actions.onRetryImage} onPreview={index => actions.onOpenPreview('需求附图', demandPreviewItems(demandImages), index)}
        onUploadingChange={setUploading} disabled={locked} multiProductHint={products.length > 1 && demandImages.length > 0} />
      {error && <p className="customer-portal-detail__error" role="alert">{error}</p>}
      <div className="customer-portal-detail__actions">
        <Button variant="ghost" size="md" scene={portalScene} disabled={formLocked} onClick={onClose}>取消</Button>
        <Button type="submit" variant="primary" size="md" scene={portalScene} loading={locked} disabled={formLocked}>
          {locked ? '正在提交…' : '提交需求'}
        </Button>
        <Button type="submit" value="continue" variant="secondary" size="md" scene={portalScene} disabled={formLocked}>添加并继续</Button>
      </div>
      </form>
    </>}
  </div>;
}

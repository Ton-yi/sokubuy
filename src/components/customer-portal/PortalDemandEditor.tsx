import { useEffect, useRef, useState, useId, useMemo, type FormEvent, type MutableRefObject } from 'react';
import { Plus, AlertTriangle, RotateCw } from 'lucide-react';
import {
  type CustomerPortalFieldMode, CustomerPortalAccessError, CustomerPortalConflictError,
  CustomerPortalLockedError, CustomerPortalPolicyError, CustomerPortalReadOnlyError,
  sameCustomerPortalDemandImages, type CustomerPortalEditPatch, type CustomerPortalFieldPolicy,
  type CustomerPortalTask,
} from '../../lib/customer-portal.ts';
import {
  normalizeDigits, type EditFields, type FieldKey, type Choice, type EditSession,
  type PortalActions, parseAmount, softAmount, fieldKeys, fieldsOf, sameField, displayField,
  fieldModeOf, demandPreviewItems,
} from './portal-model.ts';
import type { DemandPriority, EventPriorityMode } from '../../domain/priority.ts';
import { portalFieldLabels, portalPriorityLabel, portalPriorityShortLabel, usePortalMessages } from '../../i18n/portal.ts';
import { operationId } from '../../lib/id.ts';
import { Button, SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import { PortalDemandImageField, PortalDemandImages, type DemandImageDraft } from '../PortalDemandImages.tsx';
import type { BoothExistingProduct } from '../../lib/booth-product-catalog.ts';
import BoothProductNameCombobox from '../BoothProductNameCombobox.tsx';
import ProductQuickPresetBar from '../ProductQuickPresetBar.tsx';
import type { ProductQuickPreset } from '../../lib/team-product-quick-presets.ts';
import type { AppearanceScene } from '../../lib/appearance.ts';
import { usePriorityDisplayStyle } from '../../lib/priority-display-style.ts';
import '../task-priority-picker.css';

/* --------------------------------------------------------------------------
   Shared pricing block — ref-price (with embedded + toggle) + quantity,
   expandable max-price row. Used by TaskEditor and AddDemandForm.
   -------------------------------------------------------------------------- */

export function PortalPricingBlock({ refMode, maxMode, quantityValue, onQuantityChange,
  refValue, onRefChange, maxValue, onMaxChange, capWarning, optionalPlaceholder }: {
  refMode: CustomerPortalFieldMode;
  maxMode: CustomerPortalFieldMode;
  quantityValue: string; onQuantityChange: (value: string) => void;
  refValue: string; onRefChange: (value: string) => void;
  maxValue: string; onMaxChange: (value: string) => void;
  capWarning: boolean;
  optionalPlaceholder: string;
}) {
  const { locale, t } = usePortalMessages();
  const fieldLabels = portalFieldLabels(locale);
  const showRef = refMode !== 'hidden';
  const showMax = maxMode !== 'hidden';
  const maxInput = useRef<HTMLInputElement>(null);
  const [capOpen, setCapOpen] = useState(() => showMax && (
    Boolean(normalizeDigits(maxValue)) || maxMode === 'required'
  ));
  // Auto-expand on external signals (policy flip to required, or cap-warning surfaces) —
  // deliberately omit maxValue so an explicit user-collapse is not undone by stored input.
  useEffect(() => {
    if (!showMax) return;
    if (maxMode === 'required' || capWarning) setCapOpen(true);
  }, [showMax, maxMode, capWarning]);

  function toggleCap() {
    const next = !capOpen;
    setCapOpen(next);
    if (next) window.requestAnimationFrame(() => maxInput.current?.focus({ preventScroll: true }));
  }

  const showMaxDirectly = !showRef && showMax;
  const showExpandable = showRef && showMax;
  const requirePlaceholder = t('requiredPlaceholder');

  const quantityField = <label className="customer-portal-detail__field">
    <span>{fieldLabels.quantity}<span className="customer-portal-detail__req" aria-hidden="true">*</span></span>
    <input value={quantityValue} inputMode="numeric" pattern="[0-9]*" required
      onChange={event => onQuantityChange(event.currentTarget.value)} />
  </label>;

  return <div className="customer-portal-detail__pricing">
    <div className="customer-portal-detail__pricing-row">
      {showRef ? <label className="customer-portal-detail__field">
        <span>
          {fieldLabels.reference}{t('priceUnitSuffix')}
          {refMode === 'required' && <span className="customer-portal-detail__req" aria-hidden="true">*</span>}
        </span>
        <div className="customer-portal-detail__price-input">
          <input value={refValue} inputMode="numeric" pattern="[0-9]*"
            required={refMode === 'required'}
            placeholder={refMode === 'required' ? requirePlaceholder : optionalPlaceholder}
            onChange={event => onRefChange(event.currentTarget.value)} />
          {showMax && <button type="button" className="customer-portal-detail__cap-toggle"
            aria-expanded={capOpen} data-open={capOpen || undefined}
            aria-label={capOpen ? t('capCollapseAria') : t('capExpandAria')}
            onClick={toggleCap}>
            <Plus size={14} aria-hidden="true" />
          </button>}
        </div>
      </label> : showMaxDirectly ? <label className="customer-portal-detail__field">
        <span>
          {fieldLabels.max}{t('priceUnitSuffix')}
          {maxMode === 'required' && <span className="customer-portal-detail__req" aria-hidden="true">*</span>}
        </span>
        <input value={maxValue} inputMode="numeric" pattern="[0-9]*"
          required={maxMode === 'required'}
          placeholder={maxMode === 'required' ? requirePlaceholder : optionalPlaceholder}
          aria-invalid={capWarning || undefined}
          onChange={event => onMaxChange(event.currentTarget.value)} />
      </label> : null}
      {quantityField}
    </div>
    {showExpandable && <div className="customer-portal-detail__pricing-expand" data-open={capOpen || undefined}
      aria-hidden={!capOpen}>
      <div>
        <label className="customer-portal-detail__field">
          <span>
            {fieldLabels.max}{t('priceUnitSuffix')}
            {maxMode === 'required' && <span className="customer-portal-detail__req" aria-hidden="true">*</span>}
          </span>
          <input ref={maxInput} value={maxValue} inputMode="numeric" pattern="[0-9]*"
            required={maxMode === 'required'}
            placeholder={maxMode === 'required' ? requirePlaceholder : optionalPlaceholder}
            aria-invalid={capWarning || undefined}
            tabIndex={capOpen ? undefined : -1}
            onChange={event => onMaxChange(event.currentTarget.value)} />
        </label>
      </div>
    </div>}
  </div>;
}

export function TaskEditor({ scene: portalScene, task, existingProducts, productQuickPresets, draft, fieldPolicy, priorityMode, allowedPriorities, sessions, actions, onSaved, onDirtyChange }: {
  scene: AppearanceScene;
  task: CustomerPortalTask;
  existingProducts: readonly BoothExistingProduct[];
  productQuickPresets: readonly ProductQuickPreset[];
  draft: DemandImageDraft;
  fieldPolicy: CustomerPortalFieldPolicy;
  priorityMode: EventPriorityMode;
  allowedPriorities: readonly DemandPriority[];
  sessions: MutableRefObject<Map<string, EditSession>>;
  actions: PortalActions;
  onSaved: (taskId: string, message: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { locale, t } = usePortalMessages();
  const priorityDisplay = usePriorityDisplayStyle();
  const formatPriorityOption = (tier: DemandPriority) => priorityDisplay.style.preset === 'standard'
    ? portalPriorityLabel(tier, locale)
    : priorityDisplay.resolveTier(tier, { mode: priorityMode, locale }).label;
  // Four or five tiers share one row, so they use the short wording; the full one stays in the title.
  const shortPriorityLabels = priorityDisplay.style.preset === 'standard' && allowedPriorities.length >= 4;
  const fieldLabels = portalFieldLabels(locale);
  const savedSession = sessions.current.get(task.taskId);
  const [base, setBase] = useState(() => savedSession?.base ?? task);
  const [fields, setFields] = useState(() => savedSession?.fields ?? fieldsOf(task));
  const [conflict, setConflict] = useState(() => savedSession?.conflict ?? false);
  const [showDiff, setShowDiff] = useState(() => savedSession?.showDiff ?? false);
  const [choices, setChoices] = useState<Partial<Record<FieldKey, Choice>>>(() => savedSession?.choices ?? {});
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState(() => savedSession?.error ?? '');
  const submitting = useRef(false);
  const request = useRef<AbortController>(undefined);
  const attempt = useRef<{ payload: string; id: string }>(savedSession?.attempt);
  const dirtyReporter = useRef(onDirtyChange);
  dirtyReporter.current = onDirtyChange;
  const formId = useId();
  const baseFields = fieldsOf(base);
  const latestFields = fieldsOf(task);
  const priorityOff = priorityMode === 'off';
  const priorityFieldVisible = !priorityOff && fieldModeOf('priority', fieldPolicy) !== 'hidden' && allowedPriorities.length > 0;
  const visibleKeys = useMemo(() => fieldKeys.filter(key => {
    if (key === 'priority') return priorityFieldVisible;
    return fieldModeOf(key, fieldPolicy) !== 'hidden';
  }), [fieldPolicy, priorityFieldVisible]);
  const showRef = fieldModeOf('reference', fieldPolicy) !== 'hidden';
  const showMax = fieldModeOf('max', fieldPolicy) !== 'hidden';
  const showPriority = priorityFieldVisible;
  const legacyPriority = priorityFieldVisible && !allowedPriorities.includes(fields.priority) ? fields.priority : null;
  const showNote = fieldModeOf('note', fieldPolicy) !== 'hidden';
  const hasHiddenField = visibleKeys.length !== fieldKeys.length;
  const dirty = visibleKeys.some(key => !sameField(key, fields, baseFields));
  const versionDrift = task.taskVersion !== base.taskVersion;
  const diffKeys = visibleKeys.filter(key => !sameField(key, fields, latestFields));
  const capWarning = (() => {
    if (!showRef || !showMax) return false;
    const reference = softAmount(fields.reference);
    const cap = softAmount(fields.max);
    return reference != null && cap != null && cap < reference;
  })();

  function setAttempt(next: { payload: string; id: string } | undefined) {
    attempt.current = next;
    const current = sessions.current.get(task.taskId);
    if (current) current.attempt = next;
  }

  useEffect(() => {
    sessions.current.set(task.taskId, {
      base,
      fields,
      conflict,
      showDiff,
      choices,
      error,
      attempt: attempt.current,
    });
  }, [sessions, task.taskId, base, fields, conflict, showDiff, choices, error]);

  useEffect(() => { dirtyReporter.current(dirty); }, [dirty]);
  // 跨 959px 桌面／行动切换时仅卸载布局外壳而不清空 dirty；未保存状态由页面层在真正切换或关闭面板时统一归零。
  useEffect(() => () => {
    request.current?.abort();
  }, []);

  useEffect(() => {
    if (task.taskVersion === base.taskVersion) return;
    // 保存成功后本地基准已是新版本；重新读取完成前收到的旧快照不应把基准倒退。
    if (BigInt(task.taskVersion) < BigInt(base.taskVersion)) return;
    if (!dirty) {
      draft.retain();
      setBase(task);
      setFields(fieldsOf(task));
      setConflict(false);
      setShowDiff(false);
      return;
    }
    setConflict(true);
  }, [task, base, dirty, draft]);

  function update<K extends Exclude<FieldKey, 'demandImages'>>(key: K, value: EditFields[K]) {
    setFields(previous => ({ ...previous, [key]: value }));
    setError('');
  }

  function acceptLatest() {
    draft.retain();
    setBase(task);
    setFields(fieldsOf(task));
    setConflict(false);
    setShowDiff(false);
    setChoices({});
    setError('');
  }

  function applyChoices() {
    const merged = { ...fields, demandImages: [...fields.demandImages] };
    for (const key of fieldKeys) {
      const hidden = fieldModeOf(key, fieldPolicy) === 'hidden';
      const choice = choices[key] ?? (sameField(key, fields, baseFields) ? 'theirs' : 'mine');
      if (!hidden && (!diffKeys.includes(key) || choice !== 'theirs')) continue;
      if (key === 'demandImages') merged.demandImages = [...latestFields.demandImages];
      else if (key === 'priority') merged.priority = latestFields.priority;
      else merged[key] = latestFields[key];
    }
    draft.retain(merged.demandImages);
    setBase(task);
    setFields(merged);
    setConflict(false);
    setShowDiff(false);
    setChoices({});
    setError('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || uploading || conflict || submitting.current) return;
    setError('');
    let patch: CustomerPortalEditPatch;
    let next: CustomerPortalTask;
    try {
      const itemName = fields.itemName.trim();
      if (!itemName) throw new Error(t('errRequiredField', { field: fieldLabels.itemName }));
      const minQuantity = base.quantityRequested === 0 ? 0 : 1;
      const quantity = parseAmount(fields.quantity, fieldLabels.quantity, minQuantity, 1_000_000, locale);
      if (quantity == null) throw new Error(t('errRequiredField', { field: fieldLabels.quantity }));
      if (quantity === 0 && quantity !== base.quantityRequested) {
        throw new Error(t('errQtyRange'));
      }
      if (fieldPolicy.referenceUnitPriceMinor === 'required' && !normalizeDigits(fields.reference)) {
        throw new Error(t('errRequiredField', { field: fieldLabels.reference }));
      }
      if (fieldPolicy.maxUnitPriceMinor === 'required' && !normalizeDigits(fields.max)) {
        throw new Error(t('errRequiredField', { field: fieldLabels.max }));
      }
      if (showPriority && fieldPolicy.priority === 'required'
        && (!fields.priority || (fields.priority !== base.priority && !allowedPriorities.includes(fields.priority)))) {
        throw new Error(t('errRequiredSelectField', { field: fieldLabels.priority }));
      }
      if (fieldPolicy.note === 'required' && !fields.note.trim()) {
        throw new Error(t('errRequiredField', { field: fieldLabels.note }));
      }
      const reference = showRef ? parseAmount(fields.reference, fieldLabels.reference, 0, Number.MAX_SAFE_INTEGER, locale) : base.referenceUnitPriceMinor;
      const max = showMax ? parseAmount(fields.max, fieldLabels.max, 0, Number.MAX_SAFE_INTEGER, locale) : base.maxUnitPriceMinor;
      const priorityValue = showPriority ? (fields.priority as DemandPriority) : base.priority;
      const note = showNote ? (fields.note.trim() ? fields.note : null) : base.note;
      const baseNote = base.note?.trim() ? base.note : null;
      patch = { taskId: base.taskId, expectedVersion: base.taskVersion };
      if (itemName !== base.itemName) patch.itemName = itemName;
      if (quantity !== base.quantityRequested) patch.quantityRequested = quantity;
      if (showRef && reference !== base.referenceUnitPriceMinor) patch.referenceUnitPriceMinor = reference;
      if (showMax && max !== base.maxUnitPriceMinor) patch.maxUnitPriceMinor = max;
      if (showPriority && priorityValue !== base.priority) patch.priority = priorityValue;
      if (showNote && note !== baseNote) patch.note = note;
      if (!sameCustomerPortalDemandImages(fields.demandImages, base.demandImages)) patch.demandImages = [...fields.demandImages];
      if (Object.keys(patch).length === 2) throw new Error(t('errNoChanges'));
      next = {
        ...base, itemName, quantityRequested: quantity, referenceUnitPriceMinor: reference, maxUnitPriceMinor: max,
        priority: priorityValue, note, demandImages: [...fields.demandImages],
      };
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('errCheckInput'));
      return;
    }
    const payload = JSON.stringify(patch);
    const id = attempt.current?.payload === payload ? attempt.current.id : operationId();
    setAttempt({ payload, id });
    const controller = new AbortController();
    request.current = controller;
    submitting.current = true;
    setBusy(true);
    try {
      const result = await actions.edit(patch, id, controller.signal);
      const detached = base.demandImages.filter(path => !next.demandImages.includes(path));
      draft.commit(next.demandImages);
      draft.retain();
      if (detached.length > 0) actions.discardDemandImages(detached);
      if (controller.signal.aborted) return;
      setAttempt(undefined);
      const saved = { ...next, taskVersion: result.taskVersion };
      setBase(saved);
      setFields(fieldsOf(saved));
      onSaved(result.taskId, t('editSavedNotice', { item: saved.itemName }));
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof CustomerPortalConflictError) {
        setAttempt(undefined);
        setConflict(true);
        actions.reload();
        return;
      }
      if (
        cause instanceof CustomerPortalPolicyError ||
        cause instanceof CustomerPortalLockedError ||
        cause instanceof CustomerPortalAccessError ||
        cause instanceof CustomerPortalReadOnlyError
      ) {
        setAttempt(undefined);
      }
      setError(actions.reportError(cause));
    } finally {
      if (request.current === controller) request.current = undefined;
      submitting.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <form className="customer-portal-detail__form" onSubmit={submit} aria-labelledby={`${formId}-title`} noValidate>
    <h3 id={`${formId}-title`}>{t('editHeading')}</h3>
    {conflict && <section className="customer-portal-detail__conflict" role="group" aria-label={t('conflictAria')}>
      <div className="customer-portal-detail__conflict-head">
        <AlertTriangle size={16} aria-hidden="true" />
        <div>
          <strong>{t('conflictTitle')}</strong>
          <p>{t('conflictDesc')}</p>
        </div>
      </div>
      {versionDrift ? <div className="customer-portal-detail__conflict-actions">
        <Button variant="tonal" size="sm" scene={portalScene} aria-expanded={showDiff} onClick={() => setShowDiff(value => !value)}>
          {showDiff ? t('conflictHideDiff') : t('conflictShowDiff')}
        </Button>
        <Button variant="secondary" size="sm" scene={portalScene} disabled={uploading} onClick={acceptLatest}>{t('conflictLoadLatest')}</Button>
      </div> : <div className="customer-portal-detail__conflict-actions">
        <span className="customer-portal-detail__hint" role="status">{t('conflictLoadingLatest')}</span>
        <Button variant="ghost" size="sm" scene={portalScene} onClick={actions.reload}><RotateCw size={13} aria-hidden="true" />{t('reloadBtn')}</Button>
      </div>}
      {showDiff && versionDrift && <div className="customer-portal-detail__diff">
        {diffKeys.length === 0 ? <p className="customer-portal-detail__hint">{t('conflictSameHint')}</p>
          : <ul>
            {diffKeys.map(key => {
              const choice = choices[key] ?? (sameField(key, fields, baseFields) ? 'theirs' : 'mine');
              return <li key={key}>
                <span className="customer-portal-detail__diff-label">{fieldLabels[key]}</span>
                <div className="customer-portal-detail__diff-values">
                  {(['mine', 'theirs'] as const).map(side => {
                    const values = side === 'mine' ? fields : latestFields;
                    const label = side === 'mine' ? t('conflictSideMine') : t('conflictSideTheirs');
                    return <div key={side} data-side={side} data-chosen={choice === side || undefined}>
                      <small>{label}</small>
                      <span>{key === 'priority' ? formatPriorityOption(values.priority) : displayField(key, values, locale)}</span>
                      {key === 'demandImages' && <PortalDemandImages images={values.demandImages}
                        labelPrefix={t('conflictSideImagesPrefix', { side: label })} signedUrls={actions.signedUrls} failedPaths={actions.failedImagePaths}
                        onImageError={actions.onImageError} onRetry={actions.onRetryImage}
                        onPreview={index => actions.onOpenPreview(`${task.itemName} · ${label}`, demandPreviewItems(values.demandImages, locale), index)} />}
                    </div>;
                  })}
                </div>
                <SegmentedControl<Choice> aria-label={t('conflictChooseAria', { field: fieldLabels[key] })} size="sm" scene={portalScene} value={choice}
                  onValueChange={value => setChoices(previous => ({ ...previous, [key]: value }))}>
                  <SegmentedControlItem value="mine">{t('conflictKeepMine')}</SegmentedControlItem>
                  <SegmentedControlItem value="theirs">{t('conflictKeepTheirs')}</SegmentedControlItem>
                </SegmentedControl>
              </li>;
            })}
          </ul>}
        <Button variant="primary" size="sm" scene={portalScene} disabled={uploading} onClick={applyChoices}>{t('conflictApplyBtn')}</Button>
      </div>}
    </section>}
    {hasHiddenField && <p className="customer-portal-detail__hint" role="status">
      {t('hiddenFieldsHint')}
    </p>}
    <div className="customer-portal-detail__field">
      <div className="customer-portal-detail__field-head">
        <label htmlFor={`${formId}-item-name`}>{fieldLabels.itemName}<span className="customer-portal-detail__req" aria-hidden="true">*</span></label>
        {productQuickPresets.length > 0 && (
          <ProductQuickPresetBar
            value={fields.itemName}
            presets={productQuickPresets}
            onChange={value => update('itemName', value)}
            disabled={busy}
            canManage={false}
            scene={portalScene}
            compact={portalScene === 'crisp'}
            maxLength={300}
          />
        )}
      </div>
      <BoothProductNameCombobox
        id={`${formId}-item-name`}
        value={fields.itemName}
        products={existingProducts}
        hideReferencePrice={!showRef}
        placeholder={t('productNamePlaceholder')}
        maxLength={300}
        required
        disabled={busy}
        onChange={value => update('itemName', value)}
        onSelectProduct={product => {
          setFields(previous => ({
            ...previous,
            itemName: product.name,
            ...(showRef && product.referenceUnitPriceMinor != null ? { reference: String(product.referenceUnitPriceMinor) } : {}),
          }));
          setError('');
        }}
      />
    </div>
    <PortalPricingBlock refMode={fieldPolicy.referenceUnitPriceMinor} maxMode={fieldPolicy.maxUnitPriceMinor}
      quantityValue={fields.quantity} onQuantityChange={value => update('quantity', value)}
      refValue={fields.reference} onRefChange={value => update('reference', value)}
      maxValue={fields.max} onMaxChange={value => update('max', value)}
      capWarning={capWarning} optionalPlaceholder={t('displayUnfilled')} />
    {capWarning && <p className="customer-portal-detail__warn" role="status">{t('capLowerWarning')}</p>}
    {showPriority && <fieldset className="customer-portal-detail__radio-group">
      <legend>
        {fieldLabels.priority}
        {fieldPolicy.priority === 'required' && <span className="customer-portal-detail__req" aria-hidden="true">*</span>}
      </legend>
      <div className="customer-portal-detail__radio-options" data-count={allowedPriorities.length}>
        {allowedPriorities.map(value => {
          const resolved = priorityDisplay.resolveTier(value, { mode: priorityMode, locale });
          return <label key={value} title={formatPriorityOption(value)} data-tier={value} data-tone={resolved.tone}
            data-checked={fields.priority === value || undefined}>
            <input type="radio" name={`${formId}-priority`} value={value} checked={fields.priority === value}
              onChange={() => update('priority', value)} />
            <span>{shortPriorityLabels ? portalPriorityShortLabel(value, locale) : formatPriorityOption(value)}</span>
          </label>;
        })}
      </div>
      {legacyPriority && <p className="customer-portal-detail__hint" role="status">
        {t('legacyPriorityHint', { label: formatPriorityOption(legacyPriority) })}
      </p>}
    </fieldset>}
    <PortalDemandImageField idPrefix={formId} showNote={showNote} noteRequired={fieldPolicy.note === 'required'}
      noteValue={fields.note} onNoteChange={value => update('note', value)}
      notePlaceholder={fieldPolicy.note === 'required' ? t('notePlaceholderRequired') : t('notePlaceholderEdit')}
      images={fields.demandImages} onImagesChange={updater => {
        setFields(prev => ({ ...prev, demandImages: updater(prev.demandImages) }));
        setError('');
      }}
      draft={draft} scope={{ mode: 'edit', taskId: base.taskId }} upload={actions.uploadDemandImage}
      discard={actions.discardDemandImages} reportError={actions.reportError} signedUrls={actions.signedUrls}
      failedPaths={actions.failedImagePaths} onImageError={actions.onImageError} onRetry={actions.onRetryImage}
      onPreview={index => actions.onOpenPreview(task.itemName, demandPreviewItems(fields.demandImages, locale), index)}
      onUploadingChange={setUploading} disabled={busy} />
    {error && <p className="customer-portal-detail__error" role="alert">{error}</p>}
    <div className="customer-portal-detail__actions">
      <Button variant="ghost" size="md" scene={portalScene} disabled={!dirty || busy || uploading} onClick={acceptLatest}>{t('revertBtn')}</Button>
      <Button type="submit" variant="primary" size="md" scene={portalScene} loading={busy} disabled={!dirty || busy || uploading || conflict}>
        {busy ? t('savingBtn') : t('saveChangesBtn')}
      </Button>
    </div>
  </form>;
}

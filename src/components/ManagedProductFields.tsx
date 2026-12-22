import { ImageHdToggle } from './ImageHdToggle.tsx';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ImagePlus, Plus, Trash2 } from 'lucide-react';
import type { BoothManagementItem } from '../lib/booth-management.ts';
import type { BoothExistingProduct } from '../lib/booth-product-catalog.ts';
import type { CloudDemandTask, FieldDemandImage } from '../lib/cloud-demand.ts';
import { taskProductImages } from '../lib/field-task-images.ts';
import { checkDemandImageInput, precompressDemandImage } from '../lib/field-task-location.ts';
import { imageInputEvents } from '../lib/image-input-events.ts';
import type { ManagedTask, TaskManagementScope } from '../lib/task-management.ts';
import type { SupportedLocale } from '../i18n/index.ts';
import { getTasksTranslator, useTasksMessages } from '../i18n/tasks.ts';
import BoothProductNameCombobox from './BoothProductNameCombobox.tsx';
import { fieldInteger } from './FieldPurchaseEditor.tsx';
import { FieldDemandGallery } from './FieldTaskLocationEditor.tsx';
import ProductQuickPresetBar from './ProductQuickPresetBar.tsx';
import ProductQuickPresetDialog from './ProductQuickPresetDialog.tsx';
import { useTeamProductQuickPresets } from './useTeamProductQuickPresets.ts';
import './managed-product-fields.css';

export type ManagementPicture = string | File;
export type ManagedProductValues = {
  itemName: string;
  quantity: string;
  referencePrice: string;
  maxPrice: string;
  productImagesHd?: boolean;
  productImages: ManagementPicture[];
};

export const managementImageTypes = 'image/jpeg,image/png,image/webp,image/heic,image/heif';
export const managementImageValue = (image: FieldDemandImage) => image.path || image.url;

export function sameManagementPictures(a: readonly ManagementPicture[], b: readonly ManagementPicture[]) {
  return a.length === b.length && a.every((image, index) => image === b[index]);
}

export function managedProductLocked({ state }: ManagedTask) {
  return Boolean(state.purchase || state.executionStatus === 'done' || state.settlementFrozen || state.settlementLocationLocked);
}

export function managedProductValues(row: CloudDemandTask): ManagedProductValues {
  return {
    itemName: row.itemName,
    quantity: String(row.quantityRequested),
    referencePrice: row.referenceUnitPriceMinor?.toString() ?? '',
    maxPrice: row.maxUnitPriceMinor?.toString() ?? '',
    productImages: taskProductImages(row).map(managementImageValue),
  };
}

function price(value: string, label: string, t: ReturnType<typeof getTasksTranslator>) {
  if (!value.trim()) return null;
  const parsed = fieldInteger(value);
  if (parsed === null) throw new Error(t('mpfInvalidField', { label }));
  return parsed;
}

export function managedProductChanges(
  row: CloudDemandTask,
  before: ManagedProductValues,
  values: ManagedProductValues,
  requireTaskProducts = true,
  locale: SupportedLocale = 'zh-CN',
) {
  const t = getTasksTranslator(locale);
  const patch: Partial<Pick<BoothManagementItem, 'itemName' | 'quantityRequested' | 'referenceUnitPriceMinor' | 'maxUnitPriceMinor' | 'productImages' | 'productImagesHd'>> = {};
  if (values.itemName.trim() !== before.itemName.trim()) {
    if (requireTaskProducts && !values.itemName.trim()) throw new Error(t('mpfEnterProductName'));
    patch.itemName = values.itemName.trim();
  }
  if (values.quantity !== before.quantity) {
    const quantity = fieldInteger(values.quantity, 1_000_000);
    if (quantity === null || quantity < 1) throw new Error(t('mpfQtyRangeError'));
    if (quantity !== row.quantityRequested) patch.quantityRequested = quantity;
  }
  if (values.referencePrice !== before.referencePrice) {
    const value = price(values.referencePrice, t('commonReferenceUnitPrice'), t);
    if (value !== row.referenceUnitPriceMinor) patch.referenceUnitPriceMinor = value;
  }
  if (values.maxPrice !== before.maxPrice) {
    const value = price(values.maxPrice, t('commonMaxUnitPrice'), t);
    if (value !== row.maxUnitPriceMinor) patch.maxUnitPriceMinor = value;
  }
  if (!sameManagementPictures(values.productImages, before.productImages)) {
    patch.productImages = values.productImages;
    if (values.productImagesHd) patch.productImagesHd = true;
  }
  return patch;
}

export function useManagementPictures({ value, label, disabled, hd, countImages, onChange }: {
  value: readonly ManagementPicture[];
  label: string;
  disabled: boolean;
  hd?: boolean;
  countImages?: (value: readonly ManagementPicture[]) => number;
  onChange: (value: ManagementPicture[]) => void;
}) {
  const { t } = useTasksMessages();
  const [error, setError] = useState('');

  function add(files: readonly File[]) {
    if (disabled || !files.length) return;
    try {
      const count = countImages?.(value) ?? value.length;
      if (count + files.length > 10) throw new Error(t('mpfMaxImagesPerField', { label }));
      files.forEach(checkDemandImageInput);
      files.forEach(file => { void precompressDemandImage(file, { hd }); });
      onChange([...value, ...files]);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('mpfAddImageError'));
    }
  }

  function remove(index: number) {
    if (disabled) return;
    onChange(value.filter((_, position) => position !== index));
    setError('');
  }

  return { add, remove, error };
}

function PendingImage({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const path = URL.createObjectURL(file);
    setUrl(path);
    setFailed(false);
    return () => URL.revokeObjectURL(path);
  }, [file]);
  return url && !failed ? <img src={url} alt="" onError={() => setFailed(true)} /> : null;
}

export function ManagementPicturePreviews({ scope, original, value, label, disabled, onRemove, hd, onHdChange }: {
  scope: TaskManagementScope;
  original: readonly FieldDemandImage[];
  value: readonly ManagementPicture[];
  label: string;
  disabled: boolean;
  hd?: boolean;
  onHdChange?: (hd: boolean) => void;
  onRemove: (index: number) => void;
}) {
  const { t } = useTasksMessages();
  if (!value.length) return null;
  const hasLocal = value.some(image => typeof image !== 'string');
  const retained = original.filter(image => value.includes(managementImageValue(image)));
  return <div className="management-picture-previews">
    {retained.length > 0 && <FieldDemandGallery {...scope} images={retained} label={label} />}
    {(!disabled || hasLocal) && <ul>{value.map((image, index) => {
      const name = typeof image === 'string' ? `${label} ${index + 1}` : image.name || `${label} ${index + 1}`;
      return <li key={`${name}-${index}`}>
        {typeof image !== 'string' && <PendingImage file={image} />}
        <span>{name}</span>
        <button type="button" className="task-entry-icon" aria-label={t('mpfRemoveItemAria', { name })} disabled={disabled} onClick={() => onRemove(index)}>
          <Trash2 size={14} />
        </button>
      </li>;
    })}{onHdChange && hasLocal &&
      <li className="management-picture-previews__toggle"><ImageHdToggle scene="crisp" pressed={Boolean(hd)} disabled={disabled} onPressedChange={onHdChange} /></li>}</ul>}
  </div>;
}

export function CustomerOrderNoteField({ scope, original, note, noteImages, noteImagesHd, disabled, countImages, onChange }: {
  scope: TaskManagementScope;
  original: readonly FieldDemandImage[];
  note: string;
  noteImages: ManagementPicture[];
  noteImagesHd?: boolean;
  disabled: boolean;
  countImages?: (value: readonly ManagementPicture[]) => number;
  onChange: (values: Partial<{ note: string; noteImages: ManagementPicture[]; noteImagesHd: boolean }>) => void;
}) {
  const { t } = useTasksMessages();
  const noteId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const pictures = useManagementPictures({
    value: noteImages,
    label: t('mpfOrderNoteImagesLabel'),
    disabled,
    hd: noteImagesHd,
    countImages,
    onChange: nextImages => onChange({ noteImages: nextImages }),
  });
  const [noteDragOver, setNoteDragOver] = useState(false);
  return <div className="booth-edit-note" {...imageInputEvents(pictures.add, disabled, { onDragStateChange: setNoteDragOver })}>
    <label htmlFor={noteId}>{t('teCustomerOrderNote')}</label>
    <div className="booth-edit-note-input" data-drag-over={noteDragOver ? '' : undefined}>
      <textarea
        id={noteId}
        rows={2}
        maxLength={2000}
        value={note}
        disabled={disabled}
        placeholder={disabled ? undefined : t('teOrderNotePlaceholder')}
        onChange={event => onChange({ note: event.currentTarget.value })}
      />
      {!disabled && <>
        <button
          type="button"
          className="booth-edit-note-upload"
          aria-label={t('teUploadOrderNoteImage')}
          title={t('teUploadOrderNoteImage')}
          onClick={() => fileInput.current?.click()}
        >
          <ImagePlus size={15} aria-hidden="true" />
        </button>
        <input
          ref={fileInput}
          type="file"
          accept={managementImageTypes}
          multiple
          hidden
          disabled={disabled}
          onChange={event => {
            pictures.add(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = '';
          }}
        />
      </>}
    </div>
    <ManagementPicturePreviews scope={scope} original={original} value={noteImages} label={t('mpfOrderNoteImagesLabel')}
      hd={noteImagesHd} onHdChange={nextHd => {
        for (const image of noteImages) if (typeof image !== 'string') void precompressDemandImage(image, { hd: nextHd });
        onChange({ noteImagesHd: nextHd });
      }}
      disabled={disabled} onRemove={pictures.remove} />
    {pictures.error && <p className="field-error" role="alert">{pictures.error}</p>}
  </div>;
}

export default function ManagedProductFields({ requireTaskProducts = true, scope, row, value, disabled, lockDemand, onAddProduct, autoFocus, existingProducts, onChange }: {
  requireTaskProducts?: boolean;
  scope: TaskManagementScope;
  row: CloudDemandTask;
  value: ManagedProductValues;
  disabled: boolean;
  lockDemand: boolean;
  autoFocus?: boolean;
  onAddProduct?: () => void;
  existingProducts?: readonly BoothExistingProduct[];
  onChange: (values: Partial<ManagedProductValues>) => void;
}) {
  const { t } = useTasksMessages();
  const nameId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const maxInput = useRef<HTMLInputElement>(null);
  const fieldDisabled = disabled || lockDemand;
  const hasMaxValue = Boolean(value.maxPrice.trim());
  const lockedWithoutCap = fieldDisabled && !hasMaxValue;
  const [capOpen, setCapOpen] = useState(hasMaxValue);
  // Auto-expand when the field becomes locked-with-cap (read-only must show the stored cap).
  useEffect(() => { if (fieldDisabled && hasMaxValue && !capOpen) setCapOpen(true); }, [fieldDisabled, hasMaxValue, capOpen]);
  function toggleCap() {
    const next = !capOpen;
    setCapOpen(next);
    if (next) window.requestAnimationFrame(() => maxInput.current?.focus({ preventScroll: true }));
  }
  const pictures = useManagementPictures({ value: value.productImages, label: t('mpfProductImagesLabel'), disabled, hd: value.productImagesHd,
    onChange: productImages => onChange({ productImages }) });
  const [nameDragOver, setNameDragOver] = useState(false);
  const [presetDialogOpen, setPresetDialogOpen] = useState(false);
  const presetScope = useMemo(
    () => (scope?.client ? { client: scope.client, teamId: scope.teamId, eventId: scope.eventId, userId: scope.userId } : null),
    [scope?.client, scope?.teamId, scope?.eventId, scope?.userId],
  );
  const quickPresets = useTeamProductQuickPresets(presetScope);

  return <div className="managed-product-fields">
    <div className="managed-product-name-label">
      <label htmlFor={nameId}>{t('mpfProductNameLabel')}</label>
      {!lockDemand && (
        <ProductQuickPresetBar
          value={value.itemName}
          presets={quickPresets.presets}
          onChange={itemName => onChange({ itemName })}
          disabled={disabled}
          canManage={quickPresets.canManage}
          onOpenManage={quickPresets.canManage ? () => setPresetDialogOpen(true) : undefined}
          scene="crisp"
          compact
          maxLength={300}
        />
      )}
    </div>
    <BoothProductNameCombobox
      id={nameId}
      autoFocus={autoFocus}
      value={value.itemName}
      products={existingProducts ?? []}
      placeholder={!requireTaskProducts || !row.itemName.trim() ? t('mpfPureBoothPlaceholder') : disabled ? t('mpfEnterProductPlaceholder') : t('teMcProductNamePlaceholder')}
      maxLength={300}
      disabled={disabled}
      readOnly={lockDemand}
      endAdornment={disabled ? undefined : <button type="button" className="managed-product-upload-btn"
        aria-label={t('mpfUploadProductImg')} title={t('mpfUploadProductImgTitle')}
        onMouseDown={event => event.preventDefault()}
        onPointerDown={event => event.preventDefault()}
        onClick={() => fileInput.current?.click()}><ImagePlus size={15} aria-hidden="true" /></button>}
      dragOver={nameDragOver}
      {...imageInputEvents(pictures.add, disabled, { onDragStateChange: setNameDragOver })}
      onChange={itemName => onChange({ itemName })}
      onSelectProduct={product => onChange({ itemName: product.name,
        ...(product.referenceUnitPriceMinor != null ? { referencePrice: String(product.referenceUnitPriceMinor) } : {}) })}
    />
    <input ref={fileInput} type="file" accept={managementImageTypes} hidden multiple disabled={disabled} onChange={event => {
      pictures.add(Array.from(event.currentTarget.files ?? []));
      event.currentTarget.value = '';
    }} />
    <ManagementPicturePreviews scope={scope} original={taskProductImages(row)} value={value.productImages} label={t('mpfProductImagesLabel')}
      hd={value.productImagesHd} onHdChange={nextHd => {
        for (const image of value.productImages) if (typeof image !== 'string') void precompressDemandImage(image, { hd: nextHd });
        onChange({ productImagesHd: nextHd });
      }}
      disabled={disabled} onRemove={pictures.remove} />
    {pictures.error && <p className="field-error" role="alert">{pictures.error}</p>}
    <div className="managed-product-pricing">
      <div className="managed-product-pricing__row">
        <label className="managed-product-pricing__field">
          <span>{t('commonReferenceUnitPriceYen')}</span>
          <div className="managed-product-pricing__price-input">
            <input inputMode="numeric" value={value.referencePrice} maxLength={20} placeholder={t('commonOptionalBlank')} disabled={fieldDisabled}
              onChange={event => onChange({ referencePrice: event.target.value })} />
            {!lockedWithoutCap && <button type="button" className="managed-product-pricing__cap-toggle"
              aria-expanded={capOpen} data-open={capOpen || undefined}
              aria-label={capOpen ? t('mpfCollapseMaxPrice') : t('mpfAddMaxPrice')}
              disabled={fieldDisabled && !hasMaxValue}
              onClick={toggleCap}><Plus size={13} aria-hidden="true" /></button>}
          </div>
        </label>
        <label className="managed-product-pricing__field">
          <span>{t('commonQuantityRequested')}</span>
          <input inputMode="numeric" value={value.quantity} maxLength={10} disabled={fieldDisabled}
            onChange={event => onChange({ quantity: event.target.value })} />
        </label>
      </div>
      {onAddProduct && !fieldDisabled && <button type="button" className="task-entry-add-product"
        aria-label={t('mpfContinueAddProduct')} title={t('mpfContinueAddProduct')} onClick={onAddProduct}><Plus size={15} aria-hidden="true" /></button>}
      {!lockedWithoutCap && <div className="managed-product-pricing__expand" data-open={capOpen || undefined} aria-hidden={!capOpen}>
        <div>
          <label className="managed-product-pricing__field">
            <span>{t('commonMaxUnitPriceYen')}</span>
            <input ref={maxInput} inputMode="numeric" value={value.maxPrice} maxLength={20} placeholder={t('commonOptionalBlank')}
              disabled={fieldDisabled} tabIndex={capOpen ? undefined : -1}
              onChange={event => onChange({ maxPrice: event.target.value })} />
          </label>
        </div>
      </div>}
    </div>
    {!lockDemand && quickPresets.canManage && (
      <ProductQuickPresetDialog
        open={presetDialogOpen}
        onOpenChange={setPresetDialogOpen}
        presets={quickPresets.presets}
        revision={quickPresets.revision}
        onSave={(drafts, opId) => quickPresets.save(drafts, opId)}
        onReload={quickPresets.reload}
        scene="crisp"
      />
    )}
  </div>;
}

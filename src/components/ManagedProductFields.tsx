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

function price(value: string, label: string) {
  if (!value.trim()) return null;
  const parsed = fieldInteger(value);
  if (parsed === null) throw new Error(`请输入有效的${label}。`);
  return parsed;
}

export function managedProductChanges(row: CloudDemandTask, before: ManagedProductValues, values: ManagedProductValues, requireTaskProducts = true) {
  const patch: Partial<Pick<BoothManagementItem, 'itemName' | 'quantityRequested' | 'referenceUnitPriceMinor' | 'maxUnitPriceMinor' | 'productImages' | 'productImagesHd'>> = {};
  if (values.itemName.trim() !== before.itemName.trim()) {
    if (requireTaskProducts && !values.itemName.trim()) throw new Error('请输入商品名称。');
    patch.itemName = values.itemName.trim();
  }
  if (values.quantity !== before.quantity) {
    const quantity = fieldInteger(values.quantity, 1_000_000);
    if (quantity === null || quantity < 1) throw new Error('需求数量须为 1 到 100 万之间的整数。');
    if (quantity !== row.quantityRequested) patch.quantityRequested = quantity;
  }
  if (values.referencePrice !== before.referencePrice) {
    const value = price(values.referencePrice, '参考单价');
    if (value !== row.referenceUnitPriceMinor) patch.referenceUnitPriceMinor = value;
  }
  if (values.maxPrice !== before.maxPrice) {
    const value = price(values.maxPrice, '单价上限');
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
  const [error, setError] = useState('');

  function add(files: readonly File[]) {
    if (disabled || !files.length) return;
    try {
      const count = countImages?.(value) ?? value.length;
      if (count + files.length > 10) throw new Error(`${label}最多上传 10 张。`);
      files.forEach(checkDemandImageInput);
      files.forEach(file => { void precompressDemandImage(file, { hd }); });
      onChange([...value, ...files]);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法添加图片。');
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
        <button type="button" className="task-entry-icon" aria-label={`移除 ${name}`} disabled={disabled} onClick={() => onRemove(index)}>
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
  const noteId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const pictures = useManagementPictures({
    value: noteImages,
    label: '订单备注图',
    disabled,
    hd: noteImagesHd,
    countImages,
    onChange: nextImages => onChange({ noteImages: nextImages }),
  });
  const [noteDragOver, setNoteDragOver] = useState(false);
  return <div className="booth-edit-note" {...imageInputEvents(pictures.add, disabled, { onDragStateChange: setNoteDragOver })}>
    <label htmlFor={noteId}>客户订单备注</label>
    <div className="booth-edit-note-input" data-drag-over={noteDragOver ? '' : undefined}>
      <textarea
        id={noteId}
        rows={2}
        maxLength={2000}
        value={note}
        disabled={disabled}
        placeholder={disabled ? undefined : '粘贴或拖入的图片会加入订单备注图'}
        onChange={event => onChange({ note: event.currentTarget.value })}
      />
      {!disabled && <>
        <button
          type="button"
          className="booth-edit-note-upload"
          aria-label="上传订单备注图"
          title="上传订单备注图"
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
    <ManagementPicturePreviews scope={scope} original={original} value={noteImages} label="订单备注图"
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
  const pictures = useManagementPictures({ value: value.productImages, label: '商品图', disabled, hd: value.productImagesHd,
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
      <label htmlFor={nameId}>商品名称</label>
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
      placeholder={!requireTaskProducts || !row.itemName.trim() ? '纯摊位任务（商品名可留空）' : disabled ? '输入商品名' : '输入商品名，可粘贴或拖入商品图'}
      maxLength={300}
      disabled={disabled}
      readOnly={lockDemand}
      endAdornment={disabled ? undefined : <button type="button" className="managed-product-upload-btn"
        aria-label="上传商品图" title="上传商品图，也可在商品名称中粘贴或拖入图片"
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
    <ManagementPicturePreviews scope={scope} original={taskProductImages(row)} value={value.productImages} label="商品图"
      hd={value.productImagesHd} onHdChange={nextHd => {
        for (const image of value.productImages) if (typeof image !== 'string') void precompressDemandImage(image, { hd: nextHd });
        onChange({ productImagesHd: nextHd });
      }}
      disabled={disabled} onRemove={pictures.remove} />
    {pictures.error && <p className="field-error" role="alert">{pictures.error}</p>}
    <div className="managed-product-pricing">
      <div className="managed-product-pricing__row">
        <label className="managed-product-pricing__field">
          <span>参考单价（日元）</span>
          <div className="managed-product-pricing__price-input">
            <input inputMode="numeric" value={value.referencePrice} maxLength={20} placeholder="可留空" disabled={fieldDisabled}
              onChange={event => onChange({ referencePrice: event.target.value })} />
            {!lockedWithoutCap && <button type="button" className="managed-product-pricing__cap-toggle"
              aria-expanded={capOpen} data-open={capOpen || undefined}
              aria-label={capOpen ? '收起单价上限' : '添加单价上限'}
              disabled={fieldDisabled && !hasMaxValue}
              onClick={toggleCap}><Plus size={13} aria-hidden="true" /></button>}
          </div>
        </label>
        <label className="managed-product-pricing__field">
          <span>需求数量</span>
          <input inputMode="numeric" value={value.quantity} maxLength={10} disabled={fieldDisabled}
            onChange={event => onChange({ quantity: event.target.value })} />
        </label>
      </div>
      {onAddProduct && !fieldDisabled && <button type="button" className="task-entry-add-product"
        aria-label="为当前客户继续添加商品" title="为当前客户继续添加商品" onClick={onAddProduct}><Plus size={15} aria-hidden="true" /></button>}
      {!lockedWithoutCap && <div className="managed-product-pricing__expand" data-open={capOpen || undefined} aria-hidden={!capOpen}>
        <div>
          <label className="managed-product-pricing__field">
            <span>单价上限（日元）</span>
            <input ref={maxInput} inputMode="numeric" value={value.maxPrice} maxLength={20} placeholder="可留空"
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

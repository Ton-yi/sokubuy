import { useEffect, useState, type KeyboardEvent } from 'react';
import { Plus, X } from 'lucide-react';
import type { AppearanceScene } from '../../lib/appearance.ts';
import type { BoothExistingProduct } from '../../lib/booth-product-catalog.ts';
import type { imageInputEvents } from '../../lib/image-input-events.ts';
import type { CustomerProductSelection, SharedBoothProduct } from '../../lib/task-entry-multi-customer.ts';
import type { ProductQuickPreset as TeamProductQuickPreset } from '../../lib/team-product-quick-presets.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';
import BoothProductNameCombobox from '../BoothProductNameCombobox.tsx';
import ProductQuickPresetBar from '../ProductQuickPresetBar.tsx';
import { ImageHdToggle } from '../ImageHdToggle.tsx';
import { DraftImages, InlineImageUpload } from './DraftImageStrip.tsx';

export type MultiCustomerProductCardProps = {
  product: SharedBoothProduct;
  index: number;
  totalCount: number;
  notesId: string;
  multiCustomer: boolean;
  checked: boolean;
  quantity: string;
  cap: string;
  selectedCustomerCount: number;
  requireDeleteConfirm: boolean;
  canRemove: boolean;
  capOpen: boolean;
  fieldsDisabled: boolean;
  sharedFieldsDisabled?: boolean;
  productImagesDisabled: boolean;
  dragOver: boolean;
  boothExistingProducts: readonly BoothExistingProduct[];
  quickPresets: readonly TeamProductQuickPreset[];
  canManagePresets: boolean;
  scene?: AppearanceScene;
  inSheet?: boolean;
  onToggleChecked?: (checked: boolean) => void;
  onUpdateProduct: (changes: Partial<Omit<SharedBoothProduct, 'id'>>) => void;
  onUpdateSelection: (changes: Partial<Pick<CustomerProductSelection, 'quantity' | 'cap'>>) => void;
  onToggleCapOpen: (open: boolean) => void;
  onRemoveProduct: () => void;
  onAddProductImages: (files: File[]) => void;
  onRemoveProductImage: (imageId: number) => void;
  onToggleProductImagesHd: (hd: boolean) => void;
  onOpenManagePresets?: () => void;
  productImageEvents: ReturnType<typeof imageInputEvents>;
};

/**
 * 单个共享商品卡片。
 * - 单客户：与原有录入卡片 DOM、文案完全一致。
 * - 多客户：左上角勾选当前客户是否需要此商品；名称、单价、商品图为全员共用，数量与上限按当前客户分别填写。
 */
export function MultiCustomerProductCard({
  product,
  index,
  totalCount,
  notesId,
  multiCustomer,
  checked,
  quantity,
  cap,
  selectedCustomerCount,
  requireDeleteConfirm,
  canRemove,
  capOpen,
  fieldsDisabled,
  sharedFieldsDisabled,
  productImagesDisabled,
  dragOver,
  boothExistingProducts,
  quickPresets,
  canManagePresets,
  scene = 'crisp',
  inSheet = false,
  onToggleChecked,
  onUpdateProduct,
  onUpdateSelection,
  onToggleCapOpen,
  onRemoveProduct,
  onAddProductImages,
  onRemoveProductImage,
  onToggleProductImagesHd,
  onOpenManagePresets,
  productImageEvents,
}: MultiCustomerProductCardProps) {
  const { t } = useTasksMessages();
  const nameId = `${notesId}-product-${product.id}`;
  const checkId = `${nameId}-check`;
  const priceId = `${nameId}-price`;
  const capId = `${nameId}-cap`;
  const capPanelId = `${nameId}-cap-panel`;
  const titleText = totalCount === 1 ? t('teMcProductLabel') : t('teMcProductIndexed', { index: index + 1 });
  const needsConfirm = multiCustomer && requireDeleteConfirm;
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    if (!needsConfirm) setConfirmingDelete(false);
  }, [needsConfirm]);

  // 多客户下未勾选时，本客户的数量／上限不生效，暂不允许编辑。
  const sharedDisabled = sharedFieldsDisabled ?? fieldsDisabled;
  const selectionDisabled = fieldsDisabled || (multiCustomer && !checked);
  const capLabel = !capOpen ? t('teMcSetMaxPrice') : cap.trim() ? t('teMcClearCollapseMaxPrice') : t('teMcCollapseMaxPrice');

  const handleRemoveClick = () => {
    if (needsConfirm) {
      setConfirmingDelete(true);
      return;
    }
    onRemoveProduct();
  };

  const confirmRemove = () => {
    setConfirmingDelete(false);
    onRemoveProduct();
  };

  const handleConfirmKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    setConfirmingDelete(false);
  };

  const toggleCap = () => {
    if (capOpen) {
      if (cap) onUpdateSelection({ cap: '' });
      onToggleCapOpen(false);
    } else {
      onToggleCapOpen(true);
      requestAnimationFrame(() => document.getElementById(capId)?.focus());
    }
  };

  const titleLabel = <label htmlFor={multiCustomer ? checkId : nameId}>{titleText}</label>;

  return (
    <section
      className="task-entry-product"
      aria-label={t('teMcProductIndexed', { index: index + 1 })}
      data-multi={multiCustomer ? '' : undefined}
      data-unchecked={multiCustomer && !checked ? '' : undefined}
      data-confirming={multiCustomer && confirmingDelete ? '' : undefined}
    >
      <div className="task-entry-product-title">
        {multiCustomer ? (
          <span className="mc-product-lead">
            <label className="mc-product-check" title={checked ? t('teMcCustomerChecked') : t('teMcCustomerUnchecked')}>
              <input
                id={checkId}
                type="checkbox"
                checked={checked}
                disabled={fieldsDisabled}
                aria-label={t('teMcCustomerCheckAria', { title: titleText })}
                onChange={event => onToggleChecked?.(event.currentTarget.checked)}
              />
            </label>
            {titleLabel}
            {selectedCustomerCount >= 2 && (
              <span className="mc-product-shared-pill ui-num" title={t('teMcCheckedCountTitle')}>
                {t('teMcCheckedCountBadge', { count: selectedCustomerCount })}
              </span>
            )}
          </span>
        ) : titleLabel}
        <span className="task-entry-product-title-actions">
          <ProductQuickPresetBar
            value={product.name}
            presets={quickPresets}
            onChange={name => onUpdateProduct({ name })}
            disabled={sharedDisabled}
            canManage={canManagePresets}
            onOpenManage={canManagePresets ? onOpenManagePresets : undefined}
            scene={scene}
            compact={!inSheet}
            maxLength={300}
          />
          {canRemove && (
            <button
              type="button"
              className="task-entry-icon task-entry-remove-product"
              aria-label={t('teMcRemoveProductAria', { index: index + 1 })}
              title={t('teMcRemoveProductTitle')}
              aria-expanded={needsConfirm ? confirmingDelete : undefined}
              disabled={fieldsDisabled}
              onClick={handleRemoveClick}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </span>
      </div>
      {needsConfirm && confirmingDelete && (
        <div className="mc-product-delete-confirm" role="alert" onKeyDown={handleConfirmKeyDown}>
          <p className="mc-product-delete-confirm__text">
            {t('teMcRemoveConfirmMsg', { count: selectedCustomerCount })}
          </p>
          <span className="mc-product-delete-confirm__actions">
            <button type="button" className="mc-product-delete-confirm__cancel" onClick={() => setConfirmingDelete(false)}>
              {t('commonCancel')}
            </button>
            <button type="button" className="mc-product-delete-confirm__danger" disabled={fieldsDisabled} onClick={confirmRemove}>
              {t('teMcConfirmRemove')}
            </button>
          </span>
        </div>
      )}
      <BoothProductNameCombobox
        id={nameId}
        value={product.name}
        products={boothExistingProducts}
        placeholder={t('teMcProductNamePlaceholder')}
        maxLength={300}
        disabled={sharedDisabled}
        onChange={name => onUpdateProduct({ name })}
        onSelectProduct={item => onUpdateProduct({
          name: item.name,
          ...(item.referenceUnitPriceMinor != null ? { price: String(item.referenceUnitPriceMinor) } : {}),
        })}
        endAdornment={productImagesDisabled || sharedDisabled ? undefined
          : <InlineImageUpload label={t('teMcUploadProductImgAria', { index: index + 1 })} onFiles={onAddProductImages} />}
        dragOver={dragOver}
        onPaste={productImageEvents.onPaste}
        onDragEnter={productImageEvents.onDragEnter}
        onDragOver={productImageEvents.onDragOver}
        onDragLeave={productImageEvents.onDragLeave}
        onDrop={productImageEvents.onDrop}
      />
      <DraftImages images={product.productImages} label={t('teMcPendingProductImgAria')} disabled={sharedDisabled} onRemove={onRemoveProductImage}>
        <ImageHdToggle scene={scene} pressed={Boolean(product.productImagesHd)} disabled={sharedDisabled}
          onPressedChange={onToggleProductImagesHd} />
      </DraftImages>
      <div className="task-entry-pricing">
        <div className="task-entry-pricing-field">
          <label htmlFor={priceId}>{t('commonReferenceUnitPriceYen')}</label>
          <span className="task-entry-price-input">
            <input id={priceId} inputMode="numeric" value={product.price} maxLength={20} placeholder={t('commonOptionalBlank')} disabled={sharedDisabled}
              onChange={event => onUpdateProduct({ price: event.currentTarget.value })} />
            <button type="button" className="task-entry-cap-toggle" data-open={capOpen || undefined} disabled={selectionDisabled}
              aria-expanded={capOpen} aria-controls={capPanelId} aria-label={capLabel} title={capLabel}
              onMouseDown={event => event.preventDefault()} onClick={toggleCap}>
              <Plus size={14} aria-hidden="true" />
            </button>
          </span>
        </div>
        {multiCustomer ? (
          <label className="mc-product-field">
            <span className="mc-product-field__label">{t('commonQuantityRequested')}<em className="mc-product-scope"> {t('teMcPerCustomerSuffix')}</em></span>
            <input inputMode="numeric" value={quantity} maxLength={10} disabled={selectionDisabled}
              onChange={event => onUpdateSelection({ quantity: event.currentTarget.value })} />
          </label>
        ) : (
          <label>{t('commonQuantityRequested')}<input inputMode="numeric" value={quantity} maxLength={10} disabled={fieldsDisabled}
            onChange={event => onUpdateSelection({ quantity: event.currentTarget.value })} /></label>
        )}
      </div>
      <div className="task-entry-cap-expand" id={capPanelId} data-open={capOpen || undefined} inert={!capOpen}>
        <div className="task-entry-cap-expand__inner">
          {multiCustomer ? (
            <label className="mc-product-field">
              <span className="mc-product-field__label">{t('commonMaxUnitPriceYen')}<em className="mc-product-scope"> {t('teMcPerCustomerSuffix')}</em></span>
              <input id={capId} inputMode="numeric" maxLength={20} value={cap} placeholder={t('teMcMaxPricePlaceholder')} disabled={selectionDisabled}
                onChange={event => onUpdateSelection({ cap: event.currentTarget.value })} />
            </label>
          ) : (
            <label>{t('commonMaxUnitPriceYen')}<input id={capId} inputMode="numeric" maxLength={20} value={cap} placeholder={t('teMcMaxPricePlaceholder')} disabled={fieldsDisabled}
              onChange={event => onUpdateSelection({ cap: event.currentTarget.value })} /></label>
          )}
        </div>
      </div>
    </section>
  );
}

export default MultiCustomerProductCard;

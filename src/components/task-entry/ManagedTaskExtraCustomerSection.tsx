import { useId, useState, type RefObject } from 'react';
import { Plus } from 'lucide-react';
import type { DemandPriority, EventPriorityMode } from '../../domain/priority.ts';
import type { AppearanceScene } from '../../lib/appearance.ts';
import type { BoothExistingProduct } from '../../lib/booth-product-catalog.ts';
import { checkDemandImageInput, precompressDemandImage } from '../../lib/field-task-location.ts';
import { imageInputEvents } from '../../lib/image-input-events.ts';
import {
  getProductSelectedCustomerCount,
  MAX_SHARED_PRODUCTS,
  requiresSharedProductDeleteConfirm,
  type CustomerProductSelection,
  type EntryCustomerSlot,
  type MultiCustomerEntryState,
  type SharedBoothProduct,
} from '../../lib/task-entry-multi-customer.ts';
import { PRIMARY_PRODUCT_ID } from '../../lib/managed-task-multi-customer.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { ImageHdToggle } from '../ImageHdToggle.tsx';
import { TaskEntryCombobox } from '../TaskBoothInput.tsx';
import TaskPriorityPicker from '../TaskPriorityPicker.tsx';
import { DraftImages, ImagePicker } from './DraftImageStrip.tsx';
import { MultiCustomerProductCard } from './MultiCustomerProductCard.tsx';

type Props = {
  state: MultiCustomerEntryState;
  slot: EntryCustomerSlot;
  displayName: string;
  priorityMode: EventPriorityMode;
  requireTaskProducts: boolean;
  primaryProductLocked: boolean;
  primaryProductImageCount: number;
  disabled: boolean;
  canAddProduct: boolean;
  scene: AppearanceScene;
  inSheet: boolean;
  customerInputRef?: RefObject<HTMLInputElement | null>;
  customerSuggestions: readonly { key: string; label: string; tag?: string; tagTone?: 'team' | 'event' }[];
  customerIsNew: boolean;
  boothExistingProducts: readonly BoothExistingProduct[];
  openCaps: ReadonlySet<string>;
  onToggleCapOpen: (key: string, open: boolean) => void;
  onUpdateSlot: (patch: Partial<Omit<EntryCustomerSlot, 'id' | 'selections'>>) => void;
  onToggleProductChecked: (productId: number, checked: boolean) => void;
  onUpdateSelection: (productId: number, patch: Partial<Pick<CustomerProductSelection, 'quantity' | 'cap'>>) => void;
  onUpdateSharedProduct: (productId: number, patch: Partial<Omit<SharedBoothProduct, 'id'>>) => void;
  onAddSharedProductImages: (productId: number, files: File[]) => void;
  onRemoveSharedProductImage: (productId: number, imageId: number) => void;
  onToggleSharedProductImagesHd: (productId: number, hd: boolean) => void;
  onAddProduct: () => void;
  onRemoveProduct: (productId: number) => void;
  allocateImageId: () => number;
  onImageError: (message: string) => void;
};

const maxImagesPerField = 10;

export function ManagedTaskExtraCustomerSection({
  state,
  slot,
  displayName,
  priorityMode,
  requireTaskProducts,
  primaryProductLocked,
  primaryProductImageCount,
  disabled,
  canAddProduct,
  scene,
  inSheet,
  customerInputRef,
  customerSuggestions,
  customerIsNew,
  boothExistingProducts,
  openCaps,
  onToggleCapOpen,
  onUpdateSlot,
  onToggleProductChecked,
  onUpdateSelection,
  onUpdateSharedProduct,
  onAddSharedProductImages,
  onRemoveSharedProductImage,
  onToggleSharedProductImagesHd,
  onAddProduct,
  onRemoveProduct,
  allocateImageId,
  onImageError,
}: Props) {
  const { t } = useTasksMessages();
  const notesId = useId();
  const orderNoteId = useId();
  const [productDragId, setProductDragId] = useState<number | null>(null);
  const [orderNoteDrag, setOrderNoteDrag] = useState(false);

  const hasAnyChecked = state.products.some(p => slot.selections[p.id]?.checked);
  const showProductlessNotice = !requireTaskProducts && !hasAnyChecked;

  function addOrderNotePictures(files: File[]) {
    if (!files.length || disabled) return;
    const room = maxImagesPerField - slot.orderPictures.length;
    const accepted: { id: number; file: File }[] = [];
    let problem = '';
    for (const file of files) {
      if (accepted.length >= room) {
        problem = t('teExtraOrderImgLimit', { max: maxImagesPerField });
        break;
      }
      try {
        checkDemandImageInput(file);
        accepted.push({ id: allocateImageId(), file });
      } catch (cause) {
        problem = cause instanceof Error ? cause.message : t('teImgUnusable');
      }
    }
    if (accepted.length) {
      accepted.forEach(item => { void precompressDemandImage(item.file, { profile: 'default', hd: slot.orderNoteImagesHd }); });
      onUpdateSlot({ orderPictures: [...slot.orderPictures, ...accepted] });
    }
    if (problem) onImageError(problem);
  }

  const orderNoteEvents = imageInputEvents(
    addOrderNotePictures,
    disabled || slot.orderPictures.length >= maxImagesPerField,
    { onDragStateChange: setOrderNoteDrag },
  );

  return <>
    <div className="task-entry-customer task-management-item-editor-demand task-demand-pair-scope">
      <div className="task-demand-pair" data-priority-mode={priorityMode}>
        <TaskEntryCombobox
          label={t('teCustomerLabel')}
          value={slot.customerName}
          maxLength={200}
          placeholder={t('teCustomerInputPlaceholder')}
          disabled={disabled}
          inputRef={customerInputRef}
          suggestions={[...customerSuggestions]}
          emptyText={t('teCustomerInputHint')}
          newValueHint={customerIsNew ? t('teCustomerNewOnSave', { name: slot.customerName.trim() }) : undefined}
          onChange={next => onUpdateSlot({ customerName: next })}
          onChoose={option => onUpdateSlot({ customerName: option.label })}
        />
        <TaskPriorityPicker
          mode={priorityMode}
          value={slot.priority}
          disabled={disabled}
          onChange={(nextPriority: DemandPriority) => onUpdateSlot({ priority: nextPriority })}
        />
      </div>
    </div>

    <div className="task-entry-products">
      {showProductlessNotice && <p className="field-notice">{t('teExtraUncheckedPureBooth')}</p>}
      {state.products.map((product, index) => {
        const sel = slot.selections[product.id];
        const checked = Boolean(sel?.checked);
        const isPrimaryProduct = product.id === PRIMARY_PRODUCT_ID;
        const imageCount = isPrimaryProduct ? primaryProductImageCount : product.productImages.length;
        const capKey = `${slot.id}:${product.id}`;
        const capOpen = openCaps.has(capKey) || Boolean(sel?.cap.trim());
        const productImageEvents = imageInputEvents(
          files => onAddSharedProductImages(product.id, files),
          disabled || (isPrimaryProduct && primaryProductLocked) || imageCount >= maxImagesPerField,
          { onDragStateChange: over => setProductDragId(current => (over ? product.id : current === product.id ? null : current)) },
        );
        return (
          <MultiCustomerProductCard
            key={product.id}
            product={product}
            index={index}
            totalCount={state.products.length}
            notesId={notesId}
            multiCustomer
            checked={checked}
            quantity={sel?.quantity ?? '1'}
            cap={sel?.cap ?? ''}
            selectedCustomerCount={getProductSelectedCustomerCount(state, product.id)}
            requireDeleteConfirm={requiresSharedProductDeleteConfirm(state, product.id)}
            canRemove={!isPrimaryProduct}
            capOpen={capOpen}
            fieldsDisabled={disabled}
            sharedFieldsDisabled={disabled || (isPrimaryProduct && primaryProductLocked)}
            productImagesDisabled={disabled || (isPrimaryProduct && primaryProductLocked) || imageCount >= maxImagesPerField}
            dragOver={productDragId === product.id}
            boothExistingProducts={boothExistingProducts}
            quickPresets={[]}
            canManagePresets={false}
            scene={scene}
            inSheet={inSheet}
            onToggleChecked={nextChecked => onToggleProductChecked(product.id, nextChecked)}
            onUpdateProduct={patch => onUpdateSharedProduct(product.id, patch)}
            onUpdateSelection={patch => onUpdateSelection(product.id, patch)}
            onToggleCapOpen={open => onToggleCapOpen(capKey, open)}
            onRemoveProduct={() => onRemoveProduct(product.id)}
            onAddProductImages={files => onAddSharedProductImages(product.id, files)}
            onRemoveProductImage={imageId => onRemoveSharedProductImage(product.id, imageId)}
            onToggleProductImagesHd={hd => onToggleSharedProductImagesHd(product.id, hd)}
            productImageEvents={productImageEvents}
          />
        );
      })}
      {canAddProduct && (
        <div className="task-entry-products-footer">
          <button
            type="button"
            className="task-entry-add-product"
            disabled={disabled || state.products.length >= MAX_SHARED_PRODUCTS}
            onClick={onAddProduct}
          >
            <Plus size={15} aria-hidden="true" />
            <span>{t('teAddAnotherProduct')}</span>
          </button>
        </div>
      )}
    </div>

    <div className="task-entry-note" {...orderNoteEvents}>
      <label htmlFor={orderNoteId}>{t('teCustomerOrderNoteFor', { name: displayName })}</label>
      <div className="task-entry-note-input" data-drag-over={orderNoteDrag ? '' : undefined}>
        <textarea
          id={orderNoteId}
          rows={2}
          maxLength={2000}
          value={slot.orderNote}
          disabled={disabled}
          placeholder={t('teOrderNotePlaceholder')}
          onChange={event => {
            const nextNote = event.currentTarget.value;
            onUpdateSlot({ orderNote: nextNote });
          }}
        />
        <ImagePicker label={t('teUploadOrderNoteImage')} disabled={disabled || slot.orderPictures.length >= maxImagesPerField} onFiles={addOrderNotePictures} />
      </div>
      <DraftImages
        images={slot.orderPictures}
        label={t('tePendingOrderNoteImagesAria')}
        disabled={disabled}
        onRemove={imageId => onUpdateSlot({ orderPictures: slot.orderPictures.filter(item => item.id !== imageId) })}
      >
        <ImageHdToggle
          scene={scene}
          pressed={slot.orderNoteImagesHd}
          disabled={disabled}
          onPressedChange={nextHd => {
            slot.orderPictures.forEach(image => { void precompressDemandImage(image.file, { profile: 'default', hd: nextHd }); });
            onUpdateSlot({ orderNoteImagesHd: nextHd });
          }}
        />
      </DraftImages>
    </div>
  </>;
}

export default ManagedTaskExtraCustomerSection;

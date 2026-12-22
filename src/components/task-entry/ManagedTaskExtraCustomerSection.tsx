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
        problem = `订单备注图最多 ${maxImagesPerField} 张。`;
        break;
      }
      try {
        checkDemandImageInput(file);
        accepted.push({ id: allocateImageId(), file });
      } catch (cause) {
        problem = cause instanceof Error ? cause.message : '无法使用此图片。';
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
          label="客户"
          value={slot.customerName}
          maxLength={200}
          placeholder="输入或选择客户名"
          disabled={disabled}
          inputRef={customerInputRef}
          suggestions={[...customerSuggestions]}
          emptyText="输入客户名可新增"
          newValueHint={customerIsNew ? `保存时添加「${slot.customerName.trim()}」（仅本活动）` : undefined}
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
      {showProductlessNotice && <p className="field-notice">当前客户未勾选商品 · 将保存为纯摊位任务，或勾选下方商品。</p>}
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
            <span>再加一项商品</span>
          </button>
        </div>
      )}
    </div>

    <div className="task-entry-note" {...orderNoteEvents}>
      <label htmlFor={orderNoteId}>客户订单备注（{displayName}）</label>
      <div className="task-entry-note-input" data-drag-over={orderNoteDrag ? '' : undefined}>
        <textarea
          id={orderNoteId}
          rows={2}
          maxLength={2000}
          value={slot.orderNote}
          disabled={disabled}
          placeholder="粘贴或拖入的图片会加入订单备注图"
          onChange={event => {
            const nextNote = event.currentTarget.value;
            onUpdateSlot({ orderNote: nextNote });
          }}
        />
        <ImagePicker label="上传订单备注图" disabled={disabled || slot.orderPictures.length >= maxImagesPerField} onFiles={addOrderNotePictures} />
      </div>
      <DraftImages
        images={slot.orderPictures}
        label="待上传订单备注图"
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

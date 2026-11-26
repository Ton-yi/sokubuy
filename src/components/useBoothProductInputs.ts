import { useLayoutEffect, useRef, useState } from 'react';
import type { BoothProductEdit } from '../lib/field-booth-purchase.ts';
import { MAX_FIELD_PRODUCT_QUANTITY, editBoothProduct, productQuantityInput, productUnitPriceInput,
  stepBoothProductQuantity, withBoothProductEdits, type BoothPurchaseInput } from '../lib/field-booth-purchase-draft.ts';
import type { FieldBoothProductGroup } from '../lib/field-booth-todos.ts';
import { fieldInteger } from '../lib/field-money.ts';
import type { PurchaseProductField } from './FieldBoothPurchaseProducts.tsx';

export type SaveBoothProductField = (key: string, field: PurchaseProductField, value: number | null,
  expectedRevision: string | null, versions: Record<string, string>) => string;

type ProductCell = {
  key: string;
  field: PurchaseProductField;
  original: string;
  text: string;
  expectedRevision: string | null;
  versions: Record<string, string>;
};

export function useBoothProductInputs({ products, baseline, source, getProductEdits, productEditsReady, hasPendingEdit, applyEdits,
  onProductEdit, onApply, onError }: {
  products: readonly FieldBoothProductGroup[];
  baseline: BoothPurchaseInput;
  source: BoothPurchaseInput;
  getProductEdits: () => ReadonlyMap<string, BoothProductEdit>;
  productEditsReady: boolean;
  hasPendingEdit: (operationId: string) => boolean;
  applyEdits: boolean;
  onProductEdit?: SaveBoothProductField;
  onApply: (input: BoothPurchaseInput) => void;
  onError: (message: string) => void;
}) {
  // A recovering outbox cannot yet tell us which revisions have been discarded.
  const committed = productEditsReady && applyEdits ? withBoothProductEdits(source, products, getProductEdits(), baseline) : source;
  const latest = useRef(committed);
  latest.current = committed;
  const [typing, setTyping] = useState<ProductCell>();
  const cell = useRef<ProductCell | undefined>(undefined);
  const unprojectedQuantities = useRef(new Map<string, string>());
  // Retry can discard one quantity conflict while other fields remain in the outbox.
  useLayoutEffect(() => {
    for (const [key, operationId] of unprojectedQuantities.current) {
      if (!hasPendingEdit(operationId)) unprojectedQuantities.current.delete(key);
    }
  });
  const input = typing && typing.text !== typing.original
    ? editBoothProduct(committed, products, typing.key, typing.field, typing.text) : committed;

  function focusProduct(key: string, field: PurchaseProductField, original: string) {
    if (!productEditsReady) return;
    // The operator saw this render. A peer may already have updated the live outbox.
    const revision = committed.productEditRevisions?.[key];
    cell.current = { key, field, original, text: original, versions: baseline.versions,
      expectedRevision: (field === 'price' ? revision?.priceRevision : revision?.quantityRevision) ?? null };
    setTyping(cell.current);
  }

  function changeProduct(key: string, field: PurchaseProductField, text: string) {
    if (!productEditsReady) return;
    if (cell.current?.key !== key || cell.current.field !== field) {
      const product = products.find(item => item.key === key);
      if (!product) return;
      focusProduct(key, field, field === 'price' ? productUnitPriceInput(committed, product) : productQuantityInput(committed, product));
    }
    cell.current = { ...cell.current!, text };
    setTyping(cell.current);
    onError('');
  }

  function apply(next: BoothPurchaseInput) {
    latest.current = next;
    onApply(next);
  }

  function commitProduct() {
    const active = cell.current;
    if (!active) return true;
    cell.current = undefined;
    setTyping(undefined);
    if (!productEditsReady || active.original === active.text) return true;
    const { key, field, text } = active;
    const product = products.find(item => item.key === key);
    if (!product) { onError('商品清单已变更，请重新核对。'); return false; }
    const limit = field === 'quantity' ? MAX_FIELD_PRODUCT_QUANTITY : undefined;
    const value = fieldInteger(text, limit);
    if (value === null && (field === 'quantity' || text.trim())) {
      onError(field === 'quantity' ? product.name + '的实购数量须为 0 至 ' + limit + ' 的整数，已保留原数量。'
        : product.name + '的实际单价须为非负整数日元，已保留原单价。');
      return false;
    }
    if (value === fieldInteger(active.original, limit)) return true;
    const next = editBoothProduct(latest.current, products, key, field, value === null ? '' : String(value));
    if (onProductEdit) {
      try {
        const operation = onProductEdit(key, field, value, active.expectedRevision, active.versions);
        const revision = field === 'price' ? 'priceRevision' : 'quantityRevision';
        next.productEditRevisions = { ...next.productEditRevisions,
          [key]: { ...next.productEditRevisions?.[key], [revision]: operation } };
        if (field === 'quantity') {
          if (getProductEdits().get(key)?.quantityRevision === operation) unprojectedQuantities.current.delete(key);
          else unprojectedQuantities.current.set(key, operation);
        }
      } catch (cause) {
        onError(cause instanceof Error ? cause.message : '商品修改未能保存。');
        return false;
      }
    }
    apply(next);
    return true;
  }
  const commitOnLeave = useRef(commitProduct);
  commitOnLeave.current = commitProduct;
  useLayoutEffect(() => () => { if (cell.current) commitOnLeave.current(); }, []);

  function stepProductQuantity(key: string, delta: -1 | 1) {
    if (!productEditsReady || !commitProduct()) return;
    try {
      const live = getProductEdits();
      const unprojected = unprojectedQuantities.current.get(key);
      if (unprojected !== undefined && hasPendingEdit(unprojected) && live.get(key)?.quantityRevision !== unprojected) {
        onError('商品数量已在别处更新，请核对后再调整。');
        return;
      }
      unprojectedQuantities.current.delete(key);
      const next = stepBoothProductQuantity(latest.current, products, key, delta, live,
        onProductEdit && ((value, revision) => onProductEdit(key, 'quantity', value, revision, baseline.versions)), baseline);
      if (next) apply(next);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : '商品数量修改未能保存。');
    }
  }

  return { input, latest, typing, focusProduct, changeProduct, commitProduct, stepProductQuantity };
}

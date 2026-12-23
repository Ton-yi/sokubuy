import { Minus, Plus } from 'lucide-react';
import { fieldMoney, fieldInteger } from '../lib/field-money.ts';
import { formatReferencePriceRange } from '../lib/booth-product-catalog.ts';
import { MAX_FIELD_PRODUCT_QUANTITY, productLineTotal, productQuantityInput, productUnitPriceInput, type BoothPurchaseInput } from '../lib/field-booth-purchase-draft.ts';
import { boothProductLabel, type FieldBoothProductGroup } from '../lib/field-booth-todos.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { FieldProductName } from './FieldBoothDetailSections.tsx';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';

export type PurchaseProductField = 'price' | 'quantity';

export default function FieldBoothPurchaseProducts({ products, scope, input, disabled, focused, onFocus, onBlur, onChange, onStepQuantity }: {
  products: readonly FieldBoothProductGroup[];
  scope?: FieldTaskLocationScope;
  input: BoothPurchaseInput;
  disabled: boolean;
  focused?: { key: string; field: PurchaseProductField; text: string };
  onFocus: (key: string, field: PurchaseProductField, original: string) => void;
  onBlur: () => void;
  onChange: (productKey: string, field: PurchaseProductField, value: string) => void;
  onStepQuantity?: (productKey: string, delta: -1 | 1) => void;
}) {
  const { t } = useFieldDeepMessages();
  return <section className="booth-detail-products booth-purchase-products" aria-label={t('boothPurchaseProductsAria')}>
    <span className="booth-purchase-product-surface" aria-hidden="true" />
    <table>
      <thead><tr><th scope="col">{t('boothProductsColName')}</th><th scope="col">{t('boothPurchaseColActualPrice')}</th><th scope="col">{t('boothPurchaseColActualQty')}</th><th scope="col">{t('boothPurchaseColLineTotal')}</th></tr></thead>
      <tbody>{products.map(product => {
        const label = boothProductLabel(product);
        const unitPrice = productUnitPriceInput(input, product);
        const reference = product.unitPriceMinor;
        const range = product.referencePrices.length > 1 ? formatReferencePriceRange(product.referencePrices) : undefined;
        const qtyValue = fieldInteger(productQuantityInput(input, product), MAX_FIELD_PRODUCT_QUANTITY);
        return <tr key={product.key} data-product-key={product.key} data-out={qtyValue === 0 ? 'true' : undefined}>
          <td>{scope ? <FieldProductName product={product} scope={scope} /> : label}</td>
          <td><input data-product-field="price" inputMode="numeric" type="text" aria-label={t('boothPurchasePriceAria', { name: label })} value={focused?.key === product.key && focused.field === 'price' ? focused.text : unitPrice}
            title={t('boothPurchaseRefTitle', { value: range ?? fieldMoney(reference) })} data-reference={unitPrice === String(reference) || undefined}
            autoComplete="off" placeholder={t('boothPurchasePricePlaceholder')} disabled={disabled}
            onFocus={event => onFocus(product.key, 'price', event.currentTarget.value)} onBlur={onBlur}
            onChange={event => onChange(product.key, 'price', event.target.value)} />
            {range ? <small className="booth-purchase-price-hint">{t('boothProductsRefHint', { range })}</small>
              : reference !== null && product.unpricedRowCount > 0 && <small className="booth-purchase-price-hint">{t('boothProductsUnpricedHint', { count: product.unpricedRowCount })}</small>}</td>
          <td><div className="booth-purchase-qty-stepper">
            {onStepQuantity && <button type="button" data-no-swipe
              onMouseDown={event => event.preventDefault()}
              disabled={disabled || qtyValue === 0}
              aria-label={t('boothProductsDecQtyAria', { name: label })}
              onClick={() => onStepQuantity(product.key, -1)}>
              <Minus size={13} /></button>}
            <input data-product-field="quantity" inputMode="numeric" type="text" aria-label={t('boothPurchaseQtyAria', { name: label })}
              value={focused?.key === product.key && focused.field === 'quantity' ? focused.text : productQuantityInput(input, product)} autoComplete="off" placeholder="0" disabled={disabled}
              onFocus={event => onFocus(product.key, 'quantity', event.currentTarget.value)} onBlur={onBlur}
              onChange={event => onChange(product.key, 'quantity', event.target.value)} />
            {onStepQuantity && <button type="button" data-no-swipe
              onMouseDown={event => event.preventDefault()}
              disabled={disabled || (qtyValue !== null && qtyValue >= MAX_FIELD_PRODUCT_QUANTITY)}
              aria-label={t('boothProductsIncQtyAria', { name: label })}
              onClick={() => onStepQuantity(product.key, 1)}>
              <Plus size={13} /></button>}
          </div>
            <small>／{product.quantity}{product.unitLabel}</small></td>
          <td>{fieldMoney(productLineTotal(input, product))}</td>
        </tr>;
      })}</tbody>
    </table>
  </section>;
}

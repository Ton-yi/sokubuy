import { Minus, Plus } from 'lucide-react';
import { fieldMoney, fieldInteger } from '../lib/field-money.ts';
import { formatReferencePriceRange } from '../lib/booth-product-catalog.ts';
import { MAX_FIELD_PRODUCT_QUANTITY, productLineTotal, productQuantityInput, productUnitPriceInput, type BoothPurchaseInput } from '../lib/field-booth-purchase-draft.ts';
import { boothProductLabel, type FieldBoothProductGroup } from '../lib/field-booth-todos.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { FieldProductName } from './FieldBoothDetailSections.tsx';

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
  return <section className="booth-detail-products booth-purchase-products" aria-label="实购商品明细">
    <span className="booth-purchase-product-surface" aria-hidden="true" />
    <table>
      <thead><tr><th scope="col">商品名</th><th scope="col">实际单价</th><th scope="col">实购数</th><th scope="col">行合计</th></tr></thead>
      <tbody>{products.map(product => {
        const label = boothProductLabel(product);
        const unitPrice = productUnitPriceInput(input, product);
        const reference = product.unitPriceMinor;
        const range = product.referencePrices.length > 1 ? formatReferencePriceRange(product.referencePrices) : undefined;
        const qtyValue = fieldInteger(productQuantityInput(input, product), MAX_FIELD_PRODUCT_QUANTITY);
        return <tr key={product.key} data-product-key={product.key}>
          <td>{scope ? <FieldProductName product={product} scope={scope} /> : label}</td>
          <td><input data-product-field="price" inputMode="numeric" type="text" aria-label={label + '实际单价'} value={focused?.key === product.key && focused.field === 'price' ? focused.text : unitPrice}
            title={'参考单价 ' + (range ?? fieldMoney(reference))} data-reference={unitPrice === String(reference) || undefined}
            autoComplete="off" placeholder="待补价" disabled={disabled}
            onFocus={event => onFocus(product.key, 'price', event.currentTarget.value)} onBlur={onBlur}
            onChange={event => onChange(product.key, 'price', event.target.value)} />
            {range ? <small className="booth-purchase-price-hint">参考 {range}</small>
              : reference !== null && product.unpricedRowCount > 0 && <small className="booth-purchase-price-hint">含 {product.unpricedRowCount} 项未填价</small>}</td>
          <td><div className="booth-purchase-qty-stepper">
            {onStepQuantity && <button type="button" data-no-swipe
              onMouseDown={event => event.preventDefault()}
              disabled={disabled || qtyValue === 0}
              aria-label={'减少' + label + '的实购数量'}
              onClick={() => onStepQuantity(product.key, -1)}>
              <Minus size={13} /></button>}
            <input data-product-field="quantity" inputMode="numeric" type="text" aria-label={label + '实购数量'}
              value={focused?.key === product.key && focused.field === 'quantity' ? focused.text : productQuantityInput(input, product)} autoComplete="off" placeholder="0" disabled={disabled}
              onFocus={event => onFocus(product.key, 'quantity', event.currentTarget.value)} onBlur={onBlur}
              onChange={event => onChange(product.key, 'quantity', event.target.value)} />
            {onStepQuantity && <button type="button" data-no-swipe
              onMouseDown={event => event.preventDefault()}
              disabled={disabled || (qtyValue !== null && qtyValue >= MAX_FIELD_PRODUCT_QUANTITY)}
              aria-label={'增加' + label + '的实购数量'}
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

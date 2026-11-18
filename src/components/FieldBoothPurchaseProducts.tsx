import { fieldMoney } from '../lib/field-money.ts';
import { productLineTotal, productQuantityInput, productUnitPriceInput, type BoothPurchaseInput } from '../lib/field-booth-purchase-draft.ts';
import type { FieldBoothProductGroup } from '../lib/field-booth-todos.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { FieldProductName } from './FieldBoothDetailSections.tsx';

export type PurchaseProductField = 'price' | 'quantity';

export default function FieldBoothPurchaseProducts({ products, scope, input, disabled, onChange }: {
  products: readonly FieldBoothProductGroup[];
  scope?: FieldTaskLocationScope;
  input: BoothPurchaseInput;
  disabled: boolean;
  onChange: (productKey: string, field: PurchaseProductField, value: string) => void;
}) {
  return <section className="booth-detail-products booth-purchase-products" aria-label="实购商品明细">
    <table>
      <thead><tr><th scope="col">商品名</th><th scope="col">实际单价</th><th scope="col">实购数</th><th scope="col">行合计</th></tr></thead>
      <tbody>{products.map(product => {
        const unitPrice = productUnitPriceInput(input, product);
        const reference = product.unitPriceMinor;
        return <tr key={product.key} data-product-key={product.key}>
          <td>{scope ? <FieldProductName product={product} scope={scope} /> : product.name}</td>
          <td><input data-product-field="price" inputMode="numeric" type="text" aria-label={product.name + '实际单价'} value={unitPrice}
            title={'参考单价 ' + fieldMoney(reference)} data-reference={unitPrice === String(reference) || undefined}
            autoComplete="off" placeholder="待补价" disabled={disabled} onFocus={event => event.target.select()}
            onChange={event => onChange(product.key, 'price', event.target.value)} /></td>
          <td><input data-product-field="quantity" inputMode="numeric" type="text" aria-label={product.name + '实购数量'}
            value={productQuantityInput(input, product)} autoComplete="off" placeholder="0" disabled={disabled}
            onFocus={event => event.target.select()} onChange={event => onChange(product.key, 'quantity', event.target.value)} />
            <small>／{product.quantity}{product.unitLabel}</small></td>
          <td>{fieldMoney(productLineTotal(input, product))}</td>
        </tr>;
      })}</tbody>
    </table>
  </section>;
}

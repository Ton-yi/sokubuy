import { ledgerMoney } from '../lib/field-reconciliation.ts';

type Prices = {
  referenceUnitPriceMinor?: number | null;
  actualUnitPriceMinor?: number | null;
  quantity: number;
  requestedQuantity?: number;
};

export function FieldProductPriceFacts({ referenceUnitPriceMinor, actualUnitPriceMinor, quantity, requestedQuantity }: Prices) {
  const subtotal = quantity === 0 ? 0n : actualUnitPriceMinor == null ? null : BigInt(actualUnitPriceMinor) * BigInt(quantity);
  const changedPrice = actualUnitPriceMinor !== undefined && referenceUnitPriceMinor !== undefined && actualUnitPriceMinor !== referenceUnitPriceMinor;
  return <>
    {requestedQuantity !== undefined && requestedQuantity !== quantity &&
      <div><dt>整摊商品数量</dt><dd>原需 {requestedQuantity} → 实购 {quantity}</dd></div>}
    {actualUnitPriceMinor !== undefined && <>
      <div><dt>{changedPrice ? '购买时单价调整' : '现场商品单价'}</dt><dd>
        {changedPrice && <>原参考 {ledgerMoney(referenceUnitPriceMinor ?? null)} → 现场 </>}{ledgerMoney(actualUnitPriceMinor)}
      </dd></div>
      <div><dt>实购商品小计</dt><dd>{quantity} × {ledgerMoney(actualUnitPriceMinor)} = {ledgerMoney(subtotal)}</dd></div>
    </>}
  </>;
}

export function paidLabel(source?: 'manual' | 'products' | null) {
  return source === 'manual' ? '整摊实付（手填）' : source === 'products' ? '整摊实付（商品合计）' : '整摊实付';
}

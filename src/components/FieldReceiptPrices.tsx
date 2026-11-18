import { ledgerMoney } from '../lib/field-reconciliation.ts';

type Prices = {
  referenceUnitPriceMinor?: number | null;
  actualUnitPriceMinor?: number | null;
  quantity: number;
};

export function FieldProductPriceFacts({ referenceUnitPriceMinor, actualUnitPriceMinor, quantity }: Prices) {
  if (actualUnitPriceMinor === undefined) return null;
  const subtotal = quantity === 0 ? 0n : actualUnitPriceMinor === null ? null : BigInt(actualUnitPriceMinor) * BigInt(quantity);
  const changed = actualUnitPriceMinor !== referenceUnitPriceMinor;
  return <>
    {changed && <div><dt>原参考单价</dt><dd>{ledgerMoney(referenceUnitPriceMinor ?? null)}</dd></div>}
    <div><dt>现场商品单价</dt><dd>{ledgerMoney(actualUnitPriceMinor)}</dd></div>
    <div><dt>实购商品小计</dt><dd>{quantity} × {ledgerMoney(actualUnitPriceMinor)} = {ledgerMoney(subtotal)}</dd></div>
  </>;
}

export function paidLabel(source?: 'manual' | 'products' | null) {
  return source === 'manual' ? '整摊实付（手填）' : source === 'products' ? '整摊实付（商品合计）' : '整摊实付';
}

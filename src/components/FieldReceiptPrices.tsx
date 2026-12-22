import { ledgerMoney } from '../lib/field-reconciliation.ts';
import { getLocale, type SupportedLocale } from '../i18n/index.ts';
import { getFieldDeepTranslator, useFieldDeepMessages } from '../i18n/field-deep.ts';

type Prices = {
  referenceUnitPriceMinor?: number | null;
  actualUnitPriceMinor?: number | null;
  quantity: number;
  requestedQuantity?: number;
};

export function FieldProductPriceFacts({ referenceUnitPriceMinor, actualUnitPriceMinor, quantity, requestedQuantity }: Prices) {
  const { t } = useFieldDeepMessages();
  const subtotal = quantity === 0 ? 0n : actualUnitPriceMinor == null ? null : BigInt(actualUnitPriceMinor) * BigInt(quantity);
  const changedPrice = actualUnitPriceMinor !== undefined && referenceUnitPriceMinor !== undefined && actualUnitPriceMinor !== referenceUnitPriceMinor;
  return <>
    {requestedQuantity !== undefined && requestedQuantity !== quantity &&
      <div><dt>{t('receiptQtyLabel')}</dt><dd>{t('receiptQtyDiff', { requested: requestedQuantity, actual: quantity })}</dd></div>}
    {actualUnitPriceMinor !== undefined && <>
      <div><dt>{changedPrice ? t('receiptPriceAdjustedLabel') : t('receiptPriceActualLabel')}</dt><dd>
        {changedPrice && <>{t('receiptPriceRefPrefix', { price: ledgerMoney(referenceUnitPriceMinor ?? null) })}</>}{ledgerMoney(actualUnitPriceMinor)}
      </dd></div>
      <div><dt>{t('receiptSubtotalLabel')}</dt><dd>{quantity} × {ledgerMoney(actualUnitPriceMinor)} = {ledgerMoney(subtotal)}</dd></div>
    </>}
  </>;
}

export function paidLabel(source?: 'manual' | 'products' | null, locale: SupportedLocale = getLocale()) {
  const t = getFieldDeepTranslator(locale);
  return source === 'manual' ? t('receiptPaidManual') : source === 'products' ? t('receiptPaidProducts') : t('receiptPaidDefault');
}

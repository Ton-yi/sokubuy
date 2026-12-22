import { getLocale, type SupportedLocale } from '../i18n/index.ts';

const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });

export function fieldInteger(raw: string, limit = Number.MAX_SAFE_INTEGER) {
  const text = raw.normalize('NFKC').trim();
  if (!/^[0-9]+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) && value <= limit ? value : null;
}

export function fieldMoney(amount: number | null | undefined, locale: SupportedLocale = getLocale()) {
  if (amount == null) return locale === 'ja' ? '価格未入力' : locale === 'en' ? 'Price TBD' : '待补价';
  return yen.format(amount);
}

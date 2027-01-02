import { createScopedTranslator, useLocale, type MessageParams, type SupportedLocale } from './index.ts';

/** One row per message, so the three catalogs cannot drift apart. */
type Row = readonly [zh: string, ja: string, en: string];

/**
 * Copy added in v0.9.0 Wave 4 (drawer swipe gestures, settings toggle, and detail More menu).
 */
const rows = {
  // Settings: drawer goods row horizontal swipe +1/-1 (aligned with @ux-spec §4)
  detailProductSwipeTitle: [
    '滑动商品增减数量',
    'スワイプで数量を増減',
    'Swipe products to change quantity',
  ],
  detailProductSwipeHint: [
    '左滑加 1，右滑减 1',
    '左で+1、右で−1',
    'Left adds 1, right removes 1',
  ],

  // Purchase action block left-swipe deferral rail aria label
  deferralDrawerRailAria: [
    '滞后操作',
    '後回しの操作',
    'Deferral actions',
  ],
} as const satisfies Record<string, Row>;

export type FieldV090Wave4MessageKey = keyof typeof rows;
type Catalog = Record<FieldV090Wave4MessageKey, string>;

function column(index: 0 | 1 | 2): Catalog {
  return Object.fromEntries(Object.entries<Row>(rows).map(([key, row]) => [key, row[index]])) as Catalog;
}

export const fieldV090Wave4Zh = column(0);
export const fieldV090Wave4Ja = column(1);
export const fieldV090Wave4En = column(2);

export type FieldV090Wave4Translator = (key: FieldV090Wave4MessageKey, params?: MessageParams) => string;

const translate = createScopedTranslator(fieldV090Wave4Zh, { ja: fieldV090Wave4Ja, en: fieldV090Wave4En });
const translators = new Map<SupportedLocale, FieldV090Wave4Translator>();

/** Returns the same function for a locale every time, so it is safe in hook dependency lists. */
export function getFieldV090Wave4Translator(locale: SupportedLocale): FieldV090Wave4Translator {
  const cached = translators.get(locale);
  if (cached) return cached;
  const translator: FieldV090Wave4Translator = translate(locale);
  translators.set(locale, translator);
  return translator;
}

export function useFieldV090Wave4Messages() {
  const { locale, setLocale } = useLocale();
  return { locale, setLocale, t: getFieldV090Wave4Translator(locale) };
}

import { useSyncExternalStore } from 'react';
import {
  createScopedTranslator,
  DEFAULT_LOCALE,
  getLocale,
  setLocale,
  subscribeLocale,
  type SupportedLocale,
} from './index.ts';
import { fieldDeepCardZh } from './field-deep-card-zh.ts';
import { fieldDeepCardJa } from './field-deep-card-ja.ts';
import { fieldDeepBoothZh } from './field-deep-booth-zh.ts';
import { fieldDeepBoothJa } from './field-deep-booth-ja.ts';
import { fieldDeepChatZh } from './field-deep-chat-zh.ts';
import { fieldDeepChatJa } from './field-deep-chat-ja.ts';
import { fieldDeepRoomsZh } from './field-deep-rooms-zh.ts';
import { fieldDeepRoomsJa } from './field-deep-rooms-ja.ts';
import { fieldDeepRouteZh } from './field-deep-route-zh.ts';
import { fieldDeepRouteJa } from './field-deep-route-ja.ts';
import { fieldDeepToolsZh } from './field-deep-tools-zh.ts';
import { fieldDeepToolsJa } from './field-deep-tools-ja.ts';
import { fieldDeepViewerZh } from './field-deep-viewer-zh.ts';
import { fieldDeepViewerJa } from './field-deep-viewer-ja.ts';
import { fieldDeepSettingsZh } from './field-deep-settings-zh.ts';
import { fieldDeepSettingsJa } from './field-deep-settings-ja.ts';
import { fieldDeepEnumsZh } from './field-deep-enums-zh.ts';
import { fieldDeepEnumsJa } from './field-deep-enums-ja.ts';

export const fieldDeepZh = {
  ...fieldDeepCardZh,
  ...fieldDeepBoothZh,
  ...fieldDeepChatZh,
  ...fieldDeepRoomsZh,
  ...fieldDeepRouteZh,
  ...fieldDeepToolsZh,
  ...fieldDeepViewerZh,
  ...fieldDeepSettingsZh,
  ...fieldDeepEnumsZh,
} as const;

export type FieldDeepMessages = typeof fieldDeepZh;
export type FieldDeepMessageKey = keyof FieldDeepMessages;

export const fieldDeepJa: Record<FieldDeepMessageKey, string> = {
  ...fieldDeepCardJa,
  ...fieldDeepBoothJa,
  ...fieldDeepChatJa,
  ...fieldDeepRoomsJa,
  ...fieldDeepRouteJa,
  ...fieldDeepToolsJa,
  ...fieldDeepViewerJa,
  ...fieldDeepSettingsJa,
  ...fieldDeepEnumsJa,
};

const translateFieldDeep = createScopedTranslator(fieldDeepZh, { ja: fieldDeepJa });

export function getFieldDeepTranslator(locale: SupportedLocale) {
  return translateFieldDeep(locale);
}

export type FieldDeepTranslator = ReturnType<typeof getFieldDeepTranslator>;

function readSafeLocale(): SupportedLocale {
  try {
    return getLocale();
  } catch {
    return DEFAULT_LOCALE;
  }
}

function subscribeSafeLocale(listener: () => void): () => void {
  if (typeof window !== 'undefined' && (!window.location || typeof window.addEventListener !== 'function')) {
    return () => {};
  }
  return subscribeLocale(listener);
}

export function useFieldDeepMessages() {
  const locale = useSyncExternalStore(subscribeSafeLocale, readSafeLocale, readSafeLocale);
  const t = translateFieldDeep(locale);
  return { locale, setLocale, t };
}

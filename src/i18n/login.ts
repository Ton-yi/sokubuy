import { createScopedTranslator, useLocale, type SupportedLocale } from './index.ts';
import { loginZh, type LoginMessageKey } from './login-zh.ts';
import { loginJa } from './login-ja.ts';

const translateLogin = createScopedTranslator(loginZh, { ja: loginJa });

export function getLoginTranslator(locale: SupportedLocale) {
  return translateLogin(locale);
}

export function useLoginMessages() {
  const { locale, setLocale } = useLocale();
  const t = translateLogin(locale);
  return { locale, setLocale, t };
}

export type { LoginMessageKey };

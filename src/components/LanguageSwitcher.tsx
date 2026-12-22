import { Languages } from 'lucide-react';
import { useLocale, type SupportedLocale } from '../i18n/index.ts';
import './language-switcher.css';

export type LanguageSwitcherProps = { compact?: boolean; className?: string };

type LanguageOption = {
  readonly locale: SupportedLocale;
  /** Always shown in its own language so any audience can find it. */
  readonly label: string;
  /** Shorter label used in compact narrow-bar mode to prevent 360px overflow. */
  readonly compactLabel: string;
};

const LANGUAGE_OPTIONS: readonly LanguageOption[] = [
  { locale: 'zh-CN', label: '简体中文', compactLabel: '中文' },
  { locale: 'ja', label: '日本語', compactLabel: '日本語' },
  { locale: 'en', label: 'English', compactLabel: 'EN' },
];

/**
 * Group label follows the active UI language. Kept inline (instead of reading the
 * login corpus) so the switcher can be mounted anywhere without pulling portal
 * message catalogs into other bundles.
 */
const GROUP_LABEL: Readonly<Record<SupportedLocale, string>> = {
  'zh-CN': '界面语言',
  ja: '表示言語',
  en: 'Interface language',
};

const GLOSSARY_LINK_LABEL: Readonly<Record<SupportedLocale, string>> = {
  'zh-CN': '打开翻译术语对照页',
  ja: '翻訳用語集を開く',
  en: 'Open translation glossary',
};

export function LanguageSwitcher({ compact = false, className }: LanguageSwitcherProps) {
  const { locale, setLocale } = useLocale();
  const rootClassName = ['language-switcher', compact ? 'language-switcher--compact' : '', className ?? '']
    .filter(Boolean)
    .join(' ');

  return (
    <div role="group" aria-label={GROUP_LABEL[locale]} className={rootClassName}>
      <a
        href="#glossary"
        className="language-switcher__glossary"
        aria-label={GLOSSARY_LINK_LABEL[locale]}
        title={GLOSSARY_LINK_LABEL[locale]}
      >
        <Languages
          className="language-switcher__icon"
          size={compact ? 13 : 15}
          strokeWidth={1.75}
          aria-hidden="true"
          focusable="false"
        />
      </a>
      {LANGUAGE_OPTIONS.map(option => {
        const active = option.locale === locale;
        const displayLabel = compact ? option.compactLabel : option.label;
        return (
          <button
            key={option.locale}
            type="button"
            lang={option.locale}
            className="language-switcher__option"
            aria-label={option.label}
            title={option.label}
            aria-pressed={active}
            onClick={() => {
              // setLocale persists to localStorage and syncs <html lang> + ?lang=.
              if (!active) setLocale(option.locale);
            }}
          >
            {displayLabel}
          </button>
        );
      })}
    </div>
  );
}

export default LanguageSwitcher;

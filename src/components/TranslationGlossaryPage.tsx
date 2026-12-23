import { useMemo, useState } from 'react';
import { ArrowLeft, BookOpen, Languages, Search, X } from 'lucide-react';
import {
  DOUJIN_GLOSSARY,
  GLOSSARY_LANGUAGES,
  type DoujinGlossaryEntry,
  type GlossaryDomain,
  type GlossaryLanguageMeta,
} from '../i18n/glossary.ts';
import { useLocale, type SupportedLocale } from '../i18n/index.ts';
import { AppearanceSwitcher, Button } from '../ui/index.ts';
import LanguageSwitcher from './LanguageSwitcher.tsx';
import './translation-glossary.css';

type DomainFilter = 'all' | GlossaryDomain;

const DOMAIN_ORDER: readonly DomainFilter[] = [
  'all',
  'catalog',
  'venue',
  'purchase',
  'deferral',
  'collaboration',
  'settlement',
  'workspace',
];

const DOMAIN_LABELS: Readonly<Record<SupportedLocale, Record<DomainFilter, string>>> = {
  'zh-CN': {
    all: '全部术语',
    catalog: '品书与商品',
    venue: '会场与地图',
    purchase: '跑摊与购买',
    deferral: '滞后与回访',
    collaboration: '团队与协作',
    settlement: '对照与精算',
    workspace: '工作区与角色',
  },
  ja: {
    all: 'すべて',
    catalog: 'お品書き・頒布物',
    venue: '会場・配置図',
    purchase: '買い回り・購入',
    deferral: '後回し・再訪',
    collaboration: 'チーム・協業',
    settlement: '照合・精算',
    workspace: 'ワークスペース・権限',
  },
  en: {
    all: 'All Terms',
    catalog: 'Catalog & Items',
    venue: 'Venue & Maps',
    purchase: 'Booth Run',
    deferral: 'Deferral & Revisit',
    collaboration: 'Team & Collab',
    settlement: 'Reconciliation',
    workspace: 'Workspace & Roles',
  },
};

const PAGE_COPY: Readonly<Record<SupportedLocale, {
  pageAria: string;
  backLabel: string;
  eyebrow: string;
  title: string;
  subtitle: string;
  activeLangsLabel: string;
  plannedLangsLabel: string;
  searchPlaceholder: string;
  searchAria: string;
  clearSearchAria: string;
  filterAria: string;
  countSummary: (shown: number, total: number) => string;
  colDomain: string;
  colNote: string;
  emptyText: string;
  footerNote: string;
}>> = {
  'zh-CN': {
    pageAria: 'ソクバイ 多语言翻译术语对照页',
    backLabel: '返回上一页',
    eyebrow: 'TRANSLATION GLOSSARY · 翻译术语基准',
    title: '翻译术语对照表',
    subtitle: '记录ソクバイ（即売会オーダーメイド）在同人即卖会现场与工作区中统一采用的多语言用词规范，避免机翻歧义与窄屏挤压。',
    activeLangsLabel: '当前已上线语言',
    plannedLangsLabel: '后续扩展预留',
    searchPlaceholder: '搜索中文、日本語、假名读音或说明…',
    searchAria: '搜索翻译术语',
    clearSearchAria: '清空搜索',
    filterAria: '按功能域筛选术语',
    countSummary: (shown, total) => `共显示 ${shown} / ${total} 条术语`,
    colDomain: '分类',
    colNote: '用法与统一规范',
    emptyText: '没有找到匹配的术语，请尝试更换关键词或切换全部分类。',
    footerNote: '当前覆盖简体中文、日本語与 English；未来追加繁體中文等语种时，会在本页自动追加对应语言列并持续同步更新。',
  },
  ja: {
    pageAria: 'ソクバイ 多言語翻訳用語集',
    backLabel: '戻る',
    eyebrow: 'TRANSLATION GLOSSARY · 翻訳用語ガイド',
    title: '翻訳用語集',
    subtitle: '即売会オーダーメイド（ソクバイ）の現場・ワークスペース全体で統一している同人即売会向けの対訳ルールをまとめています。',
    activeLangsLabel: '対応中の言語',
    plannedLangsLabel: '追加予定の言語',
    searchPlaceholder: '日本語・中国語・読み・補足で検索…',
    searchAria: '翻訳用語を検索',
    clearSearchAria: '検索をクリア',
    filterAria: 'カテゴリで絞り込み',
    countSummary: (shown, total) => `${shown} / ${total} 件の用語を表示`,
    colDomain: 'カテゴリ',
    colNote: '使い分け・統一ルール',
    emptyText: '一致する用語がありません。キーワードを変えるか「すべて」を選んでください。',
    footerNote: '現在は簡体字中国語・日本語・English に対応しています。今後、繁體中文などの言語を追加する際も、この用語集に各言語の対訳を随時記録します。',
  },
  en: {
    pageAria: 'Sokubuy Multilingual Translation Glossary',
    backLabel: 'Back',
    eyebrow: 'TRANSLATION GLOSSARY · TERMINOLOGY STANDARD',
    title: 'Translation Glossary',
    subtitle: 'Standard multilingual terminology used across Sokubuy (即売会オーダーメイド) for doujin conventions, floor maps, booth runs, and reconciliation.',
    activeLangsLabel: 'Active Languages',
    plannedLangsLabel: 'Planned',
    searchPlaceholder: 'Search English, Chinese, Japanese, kana reading, or notes…',
    searchAria: 'Search glossary terms',
    clearSearchAria: 'Clear search',
    filterAria: 'Filter terms by domain',
    countSummary: (shown, total) => `Showing ${shown} of ${total} terms`,
    colDomain: 'Domain',
    colNote: 'Usage & Convention',
    emptyText: 'No matching terms found. Try another keyword or switch to All Terms.',
    footerNote: 'Currently live in Simplified Chinese, Japanese, and English. Future languages such as Traditional Chinese will appear here automatically.',
  },
};

function readEntryTerm(entry: DoujinGlossaryEntry, lang: GlossaryLanguageMeta['code']): string {
  if (lang === 'zh-CN') return entry.zhCN;
  if (lang === 'ja') return entry.ja;
  return entry.translations?.[lang] ?? '—';
}

/** Puts the current interface language first (as active); the rest keep their order. Never mutates input. */
export function orderGlossaryLanguages(
  languages: readonly GlossaryLanguageMeta[],
  currentLocale: SupportedLocale,
): GlossaryLanguageMeta[] {
  const found = languages.find(lang => lang.code === currentLocale);
  if (!found) return [...languages];
  return [{ ...found, active: true }, ...languages.filter(lang => lang !== found).map(lang => ({ ...lang }))];
}

export default function TranslationGlossaryPage({ onBack }: { onBack: () => void }) {
  const { locale } = useLocale();
  const copy = PAGE_COPY[locale];
  const domainLabels = DOMAIN_LABELS[locale];
  const [domain, setDomain] = useState<DomainFilter>('all');
  const [query, setQuery] = useState('');

  const orderedLanguages = useMemo(() => orderGlossaryLanguages(GLOSSARY_LANGUAGES, locale), [locale]);
  const activeLanguages = orderedLanguages.filter(lang => lang.active);
  const plannedLanguages = orderedLanguages.filter(lang => !lang.active);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return DOUJIN_GLOSSARY.filter(entry => {
      if (domain !== 'all' && entry.domain !== domain) return false;
      if (!q) return true;
      const extra = entry.translations ? Object.values(entry.translations).join(' ') : '';
      const haystack = [
        entry.key,
        entry.zhCN,
        entry.ja,
        entry.reading,
        entry.usageNote,
        entry.usageNoteJa ?? '',
        entry.usageNoteEn ?? '',
        extra,
      ].join('\n').toLowerCase();
      return haystack.includes(q);
    });
  }, [domain, query]);

  return (
    <div className="glossary-page" data-ui-root="" data-ui-scene="crisp">
      <header className="glossary-topbar">
        <div className="glossary-topbar__inner">
          <Button variant="ghost" size="sm" scene="crisp" onClick={onBack}>
            <ArrowLeft size={15} aria-hidden="true" />
            <span>{copy.backLabel}</span>
          </Button>
          <div className="glossary-topbar__right">
            <LanguageSwitcher compact className="language-switcher--desktop-only" />
            <AppearanceSwitcher compact scene="crisp" />
          </div>
        </div>
      </header>

      <main className="glossary-main" aria-label={copy.pageAria}>
        <section className="glossary-hero">
          <p className="glossary-eyebrow">
            <BookOpen size={14} aria-hidden="true" />
            <span>{copy.eyebrow}</span>
          </p>
          <h1>{copy.title}</h1>
          <p className="glossary-subtitle">{copy.subtitle}</p>
          <div className="glossary-lang-bar">
            <div className="glossary-lang-group">
              <span className="glossary-lang-label">
                <Languages size={13} aria-hidden="true" />
                {copy.activeLangsLabel}
              </span>
              {activeLanguages.map(lang => (
                <span
                  key={lang.code}
                  className="glossary-lang-pill"
                  data-active="true"
                  data-current={lang.code === locale ? 'true' : undefined}
                >
                  {lang.label}
                  <small>{lang.code}</small>
                </span>
              ))}
            </div>
            {plannedLanguages.length > 0 && (
              <div className="glossary-lang-group">
                <span className="glossary-lang-label">{copy.plannedLangsLabel}</span>
                {plannedLanguages.map(lang => (
                  <span key={lang.code} className="glossary-lang-pill">
                    {lang.label}
                    <small>{lang.code}</small>
                  </span>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="glossary-toolbar" aria-label={copy.filterAria}>
          <label className="glossary-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              value={query}
              placeholder={copy.searchPlaceholder}
              aria-label={copy.searchAria}
              onChange={event => setQuery(event.currentTarget.value)}
            />
            {query && (
              <button
                type="button"
                className="glossary-search__clear"
                aria-label={copy.clearSearchAria}
                onClick={() => setQuery('')}
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </label>
          <div className="glossary-domains" role="group" aria-label={copy.filterAria}>
            {DOMAIN_ORDER.map(item => (
              <button
                key={item}
                type="button"
                className="glossary-domain-chip"
                aria-pressed={domain === item}
                onClick={() => setDomain(item)}
              >
                {domainLabels[item]}
              </button>
            ))}
          </div>
          <p className="glossary-count ui-num" role="status">
            {copy.countSummary(filtered.length, DOUJIN_GLOSSARY.length)}
          </p>
        </section>

        {filtered.length === 0 ? (
          <p className="glossary-empty" role="status">{copy.emptyText}</p>
        ) : (
          <div className="glossary-table-wrap">
            <table className="glossary-table">
              <thead>
                <tr>
                  {activeLanguages.map(lang => (
                    <th
                      key={lang.code}
                      scope="col"
                      className="glossary-col-term"
                      data-current={lang.code === locale ? 'true' : undefined}
                    >
                      {lang.label}
                    </th>
                  ))}
                  <th scope="col" className="glossary-col-domain">{copy.colDomain}</th>
                  <th scope="col" className="glossary-col-note">{copy.colNote}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(entry => {
                  const note = locale === 'ja'
                    ? (entry.usageNoteJa ?? entry.usageNote)
                    : locale === 'en'
                      ? (entry.usageNoteEn ?? entry.usageNote)
                      : entry.usageNote;
                  return (
                    <tr key={entry.key}>
                      {activeLanguages.map(lang => (
                        <td key={lang.code} className="glossary-cell-term" data-label={lang.label} lang={lang.code}>
                          <strong>{readEntryTerm(entry, lang.code)}</strong>
                          {lang.code === 'ja' && entry.reading && entry.reading !== entry.ja && (
                            <span className="glossary-reading">{entry.reading}</span>
                          )}
                        </td>
                      ))}
                      <td className="glossary-cell-domain" data-label={copy.colDomain}>
                        <span className="glossary-domain-badge">{domainLabels[entry.domain]}</span>
                      </td>
                      <td className="glossary-cell-note" data-label={copy.colNote}>
                        <p>{note}</p>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <footer className="glossary-footer">
          <p>{copy.footerNote}</p>
        </footer>
      </main>
    </div>
  );
}

import { useCallback, useId, useState } from 'react';
import { ArrowRight, ArrowUp, Download, FileArchive, LogIn, MapPinned, Play, ScanSearch, Stamp, Zap } from 'lucide-react';
import { useLocale, type SupportedLocale } from '../../i18n/index.ts';
import { AppearanceSwitcher } from '../../ui/index.ts';
import { LanguageSwitcher } from '../LanguageSwitcher.tsx';
import C109MapPreviewModal from './C109MapPreviewModal.tsx';
import PromoMicroPlayground from './PromoMicroPlayground.tsx';
import PromoVideoTheater from './PromoVideoTheater.tsx';
import {
  C109_ALL_HALLS_ZIP, C109_EVENT_DAYS, C109_HALL_SPECS, formatByteSize, type C109EventDay, type C109HallSpec,
} from './c109-maps-catalog.ts';
import { fillPromoCopy, resolvePromoCopy, type PromoCopy } from './promo-i18n.ts';
import './promo-hub.css';

export type PromoNavigateTarget = 'promo' | 'overview' | 'model' | 'roadmap' | 'environment' | 'field';
export type PromoHubPageProps = {
  appVersion: string;
  onNavigate: (target: PromoNavigateTarget) => void;
};

type PublicTab = Extract<PromoNavigateTarget, 'promo' | 'overview' | 'model' | 'roadmap'>;
type PageCopy = {
  readonly tabsAria: string;
  readonly tabs: Readonly<Record<PublicTab, string>>;
  readonly enter: string;
  readonly unzip: string;
  readonly contents: string;
  readonly readme: string;
  readonly downloadZip: string;
  readonly recommended: string;
};

const PUBLIC_TABS: readonly PublicTab[] = ['promo', 'overview', 'model', 'roadmap'];

/** Page chrome wording that `promo-i18n.ts` does not carry. Tab names match the workspace navigation in `App.tsx`. */
const PAGE_COPY: Readonly<Record<SupportedLocale, PageCopy>> = {
  'zh-CN': {
    tabsAria: '网站导航',
    tabs: { promo: '产品介绍', overview: '项目概览', model: '底层模型', roadmap: '开发路线' },
    enter: '进入工作区',
    unzip: '请先解压，再把里面的 JSON 逐份导入。',
    contents: '{halls} 份展厅模板 · {booths} 个摊位定义',
    readme: '附中日英说明',
    downloadZip: '下载 ZIP',
    recommended: '推荐',
  },
  ja: {
    tabsAria: 'サイトナビゲーション',
    tabs: { promo: '製品紹介', overview: '概要', model: 'データモデル', roadmap: '開発ロードマップ' },
    enter: 'ワークスペースへ',
    unzip: '先に展開し、中の JSON を1つずつ取り込んでください。',
    contents: 'テンプレート{halls}点 · {booths}スペース',
    readme: '日・中・英の説明書つき',
    downloadZip: 'ZIP をダウンロード',
    recommended: 'おすすめ',
  },
  en: {
    tabsAria: 'Site navigation',
    tabs: { promo: 'Product tour', overview: 'Overview', model: 'Data Model', roadmap: 'Roadmap' },
    enter: 'Enter workspace',
    unzip: 'Unzip it first, then import the JSON files one by one.',
    contents: '{halls} hall templates · {booths} booth definitions',
    readme: 'Readme in 3 languages',
    downloadZip: 'Download ZIP',
    recommended: 'Recommended',
  },
};

const formatCount = (value: number) => value.toLocaleString('en-US');
const ZIP_SIZE = `${(C109_ALL_HALLS_ZIP.bytes / 1024 / 1024).toFixed(2)} MiB`;

/** Scrolls by script: an in-page hash link would replace `#promo` and leave this route. */
function scrollToSection(id: string) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.getElementById(id)?.scrollIntoView();
    return;
  }
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
}

/* --------------------------------------------------- Section C · C109 maps */

type MapsCopy = PromoCopy['maps'];

function ZipBanner({ copy, page }: { copy: MapsCopy; page: PageCopy }) {
  const contents = fillPromoCopy(page.contents, {
    halls: C109_ALL_HALLS_ZIP.hallCount, booths: formatCount(C109_ALL_HALLS_ZIP.totalBoothDefs),
  });
  return (
    <div className="promo-zip">
      <FileArchive className="promo-zip-icon" size={34} strokeWidth={1.5} aria-hidden="true" />
      <div className="promo-zip-copy">
        <h3>{copy.allTitle}</h3>
        <p>{page.unzip}</p>
        <ul className="promo-badges">
          <li className="is-size">{ZIP_SIZE}</li>
          <li>{contents}</li>
          <li>{page.readme}</li>
        </ul>
      </div>
      <a className="promo-btn is-primary" href={C109_ALL_HALLS_ZIP.url} download={C109_ALL_HALLS_ZIP.fileName}>
        <Download size={17} aria-hidden="true" />{page.downloadZip}
      </a>
    </div>
  );
}

function ImportGuide({ guide }: { guide: MapsCopy['guide'] }) {
  const steps = [
    { title: guide.step1Title, body: guide.step1Body },
    { title: guide.step2Title, body: guide.step2Body },
    { title: guide.step3Title, body: guide.step3Body },
  ];
  return (
    <div className="promo-guide">
      <h3>{guide.title}</h3>
      <ol>
        {steps.map(({ title, body }, index) => (
          <li key={title}>
            <span className="promo-guide-index" aria-hidden="true">0{index + 1}</span>
            <strong>{title}</strong>
            <p>{body}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}

function HallCard({ hall, locale, copy, page, onPreview }: {
  hall: C109HallSpec; locale: SupportedLocale; copy: MapsCopy; page: PageCopy; onPreview: (hall: C109HallSpec) => void;
}) {
  const title = hall.title[locale];
  const describe = (action: string, bytes: number) =>
    fillPromoCopy(copy.downloadAria, { action, hall: title, size: formatByteSize(bytes) });

  return (
    <li className="promo-hall">
      <div className="promo-hall-head">
        <h3>{title}</h3>
        {/* The schedule line below says the same in words. */}
        <span className="promo-hall-days" aria-hidden="true">
          {C109_EVENT_DAYS.map(({ day }) => <i key={day} data-on={hall.days.includes(day) || undefined}>D{day}</i>)}
        </span>
      </div>
      <p className="promo-hall-schedule">{hall.scheduleTag[locale]}</p>
      <dl className="promo-hall-facts">
        <div><dt>{copy.prefixRange}</dt><dd lang="ja">{hall.prefixRange}</dd></div>
        <div><dt>{copy.booths}</dt><dd>{formatCount(hall.boothCount)}</dd></div>
        <div className="is-wide"><dt>{copy.floorplanSize}</dt><dd>{hall.width} × {hall.height} px</dd></div>
      </dl>
      <p className="promo-hall-note">{hall.note[locale]}</p>
      <div className="promo-hall-actions">
        <button type="button" className="promo-btn" aria-label={`${copy.preview} · ${title}`} onClick={() => onPreview(hall)}>
          <ScanSearch size={16} aria-hidden="true" />{copy.preview}
        </button>
        <a className="promo-file is-recommended" href={hall.packageUrl} download={hall.packageUrl.split('/').pop()}
          aria-label={describe(copy.downloadPackage, hall.packageBytes)}>
          <Download size={16} aria-hidden="true" />
          <span>{copy.downloadPackage}<em>{page.recommended}</em></span>
          <small>{formatByteSize(hall.packageBytes)}</small>
        </a>
        <a className="promo-file" href={hall.plainUrl} download={hall.plainUrl.split('/').pop()}
          aria-label={describe(copy.downloadPlain, hall.plainBytes)}>
          <Download size={16} aria-hidden="true" />
          <span>{copy.downloadPlain}</span>
          <small>{formatByteSize(hall.plainBytes)}</small>
        </a>
      </div>
    </li>
  );
}

function MapsSection({ locale, copy, page, onPreview }: {
  locale: SupportedLocale; copy: MapsCopy; page: PageCopy; onPreview: (hall: C109HallSpec) => void;
}) {
  const titleId = useId();
  const [day, setDay] = useState<C109EventDay | null>(null);
  const hallsOn = (value: C109EventDay | null) =>
    C109_HALL_SPECS.filter(hall => value === null || hall.days.includes(value));
  const filters: readonly { value: C109EventDay | null; label: string }[] = [
    { value: null, label: copy.filterAll },
    ...C109_EVENT_DAYS.map(({ day: value, date }) => ({
      value, label: fillPromoCopy(copy.filterDay, { day: value, date: date.slice(5).replace('-', '/') }),
    })),
  ];

  return (
    <section className="promo-section promo-maps" id="promo-c109-maps" aria-labelledby={titleId}>
      <header className="promo-section-head">
        <p className="promo-eyebrow">{copy.eyebrow}</p>
        <h2 id={titleId}>{copy.title}</h2>
        <p className="promo-section-lead">{copy.description}</p>
      </header>

      <ZipBanner copy={copy} page={page} />
      <ImportGuide guide={copy.guide} />

      <div className="promo-chips promo-days" role="group" aria-label={copy.filterAria}>
        {filters.map(({ value, label }) => (
          <button key={label} type="button" className="promo-chip" aria-pressed={value === day} onClick={() => setDay(value)}>
            {label}<b>{hallsOn(value).length}</b>
          </button>
        ))}
      </div>
      <ul className="promo-hall-grid">
        {hallsOn(day).map(hall => (
          <HallCard key={hall.slug} hall={hall} locale={locale} copy={copy} page={page} onPreview={onPreview} />
        ))}
      </ul>
      <p className="promo-disclaimer">{copy.disclaimer}</p>
    </section>
  );
}

/* ------------------------------------------------------------------- Page */

/** Public `#promo` page: film, hands-on samples and the C109 map downloads, all without signing in. */
export default function PromoHubPage({ appVersion, onNavigate }: PromoHubPageProps) {
  const { locale } = useLocale();
  const copy = resolvePromoCopy(locale);
  const page = PAGE_COPY[locale];
  const [previewHall, setPreviewHall] = useState<C109HallSpec | null>(null);
  const closePreview = useCallback(() => setPreviewHall(null), []);
  const { hero, footer } = copy;
  const stats = [
    { value: C109_ALL_HALLS_ZIP.hallCount, label: hero.statHalls },
    { value: C109_ALL_HALLS_ZIP.totalBoothDefs, label: hero.statBooths },
    { value: C109_EVENT_DAYS.length, label: hero.statDays },
  ];

  return (
    <div className="promo-root" id="promo-top" lang={locale} data-ui-root="" data-ui-scene="crisp">
      <header className="promo-topbar">
        <button type="button" className="promo-brand" onClick={() => onNavigate('overview')}>
          <img src="/icon.svg" alt="" width="30" height="30" />
          <strong>ソクバイ</strong>
          <span className="promo-version">v{appVersion}</span>
        </button>
        <nav className="promo-tabs" aria-label={page.tabsAria}>
          {PUBLIC_TABS.map(tab => (
            <button key={tab} type="button" className="promo-tab" aria-current={tab === 'promo' ? 'page' : undefined}
              onClick={() => {
                if (tab === 'promo') window.scrollTo({ top: 0, behavior: 'smooth' });
                else onNavigate(tab);
              }}>{page.tabs[tab]}</button>
          ))}
        </nav>
        <div className="promo-topbar-tools">
          <LanguageSwitcher compact />
          <div className="promo-appearance">
            <AppearanceSwitcher variant="popover" scene="crisp" side="bottom" align="end" />
          </div>
          <button type="button" className="promo-btn is-primary is-compact" onClick={() => onNavigate('environment')}>
            {copy.nav.signIn}
          </button>
        </div>
      </header>

      <main>
        <section className="promo-hero">
          <div className="promo-hero-copy">
            <p className="promo-eyebrow">ソクバイ v{appVersion} · skby.app</p>
            <h1><span>{hero.titleLine1}</span> <span>{hero.titleLine2}</span></h1>
            <p className="promo-hero-lead">{hero.description}</p>
            <div className="promo-actions">
              <button type="button" className="promo-btn is-primary is-large" onClick={() => onNavigate('environment')}>
                {page.enter}<ArrowRight size={18} aria-hidden="true" />
              </button>
              <div className="promo-jumps" role="group" aria-label={copy.nav.aria}>
                <button type="button" className="promo-chip" onClick={() => scrollToSection('promo-theater')}>
                  <Play size={14} aria-hidden="true" />{hero.ctaWatch}
                </button>
                <button type="button" className="promo-chip" onClick={() => scrollToSection('promo-playground')}>
                  <Stamp size={14} aria-hidden="true" />{copy.nav.playground}
                </button>
                <button type="button" className="promo-chip" onClick={() => scrollToSection('promo-c109-maps')}>
                  <MapPinned size={14} aria-hidden="true" />{hero.ctaMaps}
                </button>
              </div>
            </div>
          </div>
          <ul className="promo-stats">
            {stats.map(({ value, label }) => <li key={label}><strong>{formatCount(value)}</strong><span>{label}</span></li>)}
          </ul>
        </section>

        {/* Both sections bring their own `<section id>` and read the locale themselves. */}
        <PromoVideoTheater />
        <PromoMicroPlayground />
        <MapsSection locale={locale} copy={copy.maps} page={page} onPreview={setPreviewHall} />
      </main>

      <footer className="promo-footer">
        <div className="promo-closing">
          <h2>{footer.title}</h2>
          <p>{footer.description}</p>
          <div className="promo-actions">
            <button type="button" className="promo-btn is-primary is-large" onClick={() => onNavigate('environment')}>
              <LogIn size={17} aria-hidden="true" />{footer.signIn}
            </button>
            <button type="button" className="promo-btn is-large" onClick={() => onNavigate('field')}>
              <Zap size={17} aria-hidden="true" />{footer.demo}
            </button>
            <button type="button" className="promo-link" onClick={() => onNavigate('roadmap')}>
              {page.tabs.roadmap}<ArrowRight size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="promo-legal">
          <p>{footer.legal}</p>
          <button type="button" className="promo-link" onClick={() => scrollToSection('promo-top')}>
            <ArrowUp size={15} aria-hidden="true" />{footer.backToTop}
          </button>
        </div>
      </footer>

      <C109MapPreviewModal hall={previewHall} locale={locale} copy={copy} onClose={closePreview} />
    </div>
  );
}

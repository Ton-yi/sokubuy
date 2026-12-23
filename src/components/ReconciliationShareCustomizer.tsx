import { useId, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import {
  DEFAULT_FX_RATES,
  SUMMARY_FX_CURRENCIES,
  createDefaultSummaryCustomOptions,
  type SummaryCardLayout,
  type SummaryFxCurrency,
  type SummaryImageCustomOptions,
} from '../lib/reconciliation-summary-options.ts';
import { useTasksMessages, type TasksMessageKey } from '../i18n/tasks.ts';

export interface ReconciliationShareCustomizerProps {
  options: SummaryImageCustomOptions;
  onChange: (next: SummaryImageCustomOptions) => void;
  onReset: () => void;
  variant: 'mobile' | 'desktop';
  loadingThumbnails?: boolean;
}

type ToggleKey = 'includeOshinagaki' | 'showBoothInfo' | 'showUnfulfilled' | 'showFxSummary' | 'showFooterNote' | 'showVerifiedStamp';

const LAYOUTS: readonly { id: SummaryCardLayout; label: TasksMessageKey }[] = [
  { id: 'receipt', label: 'recShareLayoutReceipt' },
  { id: 'oshinagaki', label: 'recShareLayoutOshinagaki' },
];

const TOGGLES: readonly { key: ToggleKey; label: TasksMessageKey }[] = [
  { key: 'includeOshinagaki', label: 'recShareOptOshinagaki' },
  { key: 'showBoothInfo', label: 'recShareOptBoothInfo' },
  { key: 'showUnfulfilled', label: 'recShareOptUnfulfilled' },
  { key: 'showFxSummary', label: 'recShareOptFxSummary' },
  { key: 'showFooterNote', label: 'recShareOptFooterNote' },
  { key: 'showVerifiedStamp', label: 'recShareOptVerifiedStamp' },
];

const NOTE_MAX = 200;
const RATE_MAX = 100;
const FEE_MAX = 10_000_000;

/** How many of the six blocks are switched on, for the collapsed mobile bar. */
export function countActiveSummaryBlocks(options: SummaryImageCustomOptions): number {
  return TOGGLES.filter(({ key }) => options[key]).length;
}

function matchesDefaults(options: SummaryImageCustomOptions): boolean {
  const defaults = createDefaultSummaryCustomOptions();
  return (Object.keys(defaults) as (keyof SummaryImageCustomOptions)[]).every(key => options[key] === defaults[key]);
}

/** Full-width digits and the CJK full stop come straight from Chinese and Japanese keyboards. */
function normalizeDigits(text: string): string {
  return text.normalize('NFKC').replace(/。/g, '.').trim();
}

function parseRate(text: string): number | null {
  const clean = normalizeDigits(text);
  if (!/^(\d+\.?\d*|\.\d+)$/.test(clean)) return null;
  const value = Number(clean);
  return value <= RATE_MAX ? value : null;
}

/** An emptied fee field means no fee. */
function parseFee(text: string): number | null {
  const clean = normalizeDigits(text).replace(/,/g, '');
  if (!/^\d*$/.test(clean)) return null;
  const value = Number(clean);
  return value <= FEE_MAX ? value : null;
}

/** Keeps the typed text as a draft, passes on usable numbers only, and shows the value in use after blur. */
function NumberField({ label, value, inputMode, parse, onChange }: {
  label: string;
  value: number;
  inputMode: 'decimal' | 'numeric';
  parse: (text: string) => number | null;
  onChange: (next: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const invalid = draft !== null && draft.trim() !== '' && parse(draft) === null;
  const edit = (text: string) => {
    setDraft(text);
    const next = parse(text);
    if (next !== null && next !== value) onChange(next);
  };
  return <label className="rec-customizer__field">
    <span>{label}</span>
    <input type="text" inputMode={inputMode} autoComplete="off" value={draft ?? String(value)} aria-invalid={invalid || undefined}
      onChange={event => edit(event.target.value)} onBlur={() => setDraft(null)} />
  </label>;
}

export function ReconciliationShareCustomizer({ options, onChange, onReset, variant, loadingThumbnails }: ReconciliationShareCustomizerProps) {
  const { t } = useTasksMessages();
  const id = useId();
  const patch = (change: Partial<SummaryImageCustomOptions>) => onChange({ ...options, ...change });

  const selectCurrency = (fxCurrency: SummaryFxCurrency) => {
    if (fxCurrency === options.fxCurrency) return;
    const untouched = Math.abs(options.fxRate - DEFAULT_FX_RATES[options.fxCurrency]) < 1e-9;
    patch({ fxCurrency, fxRate: untouched ? DEFAULT_FX_RATES[fxCurrency] : options.fxRate });
  };

  return <section className="rec-customizer" data-variant={variant} aria-labelledby={`${id}-title`}>
    <div className="rec-customizer__head">
      <h3 id={`${id}-title`}>{t('recShareCustomizeHeading')}</h3>
      <button type="button" className="rec-customizer__reset" disabled={matchesDefaults(options)} onClick={onReset}>
        <RotateCcw size={14} aria-hidden="true" /> {t('recShareResetDefaults')}
      </button>
    </div>

    <div className="rec-customizer__seg" role="group" aria-label={t('recShareLayoutAria')}>
      {LAYOUTS.map(layout => <button key={layout.id} type="button" aria-pressed={options.layout === layout.id}
        onClick={() => patch({ layout: layout.id })}>{t(layout.label)}</button>)}
    </div>

    <div className="rec-customizer__toggles" role="group" aria-label={t('recShareBlocksAria')}>
      {TOGGLES.map(({ key, label }) => <button key={key} type="button" role="switch" aria-checked={options[key]}
        onClick={() => onChange({ ...options, [key]: !options[key] })}>{t(label)}</button>)}
    </div>

    {loadingThumbnails && options.includeOshinagaki && <span className="rec-customizer__thumb-status" role="status">
      {t('recShareLoadingThumbs')}
    </span>}

    {(options.showFxSummary || options.showFooterNote) && <div className="rec-customizer__fields">
      {options.showFxSummary && <>
        <div className="rec-customizer__field" data-wide="">
          <span id={`${id}-currency`}>{t('recShareFxCurrencyLabel')}</span>
          <div className="rec-customizer__currencies" role="group" aria-labelledby={`${id}-currency`}>
            {SUMMARY_FX_CURRENCIES.map(currency => <button key={currency} type="button" aria-pressed={options.fxCurrency === currency}
              onClick={() => selectCurrency(currency)}>{currency}</button>)}
          </div>
        </div>
        <NumberField label={t('recShareFxRateLabel', { currency: options.fxCurrency })} value={options.fxRate}
          inputMode="decimal" parse={parseRate} onChange={fxRate => patch({ fxRate })} />
        <NumberField label={t('recShareServiceFeeLabel')} value={options.serviceFeeJpy}
          inputMode="numeric" parse={parseFee} onChange={serviceFeeJpy => patch({ serviceFeeJpy })} />
      </>}
      {options.showFooterNote && <div className="rec-customizer__field" data-wide="">
        <div className="rec-customizer__note-head">
          <label htmlFor={`${id}-note`}>{t('recShareFooterNoteLabel')}</label>
          <span aria-hidden="true">{options.footerNote.length}/{NOTE_MAX}</span>
        </div>
        <textarea id={`${id}-note`} rows={2} maxLength={NOTE_MAX} placeholder={t('recShareFooterNotePlaceholder')}
          value={options.footerNote} onChange={event => patch({ footerNote: event.target.value })} />
      </div>}
    </div>}
  </section>;
}

export default ReconciliationShareCustomizer;

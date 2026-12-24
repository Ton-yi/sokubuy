import { useId, useState, type ReactNode } from 'react';
import { Dices, KeyRound } from 'lucide-react';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import {
  generateReadablePassphrase,
  inspectPassphraseInput,
  type PassphraseInputStatus,
} from '../../lib/access-passphrase-ux.ts';
import { Button } from '../../ui/index.ts';
import './event-studio-upgrade.css';

type StripCopy = {
  title: string;
  hint: string;
  generateAll: string;
  rerollAll: string;
  empty: string;
  needDate: string;
  field: (who: string) => string;
  roll: (who: string) => string;
  tooShort: string;
  tooLong: string;
  invalidChars: string;
};

const COPY: Readonly<Record<'zh' | 'ja' | 'en', StripCopy>> = {
  zh: {
    title: '按日暗号',
    hint: '凭当天暗号只能加入那一天。留空的日子可以稍后再设。',
    generateAll: '一键生成全部按日暗号',
    rerollAll: '全部重新生成',
    empty: '未设置',
    needDate: '请先选择日期',
    field: who => `${who} 的暗号`,
    roll: who => `随机生成 ${who} 的暗号`,
    tooShort: '太短：至少 6 个半角字符，或 2 个汉字、假名。',
    tooLong: '太长：半角最多 64 个字符，汉字、假名最多 42 个。',
    invalidChars: '含有不能使用的字符，请重新输入。',
  },
  ja: {
    title: '日別の合言葉',
    hint: 'その日の合言葉で参加できるのは、その日だけです。空欄の日は後から設定できます。',
    generateAll: '全日程の合言葉をまとめて生成',
    rerollAll: 'すべて作り直す',
    empty: '未設定',
    needDate: '先に日付を選択してください',
    field: who => `${who} の合言葉`,
    roll: who => `${who} の合言葉をランダム生成`,
    tooShort: '短すぎます。半角 6 文字以上、または漢字・かな 2 文字以上で入力してください。',
    tooLong: '長すぎます。半角は 64 文字、漢字・かなは 42 文字までです。',
    invalidChars: '使用できない文字が含まれています。入力し直してください。',
  },
  en: {
    title: 'Passphrases by day',
    hint: 'A day passphrase only lets people join that day. Days left blank can be set later.',
    generateAll: 'Generate all day passphrases',
    rerollAll: 'Regenerate all',
    empty: 'Not set',
    needDate: 'Choose a date first',
    field: who => `Passphrase for ${who}`,
    roll: who => `Generate a random passphrase for ${who}`,
    tooShort: 'Too short: use at least 6 letters or digits, or 2 kanji or kana.',
    tooLong: 'Too long: up to 64 letters or digits, or 42 kanji or kana.',
    invalidChars: 'Contains characters that cannot be used. Please re-enter it.',
  },
};

const copyFor = (locale: string): StripCopy =>
  (locale.startsWith('ja') ? COPY.ja : locale.startsWith('en') ? COPY.en : COPY.zh);

function problemText(status: PassphraseInputStatus, copy: StripCopy): string | null {
  if (status === 'too_short') return copy.tooShort;
  if (status === 'too_long_chars' || status === 'too_long_bytes') return copy.tooLong;
  return status === 'invalid_control' ? copy.invalidChars : null;
}

export type ActivityCreateDayPassphraseStripProps = {
  dates: readonly string[];
  dayPassphrases: Readonly<Record<string, string>>;
  /** Without a handler only the activity-wide row is shown. */
  onDayPassphrasesChange?: (next: Record<string, string>) => void;
  disabled?: boolean;
  /** The activity-wide passphrase field, rendered under the day cells. */
  activityWide?: ReactNode;
};

/** One cell per event day, on the same `.esu-day-grid` columns as the day chips above it. */
export function ActivityCreateDayPassphraseStrip({
  dates, dayPassphrases, onDayPassphrasesChange, disabled = false, activityWide,
}: ActivityCreateDayPassphraseStripProps) {
  const { locale } = useWorkspaceMessages();
  const copy = copyFor(locale);
  const baseId = useId();
  const [rolls, setRolls] = useState<Readonly<Record<string, number>>>({});

  const filledDates = [...new Set(dates.filter(Boolean))];
  const unsetDates = filledDates.filter(date => !dayPassphrases[date]?.trim());

  const setDay = (date: string, value: string) => {
    const next = { ...dayPassphrases };
    if (value) next[date] = value;
    else delete next[date];
    onDayPassphrasesChange?.(next);
  };

  const generateFor = (targets: readonly string[]) => {
    if (disabled || targets.length === 0) return;
    const next = { ...dayPassphrases };
    for (const date of targets) next[date] = generateReadablePassphrase();
    onDayPassphrasesChange?.(next);
    setRolls(prev => ({ ...prev, ...Object.fromEntries(targets.map(date => [date, (prev[date] ?? 0) + 1])) }));
  };

  return (
    <section className="esu-daypass" aria-labelledby={`${baseId}-title`}>
      <header className="esu-daypass-head">
        <KeyRound size={15} aria-hidden="true" />
        <div className="esu-daypass-heading">
          <h4 id={`${baseId}-title`}>{copy.title}</h4>
          {onDayPassphrasesChange && <p>{copy.hint}</p>}
        </div>
        {onDayPassphrasesChange && (
          // Typed passphrases survive the first press; only the relabelled button replaces them.
          <Button variant="secondary" size="sm" scene="crisp" disabled={disabled || filledDates.length === 0}
            onClick={() => generateFor(unsetDates.length > 0 ? unsetDates : filledDates)}>
            <Dices size={14} aria-hidden="true" />
            {filledDates.length > 0 && unsetDates.length === 0 ? copy.rerollAll : copy.generateAll}
          </Button>
        )}
      </header>

      {onDayPassphrasesChange && (
        <ol className="esu-day-grid">
          {dates.map((date, index) => {
            const badge = `D${index + 1}`;
            const who = date ? `${badge} ${date.slice(5).replace('-', '/')}` : badge;
            const value = date ? dayPassphrases[date] ?? '' : '';
            const problem = problemText(inspectPassphraseInput(value).status, copy);
            const problemId = `${baseId}-problem-${index}`;
            const roll = date ? rolls[date] ?? 0 : 0;
            return (
              <li key={index} className="esu-daypass-cell" data-invalid={problem ? '' : undefined}>
                <div className="esu-daypass-field">
                  <span className="esu-day-badge" aria-hidden="true">{badge}</span>
                  <input type="text" value={value} disabled={disabled || !date}
                    placeholder={date ? copy.empty : copy.needDate} aria-label={copy.field(who)}
                    aria-invalid={problem ? true : undefined} aria-describedby={problem ? problemId : undefined}
                    autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                    onChange={event => setDay(date, event.target.value)} />
                  <button type="button" className="esu-icon-btn" data-act="roll" disabled={disabled || !date}
                    aria-label={copy.roll(who)} title={copy.roll(who)} onClick={() => generateFor([date])}>
                    <Dices size={16} aria-hidden="true" />
                  </button>
                  {roll > 0 && <span key={roll} className="esu-daypass-flash" aria-hidden="true" />}
                </div>
                {problem && <p id={problemId} className="esu-daypass-problem">{problem}</p>}
              </li>
            );
          })}
        </ol>
      )}

      {activityWide && <div className="esu-daypass-wide">{activityWide}</div>}
    </section>
  );
}

import './nextgen-lab.css';
import './nextgen-studios-a.css';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Check, Copy, Flag, Plus, RefreshCw, X } from 'lucide-react';
import { useLocale, type SupportedLocale } from '../../../i18n/index.ts';
import { createInitialEventWizard } from './nextgen-fixtures.ts';
import { tr } from './nextgen-i18n.ts';
import { buildEventShortUrl, normalizeEventSlug, shouldSimplifyDayHallSelectors } from './nextgen-model.ts';
import type { EventPriorityMode, NextgenEventDayConfig as Day, NextgenEventWizardState as Wizard, NextgenStudioId } from './nextgen-types.ts';

export interface EventStudioNextProps {
  onOpenStudio?: (studio: NextgenStudioId) => void;
  onToast: (msg: string) => void;
}

/** zh / ja / en copy, and `tr` bound to the current locale. */
type Phrase = readonly [zh: string, ja: string, en: string];
type Translate = (...phrase: Phrase) => string;
type StepId = 'brand' | 'days' | 'access' | 'style';
interface StepProps { t: Translate; wizard: Wizard; patch: (part: Partial<Wizard>) => void }

const SEED = createInitialEventWizard();
const MAX_DAYS = 4;
const HALLS = ['東1-3', '東4-6', '西1-2', '南1-2'] as const;
const STEPS: ReadonlyArray<{ id: StepId; label: Phrase }> = [
  { id: 'brand', label: ['团队品牌与配色', 'チームと配色', 'Brand & palette'] }, { id: 'days', label: ['多日日程与展厅', '日程とホール', 'Days & halls'] },
  { id: 'access', label: ['暗号、Slug 与频道', '合言葉・Slug・チャット', 'Passphrases, slug & chat'] }, { id: 'style', label: ['偏好与优先级', '設定と優先度', 'Preferences & priority'] },
];
const PALETTES: ReadonlyArray<{ id: Wizard['teamPalette']; label: Phrase }> = [
  { id: 'pine', label: ['松绿', '松葉', 'Pine'] }, { id: 'sky', label: ['天蓝', '空', 'Sky'] },
  { id: 'terracotta', label: ['赤陶', 'テラコッタ', 'Terracotta'] }, { id: 'indigo', label: ['靛青', '藍', 'Indigo'] },
];
const PRIORITY_COPY: Record<EventPriorityMode, { label: Phrase; note: Phrase }> = {
  three_tier: { label: ['三档 (S / A / B)', '3段階 (S / A / B)', '3-tier (S / A / B)'], note: ['每个摊位都带档位', '全ブースに段階を表示', 'Every booth carries its tier'] },
  single: { label: ['仅高优标记', '高優先のみ', 'Flag only'], note: ['只标出必须先跑的摊位', '最優先のブースだけに印を表示', 'Only must-run booths get a flag'] },
  off: { label: ['关闭', 'オフ', 'Off'], note: ['列表和地图都不显示优先级', '一覧とマップに優先度を表示しません', 'Lists and maps show no priority'] },
};
const SAMPLE_BOOTHS = [['S', '東A-12a', 'solid-ink'], ['A', '西あ-04b', 'soft-pill'], ['B', '南ソ-11ab', 'outline-tag']] as const;
const WORDS = ['kaze', 'tsuki', 'hoshi', 'yuki', 'sora', 'nami', 'hana', 'tori', 'mori', 'kumo', 'asa', 'umi'] as const;

const shortDate = (date: string) => date.slice(5).replace('-', '/');
const cleanCode = (raw: string) => Array.from(raw.trim().toUpperCase()).slice(0, 2).join('');
const hasSlugText = (raw: string) => /[a-z0-9]/i.test(raw);
const seedChat = (dayNumber: number) => `C109 Day${dayNumber} 现场主频道`;
const randomBelow = (max: number) => crypto.getRandomValues(new Uint32Array(1))[0] % max;
const newPassphrase = () => `${WORDS[randomBelow(WORDS.length)]}-${WORDS[randomBelow(WORDS.length)]}-${10 + randomBelow(90)}`;
const changeDay = (days: readonly Day[], id: string, change: (day: Day) => Day) => days.map(day => (day.id === id ? change(day) : day));

/** Sorts by date and renumbers. A chat room still carrying its default name follows the new number. */
const renumberDays = (days: readonly Day[]): Day[] => [...days].sort((a, b) => a.date.localeCompare(b.date)).map((day, index) => ({
  ...day, dayNumber: index + 1, chatRoomName: day.chatRoomName === seedChat(day.dayNumber) ? seedChat(index + 1) : day.chatRoomName,
}));

/** Restores a removed C109 day first; after that, the day following the last one. */
function nextDay(days: readonly Day[]): Day {
  const removed = SEED.days.find(seed => days.every(day => day.date !== seed.date));
  if (removed) return removed;
  const last = days[days.length - 1];
  const date = new Date(Date.parse(`${last.date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const dayNumber = days.length + 1;
  return { ...last, id: `day-${date}`, date, dayNumber, labelZh: '', labelJa: '', labelEn: '', runnerPassphrase: '', helperPassphrase: '', chatRoomName: seedChat(dayNumber) };
}

/** The first thing that stops this step from being complete, in words the user can act on. */
function findIssue(step: StepId, wizard: Wizard, t: Translate): string | null {
  if (step === 'brand' && !wizard.teamName.trim()) return t('请填写团队名称', 'チーム名を入力してください', 'Enter a team name');
  if (step === 'brand' && Array.from(cleanCode(wizard.teamCode)).length !== 2) return t('短代号需要 2 个字符', '略称は 2 文字で入力してください', 'The short code needs 2 characters');
  if (step === 'brand' && !wizard.eventTitle.trim()) return t('请填写活动名称', 'イベント名を入力してください', 'Enter an event title');
  const empty = wizard.days.find(day => day.halls.length === 0);
  if (step === 'days' && empty) return t(`${shortDate(empty.date)} 至少选一个展厅`, `${shortDate(empty.date)} のホールを 1 つ以上選んでください`, `Pick at least one hall for ${shortDate(empty.date)}`);
  if (step === 'access' && !hasSlugText(wizard.customSlug)) return t('Slug 至少要有一个英文字母或数字', 'Slug には英数字が 1 文字以上必要です', 'The slug needs at least one letter or digit');
  return null;
}

const Section = ({ id, title, note, action, plain = false, children }: { id: string; title: string; note?: string; action?: ReactNode; plain?: boolean; children: ReactNode }) => (
  <section className={plain ? 'nx-wiz-section' : 'nx-panel nx-wiz-section'} aria-labelledby={`nx-wiz-${id}`}>
    <div className="nx-panel-head"><h3 className="nx-panel-title" id={`nx-wiz-${id}`}>{title}</h3>{note ? <span className="nx-panel-note">{note}</span> : null}{action}</div>
    {children}
  </section>
);

const Field = ({ label, hint, value, onChange, onBlur, maxLength = 60, mono = false }: { label: string; hint?: string; value: string; onChange: (value: string) => void; onBlur?: () => void; maxLength?: number; mono?: boolean }) => (
  <label className="nx-wiz-field">
    {label}
    <input className={mono ? 'nx-input nx-mono' : 'nx-input'} type="text" value={value} maxLength={maxLength} spellCheck={false} autoCapitalize={mono ? 'none' : undefined}
      autoComplete="off" onChange={event => onChange(event.target.value)} onBlur={onBlur} />
    {hint ? <small>{hint}</small> : null}
  </label>
);

/** Sample booths the way lists show them under this mode: every tier, a flag on S only, or bare codes. */
const PriorityPreview = ({ t, mode, count }: { t: Translate; mode: EventPriorityMode; count: number }) => (
  <ul className="nx-wiz-prio-preview">
    {SAMPLE_BOOTHS.slice(0, count).map(([tier, code, variant]) => (
      <li key={code}>
        {mode === 'three_tier' ? <span className="nx-prio" data-variant={variant}>{tier}</span> : null}
        {mode === 'single' && tier === 'S' ? <span className="nx-prio" data-variant="solid-ink"><Flag size={13} role="img" aria-label={t('高优先', '高優先', 'High priority')} /></span> : null}
        <span className="nx-mono" lang="ja">{code}</span>
      </li>
    ))}
  </ul>
);

const BrandStep = ({ t, wizard, patch }: StepProps) => (
  <>
    <Section id="team" title={t('团队', 'チーム', 'Team')}>
      <div className="nx-wiz-fields">
        <Field label={t('团队名称', 'チーム名', 'Team name')} value={wizard.teamName} onChange={teamName => patch({ teamName })} />
        <Field label={t('短代号', '略称', 'Short code')} hint={t('2 个字符，用在图标和窄屏上', '2 文字。アイコンや狭い画面で使用', '2 characters, for icons and narrow screens')}
          value={wizard.teamCode} maxLength={2} onChange={teamCode => patch({ teamCode })} onBlur={() => patch({ teamCode: cleanCode(wizard.teamCode) })} />
      </div>
      <div className="nx-wiz-field" role="group" aria-labelledby="nx-wiz-palette">
        <span id="nx-wiz-palette">{t('团队配色', 'チームカラー', 'Team palette')}</span>
        <div className="nx-wiz-swatches">
          {PALETTES.map(({ id, label }) => <button key={id} type="button" className="nx-wiz-swatch" data-palette={id} aria-pressed={wizard.teamPalette === id} onClick={() => patch({ teamPalette: id })}>{t(...label)}</button>)}
        </div>
      </div>
    </Section>
    <Section id="event" title={t('活动', 'イベント', 'Event')}>
      <div className="nx-wiz-fields">
        <Field label={t('活动名称', 'イベント名', 'Event title')} value={wizard.eventTitle} onChange={eventTitle => patch({ eventTitle })} />
        <Field label={t('会场', '会場', 'Venue')} value={wizard.venueName} onChange={venueName => patch({ venueName })} />
      </div>
    </Section>
  </>
);

function DaysStep({ t, wizard, patch, locale }: StepProps & { locale: SupportedLocale }) {
  const { days, autoSimplifySingleHall: simplify } = wizard;
  const [peekId, setPeekId] = useState(days[0].id);
  const peek = days.find(day => day.id === peekId) ?? days[0];
  const upcoming = nextDay(days);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const [showDays, showHalls] = [days.length > 1 || !simplify, peek.halls.length > 1 || !simplify];
  const collapsed = simplify && shouldSimplifyDayHallSelectors(days.length, peek.halls.length);
  /** Weekday, plus the theme the fixture label carries in brackets. */
  const dayNote = (day: Day) => [weekday.format(new Date(`${day.date}T00:00:00Z`)), t(day.labelZh, day.labelJa, day.labelEn).match(/[（(](.+?)[）)]/)?.[1]].filter(Boolean).join(' · ');
  const toggleHall = (id: string, hall: string) => patch({ days: changeDay(days, id, day => ({ ...day, halls: HALLS.filter(item => (item === hall) !== day.halls.includes(item)) })) });
  const addDay = () => patch({ days: renumberDays([...days, { ...upcoming, runnerPassphrase: upcoming.runnerPassphrase || newPassphrase(), helperPassphrase: upcoming.helperPassphrase || newPassphrase() }]) });
  const outcome = peek.halls.length === 0 ? t('这天还没选展厅', 'この日のホールは未選択です', 'No halls picked for this day') : collapsed ? t('只有 1 天 1 馆，选择栏整个收起', '1日・1ホールなので選択欄ごと非表示', 'One day, one hall: the whole bar is hidden')
    : !simplify ? t('自动精简已关闭，两栏都保留', '自動簡略化オフ・両方とも表示', 'Auto-simplify is off, so both stay')
      : !showDays ? t('只有 1 天，日期栏自动收起', '1日のみなので日付欄は自動で非表示', 'One day only, so the day tabs are hidden')
        : !showHalls ? t('这天只有 1 个馆，展厅栏自动收起', 'この日は1ホールなのでホール欄は非表示', 'One hall that day, so the hall tabs are hidden')
          : t('多天多馆，日期和展厅都要选', '複数日・複数ホールなので両方表示', 'Several days and halls, so both show');
  return (
    <>
      <Section id="days" plain title={t('活动日和当天开放的展厅', '開催日と当日のホール', 'Event days and open halls')} action={days.length < MAX_DAYS ? (
        <button type="button" className="nx-btn nx-btn--sm" onClick={addDay}><Plus size={15} aria-hidden="true" />{t('添加活动日', '開催日を追加', 'Add a day')}<span className="nx-mono">{shortDate(upcoming.date)}</span></button>
      ) : null}>
        <div className="nx-wiz-days">
          {days.map(day => (
            <article key={day.id} className="nx-wiz-day nx-enter">
              <time className="nx-wiz-day-date" dateTime={day.date}>{shortDate(day.date)}</time>
              <div className="nx-wiz-day-copy">{t(`第 ${day.dayNumber} 日`, `${day.dayNumber}日目`, `Day ${day.dayNumber}`)}<small>{dayNote(day)}</small></div>
              {days.length > 1 ? <button type="button" className="nx-btn nx-btn--icon nx-btn--ghost" onClick={() => patch({ days: renumberDays(days.filter(item => item.id !== day.id)) })}
                aria-label={t(`移除 ${shortDate(day.date)}`, `${shortDate(day.date)} を外す`, `Remove ${shortDate(day.date)}`)}><X size={17} aria-hidden="true" /></button> : null}
              <div className="nx-wiz-halls" role="group" aria-label={t(`${shortDate(day.date)} 的展厅`, `${shortDate(day.date)} のホール`, `Halls on ${shortDate(day.date)}`)}>
                {HALLS.map(hall => <button key={hall} type="button" className="nx-wiz-hall nx-mono" lang="ja" aria-pressed={day.halls.includes(hall)} onClick={() => toggleHall(day.id, hall)}>{day.halls.includes(hall) ? <Check size={14} aria-hidden="true" /> : null}{hall}</button>)}
              </div>
            </article>
          ))}
        </div>
      </Section>
      <Section id="preview" title={t('跑手看到的选择栏', '担当者に表示される選択欄', 'The selector bar runners get')} note={t('删到只剩 1 天试试', '1日だけに減らして確認', 'Try removing a day')}>
        <div className="nx-wiz-preview">
          {collapsed ? <b className="nx-mono nx-enter" lang="ja">{shortDate(peek.date)} · {peek.halls[0] ?? '…'}</b> : null}
          {showDays ? <div className="nx-seg" role="group" aria-label={t('预览日期', '日付プレビュー', 'Preview day')}>
            {days.map(day => <button key={day.id} type="button" className="nx-mono" aria-pressed={day.id === peek.id} onClick={() => setPeekId(day.id)}>{shortDate(day.date)}</button>)}
          </div> : null}
          {showHalls ? peek.halls.map((hall, index) => <span key={hall} className="nx-badge" data-tone={index === 0 ? 'solid' : undefined} lang="ja">{hall}</span>) : null}
        </div>
        <p className="nx-panel-note" role="status">{outcome}</p>
      </Section>
    </>
  );
}

function AccessStep({ t, wizard, patch, onToast }: StepProps & { onToast: (msg: string) => void }) {
  const [fresh, setFresh] = useState<readonly string[]>([]);
  const url = buildEventShortUrl(wizard.customSlug);
  const slug = url.slice(url.lastIndexOf('/') + 1);
  const [commander, runner, helper] = [t('总指挥', '総司令', 'Commander'), t('跑手', '買い出し担当', 'Runner'), t('帮手', 'ヘルパー', 'Helper')];
  const copy = async (text: string, what: string) => {
    const copied = await navigator.clipboard?.writeText(text).then(() => true, () => false);
    onToast(copied ? t(`已复制${what}`, `${what}をコピーしました`, `Copied: ${what}`) : t('没能复制，请选中文字手动复制', 'コピーできませんでした。文字を選択してコピーしてください', 'Could not copy. Select the text and copy it by hand'));
  };
  const roll = (apply: (code: string) => Partial<Wizard>) => { const code = newPassphrase(); patch(apply(code)); setFresh([code]); };
  const rollAll = () => {
    const codes = Array.from({ length: 1 + wizard.days.length * 2 }, newPassphrase);
    patch({ commanderPassphrase: codes[0], days: wizard.days.map((day, index) => ({ ...day, runnerPassphrase: codes[index * 2 + 1], helperPassphrase: codes[index * 2 + 2] })) });
    setFresh(codes);
    onToast(t(`${codes.length} 个暗号都已换新`, `合言葉 ${codes.length} 件を再生成しました`, `${codes.length} passphrases regenerated`));
  };
  /** An untouched default room name is shown in the current language; anything typed stays as typed. */
  const chatName = ({ chatRoomName, dayNumber: n }: Day) => (chatRoomName === seedChat(n) ? t(chatRoomName, `C109 ${n}日目 現地メイン`, `C109 Day ${n} main floor`) : chatRoomName);
  /** `label` names the column once the matrix is stacked on phones; without one the cell spans both columns. */
  const passCell = (code: string, owner: string, apply: (code: string) => Partial<Wizard>, label?: string) => (
    <div className="nx-wiz-pass-cell" data-label={label} data-wide={!label}>
      <code key={code} data-flash={fresh.includes(code) ? '' : undefined}>{code}</code>
      <span className="nx-wiz-pass-acts">
        <button type="button" className="nx-btn nx-btn--icon nx-btn--ghost" onClick={() => roll(apply)} aria-label={t(`重新生成${owner}的暗号`, `${owner}の合言葉を再生成`, `Regenerate passphrase: ${owner}`)}><RefreshCw size={16} aria-hidden="true" /></button>
        <button type="button" className="nx-btn nx-btn--icon nx-btn--ghost" onClick={() => void copy(code, owner)} aria-label={t(`复制${owner}的暗号`, `${owner}の合言葉をコピー`, `Copy passphrase: ${owner}`)}><Copy size={16} aria-hidden="true" /></button>
      </span>
    </div>
  );
  const dayCell = (day: Day, field: 'runnerPassphrase' | 'helperPassphrase', label: string) => passCell(day[field], `${shortDate(day.date)} ${label}`, code => ({ days: changeDay(wizard.days, day.id, item => ({ ...item, [field]: code })) }), label);
  return (
    <>
      <Section id="slug" title={t('活动短链接', 'イベント短縮 URL', 'Event short link')}>
        <div className="nx-wiz-slug">
          <Field mono label={t('自定义 Slug', 'カスタム Slug', 'Custom slug')} hint={t('大写、空格和符号会自动整理成小写加连字符', '大文字・空白・記号は小文字とハイフンに自動変換', 'Capitals, spaces and symbols become lowercase and hyphens')}
            value={wizard.customSlug} maxLength={48} onChange={customSlug => patch({ customSlug })} onBlur={() => { if (hasSlugText(wizard.customSlug)) patch({ customSlug: slug }); }} />
          <div className="nx-wiz-slug-live">
            <span>{url.slice(0, url.length - slug.length)}</span><b>{slug}</b>
            <button type="button" className="nx-btn nx-btn--sm nx-btn--spark" onClick={() => void copy(url, t('短链接', '短縮 URL', 'short link'))}><Copy size={15} aria-hidden="true" />{t('复制链接', 'URL をコピー', 'Copy URL')}</button>
          </div>
        </div>
      </Section>
      <Section id="pass" title={t('暗号', '合言葉', 'Passphrases')} note={t('跑手和帮手只能进对应的那一天', '買い出し担当とヘルパーは該当日のみ参加可', 'Runners and helpers only get into their own day')}
        action={<button type="button" className="nx-btn nx-btn--sm" onClick={rollAll}><RefreshCw size={15} aria-hidden="true" />{t('全部换新', 'すべて再生成', 'Regenerate all')}</button>}>
        <div className="nx-wiz-pass">
          <span className="nx-wiz-pass-head">{t('日期', '日付', 'Day')}</span><span className="nx-wiz-pass-head">{runner}</span><span className="nx-wiz-pass-head">{helper}</span>
          <span className="nx-wiz-pass-role">{commander}</span>{passCell(wizard.commanderPassphrase, commander, commanderPassphrase => ({ commanderPassphrase }))}
          {wizard.days.map(day => <Fragment key={day.id}><span className="nx-wiz-pass-role nx-mono">{shortDate(day.date)}</span>{dayCell(day, 'runnerPassphrase', runner)}{dayCell(day, 'helperPassphrase', helper)}</Fragment>)}
        </div>
      </Section>
      <Section id="chat" title={t('现场聊天室', '現地チャット', 'Field chat rooms')} note={t('每天一间', '1日1部屋', 'One room per day')}>
        <div className="nx-wiz-fields">
          {wizard.days.map(day => <Field key={day.id} label={shortDate(day.date)} value={chatName(day)} onChange={chatRoomName => patch({ days: changeDay(wizard.days, day.id, item => ({ ...item, chatRoomName })) })} />)}
        </div>
      </Section>
    </>
  );
}

function StyleStep({ t, wizard, patch }: StepProps) {
  const row = (id: string, title: string, note: string, control: ReactNode) => <div className="nx-wiz-toggle"><span><span id={`nx-wiz-pref-${id}`}>{title}</span><small>{note}</small></span>{control}</div>;
  const toggle = (id: string, on: boolean, set: (next: boolean) => void) => <button type="button" role="switch" className="nx-wiz-switch" aria-checked={on} aria-labelledby={`nx-wiz-pref-${id}`} onClick={() => set(!on)} />;
  const choice = <V extends string>(labelId: string, options: ReadonlyArray<readonly [value: V, label: string]>, current: V, set: (next: V) => void) => (
    <div className="nx-seg" role="group" aria-labelledby={`nx-wiz-${labelId}`}>
      {options.map(([value, label]) => <button key={value} type="button" className="nx-mono" aria-pressed={value === current} onClick={() => set(value)}>{label}</button>)}
    </div>
  );
  return (
    <>
      <Section id="prefs" title={t('活动偏好', 'イベント設定', 'Preferences')}>
        <div>
          {row('simplify', t('单日单馆自动精简', '1日・1ホールは自動で簡略化', 'Simplify single-day, single-hall'), t('只有一个选项的栏目直接收起', '選択肢が 1 つの欄は表示しない', 'Hide any selector with only one option'),
            toggle('simplify', wizard.autoSimplifySingleHall, autoSimplifySingleHall => patch({ autoSimplifySingleHall })))}
          {row('confirm', t('购买人确认', '購入者の確認', 'Buyer confirmation'), t('别人代录的购买，要等购买人本人确认', '代理入力分は購入者本人の確認待ちにする', 'Purchases logged for someone wait for their OK'),
            toggle('confirm', wizard.requireBuyerConfirmation, requireBuyerConfirmation => patch({ requireBuyerConfirmation })))}
          {row('currency', t('结算币种', '精算通貨', 'Settlement currency'), t('对账和总结图用这个币种', '精算とサマリー画像に使う通貨', 'Used for settlement and client cards'),
            choice('pref-currency', [['JPY', 'JPY ¥'], ['CNY', 'CNY ¥']], wizard.currency, currency => patch({ currency })))}
          {row('defer', t('滞后时间默认填法', '後回し時刻の既定入力', 'Default deferral input'), t('现场随时可以换另一种', '現地でいつでも切替可能', 'Runners can switch any time'),
            choice('pref-defer', [['relative', t('20 分钟后', '20分後', 'In 20 min')], ['absolute', '10:55']], wizard.defaultDeferralMode, defaultDeferralMode => patch({ defaultDeferralMode })))}
        </div>
      </Section>
      <Section id="prio" title={t('优先级', '優先度', 'Priority')} note={t(...PRIORITY_COPY[wizard.priorityMode].note)}>
        <div className="nx-wiz-prio">
          {choice('prio', (['three_tier', 'single', 'off'] as const).map(id => [id, t(...PRIORITY_COPY[id].label)] as const), wizard.priorityMode, priorityMode => patch({ priorityMode }))}
          <PriorityPreview t={t} mode={wizard.priorityMode} count={3} />
        </div>
      </Section>
    </>
  );
}

export function EventStudioNext({ onOpenStudio, onToast }: EventStudioNextProps) {
  const { locale } = useLocale();
  const t: Translate = (...phrase) => tr(locale, ...phrase);
  const [wizard, setWizard] = useState(createInitialEventWizard);
  const [step, setStep] = useState<StepId>('brand');
  const [visited, setVisited] = useState<readonly StepId[]>(['brand']);
  const currentTab = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  // Next sits below a long form: bring the step bar back into view, and take over focus if the pressed button is gone.
  useEffect(() => {
    if (!moved.current) return;
    currentTab.current?.scrollIntoView({ block: 'nearest', inline: 'center' });
    if (document.activeElement === document.body) currentTab.current?.focus({ preventScroll: true });
  }, [step]);

  const patch = (part: Partial<Wizard>) => setWizard(prev => ({ ...prev, ...part }));
  const go = (id: StepId) => { moved.current = true; setStep(id); setVisited(prev => (prev.includes(id) ? prev : [...prev, id])); };
  const index = STEPS.findIndex(item => item.id === step);
  const [previous, following] = [STEPS[index - 1], STEPS[index + 1]];
  const issue = findIssue(step, wizard, t);
  const days = t(`${wizard.days.length} 天`, `${wizard.days.length}日間`, wizard.days.length === 1 ? '1 day' : `${wizard.days.length} days`);
  const halls = HALLS.filter(hall => wizard.days.some(day => day.halls.includes(hall))).join(' / ');
  const create = () => {
    const blocked = STEPS.find(({ id }) => findIssue(id, wizard, t));
    if (blocked) { go(blocked.id); onToast(findIssue(blocked.id, wizard, t) ?? ''); return; }
    onToast(t(`已创建「${wizard.eventTitle}」（演示，不会保存）`, `「${wizard.eventTitle}」を作成しました（デモのため保存されません）`, `Created “${wizard.eventTitle}” (demo, nothing is saved)`));
    onOpenStudio?.('maps');
  };
  const props: StepProps = { t, wizard, patch };

  return (
    <div className="nx-wiz">
      <nav className="nx-wiz-steps" aria-label={t('创建步骤', '作成ステップ', 'Setup steps')}>
        {STEPS.map(({ id, label }, position) => {
          const [current, seen, open] = [id === step, visited.includes(id), findIssue(id, wizard, t) !== null];
          return (
            <button key={id} ref={current ? currentTab : undefined} type="button" className="nx-wiz-step" aria-current={current ? 'step' : undefined} data-done={seen && !open && !current} data-issue={seen && open} onClick={() => go(id)}>
              <span className="nx-wiz-step-no">{seen && !open && !current ? <Check size={15} strokeWidth={3} aria-label={t('已完成', '完了', 'Done')} /> : position + 1}</span>{t(...label)}
            </button>
          );
        })}
      </nav>
      <div className="nx-wiz-main">
        <div key={step} className="nx-wiz-section nx-enter">
          {step === 'brand' ? <BrandStep {...props} /> : step === 'days' ? <DaysStep {...props} locale={locale} /> : step === 'access' ? <AccessStep {...props} onToast={onToast} /> : <StyleStep {...props} />}
        </div>
        <div className="nx-wiz-nav">
          {previous ? <button type="button" className="nx-btn nx-btn--ghost" onClick={() => go(previous.id)}><ArrowLeft size={16} aria-hidden="true" />{t(...previous.label)}</button> : null}
          <span className="nx-wiz-issue" role="status">{issue}</span>
          {following ? <button type="button" className="nx-btn" onClick={() => go(following.id)}>{t(...following.label)}<ArrowRight size={16} aria-hidden="true" /></button> : null}
        </div>
      </div>
      <aside className="nx-wiz-aside" aria-label={t('活动预览', 'イベントのプレビュー', 'Event preview')}>
        <div className="nx-wiz-banner" data-palette={wizard.teamPalette}>
          <span key={wizard.teamPalette} className="nx-wiz-banner-ripple" aria-hidden="true" />
          <b className="nx-wiz-banner-code">{cleanCode(wizard.teamCode) || '··'}</b>
          <strong className="nx-wiz-banner-name" lang="ja">{wizard.teamName.trim() || t('未命名团队', '名称未設定のチーム', 'Untitled team')}</strong>
          <span className="nx-wiz-banner-meta" lang="ja">{wizard.eventTitle}</span>
          <span className="nx-wiz-banner-meta nx-mono">{halls ? `${days} · ${halls}` : days}</span>
        </div>
        <div className="nx-panel">
          <dl className="nx-wiz-sum">
            {wizard.days.map(day => <div key={day.id}><dt className="nx-mono">{shortDate(day.date)}</dt><dd className="nx-mono">{day.halls.join(' · ') || t('还没选展厅', 'ホール未選択', 'No halls yet')}</dd></div>)}
            <div><dt>{t('会场', '会場', 'Venue')}</dt><dd lang="ja">{wizard.venueName || '…'}</dd></div>
            <div><dt>{t('短链接', 'URL', 'Link')}</dt><dd className="nx-mono">{`/e/${normalizeEventSlug(wizard.customSlug)}`}</dd></div>
            <div><dt>{t('优先级', '優先度', 'Priority')}</dt><dd>{t(...PRIORITY_COPY[wizard.priorityMode].label)}<PriorityPreview t={t} mode={wizard.priorityMode} count={1} /></dd></div>
          </dl>
          <button type="button" className="nx-btn nx-btn--primary nx-wiz-cta" onClick={create}>{t('创建活动并进入配图矩阵', '作成して配図マトリクスへ', 'Create and open Map Matrix')}<ArrowRight size={17} aria-hidden="true" /></button>
        </div>
      </aside>
    </div>
  );
}

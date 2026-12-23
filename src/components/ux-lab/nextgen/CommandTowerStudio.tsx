import './nextgen-lab.css';
import './nextgen-studios-a.css';
import { useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowRight, ArrowUpRight, Check, Footprints, Send, X } from 'lucide-react';
import { useLocale } from '../../../i18n/index.ts';
import * as fixtures from './nextgen-fixtures.ts';
import { NEXTGEN_STUDIOS, formatJpy, tr } from './nextgen-i18n.ts';
import { acknowledgeCommandAlert, createHallBroadcast, summarizeHallProgress } from './nextgen-model.ts';
import type { AlertKind, CommandViewMode, NextgenBroadcastEntry, NextgenCommandAlert, NextgenHallHeat, NextgenRunner, NextgenStudioId } from './nextgen-types.ts';

export interface CommandTowerStudioProps {
  onOpenStudio?: (studio: NextgenStudioId, boothCode?: string) => void;
  onToast: (msg: string) => void;
}

/** zh / ja / en copy, and `tr` bound to the current locale. */
type Copy = readonly [zh: string, ja: string, en: string];
type Translate = (...copy: Copy) => string;
interface ToneCopy { tone: string; label: Copy }

const ALL = 'ALL';
const LAB_CLOCK = '10:38';
const SEED_BROADCAST_ID = 'bc-seed';
/** The open backup request that low-load runners can be sent to. */
const RESCUE = { hallId: 'east-123', boothCode: '東A-12a', alertId: 'al-1', extraLoad: 2 } as const;

const CROWD: Record<NextgenHallHeat['crowdIndex'], Copy> = { calm: ['平稳', '落ち着き', 'Calm'], busy: ['偏忙', '混雑', 'Busy'], surge: ['拥挤', '大混雑', 'Surge'] };
const RUNNER_STATUS: Record<NextgenRunner['status'], ToneCopy> = {
  purchasing: { tone: 'ok', label: ['购买中', '購入中', 'Buying'] }, moving: { tone: 'info', label: ['移动中', '移動中', 'Moving'] },
  queuing: { tone: 'warn', label: ['排队中', '待機列', 'Queuing'] }, handoff: { tone: 'spark', label: ['交接中', '受け渡し', 'Handoff'] },
};
const ALERT_KIND: Record<AlertKind, ToneCopy> = {
  rescue: { tone: 'solid', label: ['求援', '応援要請', 'Backup'] }, deferral: { tone: 'warn', label: ['滞后', '後回し', 'Deferred'] },
  shortage: { tone: 'danger', label: ['少货', '不足', 'Short'] }, handoff: { tone: 'ok', label: ['可支援', '応援可', 'Available'] },
};
const PRESETS: ReadonlyArray<{ hallId: string; text: Copy }> = [
  { hallId: 'east-123', text: ['東A-12a 请求 2 人分列协助', '東A-12a 2名で分散購入をお願いします', '東A-12a needs 2 people to split the queue'] },
  { hallId: 'west-12', text: ['10:45 西あ-04b 补货，准时返摊', '10:45 西あ-04b 補充あり、時間どおり再訪', '10:45 restock at 西あ-04b, be back on time'] },
  { hallId: ALL, text: ['12:30 东西连廊集合，交接已购品', '12:30 東西連絡通路に集合、購入品を受け渡し', '12:30 regroup at the East–West walkway to hand off'] },
];

const EVENT = fixtures.createInitialEventWizard();
const TASKS = fixtures.createInitialTaskCards();
/** Day plan rows; `anchor` marks the two fixed points of a day, doors open and pack up. */
const SCHEDULE: ReadonlyArray<readonly [dayId: string, clock: string, anchor: boolean, title: Copy, note: Copy]> = [
  ['d1', '08:00', false, ['国际展示场站集合', '国際展示場駅に集合', 'Meet at Kokusai-Tenjijo Station'], ['核对现金、合言叶和预约本单据', '現金・合言葉・取り置き票を確認', 'Check cash, passphrases and pre-order slips']],
  ['d1', '10:30', true, ['开场，先去 東A-12a', '開場、まず 東A-12a へ', 'Doors open, 東A-12a first'], ['壁摊 11 件，每单限 2 套', '壁サークル 11 点・1会計2セットまで', 'Wall booth, 11 items, 2 sets per order']],
  ['d1', '11:15', false, ['西あ-04b 回收色纸', '西あ-04b で色紙を回収', 'Pick up shikishi at 西あ-04b'], ['10:45 补货后再过去', '10:45 の補充後に向かう', 'Go after the 10:45 restock']],
  ['d1', '16:30', true, ['离场，核对当天购入', '撤収、当日の購入を照合', 'Pack up and check the day’s haul'], ['少货的先记下，回去再分', '不足分は記録し、後で仕分け', 'Note anything short, split it later']],
  ['d2', '09:00', false, ['东馆入口集合', '東館入口に集合', 'Meet at the East entrance'], ['补充现金，带好空纸袋', '現金を補充、空き袋も持参', 'Top up cash, bring empty bags']],
  ['d2', '10:30', true, ['开场，按路线巡回', '開場、ルート順に巡回', 'Doors open, follow the route'], ['第 2 日全馆开放', '2日目は全館開放', 'All halls are open on Day 2']],
  ['d2', '13:30', false, ['南ソ-11ab 补齐既刊', '南ソ-11ab で既刊を回収', 'Back issues at 南ソ-11ab'], ['午后人少，不用赶', '午後は空いているので急がない', 'Quieter after lunch, no rush']],
  ['d2', '16:30', true, ['离场，开始分货', '撤収、仕分け開始', 'Pack up and start sorting'], ['按客户分袋后再出总结图', '依頼主別に袋分けしてから画像を作成', 'Bag by client, then export summaries']],
];
const JUMP_HINTS: Partial<Record<NextgenStudioId, Copy>> = {
  studio: ['改日程和合言叶', '日程と合言葉を編集', 'Edit days and passphrases'], maps: ['确认每天用哪张图', '日ごとの配図を確認', 'Check the map for each day'],
  tasks: ['补任务、看品书', 'タスク追加とお品書き', 'Add tasks, browse menus'], field: ['到场后从这里开始', '到着したらここから', 'Start here on arrival'],
  settlement: ['分货并导出长图', '仕分けと長画像の書き出し', 'Sort goods, export cards'],
};

const hasSpareLoad = (runner: NextgenRunner) => runner.activeLoad / runner.maxLoad < 0.6;

/** One more booth done: pending booths first, then deferred ones. Shortages stay open for settlement. */
function tickHall(hall: NextgenHallHeat): NextgenHallHeat {
  if (hall.totalTasks > hall.doneTasks + hall.deferredTasks + hall.shortageTasks) return { ...hall, doneTasks: hall.doneTasks + 1 };
  if (hall.deferredTasks > 0) return { ...hall, doneTasks: hall.doneTasks + 1, deferredTasks: hall.deferredTasks - 1 };
  return hall;
}

function Section({ id, title, note, className = 'nx-cmd-section', children }: { id: string; title: string; note?: string; className?: string; children: ReactNode }) {
  return (
    <section className={className} aria-labelledby={`nx-cmd-${id}`}>
      <div className="nx-panel-head">
        <h3 className="nx-panel-title" id={`nx-cmd-${id}`}>{title}</h3>
        {note ? <span className="nx-panel-note nx-mono">{note}</span> : null}
      </div>
      {children}
    </section>
  );
}

function TickBar({ total, parts, label, solid = false }: { total: number; parts: ReadonlyArray<readonly [part: string, value: number]>; label: string; solid?: boolean }) {
  return (
    <span className={solid ? 'nx-ticks nx-ticks--solid' : 'nx-ticks'} role="img" aria-label={label} style={{ '--n': Math.max(1, total) } as CSSProperties}>
      {parts.map(([part, value]) => <i key={part} data-part={part} style={{ '--v': value } as CSSProperties} />)}
    </span>
  );
}

function HallCard({ hall, t, focused, flash, onFocus, onTick }: { hall: NextgenHallHeat; t: Translate; focused: boolean; flash: boolean; onFocus: () => void; onTick: () => void }) {
  const { doneTasks: done, totalTasks: total, deferredTasks: deferred, shortageTasks: shortage, crowdIndex: crowd, runnersOnFloor: crew } = hall;
  const name = t(hall.nameZh, hall.nameJa, hall.nameEn);
  const cleared = tickHall(hall) === hall;
  return (
    <article className="nx-cmd-hall" data-crowd={crowd} data-focused={focused}>
      <button type="button" className="nx-cmd-hall-hit" aria-pressed={focused} onClick={onFocus} aria-label={t(`聚焦${name}`, `${name}に絞り込む`, `Focus on ${name}`)} />
      <div className="nx-cmd-hall-top">
        <span className="nx-cmd-hall-code" lang="ja">{hall.code}</span><span className="nx-cmd-hall-name">{name}</span>
        <span className="nx-cmd-crowd" data-crowd={crowd}><span className="nx-cmd-bars" aria-hidden="true"><i /><i /><i /></span>{t(...CROWD[crowd])}</span>
      </div>
      <div className="nx-cmd-hall-figure nx-mono">
        <b key={done} data-flash={flash ? '' : undefined}>{done}</b><span>/ {total}</span><em>{Math.round((done / Math.max(1, total)) * 100)}%</em>
      </div>
      <TickBar total={total} parts={[['done', done], ['deferred', deferred], ['shortage', shortage]]} label={t(`${total} 摊中完成 ${done} 摊`, `${total} 件中 ${done} 件完了`, `${done} of ${total} booths done`)} />
      <div className="nx-cmd-hall-foot">
        {deferred > 0 ? <span className="nx-badge" data-tone="warn">{t(...ALERT_KIND.deferral.label)} {deferred}</span> : null}
        {shortage > 0 ? <span className="nx-badge" data-tone="danger">{t(...ALERT_KIND.shortage.label)} {shortage}</span> : null}
        <span className="nx-badge">{t(`${crew} 人在场`, `${crew}名`, `${crew} here`)}</span>
        <button type="button" className="nx-btn nx-btn--sm" disabled={cleared} onClick={onTick}>{cleared ? t('已清完', '巡回済み', 'Cleared') : t('+1 完成', '+1 完了', '+1 done')}</button>
      </div>
    </article>
  );
}

function RunnerRow({ runner, hallCode, t, dim, onSend }: { runner: NextgenRunner; hallCode: string; t: Translate; dim: boolean; onSend: () => void }) {
  const { boothCode, lastPingSec: ping, activeLoad, maxLoad } = runner;
  const status = RUNNER_STATUS[runner.status];
  return (
    <li className="nx-cmd-runner" data-runner-tone={runner.tone} data-dim={dim}>
      <span className="nx-halo" aria-hidden="true" style={{ '--nx-fresh': Math.max(0.04, 1 - ping / 60) } as CSSProperties}>{runner.initial}</span>
      <div className="nx-cmd-who" lang="ja"><strong>{runner.name}</strong><span>{hallCode}<b key={boothCode} className="nx-mono" data-flash={ping === 0 ? '' : undefined}>{boothCode}</b></span></div>
      <div className="nx-cmd-state">
        <span className="nx-badge" data-tone={status.tone}>{t(...status.label)}</span>
        <span className="nx-mono">{ping === 0 ? t('刚刚', 'たった今', 'just now') : t(`${ping} 秒前`, `${ping}秒前`, `${ping}s ago`)}</span>
      </div>
      <div className="nx-cmd-load"><TickBar total={maxLoad} parts={[['load', activeLoad]]} label={t('当前负载', '現在の負荷', 'Current load')} /><span className="nx-mono">{activeLoad}/{maxLoad}</span></div>
      <div className="nx-cmd-act">
        {boothCode === RESCUE.boothCode ? t('负责 A-12a', 'A-12a 担当', 'On A-12a') : hasSpareLoad(runner) ? (
          <button type="button" className="nx-btn nx-btn--sm" onClick={onSend}><Footprints size={15} aria-hidden="true" />{t('派去 A-12a', 'A-12a へ応援', 'Send to A-12a')}</button>
        ) : t('负载较高，先不调', '負荷高め・現状維持', 'Load is high, keep')}
      </div>
    </li>
  );
}

function AlertCard({ alert, t, onAck, onOpenField }: { alert: NextgenCommandAlert; t: Translate; onAck: () => void; onOpenField: () => void }) {
  const { tone, label } = ALERT_KIND[alert.kind];
  const acked = alert.acknowledged;
  return (
    <li className="nx-cmd-alert" data-kind={alert.kind} data-acked={acked}>
      <div className="nx-cmd-alert-top">
        <span className="nx-badge" data-tone={acked ? 'muted' : tone}>{t(...label)}</span><b className="nx-mono" lang="ja">{alert.boothCode}</b><time>{alert.timeClock}</time>
      </div>
      <p className="nx-cmd-alert-title">{t(alert.titleZh, alert.titleJa, alert.titleEn)}</p>
      {acked ? null : <p className="nx-cmd-alert-detail">{t(alert.detailZh, alert.detailJa, alert.detailEn)}</p>}
      <div className="nx-cmd-alert-acts">
        {/* Same element before and after, so keyboard focus survives the acknowledge. */}
        <button type="button" className={acked ? 'nx-btn nx-btn--sm nx-btn--ghost' : 'nx-btn nx-btn--sm'} aria-disabled={acked} onClick={acked ? undefined : onAck}>
          <Check size={15} aria-hidden="true" />{acked ? t('已确认', '確認済み', 'Acknowledged') : t('确认', '確認', 'Acknowledge')}
        </button>
        <button type="button" className="nx-btn nx-btn--sm nx-btn--ghost" onClick={onOpenField}>{t('查看现场', '現地を開く', 'Open Live Field')}<ArrowUpRight size={15} aria-hidden="true" /></button>
      </div>
    </li>
  );
}

function DispatchConsole({ t, halls, target, feed, recipientsOf, onTarget, onSend }: {
  t: Translate; halls: readonly NextgenHallHeat[]; target: string; feed: readonly NextgenBroadcastEntry[];
  recipientsOf: (hallId: string) => number; onTarget: (hallId: string) => void; onSend: (hallId: string, message: string) => boolean;
}) {
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const codeOf = (hallId: string) => halls.find(hall => hall.id === hallId)?.code ?? t('全馆', '全館', 'All');
  const to = codeOf(target);
  const nobody = recipientsOf(target) === 0;
  const submit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); if (onSend(target, draft)) setDraft(''); };
  // The Enter that confirms an IME candidate must not send (Safari only reports keyCode 229 there).
  const guardIme = (event: KeyboardEvent<HTMLInputElement>) => { if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault(); };
  return (
    <Section id="dispatch" className="nx-panel nx-panel--deep nx-cmd-dispatch" title={t('跨馆广播', 'ホール横断の一斉連絡', 'Cross-hall broadcast')} note={t('发到所选展厅的跑手手机', '選んだホールの担当者へ届く', 'Reaches runners in the hall you pick')}>
      <div className="nx-cmd-targets" role="group" aria-label={t('发送到', '送信先', 'Send to')}>
        {[ALL, ...halls.map(hall => hall.id)].map(id => (
          <button key={id} type="button" className="nx-cmd-target" aria-pressed={target === id} onClick={() => onTarget(id)}>
            <span>{codeOf(id)}</span><small className="nx-mono">{t(`${recipientsOf(id)} 人`, `${recipientsOf(id)}名`, `${recipientsOf(id)}`)}</small>
          </button>
        ))}
      </div>
      <ul>
        {PRESETS.map(({ hallId, text: copy }) => {
          const [text, code] = [t(...copy), codeOf(hallId)];
          return (
            <li key={hallId} className="nx-cmd-preset">
              <button type="button" className="nx-cmd-preset-text" title={t('填入后再改', '入力欄に入れて編集', 'Edit before sending')} onClick={() => { onTarget(hallId); setDraft(text); inputRef.current?.focus(); }}>{text}</button>
              <button type="button" className="nx-cmd-preset-send" aria-label={t(`立即发送到${code}：${text}`, `${code}へ今すぐ送信：${text}`, `Send now to ${code}: ${text}`)} onClick={() => { onTarget(hallId); onSend(hallId, text); }}><Send size={17} aria-hidden="true" /></button>
            </li>
          );
        })}
      </ul>
      <form className="nx-cmd-compose" onSubmit={submit}>
        <input ref={inputRef} className="nx-input" type="text" maxLength={80} value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={guardIme}
          aria-label={t('广播内容', '連絡内容', 'Message')} placeholder={t(`写给${to}的话`, `${to}への連絡`, `Message to ${to}`)} />
        <button type="submit" className="nx-btn nx-btn--spark" disabled={nobody || !draft.trim()}>{t('发送', '送信', 'Send')}</button>
        {nobody ? <p className="nx-cmd-warn">{t(`${to} 现在没有跑手。请改选全馆，或先派人过去。`, `${to} には現在担当者がいません。全館を選ぶか、先に人を送ってください。`, `Nobody is in ${to} right now. Pick All, or send someone there first.`)}</p> : null}
      </form>
      <div className="nx-cmd-feed" role="log" aria-label={t('已发送', '送信済み', 'Sent')}>
        {feed.map(entry => (
          <div key={entry.id} className="nx-cmd-sent nx-enter">
            <b>{codeOf(entry.targetHallId)}</b><span>{entry.id === SEED_BROADCAST_ID ? t('开场顺利，先走壁摊再进岛', '開場は順調、壁から島の順で', 'Smooth opening. Walls first, then the islands') : entry.message}</span>
            <small className="nx-mono">{entry.timeClock} · {t(`${entry.recipients} 人`, `${entry.recipients}名`, `sent to ${entry.recipients}`)}</small>
          </div>
        ))}
      </div>
    </Section>
  );
}

function DailyOverview({ t, dayId, visited, onDayChange, onToggleVisited, onOpenStudio }: {
  t: Translate; dayId: string; visited: readonly string[];
  onDayChange: (id: string) => void; onToggleVisited: (id: string) => void;
  onOpenStudio?: (studio: NextgenStudioId, boothCode?: string) => void;
}) {
  const day = EVENT.days.find(item => item.id === dayId) ?? EVENT.days[0];
  const mine = TASKS.filter(task => task.dayNumber === day.dayNumber);
  const left = mine.filter(task => !visited.includes(task.id)).length;
  const budget = formatJpy(mine.reduce((sum, task) => sum + task.totalJpy, 0));
  return (
    <>
      <div className="nx-panel nx-cmd-daily nx-enter">
        <div className="nx-cmd-daily-head">
          <div lang="ja"><h3>{EVENT.eventTitle}</h3><p>{EVENT.venueName}</p></div>
          <div className="nx-seg" role="group" aria-label={t('活动日', '開催日', 'Event day')}>
            {EVENT.days.map(({ id, dayNumber: n, date }) => (
              <button key={id} type="button" aria-pressed={id === day.id} onClick={() => onDayChange(id)}>{t(`第 ${n} 日`, `${n}日目`, `Day ${n}`)}<span className="nx-mono">{date.slice(5).replace('-', '/')}</span></button>
            ))}
          </div>
        </div>
        <div className="nx-cmd-daily-body">
          <Section id="plan" title={t('当天安排', '当日の流れ', 'The day')}>
            <ol key={day.id} className="nx-enter">
              {SCHEDULE.filter(([rowDay]) => rowDay === day.id).map(([, clock, anchor, title, note]) => (
                <li key={clock} className="nx-cmd-step" data-anchor={anchor}><time>{clock}</time><i aria-hidden="true" /><div><strong>{t(...title)}</strong><p>{t(...note)}</p></div></li>
              ))}
            </ol>
          </Section>
          <Section id="mine" title={t('我负责的摊位', '自分の担当ブース', 'My booths')} note={t(`还剩 ${left} 摊，备现金约 ${budget}`, `残り ${left} 件・現金の目安 ${budget}`, `${left} left, bring about ${budget}`)}>
            <ul>
              {mine.map(task => {
                const done = visited.includes(task.id);
                const style = EVENT.priorityStyles.find(item => item.tier === task.priority);
                return (
                  <li key={task.id} className="nx-cmd-mine" data-done={done}>
                    <button type="button" className="nx-cmd-mine-check" aria-pressed={done} onClick={() => onToggleVisited(task.id)} aria-label={t(`${task.boothCode} 已去过`, `${task.boothCode} 訪問済み`, `${task.boothCode} visited`)}><span><Check size={16} strokeWidth={3} aria-hidden="true" /></span></button>
                    <span className="nx-prio" data-variant={style?.styleVariant ?? 'outline-tag'} title={style ? t(style.labelZh, style.labelJa, style.labelEn) : task.priority}>{task.priority}</span>
                    <div className="nx-cmd-mine-main"><strong lang="ja"><b className="nx-mono">{task.boothCode}</b>{task.circleName}</strong><p>{t(task.noteZh, task.noteJa, task.noteEn)}</p></div>
                    <span className="nx-cmd-mine-sum nx-mono">{t(`${task.itemCount} 件`, `${task.itemCount} 点`, `${task.itemCount} items`)} · {formatJpy(task.totalJpy)}</span>
                  </li>
                );
              })}
            </ul>
          </Section>
        </div>
      </div>
      <nav className="nx-cmd-jumps" aria-label={t('接下来去哪', '次に開く画面', 'Where to next')}>
        {NEXTGEN_STUDIOS.map(({ id, index, shortZh, shortJa, shortEn }) => {
          const hint = JUMP_HINTS[id];
          return hint ? (
            <button key={id} type="button" className="nx-cmd-jump" onClick={() => onOpenStudio?.(id)}>
              <b className="nx-mono">{index}</b><span>{t(shortZh, shortJa, shortEn)}<small>{t(...hint)}</small></span><ArrowRight size={16} aria-hidden="true" />
            </button>
          ) : null;
        })}
      </nav>
    </>
  );
}

export function CommandTowerStudio({ onOpenStudio, onToast }: CommandTowerStudioProps) {
  const { locale } = useLocale();
  const t: Translate = (...copy) => tr(locale, ...copy);
  const [mode, setMode] = useState<CommandViewMode>('tower');
  const [heats, setHeats] = useState(fixtures.createInitialHallHeats);
  const [runners, setRunners] = useState(fixtures.createInitialRunners);
  const [alerts, setAlerts] = useState(fixtures.createInitialCommandAlerts);
  const [feed, setFeed] = useState<NextgenBroadcastEntry[]>([{ id: SEED_BROADCAST_ID, targetHallId: ALL, message: '', timeClock: '10:31', recipients: 4 }]);
  const [focus, setFocus] = useState<string>(ALL);
  const [target, setTarget] = useState<string>(ALL);
  const [ticked, setTicked] = useState<string | null>(null);
  const [dailyDayId, setDailyDayId] = useState(EVENT.days[0].id);
  const [dailyVisited, setDailyVisited] = useState<readonly string[]>([]);
  const toggleDailyVisited = (id: string) => setDailyVisited(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]));

  // Head counts follow the live roster, so re-routing someone updates both halls at once.
  const halls = useMemo(() => heats.map(hall => ({ ...hall, runnersOnFloor: runners.filter(runner => runner.hallId === hall.id).length })), [heats, runners]);
  const sum = summarizeHallProgress(halls);
  const codeOf = (hallId: string) => halls.find(hall => hall.id === hallId)?.code ?? '';
  const focusCode = codeOf(focus); // empty while every hall is shown
  const shownAlerts = focus === ALL ? alerts : alerts.filter(alert => alert.hallId === focus);
  const openCount = shownAlerts.filter(alert => !alert.acknowledged).length;
  const spare = runners.filter(runner => runner.boothCode !== RESCUE.boothCode && hasSpareLoad(runner)).length;
  const recipientsOf = (hallId: string) => (hallId === ALL ? runners.length : runners.filter(runner => runner.hallId === hallId).length);
  const figures: ReadonlyArray<{ tone?: string; value: number; label: string; hint: string }> = [
    { value: sum.runners, label: t('场上跑手', '稼働メンバー', 'Runners'), hint: t(`${spare} 人可调动`, `${spare}名が動ける`, `${spare} can move`) },
    { tone: 'warn', value: sum.deferred, label: t('待回滞后', '後回し中', 'Deferred'), hint: t('最近 10:45', '直近 10:45', 'Next 10:45') },
    { tone: 'danger', value: sum.shortage, label: t('少货', '不足', 'Short'), hint: t('结算时复核', '精算時に確認', 'Check at close') },
  ];

  const switchMode = (next: CommandViewMode) => { setMode(next); setTicked(null); };
  /** Focusing a hall also aims the broadcast at it; pressing it again returns both to all halls. */
  const focusHall = (hallId: string) => { const next = focus === hallId ? ALL : hallId; setFocus(next); setTarget(next); };
  const tick = (hallId: string) => { setHeats(prev => prev.map(hall => (hall.id === hallId ? tickHall(hall) : hall))); setTicked(hallId); };
  const pushFeed = (entry: NextgenBroadcastEntry | null) => { if (entry) setFeed(prev => [entry, ...prev].slice(0, 4)); };
  const send = (hallId: string, message: string): boolean => {
    const count = recipientsOf(hallId);
    const entry = count > 0 ? createHallBroadcast(hallId, message, count, LAB_CLOCK) : null;
    pushFeed(entry);
    if (entry) onToast(t(`已广播给 ${count} 人`, `${count}名に送信しました`, `Broadcast sent to ${count}`));
    return entry !== null;
  };
  /** Moves a low-load runner to the wall booth, closes the alerts this answers and tells that hall. */
  const sendBackup = (runner: NextgenRunner) => {
    const { hallId, boothCode, alertId, extraLoad } = RESCUE;
    setRunners(prev => prev.map(item => (item.id === runner.id
      ? { ...item, hallId, boothCode, status: 'moving' as const, lastPingSec: 0, activeLoad: Math.min(item.maxLoad, item.activeLoad + extraLoad) } : item)));
    const answered = alerts.filter(alert => alert.id === alertId || (alert.kind === 'handoff' && alert.runnerId === runner.id));
    setAlerts(prev => answered.reduce<NextgenCommandAlert[]>((list, alert) => acknowledgeCommandAlert(list, alert.id), prev));
    pushFeed(createHallBroadcast(hallId, `${runner.name} → ${boothCode}`, recipientsOf(hallId) + (runner.hallId === hallId ? 0 : 1), LAB_CLOCK));
    onToast(t(`${runner.name} 正前往 ${boothCode}`, `${runner.name} が ${boothCode} へ向かいます`, `${runner.name} is heading to ${boothCode}`));
  };

  return (
    <div className="nx-cmd">
      <div className="nx-cmd-bar">
        <div className="nx-seg" role="group" aria-label={t('视图', '表示', 'View')}>
          <button type="button" aria-pressed={mode === 'tower'} onClick={() => switchMode('tower')}>{t('总指挥战情室', '総司令ルーム', 'War room')}</button>
          <button type="button" aria-pressed={mode === 'overview'} onClick={() => switchMode('overview')}>{t('日常活动总览', '通常イベント概況', 'Daily overview')}</button>
        </div>
        {mode === 'overview' ? null : focus === ALL ? (
          <span className="nx-cmd-status"><i className="nx-dot" data-live="" aria-hidden="true" /><b className="nx-mono">{LAB_CLOCK}</b>{t('C109 第 1 日，点展厅可聚焦', 'C109 1日目・ホールを選ぶと絞り込み', 'C109 Day 1. Pick a hall to focus')}</span>
        ) : <button type="button" className="nx-btn nx-btn--sm" onClick={() => focusHall(focus)}>{t(`只看 ${focusCode}`, `${focusCode} のみ表示中`, `Only ${focusCode}`)}<X size={15} aria-hidden="true" /></button>}
      </div>
      {mode === 'overview' ? <DailyOverview t={t} dayId={dailyDayId} visited={dailyVisited} onDayChange={setDailyDayId} onToggleVisited={toggleDailyVisited} onOpenStudio={onOpenStudio} /> : (
        <>
          <section className="nx-kpi-strip" data-lead="" aria-label={t('全馆实时数据', '全館のリアルタイム指標', 'Live figures, all halls')}>
            <div className="nx-kpi nx-cmd-lead">
              <span className="nx-kpi-label">{t('整体完成', '全体の進捗', 'Overall completion')}</span>
              <span className="nx-kpi-value"><span key={sum.pct} data-flash={ticked ? '' : undefined}>{sum.pct}</span><small>%</small></span>
              <TickBar solid total={sum.total} parts={[['done', sum.done], ['deferred', sum.deferred], ['shortage', sum.shortage]]} label={`${sum.pct}%`} />
              <span className="nx-kpi-hint nx-mono">{t(`${sum.total} 摊里已跑完 ${sum.done} 摊`, `${sum.total} 件中 ${sum.done} 件完了`, `${sum.done} of ${sum.total} booths done`)}</span>
            </div>
            {figures.map(item => (
              <div key={item.label} className="nx-kpi" data-tone={item.tone}><span className="nx-kpi-label">{item.label}</span><span className="nx-kpi-value">{item.value}</span><span className="nx-kpi-hint">{item.hint}</span></div>
            ))}
          </section>
          <div className="nx-cmd-grid">
            <div className="nx-cmd-col">
              <Section id="halls" title={t('各馆进度', 'ホール別の進捗', 'Progress by hall')} note={t('一格就是一摊', '1マス＝1ブース', 'One tick is one booth')}>
                <div className="nx-cmd-halls">
                  {halls.map(hall => <HallCard key={hall.id} hall={hall} t={t} focused={focus === hall.id} flash={ticked === hall.id} onFocus={() => focusHall(hall.id)} onTick={() => tick(hall.id)} />)}
                </div>
              </Section>
              <Section id="crew" className="nx-panel" title={t('跑手位置与负载', 'メンバーの現在地と負荷', 'Runners and load')} note={t('头像外圈越满，定位越新', '外周リングが満ちるほど新しい位置', 'Fuller ring, fresher location')}>
                <ul>{runners.map(item => <RunnerRow key={item.id} runner={item} t={t} hallCode={codeOf(item.hallId)} dim={focus !== ALL && item.hallId !== focus} onSend={() => sendBackup(item)} />)}</ul>
              </Section>
            </div>
            <div className="nx-cmd-col">
              <Section id="alerts" title={t('现场提醒', '現地アラート', 'Floor alerts')} note={openCount > 0 ? t(`${openCount} 条待确认`, `未確認 ${openCount} 件`, `${openCount} to acknowledge`) : t('没有待确认的', '未確認なし', 'Nothing waiting')}>
                {shownAlerts.length > 0 ? (
                  <ul className="nx-cmd-alerts">
                    {shownAlerts.map(item => <AlertCard key={item.id} alert={item} t={t} onAck={() => setAlerts(prev => acknowledgeCommandAlert(prev, item.id))} onOpenField={() => onOpenStudio?.('field', item.boothCode)} />)}
                  </ul>
                ) : <p className="nx-empty">{t(`${focusCode} 目前没有提醒。`, `${focusCode} のアラートはありません。`, `No alerts in ${focusCode}.`)}</p>}
              </Section>
              <DispatchConsole t={t} halls={halls} target={target} feed={feed} recipientsOf={recipientsOf} onTarget={setTarget} onSend={send} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

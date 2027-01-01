import { formatBoothCodeForDisplay } from '../../domain/booths.ts';
import type { EventDeferralListConfig } from '../../lib/event-preferences.ts';
import { useId, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowUpRight, Check, ListChecks, Send, X } from 'lucide-react';
import {
  COMMAND_TOWER_ALL_HALLS,
  type CommandTowerAlert,
  type CommandTowerBroadcastTarget,
  type CommandTowerCrowdLevel,
  type CommandTowerHallProgress,
  type CommandTowerKpis,
  type CommandTowerRunnerRow,
  type CommandTowerSnapshot,
} from '../../lib/command-tower-model.ts';
import {
  BROADCAST_PRESETS, commandTowerHallLabel, formatAgo, useCommandTowerI18n,
  type CommandTowerCopyKey, type CommandTowerTranslate,
} from './command-tower-i18n.ts';
import { FlashValue, Section, TickBar } from './DailyOverviewPanel.tsx';
import type { SentBroadcastEntry } from './useCommandTowerData.ts';

const RUNNER_PREVIEW_COUNT = 8;
const ALERT_PREVIEW_COUNT = 6;
/** A sighting this recent makes the halo breathe. */
const LIVE_SIGHTING_SECONDS = 60;
const BROADCAST_MAX_LENGTH = 300;
/** The model files booths without a map under this hall id, while their deferral alerts carry no hall id at all. */
const UNMAPPED_HALL_ID = 'unmapped';

/** The level comes from deferral and shortage pressure, not from a head count, so the wording avoids "crowded". */
const LOAD_LABEL: Record<CommandTowerCrowdLevel, CommandTowerCopyKey> = { calm: 'loadCalm', busy: 'loadBusy', surge: 'loadSurge' };

type OpenField = (opts?: { mapId?: string | null; taskId?: string | null }) => void;

export interface WarRoomPanelProps {
  mapBoothHyphenated?: boolean;
  deferralLists?: readonly EventDeferralListConfig[];
  snapshot: CommandTowerSnapshot;
  acknowledgedIds: ReadonlySet<string>;
  sentFeed: readonly SentBroadcastEntry[];
  sendingBroadcast: boolean;
  broadcastError: string;
  onAcknowledge: (alertId: string) => void;
  onOpenField: OpenField;
  onFilterTasksByRunner: (userId: string) => void;
  onSendBroadcast: (target: CommandTowerBroadcastTarget, body: string) => Promise<boolean>;
}

function KpiStrip({ kpis, t }: { kpis: CommandTowerKpis; t: CommandTowerTranslate }) {
  const { totalBooths: total, doneBooths: done, activeDeferralCount: deferrals, overdueDeferralCount: overdue, nextDeferralDueClock: next } = kpis;
  const deferralHint = overdue > 0 ? t('kpiOverdue', { n: overdue }) : next ? t('kpiNextDue', { clock: next }) : t('kpiNoDeferral');
  const progress = t('progressLabel', { total, done });
  return (
    <section className="ct-kpis" aria-label={t('kpiRegion')}>
      <div className="ct-kpi" data-lead="">
        <span className="ct-kpi-label">{t('kpiCompletion')}</span>
        <span className="ct-kpi-value"><FlashValue value={kpis.completionPct} /><small>%</small></span>
        <TickBar solid total={total} parts={[['done', done], ['deferred', kpis.deferredBooths], ['shortage', kpis.shortageBooths]]} label={progress} />
        <span className="ct-kpi-hint ct-mono">{progress}</span>
      </div>
      <div className="ct-kpi">
        <span className="ct-kpi-label">{t('kpiRunners')}</span>
        <span className="ct-kpi-value"><FlashValue value={kpis.activeRunnersOnFloor} /><small>/ {kpis.totalMembers}</small></span>
        <span className="ct-kpi-hint">{t('kpiRunnersHint')}</span>
      </div>
      <div className="ct-kpi" data-tone={overdue > 0 ? 'danger' : deferrals > 0 ? 'warn' : undefined}>
        <span className="ct-kpi-label">{t('kpiDeferrals')}</span>
        <span className="ct-kpi-value"><FlashValue value={deferrals} /></span>
        <span className="ct-kpi-hint ct-mono">{deferralHint}</span>
      </div>
      <div className="ct-kpi" data-tone={kpis.shortageBooths > 0 ? 'danger' : undefined}>
        <span className="ct-kpi-label">{t('kpiShortage')}</span>
        <span className="ct-kpi-value"><FlashValue value={kpis.shortageBooths} /></span>
        <span className="ct-kpi-hint">{kpis.shortageItemCount > 0 ? t('kpiShortageHint', { n: kpis.shortageItemCount }) : t('kpiNoShortage')}</span>
      </div>
    </section>
  );
}

function HallCard({ hall, t, focused, onFocus, onOpenField }: { hall: CommandTowerHallProgress; t: CommandTowerTranslate; focused: boolean; onFocus: () => void; onOpenField: OpenField }) {
  const { totalBooths: total, doneBooths: done, deferredBooths: deferred, shortageBooths: shortage, crowdLevel, mapId } = hall;
  const name = commandTowerHallLabel(hall.hallName, t);
  return (
    <article className="ct-hall" data-crowd={crowdLevel} data-focused={focused}>
      <button type="button" className="ct-hall-hit" aria-pressed={focused} aria-label={t('hallFocus', { hall: name })} onClick={onFocus} />
      <div className="ct-hall-top">
        <strong lang="ja">{name}</strong>
        {hall.venueName ? <span className="ct-hall-venue" lang="ja">{hall.venueName}</span> : null}
        <span className="ct-crowd" data-crowd={crowdLevel}><span className="ct-crowd-bars" aria-hidden="true"><i /><i /><i /></span>{t(LOAD_LABEL[crowdLevel])}</span>
      </div>
      <div className="ct-hall-figure ct-mono"><FlashValue value={done} /><span>/ {total}</span><em>{hall.completionPct}%</em></div>
      <TickBar total={total} parts={[['done', done], ['deferred', deferred], ['shortage', shortage]]} label={t('progressLabel', { total, done })} />
      <div className="ct-hall-foot">
        {total === 0 ? <span className="ct-badge">{t('hallNoTasks')}</span> : null}
        {deferred > 0 ? <span className="ct-badge" data-tone="warn">{t('statusDeferral')} {deferred}</span> : null}
        {shortage > 0 ? <span className="ct-badge" data-tone="danger">{t('statusShortage')} {shortage}</span> : null}
        <span className="ct-badge">{t('hallRunners', { n: hall.runnersOnFloor })}</span>
        {mapId ? (
          <button type="button" className="ct-btn ct-btn--sm ct-above" aria-label={t('hallOpenFieldFor', { hall: name })} onClick={() => onOpenField({ mapId })}>
            {t('hallOpenField')}<ArrowUpRight size={15} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </article>
  );
}

function RunnerRow({ runner, t, ago, dim, onTasks, mapBoothHyphenated }: { mapBoothHyphenated: boolean; runner: CommandTowerRunnerRow; t: CommandTowerTranslate; ago: string; dim: boolean; onTasks: () => void }) {
  const { displayName: name, boothCode, lastSeenAgoSec: seen, assignedTotalBooths: total, assignedDoneBooths: done } = runner;
  const live = seen !== null && seen < LIVE_SIGHTING_SECONDS;
  return (
    <li className="ct-runner" data-dim={dim} style={{ '--ct-hue': runner.hue } as CSSProperties}>
      <span className="ct-halo" aria-hidden="true" data-live={live ? '' : undefined} style={{ '--ct-fresh': runner.freshness } as CSSProperties}>{runner.initial}</span>
      <div className="ct-who">
        <strong>{name}{runner.isCurrentUser ? <small>{t('runnerMe')}</small> : null}</strong>
        {seen === null ? <span>{t('runnerNoSighting')}</span> : (
          <span lang="ja">{commandTowerHallLabel(runner.hallName, t)}{boothCode ? <b className="ct-mono">{formatBoothCodeForDisplay(boothCode, mapBoothHyphenated)}</b> : null}</span>
        )}
      </div>
      <span className="ct-seen ct-mono" data-live={live ? '' : undefined}>{ago}</span>
      <div className="ct-load">
        {total > 0 ? (
          <><TickBar solid total={total} parts={[['load', done]]} label={t('runnerLoad', { total, done })} /><span className="ct-mono" aria-hidden="true">{done}/{total}</span></>
        ) : <span className="ct-load-none">{t('runnerUnassigned')}</span>}
      </div>
      <button type="button" className="ct-btn ct-btn--sm" title={t('runnerTasksFor', { name })} onClick={onTasks}><ListChecks size={15} aria-hidden="true" />{t('runnerTasks')}</button>
    </li>
  );
}

/** Badge, headline and detail for one alert, all read from the record itself. */
function describeAlert(alert: CommandTowerAlert, t: CommandTowerTranslate): { tone: string; badge: string; title: string; details: string[] } {
  const { actorName, detailParams: detail } = alert;
  const item = alert.itemName?.trim() || t('alertItem');
  if (alert.kind === 'mark') {
    return { tone: 'accent', badge: t('statusMark'), title: t('alertMark', { name: actorName ?? '' }), details: [] };
  }
  if (alert.kind === 'shortage') {
    return {
      tone: 'danger',
      badge: t(detail.isUnavailable ? 'statusSoldOut' : 'statusShortage'),
      title: t(detail.isUnavailable ? 'alertSoldOut' : 'alertPartial', { item }),
      details: [t('alertBought', { requested: detail.requestedQty ?? 0, bought: detail.boughtQty ?? 0 })],
    };
  }
  const signing = alert.deferralKind === 'signing';
  const clock = detail.dueClock ?? alert.clockLabel;
  return {
    tone: signing ? 'info' : 'warn',
    badge: t(signing ? 'statusSigning' : 'statusDeferral'),
    title: alert.overdue ? t(signing ? 'alertSigningLate' : 'alertRevisitLate', { clock }) : t(signing ? 'alertSigning' : 'alertRevisit', { clock }),
    details: [alert.itemName?.trim() ?? '', actorName ? t('alertRecipient', { name: actorName }) : ''].filter(Boolean),
  };
}

function AlertCard({ alert, t, acked, onAck, onOpenField, mapBoothHyphenated, listName }: { mapBoothHyphenated: boolean; listName?: string; alert: CommandTowerAlert; t: CommandTowerTranslate; acked: boolean; onAck: () => void; onOpenField: OpenField }) {
  const { tone, badge, title, details } = describeAlert(alert, t);
  const hall = commandTowerHallLabel(alert.hallName, t);
  const booth = alert.boothCode ? commandTowerHallLabel(formatBoothCodeForDisplay(alert.boothCode, mapBoothHyphenated), t) : hall;
  return (
    <li className="ct-alert" data-kind={alert.kind} data-overdue={alert.overdue ? '' : undefined} data-acked={acked}>
      <div className="ct-alert-top">
        <span className="ct-badge" data-tone={acked ? undefined : tone}>{listName || badge}</span>
        {/* Overdue stays red after acknowledging: a reminder may be confirmed before it falls due. */}
        {alert.overdue ? <span className="ct-badge" data-tone="danger">{t('statusOverdue')}</span> : null}
        <b className="ct-mono" lang="ja">{booth}</b>
        {hall === booth ? null : <span className="ct-alert-hall" lang="ja">{hall}</span>}
        <time>{alert.clockLabel}</time>
      </div>
      <p className="ct-alert-title">{title}</p>
      {acked || details.length === 0 ? null : <p className="ct-alert-detail">{details.map(line => <span key={line}>{line}</span>)}</p>}
      <div className="ct-alert-acts">
        {/* The same element before and after, so keyboard focus survives the acknowledge. */}
        <button type="button" className={acked ? 'ct-btn ct-btn--sm ct-btn--ghost' : 'ct-btn ct-btn--sm'} aria-disabled={acked} title={acked ? undefined : t('alertAckFor', { booth })} onClick={acked ? undefined : onAck}>
          <Check size={15} aria-hidden="true" />{t(acked ? 'alertAcked' : 'alertAck')}
        </button>
        {alert.mapId ? (
          <button type="button" className="ct-btn ct-btn--sm ct-btn--ghost" onClick={() => onOpenField({ mapId: alert.mapId, taskId: alert.taskId })}>
            {t('alertOpenField')}<ArrowUpRight size={15} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </li>
  );
}

function DispatchConsole({ t, targets, target, feed, sending, error, onTarget, onSend }: {
  t: CommandTowerTranslate; targets: readonly CommandTowerBroadcastTarget[]; target: CommandTowerBroadcastTarget; feed: readonly SentBroadcastEntry[];
  sending: boolean; error: string; onTarget: (targetId: string) => void; onSend: WarRoomPanelProps['onSendBroadcast'];
}) {
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const labelOf = (targetId: string, label: string) => (targetId === COMMAND_TOWER_ALL_HALLS ? t('allHalls') : commandTowerHallLabel(label, t));
  const to = labelOf(target.targetId, target.label);
  const closed = target.roomId === null;
  const room = target.roomLabel ?? to;
  const send = async (text: string) => {
    const body = text.trim();
    if (!body || closed || sending) return;
    // Keep anything typed while the message was on its way.
    if (await onSend(target, body)) setDraft(current => (current.trim() === body ? '' : current));
  };
  const submit = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void send(draft); };
  // The Enter that confirms an IME candidate must not send (Safari only reports keyCode 229 there).
  const guardIme = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
  };
  return (
    <Section className="ct-panel ct-dispatch" title={t('dispatchTitle')}>
      <div className="ct-targets" role="group" aria-label={t('dispatchTargets')}>
        {targets.map(item => (
          <button key={item.targetId} type="button" className="ct-target" aria-pressed={item.targetId === target.targetId} onClick={() => onTarget(item.targetId)}>
            <span lang="ja">{labelOf(item.targetId, item.label)}</span><small className="ct-mono">{t('dispatchPeople', { n: item.runnersOnFloor })}</small>
          </button>
        ))}
      </div>
      <p className="ct-dispatch-room" id={hintId} data-closed={closed ? '' : undefined}>
        {closed ? t('dispatchNoRoom') : t(target.mentionHallIds.length > 0 ? 'dispatchRoomMention' : 'dispatchRoom', { room, hall: to })}
      </p>
      <ul>
        {BROADCAST_PRESETS.map(key => {
          const text = t(key);
          return (
            <li key={key} className="ct-preset">
              <button type="button" className="ct-preset-text" title={t('dispatchFill')} disabled={closed} onClick={() => { setDraft(text); inputRef.current?.focus(); }}>{text}</button>
              <button type="button" className="ct-preset-send" aria-label={t('dispatchSendNow', { hall: to, text })} disabled={closed} aria-disabled={sending} onClick={() => void send(text)}><Send size={17} aria-hidden="true" /></button>
            </li>
          );
        })}
      </ul>
      <form className="ct-compose" onSubmit={submit}>
        <input ref={inputRef} className="ct-input" type="text" maxLength={BROADCAST_MAX_LENGTH} autoComplete="off" value={draft} disabled={closed}
          onChange={event => setDraft(event.target.value)} onKeyDown={guardIme} aria-label={t('dispatchInput')} aria-describedby={hintId} placeholder={t('dispatchPlaceholder', { hall: to })} />
        <button type="submit" className="ct-btn ct-btn--spark" disabled={closed || !draft.trim()} aria-disabled={sending}>{t(sending ? 'dispatchSending' : 'dispatchSend')}</button>
      </form>
      {error ? <p className="ct-dispatch-error" role="alert">{t('dispatchFailed')}<small>{error}</small></p> : null}
      <div className="ct-feed" role="log" aria-label={t('dispatchSent')}>
        {feed.map(entry => (
          <div key={entry.id} className="ct-sent">
            <b lang="ja">{labelOf(entry.targetId, entry.targetLabel)}</b><span>{entry.body}</span><small className="ct-mono">{entry.clockLabel} · {entry.roomLabel}</small>
          </div>
        ))}
      </div>
    </Section>
  );
}

export function WarRoomPanel({
  mapBoothHyphenated = false, deferralLists, snapshot, acknowledgedIds, sentFeed, sendingBroadcast, broadcastError, onAcknowledge, onOpenField, onFilterTasksByRunner, onSendBroadcast,
}: WarRoomPanelProps) {
  const { locale, t } = useCommandTowerI18n();
  const { kpis, halls, runners, alerts, broadcastTargets } = snapshot;
  const [focusedHallId, setFocusedHallId] = useState<string>(COMMAND_TOWER_ALL_HALLS);
  const [targetId, setTargetId] = useState<string>(COMMAND_TOWER_ALL_HALLS);
  const [allRunners, setAllRunners] = useState(false);
  const [allAlerts, setAllAlerts] = useState(false);

  // A hall can leave the snapshot when its map is swapped; fall back to every hall instead of an empty view.
  const focusedHall = halls.find(hall => hall.hallId === focusedHallId) ?? null;
  const focusName = focusedHall ? commandTowerHallLabel(focusedHall.hallName, t) : '';
  const target = broadcastTargets.find(item => item.targetId === targetId) ?? broadcastTargets[0];
  const inFocus = (hallId: string | null) => !focusedHall || (hallId ?? UNMAPPED_HALL_ID) === focusedHall.hallId;

  /** Focusing a hall also aims the broadcast at it; pressing it again returns both to all halls. */
  const focusHall = (hallId: string) => {
    const next = focusedHall?.hallId === hallId ? COMMAND_TOWER_ALL_HALLS : hallId;
    setFocusedHallId(next);
    setTargetId(broadcastTargets.some(item => item.targetId === next) ? next : COMMAND_TOWER_ALL_HALLS);
  };

  // Runners in the focused hall always show, even when they sit below the fold of the short list.
  const shownRunners = runners.filter((runner, index) => allRunners || index < RUNNER_PREVIEW_COUNT || (focusedHall !== null && runner.hallId === focusedHall.hallId));
  const hallAlerts = alerts.filter(alert => inFocus(alert.hallId));
  const isOpen = (alert: CommandTowerAlert) => !acknowledgedIds.has(alert.id);
  const openCount = hallAlerts.filter(isOpen).length;
  const shownAlerts = allAlerts ? hallAlerts : hallAlerts.slice(0, ALERT_PREVIEW_COUNT);
  const foldedAlerts = hallAlerts.slice(ALERT_PREVIEW_COUNT);

  return (
    <>
      <KpiStrip kpis={kpis} t={t} />
      <div className="ct-grid">
        <div className="ct-col">
          <Section title={t('hallsTitle')} note={focusedHall ? (
            <button type="button" className="ct-btn ct-btn--sm" onClick={() => focusHall(focusedHall.hallId)}>{t('hallOnly', { hall: focusName })}<X size={15} aria-hidden="true" /></button>
          ) : halls.length > 0 ? t('hallsNote') : undefined}>
            {halls.length > 0 ? (
              <div className="ct-halls">
                {halls.map(hall => <HallCard key={hall.hallId} hall={hall} t={t} focused={focusedHall?.hallId === hall.hallId} onFocus={() => focusHall(hall.hallId)} onOpenField={onOpenField} />)}
              </div>
            ) : <p className="ct-empty">{t('hallsEmpty')}</p>}
          </Section>
          <Section className="ct-panel" title={t('runnersTitle')} note={runners.length > 0 ? t('runnersNote') : undefined}>
            {runners.length > 0 ? (
              <ul className="ct-runners">
                {shownRunners.map(runner => <RunnerRow mapBoothHyphenated={mapBoothHyphenated} key={runner.userId} runner={runner} t={t} ago={formatAgo(runner.lastSeenAgoSec, locale)} dim={focusedHall !== null && runner.hallId !== focusedHall.hallId} onTasks={() => onFilterTasksByRunner(runner.userId)} />)}
              </ul>
            ) : <p className="ct-empty">{t('runnersEmpty')}</p>}
            {shownRunners.length < runners.length || allRunners ? (
              <button type="button" className="ct-more" aria-expanded={allRunners} onClick={() => setAllRunners(value => !value)}>{allRunners ? t('showLess') : t('showAll', { n: runners.length })}</button>
            ) : null}
          </Section>
        </div>
        <div className="ct-col">
          <Section title={t('alertsTitle')} note={openCount > 0 ? t('alertsOpen', { n: openCount }) : hallAlerts.length > 0 ? t('alertsClear') : undefined}>
            {hallAlerts.length > 0 ? (
              <ul className="ct-alerts">
                {shownAlerts.map(alert => <AlertCard key={alert.id} mapBoothHyphenated={mapBoothHyphenated}
                  listName={alert.kind === 'deferral' ? deferralLists?.find(list => list.id === alert.deferralKind)?.name : undefined} alert={alert} t={t} acked={!isOpen(alert)} onAck={() => onAcknowledge(alert.id)} onOpenField={onOpenField} />)}
              </ul>
            ) : <p className="ct-empty">{focusedHall ? t('alertsEmptyHall', { hall: focusName }) : t('alertsEmpty')}</p>}
            {foldedAlerts.length > 0 ? (
              <button type="button" className="ct-more" aria-expanded={allAlerts} onClick={() => setAllAlerts(value => !value)}>
                {allAlerts ? t('showLess') : t('alertsMore', { n: foldedAlerts.length, open: foldedAlerts.filter(isOpen).length })}
              </button>
            ) : null}
          </Section>
          {target ? <DispatchConsole t={t} targets={broadcastTargets} target={target} feed={sentFeed} sending={sendingBroadcast} error={broadcastError} onTarget={setTargetId} onSend={onSendBroadcast} /> : null}
        </div>
      </div>
    </>
  );
}

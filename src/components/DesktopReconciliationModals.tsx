import { useState, type ComponentProps } from 'react';
import { ArrowLeft, Boxes, CalendarCheck, CheckCircle2, LockKeyhole } from 'lucide-react';
import type { FormalCommand, FormalReport } from '../lib/field-formal-settlement.ts';
import type { ReconciliationReport } from '../lib/field-reconciliation.ts';
import {
  Button, Dialog, DialogCompactHeader, DialogContent, DialogDescription, DialogScrollBody, DialogStickyFooter,
  DialogTitle,
} from '../ui/index.ts';
import { DesktopLedgerDayActions } from './DesktopLedgerActions.tsx';
import FieldBoothAllocationPanel from './FieldBoothAllocationPanel.tsx';
import FieldFormalSettlement from './FieldFormalSettlement.tsx';
import './desktop-reconciliation.css';

type SubmitFormal = (command: FormalCommand) => Promise<boolean>;

type SettlementModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Full event report; drives the event-wide summary when no day is selected. */
  report?: FormalReport;
  /** Day-scoped formal report (falls back to `report`). */
  settleScope?: FormalReport;
  /** `undefined` = whole event, `null` = undated day, string = specific day. */
  selectedDay: string | null | undefined;
  /** Already formatted day label, e.g. `第 1 天 · 2026-12-30`. */
  dayLabel: string;
  dayReport?: ReconciliationReport;
  eventId: string;
  versionId: string | null;
  busy: boolean;
  loading: boolean;
  unavailable: boolean;
  feedback?: { text: string; error?: boolean };
  settlementBadge?: string;
  settlementBadgeFrozen: boolean;
  onOpenDay: (day: string | null | undefined) => void;
  onSelectVersion: (id: string | null) => void;
  onSubmit: SubmitFormal;
};

/** 按日结算 — event summary or a single day's formal settlement, opened as a modal so the workbench never shifts. */
export function DesktopSettlementModal({
  open, onOpenChange, report, settleScope, selectedDay, dayLabel, dayReport, eventId, versionId, busy, loading, unavailable,
  feedback, settlementBadge, settlementBadgeFrozen, onOpenDay, onSelectVersion, onSubmit,
}: SettlementModalProps) {
  const summary = selectedDay === undefined;
  return <Dialog open={open} onOpenChange={next => onOpenChange(next)}>
    <DialogContent size="lg" scrollable scene="crisp" className="desktop-recon-modal">
      <DialogCompactHeader className="desktop-recon-modal-header">
        <div className="desktop-recon-modal-heading">
          <span className="desktop-recon-modal-icon" aria-hidden="true"><CalendarCheck size={16} /></span>
          <div className="desktop-recon-modal-titles">
            <DialogTitle>{summary ? '全部活动日 · 正式结算汇总' : `${dayLabel} · 按日结算`}</DialogTitle>
            <DialogDescription>
              {summary ? '查看各活动日的结算进度，选择一日进入核对与冻结。' : '核对当日账目、冻结正式版本或导出 CSV。'}
            </DialogDescription>
          </div>
        </div>
        <div className="desktop-recon-modal-meta">
          {settlementBadge && <span className="desktop-ledger-settlement-pill ui-num" data-frozen={settlementBadgeFrozen || undefined}>
            {settlementBadgeFrozen && <LockKeyhole size={12} aria-hidden="true" />}
            {settlementBadge}
          </span>}
          {!summary && <Button variant="ghost" size="sm" scene="crisp" className="desktop-recon-modal-back"
            disabled={busy} onClick={() => onOpenDay(undefined)}>
            <ArrowLeft size={14} aria-hidden="true" /><span>返回各日汇总</span>
          </Button>}
        </div>
      </DialogCompactHeader>
      <DialogScrollBody className="desktop-recon-modal-scroll">
        <div className="desktop-recon-modal-body">
          {loading && !settleScope && <p className="desktop-recon-modal-status" role="status">
            <span className="desktop-recon-modal-spinner" aria-hidden="true" />正在读取结算…
          </p>}
          {!loading && !settleScope && <p className="desktop-recon-modal-status" role="status">结算资料暂不可用。</p>}
          {summary && report && <FieldFormalSettlement report={report} day={null} selectedVersion={null}
            summarizing busy={busy} loading={loading} canFreeze={false} onOpenDay={value => onOpenDay(value)}
            onSelectVersion={() => {}} onSubmit={onSubmit} />}
          {selectedDay !== undefined && settleScope && <DesktopLedgerDayActions report={settleScope} day={selectedDay}
            eventId={eventId} visibleReport={dayReport} selectedVersion={versionId} busy={busy || unavailable} loading={loading}
            canFreeze={!loading && !unavailable && Boolean(dayReport)} feedback={feedback}
            onSelectVersion={onSelectVersion} onSubmit={onSubmit} />}
        </div>
      </DialogScrollBody>
      <DialogStickyFooter className="desktop-recon-modal-footer">
        <Button variant="secondary" size="sm" scene="crisp" onClick={() => onOpenChange(false)}>关闭</Button>
      </DialogStickyFooter>
    </DialogContent>
  </Dialog>;
}

type AllocationPanelProps = ComponentProps<typeof FieldBoothAllocationPanel>;
type PendingState = 'loading' | 'pending' | 'done';

type AllocationModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Remaining pending-allocation receipts known to the workspace. */
  count: number;
  client: AllocationPanelProps['client'];
  teamId: string;
  eventId: string;
  userId: string;
  day?: string | null;
  revision?: string | number;
  taskIds?: ReadonlySet<string>;
  onSaved?: () => void | Promise<void>;
};

/** 少买 / 整摊待分配 — hosts the shared allocation panel in a modal so it never pushes the workbench down. */
export function DesktopAllocationModal({
  open, onOpenChange, count, client, teamId, eventId, userId, day, revision, taskIds, onSaved,
}: AllocationModalProps) {
  const [pendingState, setPendingState] = useState<PendingState>('loading');
  const [lastOpen, setLastOpen] = useState(open);
  // Reset the status each time the dialog opens; the panel remounts and fetches afresh.
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) setPendingState('loading');
  }
  const done = pendingState === 'done';

  return <Dialog open={open} onOpenChange={next => onOpenChange(next)}>
    <DialogContent size="lg" scrollable scene="crisp" className="desktop-recon-modal">
      <DialogCompactHeader className="desktop-recon-modal-header">
        <div className="desktop-recon-modal-heading">
          <span className="desktop-recon-modal-icon" data-tone="warn" aria-hidden="true"><Boxes size={16} /></span>
          <div className="desktop-recon-modal-titles">
            <DialogTitle>待分配商品</DialogTitle>
            <DialogDescription>整摊收据或多位客户共买的商品，按实际数量分配给各需求后计入实付。</DialogDescription>
          </div>
        </div>
        {!done && count > 0 && <div className="desktop-recon-modal-meta">
          <span className="desktop-recon-modal-count ui-num">剩余 {count} 张收据</span>
        </div>}
      </DialogCompactHeader>
      <DialogScrollBody className="desktop-recon-modal-scroll">
        <div className="desktop-recon-modal-body">
          {pendingState === 'loading' && <p className="desktop-recon-modal-status" role="status">
            <span className="desktop-recon-modal-spinner" aria-hidden="true" />正在读取待分配商品…
          </p>}
          {done && <div className="desktop-recon-modal-done" role="status">
            <CheckCircle2 size={22} aria-hidden="true" />
            <div>
              <strong>当前范围的待分配商品已全部完成分配</strong>
              <p>分配结果已写入对照账目，可关闭窗口继续核对。若队友新增整摊收据，这里会再次出现待分配提示。</p>
            </div>
          </div>}
          {open && <FieldBoothAllocationPanel client={client} teamId={teamId} eventId={eventId} userId={userId}
            day={day} revision={revision} taskIds={taskIds}
            onPendingChange={pending => setPendingState(pending ? 'pending' : 'done')}
            onSaved={onSaved} />}
        </div>
      </DialogScrollBody>
      <DialogStickyFooter className="desktop-recon-modal-footer">
        <Button variant={done ? 'primary' : 'secondary'} size="sm" scene="crisp" onClick={() => onOpenChange(false)}>
          {done ? '完成并关闭' : '关闭'}
        </Button>
      </DialogStickyFooter>
    </DialogContent>
  </Dialog>;
}

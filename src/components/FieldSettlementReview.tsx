import { useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fieldMoney } from './FieldPurchaseEditor.tsx';
import { mapRequestBearer } from '../lib/map-request-auth.ts';

type SettlementLine = {
  requestId: string;
  eventDay: string | null;
  venueName: string | null;
  hallName: string | null;
  boothCode: string | null;
  itemName: string;
  unitLabel: string | null;
  quantityRequested: number;
  quantity: number;
  unitPriceMinor: number | null;
  amountMinor: number | null;
  resultStatus: 'purchased' | 'partial' | 'unavailable' | 'cancelled';
  note: string | null;
  customerId: string | null;
  customerName: string | null;
  recordedBy: string;
  recorderName: string | null;
  recordedAt: string;
};

type Report = { revision: string; settlementId: string | null; version: number | null; lines: SettlementLine[] };
type Group = { id: string; name: string; known: bigint; pending: number; count: number };
const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });
const resultLabels = { purchased: '买全', partial: '少货', unavailable: '无货', cancelled: '取消' };

function summarize(lines: SettlementLine[], groupBy: 'customer' | 'recorder') {
  const groups = new Map<string, Group>();
  for (const line of lines) {
    const id = (groupBy === 'customer' ? line.customerId : line.recordedBy) ?? '';
    const name = groupBy === 'customer' ? line.customerName ?? '未记录客户' : line.recorderName ?? '未显示姓名';
    const group = groups.get(id) ?? { id, name, known: 0n, pending: 0, count: 0 };
    group.count += 1;
    if (line.amountMinor === null) group.pending += 1;
    else group.known += BigInt(line.amountMinor);
    groups.set(id, group);
  }
  const nameCounts = new Map<string, number>();
  for (const group of groups.values()) nameCounts.set(group.name, (nameCounts.get(group.name) ?? 0) + 1);
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id)).map(group =>
    (nameCounts.get(group.name) ?? 0) > 1 ? { ...group, name: group.name + ' · ' + group.id.slice(-6) } : group);
}

function csvCell(value: string | number | null) {
  const text = String(value ?? '');
  const safe = typeof value === 'string' && (/^[\t\r\n]/.test(text) || /^[\s\uFEFF]*[=+\-@]/.test(text)) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function downloadCsv(report: Report) {
  const rows = [
    ['结算版本', '活动日期', '场馆', '展厅', '摊位', '商品', '客户', '需求数量', '实际数量', '单位', '实际单价（JPY）', '金额（JPY）',
      '购买结果', '记录人', '记录时间', '现场记录', '需求编号', '客户编号', '记录人编号'],
    ...report.lines.map(line => [report.version, line.eventDay, line.venueName, line.hallName, line.boothCode, line.itemName,
      line.customerName, line.quantityRequested, line.quantity, line.unitLabel, line.unitPriceMinor, line.amountMinor,
      resultLabels[line.resultStatus], line.recorderName, line.recordedAt, line.note, line.requestId, line.customerId, line.recordedBy]),
  ];
  const url = URL.createObjectURL(new Blob(['\uFEFF', rows.map(row => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `stallrun-settlement-${report.settlementId}-v${report.version}.csv`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function FieldSettlementReview({ client, userId, teamId, eventId, revision, settlementId, busy, ready, onConfirm }: {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  revision: string;
  settlementId: string | null;
  busy: boolean;
  ready: boolean;
  onConfirm: () => void;
}) {
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [groupBy, setGroupBy] = useState<'customer' | 'recorder'>('customer');
  const groups = useMemo(() => report ? summarize(report.lines, groupBy) : [], [report, groupBy]);

  useEffect(() => {
    const request = new AbortController();
    setReport(undefined);
    setError('');
    async function load() {
      const bearer = await mapRequestBearer(client, userId, request.signal);
      const { data, error } = await client.rpc('field_settlement_report', { p_team_id: teamId, p_event_id: eventId })
        .setHeader('Authorization', bearer).abortSignal(request.signal);
      await mapRequestBearer(client, userId, request.signal);
      request.signal.throwIfAborted();
      if (error || !data || !Array.isArray(data.lines) || typeof data.revision !== 'string') {
        throw new Error(error?.code === '42501' ? '当前账号不能查看结算明细。' : '结算明细暂时无法读取。');
      }
      setReport(data as Report);
    }
    void load().catch(cause => { if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : '结算明细暂时无法读取。'); });
    return () => request.abort();
  }, [client, teamId, eventId, userId, settlementId, attempt]);

  if (error) return <div className="live-field-form"><p className="field-error" role="alert">{error}</p>
    <button type="button" className="secondary" onClick={() => setAttempt(value => value + 1)}>重试读取</button></div>;
  if (!report) return <p role="status">正在读取结算明细…</p>;
  const matches = report.settlementId === settlementId && (settlementId !== null || report.revision === revision);
  if (!matches) return <p className="field-notice" role="status">记录已更新。请关闭后重新打开结算核对。</p>;
  return <div className="live-field-form live-field-settlement">
    <div className="field-filters" aria-label="结算汇总方式">
      <button type="button" aria-pressed={groupBy === 'customer'} onClick={() => setGroupBy('customer')}>按客户</button>
      <button type="button" aria-pressed={groupBy === 'recorder'} onClick={() => setGroupBy('recorder')}>按记录人</button>
    </div>
    <ul className="live-field-settlement-groups">
      {groups.map(group => <li key={group.id}><span>{group.name}<small>{group.count} 项{group.pending > 0 && ` · ${group.pending} 项待补价`}</small></span>
        <strong>{yen.format(group.known)}</strong></li>)}
    </ul>
    {!report.lines.length && <p className="field-shared-empty">还没有现场购买记录。</p>}
    {report.lines.length > 0 && <details className="live-field-detail-defer"><summary>逐项核对</summary>
      <ul className="live-field-settlement-groups">{report.lines.map(line => <li key={line.requestId}>
        <span>{[line.boothCode, line.itemName].filter(Boolean).join(' · ')}<small>
          {[line.eventDay, line.hallName, line.customerName ?? '未记录客户', resultLabels[line.resultStatus], `${line.quantity}/${line.quantityRequested} ${line.unitLabel ?? ''}`].filter(Boolean).join(' · ')}
        </small></span><strong>{fieldMoney(line.amountMinor)}</strong></li>)}</ul>
    </details>}
    {settlementId ? <button type="button" className="secondary" onClick={() => downloadCsv(report)}>导出正式结算 CSV</button>
      : <button type="button" className="field-primary" disabled={!ready || busy} onClick={onConfirm}>确认结算</button>}
  </div>;
}

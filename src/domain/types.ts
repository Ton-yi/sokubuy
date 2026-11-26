import type { MapCellLabelStyle, MapLabelStyle } from './map-label-style.ts';
import type { MapZoomRule } from './map-zoom-rule.ts';

/** All actors in this package are simulation inputs. A server must resolve them from trusted membership. */
export type Role = 'leader' | 'runner';
export interface Actor { readonly id: string; readonly eventId: string; readonly role: Role }
export interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export type DiagonalDirection = 'diagonal' | 'anti-diagonal';
export interface BoothHitArea extends Rect {
  readonly diagonal?: { readonly direction: DiagonalDirection; readonly part: 0 | 1 };
}
export type SplitNumbering = 'suffix' | 'increment';
export interface NumberingRule {
  readonly format: 'hyphenated' | 'compact';
  readonly numberWidth: number;
  readonly splitNumbering?: SplitNumbering;
}
export interface BoothCodeContext extends NumberingRule { readonly prefix: string; readonly suffix?: string }
export interface BoothCell {
  readonly id: string; readonly prefix: string; readonly number: number;
  readonly split: 'single' | 'double';
  /** Legacy direction names follow the divider line: vertical divides left/right. */
  readonly splitDirection?: 'vertical' | 'horizontal' | DiagonalDirection;
  readonly splitReversed?: boolean;
  readonly geometry: Rect;
  readonly labelStyle?: MapCellLabelStyle;
}
export interface BoothUnit {
  readonly id: string; readonly cellId: string; readonly prefix: string;
  readonly number: number; readonly suffix: string; readonly code: string; readonly hitArea: BoothHitArea;
}
export interface MapTemplateDraft {
  readonly id: string; readonly name: string; readonly hallId: string; readonly revision: number;
  readonly numbering: NumberingRule; readonly cells: readonly BoothCell[];
  readonly zoomRule?: MapZoomRule;
  readonly labelStyle?: MapLabelStyle;
}
export interface PublishedMapTemplate extends MapTemplateDraft {
  readonly kind: 'published'; readonly versionId: string; readonly publishedAt: string;
  readonly units: readonly BoothUnit[];
}
export interface EventMapSnapshot {
  readonly id: string; readonly eventId: string; readonly hallId: string;
  readonly templateId: string; readonly templateVersionId: string; readonly name: string;
  readonly createdAt: string; readonly numbering: NumberingRule; readonly units: readonly BoothUnit[];
  readonly zoomRule?: MapZoomRule;
  readonly labelStyle?: MapLabelStyle;
  readonly cellLabelStyles?: Readonly<Record<string, MapCellLabelStyle>>;
}
/** Exact parsed input values for one immutable row in the local v1 import format. */
export interface DemoImportSourceRow {
  readonly ref: string; readonly boothCode: string; readonly itemName: string;
  readonly quantityRequested: number; readonly maxUnitPriceJpy: number | null; readonly note?: string;
}
export interface PurchaseRequest {
  readonly id: string; readonly eventId: string; readonly eventMapId: string; readonly hallId: string;
  readonly boothCode: string; readonly itemName: string; readonly quantityRequested: number;
  readonly maxUnitPriceJpy: number | null; readonly note: string; readonly createdAt: string;
  readonly importSource?: DemoImportSourceRow;
}
export type ExecutionStatus = 'assigned' | 'en_route' | 'queuing' | 'buying' | 'done';
export type ResultStatus = 'not_recorded' | 'purchased' | 'partial' | 'unavailable' | 'cancelled';
export type RecordedResult = Exclude<ResultStatus, 'not_recorded'>;
export type ExceptionFlag = 'partial_purchase' | 'over_purchase' | 'price_exceeds_limit';
/** Foundation demo is one task per request. Multi-request booth task aggregation is a later adapter. */
export interface PurchaseTask {
  readonly id: string; readonly requestId: string;
  /** Retained in saved exercises and v1 exports for compatibility. */
  readonly assignedTo: string | null;
  readonly executionStatus: ExecutionStatus; readonly resultStatus: ResultStatus;
  readonly exceptionFlags: readonly ExceptionFlag[];
}
export interface PurchaseRecord {
  readonly id: string; readonly requestId: string; readonly taskId: string;
  readonly quantity: number; readonly unitPriceJpy: number | null; readonly totalJpy: number | null;
  readonly result: RecordedResult; readonly reason: string | null; readonly note: string;
  readonly recordedBy: string; readonly recordedAt: string; readonly revision: number;
  readonly exceptionFlags: readonly ExceptionFlag[];
}
export interface PurchaseDifferences {
  readonly requestId: string; readonly status: 'pending' | 'recorded';
  readonly requestedQuantity: number; readonly actualQuantity: number | null; readonly quantityDelta: number | null;
  readonly maxUnitPriceJpy: number | null; readonly actualUnitPriceJpy: number | null;
  readonly unitPriceOverLimitJpy: number | null;
  readonly budgetReferenceTotalJpy: number | null; readonly budgetReferenceOverflow: boolean;
  readonly actualTotalJpy: number | null; readonly exceptionFlags: readonly ExceptionFlag[];
}
export interface SettlementLine {
  readonly requestId: string; readonly recordId: string;
  readonly request: PurchaseRequest; readonly record: PurchaseRecord;
}
export interface SettlementSnapshot {
  readonly id: string; readonly status: 'draft' | 'finalized'; readonly eventId: string;
  readonly createdBy: string; readonly createdAt: string;
  readonly finalizedBy: string | null; readonly finalizedAt: string | null;
  readonly lines: readonly SettlementLine[]; readonly totalJpy: number | null;
}
export interface AppliedOperation {
  readonly opId: string; readonly fingerprint: string; readonly revision: number; readonly actorId: string;
}
export interface WorkbenchState {
  readonly schemaVersion: 1; readonly revision: number; readonly eventId: string;
  readonly map: EventMapSnapshot; readonly requests: readonly PurchaseRequest[];
  readonly tasks: readonly PurchaseTask[]; readonly records: readonly PurchaseRecord[];
  readonly settlements: readonly SettlementSnapshot[]; readonly operations: readonly AppliedOperation[];
}
export interface CommandBase { readonly opId: string; readonly expectedVersion: number }
export type Command =
  | (CommandBase & { readonly type: 'set_task_status'; readonly taskId: string; readonly status: Exclude<ExecutionStatus, 'done'> })
  | (CommandBase & { readonly type: 'record_purchase'; readonly taskId: string; readonly recordId: string;
      readonly quantity: number; readonly unitPriceJpy: number | null; readonly result: RecordedResult;
      readonly reason?: string; readonly note?: string; readonly occurredAt: string })
  | (CommandBase & { readonly type: 'create_settlement'; readonly settlementId: string; readonly occurredAt: string })
  | (CommandBase & { readonly type: 'finalize_settlement'; readonly settlementId: string; readonly occurredAt: string });
export interface CommandResult { readonly state: WorkbenchState; readonly duplicate: boolean }
export interface ExportEnvelope {
  readonly schema_version: 1; readonly kind: 'stallrun.foundation'; readonly exported_at: string;
  readonly source: 'local-demo'; readonly event_id: string; readonly revision: number;
  readonly payload: {
    readonly event_map: EventMapSnapshot; readonly requests: readonly PurchaseRequest[];
    readonly tasks: readonly PurchaseTask[]; readonly purchase_records: readonly PurchaseRecord[];
    readonly settlement_snapshots: readonly SettlementSnapshot[];
  };
}

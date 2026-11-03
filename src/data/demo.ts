import { createEventMapSnapshot, createPurchaseRequest, frozenCopy, publishTemplate } from '../domain/index.ts';
import type { Actor, MapTemplateDraft, WorkbenchState } from '../domain/index.ts';

const CREATED = '2026-11-03T03:00:00.000Z';
export const DEMO_ACTORS: Readonly<Record<'leader' | 'runner' | 'otherRunner', Actor>> = frozenCopy({
  leader: { id: 'member-leader', eventId: 'event-demo', role: 'leader' },
  runner: { id: 'member-runner', eventId: 'event-demo', role: 'runner' },
  otherRunner: { id: 'member-other', eventId: 'event-demo', role: 'runner' },
});
export const DEMO_TEMPLATE: MapTemplateDraft = frozenCopy({
  id: 'template-demo', name: '东展厅 · 练习地图', hallId: 'hall-east', revision: 1,
  numbering: { format: 'hyphenated', numberWidth: 2 },
  cells: [
    { id: 'cell-a01', prefix: 'A', number: 1, split: 'double', splitDirection: 'vertical', geometry: { x: 0.1, y: 0.2, width: 0.3, height: 0.2 } },
    { id: 'cell-kana02', prefix: 'あ', number: 2, split: 'single', geometry: { x: 0.6, y: 0.2, width: 0.25, height: 0.2 } },
    { id: 'cell-b03', prefix: 'B', number: 3, split: 'double', splitDirection: 'horizontal', geometry: { x: 0.1, y: 0.6, width: 0.3, height: 0.2 } },
  ],
});
export function createDemoState(): WorkbenchState {
  const map = createEventMapSnapshot(publishTemplate(DEMO_TEMPLATE, { versionId: 'template-version-1', publishedAt: CREATED }), { id: 'event-map-demo', eventId: 'event-demo', createdAt: CREATED });
  const common = { eventId: 'event-demo', eventMapId: map.id, hallId: map.hallId, createdAt: CREATED };
  const requests = [
    createPurchaseRequest({ ...common, id: 'request-1', boothCode: 'A-01a', itemName: '原创画集 · 新刊', quantityRequested: 2, maxUnitPriceJpy: 1500, note: '优先确认封面；需求来自本地示例。' }),
    createPurchaseRequest({ ...common, id: 'request-2', boothCode: 'A-01b', itemName: '音乐专辑 · 会场版', quantityRequested: 1, maxUnitPriceJpy: 2000, note: '与相邻摊位分别记录购买结果。' }),
    createPurchaseRequest({ ...common, id: 'request-3', boothCode: 'あ-02', itemName: '插画明信片套装', quantityRequested: 3, maxUnitPriceJpy: 500, note: '若数量不足，记录部分买到及原因。' }),
  ];
  return frozenCopy({ schemaVersion: 1, revision: 0, eventId: 'event-demo', map, requests, tasks: requests.map((request, i) => ({ id: `task-${i + 1}`, requestId: request.id, assignedTo: null, executionStatus: 'assigned' as const, resultStatus: 'not_recorded' as const, exceptionFlags: [] })), records: [], settlements: [], operations: [] });
}

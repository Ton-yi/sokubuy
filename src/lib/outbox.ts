import Dexie, { type Table } from 'dexie';
import type { CommentImageJob } from './field-comment-image-outbox.ts';
import type { ChatImageJob } from './field-chat-image-outbox.ts';

/** Transport-neutral future sync envelope. Never store credentials in this database. */
export interface PendingOperation {
  opId: string;
  teamId: string;
  userId: string;
  eventId: string;
  deviceId: string;
  clientSeq: number;
  expectedVersion: number;
  type: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'acknowledged' | 'conflict';
  createdAt: string;
  serverRevision?: number;
  failureCode?: string;
}

interface DeviceSequence { scope: string; next: number }

/** Storage adapter only. Server authentication, transport and retry orchestration are not implemented yet. */
export class OutboxRepository extends Dexie {
  operations!: Table<PendingOperation, string>;
  sequences!: Table<DeviceSequence, string>;
  chatImages!: Table<ChatImageJob, string>;
  commentImages!: Table<CommentImageJob, string>;

  constructor() {
    super('stallrun-outbox-v1');
    this.version(1).stores({
      operations: 'opId, [teamId+userId+eventId+status], &[teamId+userId+deviceId+clientSeq]',
      sequences: 'scope',
    });
    this.version(2).stores({ chatImages: 'id, scope' });
    this.version(3).stores({ commentImages: 'id, scope' });
  }

  async enqueue(input: Omit<PendingOperation, 'clientSeq' | 'status' | 'createdAt'>): Promise<PendingOperation> {
    if (![input.opId, input.teamId, input.userId, input.eventId, input.deviceId, input.type].every(v => typeof v === 'string' && v.trim().length > 0)) {
      throw new Error('操作缺少用户、团队、设备或活动范围。');
    }
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) throw new Error('版本号无效。');
    return this.transaction('rw', this.operations, this.sequences, async () => {
      if (await this.operations.get(input.opId)) throw new Error('该操作已在本机队列中，请重用原操作进行重试。');
      const scope = JSON.stringify([input.teamId, input.userId, input.deviceId]);
      const sequence = (await this.sequences.get(scope))?.next ?? 1;
      if (!Number.isSafeInteger(sequence)) throw new Error('设备序号超出范围。');
      const row: PendingOperation = { ...input, clientSeq: sequence, status: 'pending', createdAt: new Date().toISOString() };
      await this.operations.add(row);
      await this.sequences.put({ scope, next: sequence + 1 });
      return row;
    });
  }

  listPending(teamId: string, userId: string, eventId: string): Promise<PendingOperation[]> {
    return this.operations.where('[teamId+userId+eventId+status]').equals([teamId, userId, eventId, 'pending']).sortBy('clientSeq');
  }
}

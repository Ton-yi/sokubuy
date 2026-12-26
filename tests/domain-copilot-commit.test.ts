import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CopilotAttachment, CopilotProposal } from '../src/lib/ai-copilot.ts';
import { confirmCopilotBatchAtomically, confirmCopilotProposalAtomically } from '../src/lib/ai-copilot-exec.ts';

const test = (globalThis as { test?: typeof import('node:test').test }).test ?? (await import('node:test')).test;
const userId = randomUUID(), teamId = randomUUID(), eventId = randomUUID();
const day = '2026-12-30';
const booths = [1, 2].map(number => ({ id: randomUUID(), number, prefix: 'A', suffix: 'a', code: 'A-0' + number + 'a' }));
const files: CopilotAttachment[] = Array.from({ length: 8 }, (_, i) => ({ path: i + '.png', mimeType: 'image/png' }));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const issuedAt = '2026-12-25T00:00:00.000Z';
type Entry = {
  teamId: string; eventId: string; operationId: string;
  command: { boothId: string; copilot: { claimToken: string; boothCode: string }; customerName: string; priority: string;
    items: { taskId: string; name: string; quantity: number }[]; boothNote?: { images: string[] } };
};
type MediaRequest = { action: string; paths: string[]; items: { path: string; byteSize: number }[] };

function fixture(options: { busy?: number; lostClaim?: number; failCommit?: boolean; failRead?: boolean;
  missingToken?: boolean; wrongTask?: boolean } = {}) {
  const requests: string[] = [], reads: string[] = [], releases: string[] = [], submitted: Entry[] = [];
  const uploads = new Map<string, number>(), claims = new Map<string, string>();
  const record = (entry: Entry) => {
    submitted.push(entry);
    const { command, operationId } = entry;
    return { id: operationId, executedResult: {
      taskIds: command.items.map(item => options.wrongTask ? randomUUID() : item.taskId), eventId, boothCode: command.copilot.boothCode,
      customerName: command.customerName, itemCount: command.items.length, executedAt: issuedAt,
    } };
  };
  const client = {
    supabaseUrl: 'https://fixture.invalid',
    auth: { async getSession() { return { data: { session: { user: { id: userId }, access_token: 'test' } } }; } },
    functions: { async invoke(_name: string, { body }: { body: MediaRequest }) {
      if (body.action === 'sign_reads') {
        reads.push(...body.paths);
        const path = body.paths[0];
        // Local data URL only. Distinct byte lengths identify which source reached each booth.
        const bytes = Buffer.concat([png, Buffer.alloc(parseInt(path, 10))]);
        return { data: { urls: options.failRead ? {} : { [path]: 'data:image/png;base64,' + bytes.toString('base64') } } };
      }
      assert.equal(body.action, 'prepare_upload_batch');
      for (const item of body.items) uploads.set(item.path, item.byteSize);
      return { data: { items: body.items.map(() => ({ mode: 'already_exists' })) } };
    } },
    rpc(name: string, args: Record<string, unknown>) {
      return { setHeader: () => ({ abortSignal: async (signal: AbortSignal) => {
        signal.throwIfAborted();
        requests.push(name);
        const id = String(args.p_message_id);
        if (name === 'ai_copilot_claim_proposal_execution') {
          if (claims.size + 1 === options.busy) return { data: { claimed: false, reason: 'in_progress' } };
          claims.set(id, String(args.p_claim_token));
          if (claims.size === options.lostClaim) throw new Error('reply lost');
          return { data: { claimed: true, operationId: id, claimToken: options.missingToken ? undefined : claims.get(id) } };
        }
        if (name === 'ai_copilot_release_proposal_claim') {
          if (claims.get(id) === args.p_claim_token) releases.push(id);
          return { data: { released: true } };
        }
        if (name === 'task_entry_catalog') return { data: { days: [day], customers: [], canAdd: true,
          halls: [{ id: 'east', name: 'East', venueName: 'Venue', day, booths }] } };
        if (name === 'task_entry_add' || name === 'ai_copilot_commit_batch') {
          if (options.failCommit) return { error: { code: 'PT409' }, status: 409 };
          if (name === 'task_entry_add') return { data: record({
            teamId: String(args.p_team_id), eventId: String(args.p_event_id), operationId: String(args.p_operation_id),
            command: args.p_command as Entry['command'],
          }) };
          return { data: { results: (args.p_entries as Entry[]).map(record).reverse() } };
        }
        return { error: { code: '42883' } };
      } }) };
    },
  } as unknown as SupabaseClient;
  function input(i: number, changes: Partial<CopilotProposal> = {}) {
    const proposal: CopilotProposal = {
      kind: 'task_batch_proposal', teamId, eventId, eventName: 'C109', eventDay: day, hallName: 'East',
      boothCode: booths[i].code, boothName: null, boothInfoUrl: null, customerName: ' Customer ' + i,
      priority: 'high', orderNote: null, items: [{ itemName: ' Edited book ', quantity: 2, unitPriceMinor: 1000 }],
      ...changes,
    };
    return { client, userId, messageId: randomUUID(), proposal };
  }
  return { requests, reads, releases, submitted, uploads, claims, input };
}

test('incomplete claims never reach the writer, and a mismatched task receipt never resolves the card', async () => {
  const missing = fixture({ missingToken: true });
  await assert.rejects(confirmCopilotProposalAtomically(missing.input(0)), /PROPOSAL_CONFLICT/);
  assert.equal(missing.submitted.length, 0);
  assert.equal(missing.releases.length, 1);
  const wrong = fixture({ wrongTask: true });
  await assert.rejects(confirmCopilotProposalAtomically(wrong.input(0)), /COPILOT_COMMIT_FAILED/);
  assert.equal(wrong.submitted.length, 1);
});

test('single confirmation binds its token to task entry and uses server receipt without a second status write', async () => {
  const f = fixture(), input = f.input(0);
  const result = await confirmCopilotProposalAtomically(input);
  assert.equal(result.status, 'executed');
  assert.equal(result.executedResult.executedAt, issuedAt);
  assert.equal(result.executedResult.customerName, 'Customer 0');
  assert.equal(f.submitted[0].operationId, input.messageId);
  assert.deepEqual(f.submitted[0].command.copilot, { claimToken: f.claims.get(input.messageId), boothCode: booths[0].code });
  assert.equal(f.submitted[0].command.items[0].name, 'Edited book');
  assert.ok(!f.requests.includes('ai_copilot_update_proposal_status'));
  assert.deepEqual(f.releases, []);
});

test('batch claims first, stages only assigned source images and submits once, matching receipts by ID', async () => {
  const f = fixture();
  const a = { ...f.input(0, { imageIndices: [7, 7], priorityMode: 'off' }), sourceAttachments: files };
  const b = { ...f.input(1, { imageIndices: [2], priority: 'casual', priorityMode: 'three_tier' }), sourceAttachments: files };
  const results = await confirmCopilotBatchAtomically([a, b]);
  assert.deepEqual(results.map(row => row.id), [a.messageId, b.messageId]);
  assert.deepEqual(f.requests.slice(0, 2), Array(2).fill('ai_copilot_claim_proposal_execution'));
  assert.equal(f.requests.filter(name => name === 'ai_copilot_commit_batch').length, 1);
  assert.ok(!f.requests.includes('task_entry_add') && !f.requests.includes('ai_copilot_update_proposal_status'));
  assert.deepEqual(f.reads, ['7.png', '2.png']);
  assert.deepEqual(f.submitted.map(e => e.command.priority), ['normal', 'low']);
  assert.deepEqual(f.submitted.map(e => e.command.boothNote?.images.map(path => f.uploads.get(path))), [[png.length + 7], [png.length + 2]]);
  for (const [i, entry] of f.submitted.entries()) {
    assert.equal(entry.command.boothId, booths[i].id);
    assert.equal(entry.command.copilot.claimToken, f.claims.get(entry.operationId));
  }
});

test('a busy second card releases the first claim before staging, and a lost claim response cleans up both tokens', async () => {
  for (const opts of [{ busy: 2 }, { lostClaim: 2 }]) {
    const f = fixture(opts), a = f.input(0), b = f.input(1);
    await assert.rejects(confirmCopilotBatchAtomically([a, b]), opts.busy ? /PROPOSAL_CONFLICT/ : /reply lost/);
    assert.deepEqual(f.releases, opts.busy ? [a.messageId] : [a.messageId, b.messageId]);
    assert.ok(!f.requests.some(name => name.startsWith('task_entry_') || name === 'ai_copilot_commit_batch'));
  }
});

test('a stale lease rejected at commit cannot mark either card as executed or leave its other claim locked', async () => {
  const f = fixture({ failCommit: true }), a = f.input(0), b = f.input(1);
  await assert.rejects(confirmCopilotBatchAtomically([a, b]), /PROPOSAL_CONFLICT/);
  assert.deepEqual(f.releases, [a.messageId, b.messageId]);
  assert.ok(!f.requests.includes('ai_copilot_update_proposal_status'));
});

test('missing downloads and failed crops stop the write and release all affected proposals', async () => {
  const f = fixture({ failRead: true }), a = f.input(0), b = f.input(1, { imageIndices: [1] });
  await assert.rejects(confirmCopilotBatchAtomically([a, { ...b, sourceAttachments: files }]), /IMAGE_UNAVAILABLE/);
  assert.deepEqual(f.releases, [a.messageId, b.messageId]);
  assert.deepEqual(f.submitted, []);
  const g = fixture(), input = g.input(0, { imageIndices: [1] });
  Object.assign(input.proposal.items[0], { imageIndex: 1, cropBox: { x: 0, y: 0, width: 0.5, height: 0.5 } });
  await assert.rejects(confirmCopilotProposalAtomically({ ...input, sourceAttachments: files, attachCatalogImages: false }), /IMAGE_UNAVAILABLE/);
  assert.deepEqual(g.reads, ['1.png']);
  assert.deepEqual(g.releases, [input.messageId]);
  assert.deepEqual(g.submitted, []);
});

test('invalid groups and read-only events cannot begin a batch', async () => {
  const f = fixture(), a = f.input(0);
  for (const group of [[a], [a, a], Array.from({ length: 9 }, () => f.input(0))]) {
    await assert.rejects(confirmCopilotBatchAtomically(group), /PROPOSAL_CONFLICT/);
  }
  await assert.rejects(confirmCopilotBatchAtomically([a, f.input(1, { targetEventAccess: 'readonly_member' })]), /NO_PERMISSION/);
  assert.deepEqual(f.requests, []);
});

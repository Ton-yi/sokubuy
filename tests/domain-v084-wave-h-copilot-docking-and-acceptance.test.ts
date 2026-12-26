import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  COPILOT_MAX_IMAGES,
  listCopilotMessages,
  type CopilotProposal,
} from '../src/lib/ai-copilot.ts';
import {
  confirmCopilotBatchAtomically,
} from '../src/lib/ai-copilot-exec.ts';
import {
  confirmCopilotProposalBatch,
  deriveBatchProposalOperationId,
  packProposalsForStorage,
  unpackCopilotProposals,
} from '../src/lib/ai-copilot-batch.ts';
import {
  extractBoothCodesFromText,
  extractLocalChatBoothProposals,
  extractPlainTextFromChatHtml,
  isLikelyChatForwardText,
  normalizeChatHalfWidth,
  parseImportedChatContent,
} from '../src/lib/copilot-chat-import.ts';
import {
  buildProposalEventGroups,
  resolveProposalGuidanceTarget,
} from '../src/components/copilot/copilot-proposal-helpers.ts';
import {
  appendCopilotUserMessageCompat,
  resolveProposalSourceContext,
} from '../src/components/copilot/copilot-drawer-helpers.ts';
import { splitEventSearchKeywords } from '../src/lib/event-search-keywords.ts';
import {
  buildCatalogFinderDraft,
  catalogJobBucket,
  type CatalogFinderResult,
} from '../src/lib/booth-catalog-finder.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeProposal(overrides: Partial<CopilotProposal> = {}): CopilotProposal {
  return {
    kind: 'task_batch_proposal',
    teamId: '22222222-2222-4222-8222-222222222222',
    eventId: '33333333-3333-4333-8333-333333333333',
    eventName: 'C109',
    eventDay: '2026-12-30',
    hallName: '东1',
    boothCode: 'A-12a',
    boothName: 'Sample Circle',
    boothInfoUrl: null,
    customerName: '小明',
    priority: 'normal',
    orderNote: null,
    items: [{ itemName: '新刊套装', quantity: 1, unitPriceMinor: 1500 }],
    ...overrides,
  };
}

test('Wave H: Schedule & Settings uses silent directory refresh to prevent flashing personal home or bouncing to overview', () => {
  const envSrc = read('src/components/EnvironmentPage.tsx');
  assert.match(envSrc, /section === 'schedule' && eventSection !== 'schedule'\)\s*refreshDirectorySilently\(\)/);
  assert.doesNotMatch(envSrc, /section === 'schedule' && eventSection !== 'schedule'\)\s*refreshWorkspace\(\)/);
  assert.match(envSrc, /onUpdated=\{refreshDirectorySilently\}/);
  assert.match(envSrc, /onTasksMutated=\{result => \{[\s\S]{0,120}refreshTasksRef\.current\?\.\(result\.eventId\);\s*refreshDirectorySilently\(\);\s*\}\}/);
});

test('Wave H: Copilot docked split-pane layout eliminates 860px–1200px+ occlusion with OKLCH-only CSS', () => {
  const shellTsx = read('src/components/WorkspaceShell.tsx');
  const shellCss = read('src/components/workspace-shell.css');
  const drawerCss = read('src/components/copilot/copilot-drawer.css');
  const enhanceCss = read('src/components/copilot/copilot-enhancements.css');
  const mgmtCss = read('src/components/responsive/ws-container-management.css');
  const wbCss = read('src/components/responsive/ws-container-workbenches.css');

  assert.match(shellTsx, /data-copilot-open=/);
  assert.match(shellTsx, /1199\.98px/);
  assert.match(shellCss, /--ws-copilot-dock-width/);
  assert.match(shellCss, /data-copilot-open='true'/);
  assert.match(shellCss, /360px/);
  assert.match(shellCss, /380px/);
  assert.match(shellCss, /420px/);
  assert.match(drawerCss, /360px/);
  assert.match(mgmtCss, /max-width:\s*680px/);
  assert.match(mgmtCss, /\.dir-c-mbar/);

  // OKLCH / token discipline and zero !important in responsive container sheets
  for (const [name, css] of [
    ['copilot-enhancements.css', enhanceCss],
    ['ws-container-management.css', mgmtCss],
    ['ws-container-workbenches.css', wbCss],
  ] as const) {
    assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, `${name} must not use raw hex colors`);
    assert.doesNotMatch(css, /\b(?:rgb|rgba|hsl|hsla)\s*\(/i, `${name} must not use rgb/hsl`);
    assert.doesNotMatch(css, /var\(--ui-border\)/, `${name} must not use non-existent --ui-border`);
    assert.doesNotMatch(css, /!important/, `${name} must not use !important`);
  }
});

test('Wave H: Proposal event grouping and contextual guidance cover direct join, passphrase join, runner role, and joined-ready states', () => {
  const manageable = { id: 'ev-m', teamId: 't-1', name: 'C108 正式', canManage: true, joined: true };
  const runner = { id: 'ev-r', teamId: 't-1', name: 'M3 现场', canManage: false, joined: true };
  const previewDirect = {
    teamId: 't-1', eventId: 'ev-c109', name: 'C109 预览', canJoinDirectly: true, teamSlug: 'team-a', eventSlug: 'c109',
  };
  const previewPass = { ...previewDirect, canJoinDirectly: false };

  const blankProposal = makeProposal({ teamId: null, eventId: null, eventName: null });
  const grouped = buildProposalEventGroups(blankProposal, [manageable, runner], previewDirect);
  assert.deepEqual(grouped.manageable.map(e => e.id), ['ev-m']);
  assert.deepEqual(grouped.runner.map(e => e.id), ['ev-r']);
  assert.deepEqual(grouped.unjoined.map(e => e.id), ['ev-c109']);

  const gDirect = resolveProposalGuidanceTarget(blankProposal, undefined, previewDirect, [manageable, runner], null);
  assert.equal(gDirect?.kind, 'join_direct');
  assert.equal(gDirect && 'eventId' in gDirect ? gDirect.eventId : null, 'ev-c109');

  const gPass = resolveProposalGuidanceTarget(blankProposal, undefined, previewPass, [manageable, runner], null);
  assert.equal(gPass?.kind, 'join_passphrase');

  const gRunner = resolveProposalGuidanceTarget(
    makeProposal({ eventId: 'ev-r', teamId: 't-1', eventName: 'M3 现场' }),
    runner,
    null,
    [manageable, runner],
    null,
  );
  assert.equal(gRunner?.kind, 'runner_only');

  const gReady = resolveProposalGuidanceTarget(
    makeProposal({ eventId: 'ev-m', teamId: 't-1', eventName: 'C108 正式' }),
    manageable,
    null,
    [manageable, runner],
    'C108 正式',
  );
  assert.equal(gReady?.kind, 'joined_ready');
});

test('Wave H: Multi-booth proposals[], 8-image cap, deterministic operationId, and legacy >4 attachment fallback', async () => {
  assert.equal(COPILOT_MAX_IMAGES, 8);

  const p1 = makeProposal({ boothCode: 'A-12a' });
  const p2 = makeProposal({ boothCode: 'B-05b' });
  const p3 = makeProposal({ boothCode: 'C-08a' });
  const packed = packProposalsForStorage([p1, p2, p3]);
  assert.ok(packed && typeof packed === 'object' && !Array.isArray(packed), 'stored proposal must stay a JSON object');
  assert.equal(packed.extraProposals?.length, 2);

  const unpackedFromDb = unpackCopilotProposals(packed, undefined);
  assert.deepEqual(unpackedFromDb.proposals.map(p => p.boothCode), ['A-12a', 'B-05b', 'C-08a']);
  const unpackedFromArray = unpackCopilotProposals(p1, [p1, p2, p3]);
  assert.deepEqual(unpackedFromArray.proposals.map(p => p.boothCode), ['A-12a', 'B-05b', 'C-08a']);

  // listCopilotMessages must unpack pre-migration legacy extraProposals rows so sibling cards are never hidden
  const listUid = '11111111-1111-4111-8111-111111111111';
  const packedListClient = {
    auth: {
      async getSession() { return { data: { session: { access_token: 'tok', user: { id: listUid } } }, error: null }; },
      async getUser() { return { data: { user: { id: listUid } }, error: null }; },
    },
    rpc() {
      const exec = async () => ({
        data: { messages: [{ id: 'm-legacy', threadId: 't1', role: 'assistant', content: 'drafts', attachments: [], navActions: [], proposal: packed, proposalStatus: 'pending', executedResult: null, createdAt: '', updatedAt: '' }] },
        error: null,
      });
      const req = { setHeader() { return req; }, abortSignal() { return exec(); }, then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return exec().then(res, rej); } };
      return req;
    },
  };
  const listedLegacy = await listCopilotMessages(packedListClient as never, listUid, 't1');
  assert.equal(listedLegacy.length, 1);
  assert.deepEqual(listedLegacy[0]?.proposals?.map(p => p.boothCode), ['A-12a', 'B-05b', 'C-08a']);
  assert.equal(listedLegacy[0]?.proposal?.extraProposals, undefined);

  const msgId = '44444444-4444-4444-8444-444444444444';
  const op0 = deriveBatchProposalOperationId(msgId, 0, true);
  const op1 = deriveBatchProposalOperationId(msgId, 1, true);
  const op2 = deriveBatchProposalOperationId(msgId, 2, true);
  assert.notEqual(op0, msgId, 'batch card 0 must not collide with raw messageId receipt');
  assert.notEqual(op1, msgId);
  assert.notEqual(op1, op0);
  assert.notEqual(op2, op1);
  assert.equal(op0, deriveBatchProposalOperationId(msgId, 0, true));
  assert.equal(op1, deriveBatchProposalOperationId(msgId, 1, true));
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  assert.match(op0, uuidRe);
  assert.match(op1, uuidRe);
  assert.match(op2, uuidRe);

  // Legacy DB (>4 attachments rejected with PG 22023 'Invalid copilot message payload.') splits cleanly into 2 messages
  const uid = '11111111-1111-4111-8111-111111111111';
  const calls: number[] = [];
  const legacyClient = {
    auth: {
      async getSession() { return { data: { session: { access_token: 'tok', user: { id: uid } } }, error: null }; },
      async getUser() { return { data: { user: { id: uid } }, error: null }; },
    },
    rpc(_fn: string, params: Record<string, unknown>) {
      const execute = async () => {
        const atts = params.p_attachments as unknown[];
        calls.push(atts.length);
        if (atts.length > 4) return { data: null, error: { code: '22023', message: 'Invalid copilot message payload.' } };
        return {
          data: {
            id: `msg-${calls.length}`,
            threadId: params.p_thread_id,
            role: 'user',
            content: params.p_content,
            attachments: atts,
            navActions: [],
            proposal: null,
            proposalStatus: null,
            executedResult: null,
          },
          error: null,
        };
      };
      const req = {
        setHeader() { return req; },
        abortSignal() { return execute(); },
        then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return execute().then(res, rej); },
      };
      return req;
    },
  };
  const sixAttachments = Array.from({ length: 6 }, (_, i) => ({
    bucket: 'stallrun-copilot-images',
    path: `${uid}/t1/f${i}.webp`,
    mimeType: 'image/webp' as const,
  }));
  const saved = await appendCopilotUserMessageCompat(legacyClient as never, uid, {
    threadId: 't1', content: '六张品书图', attachments: sixAttachments,
  });
  assert.deepEqual(calls, [6, 4, 2]);
  assert.equal(saved.attachments.length, 6);

  // Reloading a thread with legacy 2-row fallback merges images 0..3 + 4..5 in chronological order
  const reloadedMessages = [
    { id: 'u1', threadId: 't1', role: 'user' as const, content: '六张品书图', attachments: sixAttachments.slice(0, 4), navActions: [], proposal: null, proposalStatus: null, executedResult: null, createdAt: '', updatedAt: '' },
    { id: 'u2', threadId: 't1', role: 'user' as const, content: '', attachments: sixAttachments.slice(4), navActions: [], proposal: null, proposalStatus: null, executedResult: null, createdAt: '', updatedAt: '' },
    { id: 'a1', threadId: 't1', role: 'assistant' as const, content: 'ok', attachments: [], navActions: [], proposal: p1, proposalStatus: 'pending' as const, executedResult: null, createdAt: '', updatedAt: '' },
  ];
  const mergedSrc = resolveProposalSourceContext(reloadedMessages, 2, new Map());
  assert.equal(mergedSrc.attachments.length, 6);
  assert.equal(mergedSrc.attachments[0]?.path, sixAttachments[0]?.path);
  assert.equal(mergedSrc.attachments[5]?.path, sixAttachments[5]?.path);

  // Single-card confirm inside a multi-booth batch must NOT finalize parent message while siblings remain pending
  const batchRpcLog: string[] = [];
  const batchClient = {
    auth: legacyClient.auth,
    rpc(fn: string, params: Record<string, unknown>) {
      batchRpcLog.push(fn);
      const execute = async () => {
        if (fn === 'ai_copilot_claim_proposal_execution') {
          return { data: { claimed: true, claimToken: params.p_claim_token, operationId: params.p_message_id }, error: null };
        }
        if (fn === 'ai_copilot_release_proposal_claim') return { data: { released: true }, error: null };
        if (fn === 'task_entry_catalog_sparse') return { data: null, error: { code: 'PGRST202', message: 'missing' } };
        if (fn === 'task_entry_catalog') {
          return {
            data: {
              days: ['2026-12-30'],
              halls: [{
                id: 'h1', day: '2026-12-30', name: '东1', venueName: 'BigSight', mapId: 'm1', boothCount: 1, canAdd: true, boothsLoaded: true,
                booths: [{ id: 'b-2', code: 'B-05b', prefix: 'B', number: 5, suffix: 'b', boothName: 'Circle B', catalogImages: [], existingProducts: [] }],
              }],
              customers: ['小明'], canAdd: true,
            },
            error: null,
          };
        }
        if (fn === 'task_entry_add') {
          assert.equal(params.p_operation_id, op1, 'booth #2 must use derived operationId for index 1, not index 0');
          return { data: { taskIds: ['t-b2'] }, error: null };
        }
        if (fn === 'ai_copilot_update_proposal_status') {
          throw new Error('must not finalize parent message while sibling booths are still pending');
        }
        return { data: {}, error: null };
      };
      const req = {
        setHeader() { return req; },
        abortSignal() { return execute(); },
        then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return execute().then(res, rej); },
      };
      return req;
    },
  };
  const partialConfirm = await confirmCopilotProposalBatch({
    client: batchClient as never,
    userId: uid,
    messageId: msgId,
    totalProposalCount: 3,
    remainingPendingAfter: 2,
    entries: [{ index: 1, proposal: p2, attachCatalogImages: false }],
  });
  assert.equal(partialConfirm.allSucceeded, true);
  assert.equal(partialConfirm.messageFinalized, false);
  assert.ok(batchRpcLog.includes('ai_copilot_claim_proposal_execution'));
  assert.ok(batchRpcLog.includes('ai_copilot_release_proposal_claim'));
  assert.ok(!batchRpcLog.includes('ai_copilot_update_proposal_status'));

  // Pre-validation in confirmCopilotProposalBatch blocks partial writes if any card is invalid
  const invalidBatch = await confirmCopilotProposalBatch({
    client: legacyClient as never,
    userId: uid,
    messageId: msgId,
    entries: [
      { index: 0, proposal: p1, attachCatalogImages: false },
      { index: 1, proposal: makeProposal({ boothCode: '' }), attachCatalogImages: false },
    ],
  });
  assert.equal(invalidBatch.allSucceeded, false);
  assert.equal(invalidBatch.outcomes.length, 1);
  assert.equal(invalidBatch.outcomes[0]?.index, 1);

  // Atomic batch commit targeting the SAME booth twice must deduplicate boothName/boothInfoUrl/boothNote writes to prevent PT409
  const commitCommands: Array<Record<string, unknown>> = [];
  const sameBoothClient = {
    auth: legacyClient.auth,
    rpc(fn: string, params: Record<string, unknown>) {
      const execute = async () => {
        if (fn === 'ai_copilot_claim_proposal_execution') {
          return { data: { claimed: true, claimToken: params.p_claim_token, operationId: params.p_message_id }, error: null };
        }
        if (fn === 'ai_copilot_release_proposal_claim') return { data: { released: true }, error: null };
        if (fn === 'task_entry_catalog_sparse') return { data: null, error: { code: 'PGRST202', message: 'missing' } };
        if (fn === 'task_entry_catalog') {
          return {
            data: {
              days: ['2026-12-30'],
              halls: [{
                id: 'h1', day: '2026-12-30', name: '东1', venueName: 'BigSight', mapId: 'm1', boothCount: 1, canAdd: true, boothsLoaded: true,
                booths: [{
                  id: 'b-same', code: 'A-12a', prefix: 'A', number: 12, suffix: 'a',
                  boothName: 'Old Circle', boothInfoUrl: null, note: { text: 'old note', version: 3 },
                  catalogImages: [], existingProducts: [],
                }],
              }],
              customers: ['小明'], canAdd: true,
            },
            error: null,
          };
        }
        if (fn === 'ai_copilot_commit_batch') {
          const entries = params.p_entries as Array<{ operationId: string; eventId: string; command: Record<string, unknown> }>;
          entries.forEach(entry => commitCommands.push(entry.command));
          return {
            data: {
              results: entries.map(entry => ({
                id: entry.operationId,
                executedResult: {
                  taskIds: ((entry.command.items as Array<{ taskId: string }>) ?? []).map(i => i.taskId),
                  eventId: entry.eventId,
                  boothCode: 'A-12a',
                  customerName: String(entry.command.customerName ?? '小明'),
                  itemCount: ((entry.command.items as unknown[]) ?? []).length,
                  executedAt: new Date().toISOString(),
                  items: [],
                },
              })),
            },
            error: null,
          };
        }
        return { data: {}, error: null };
      };
      const req = {
        setHeader() { return req; },
        abortSignal() { return execute(); },
        then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return execute().then(res, rej); },
      };
      return req;
    },
  };
  const sameA = makeProposal({ boothCode: 'A-12a', boothName: 'New Circle', boothInfoUrl: 'https://x.com/circle/status/1', customerName: '小明' });
  const sameB = makeProposal({ boothCode: 'A-12a', boothName: 'New Circle', boothInfoUrl: 'https://x.com/circle/status/1', customerName: '小红' });
  const batchOut = await confirmCopilotBatchAtomically([
    { client: sameBoothClient as never, userId: uid, messageId: '55555555-5555-4555-8555-555555555551', proposal: sameA, attachCatalogImages: false },
    { client: sameBoothClient as never, userId: uid, messageId: '55555555-5555-4555-8555-555555555552', proposal: sameB, attachCatalogImages: false },
  ]);
  assert.equal(batchOut.length, 2);
  assert.equal(commitCommands.length, 2);
  assert.equal(commitCommands[0]?.boothName, 'New Circle');
  assert.equal(commitCommands[0]?.expectedBoothName, 'Old Circle');
  assert.equal(commitCommands[0]?.boothInfoUrl, 'https://x.com/circle/status/1');
  assert.equal(commitCommands[1]?.boothName, undefined, 'second same-booth card must not resend expectedBoothName and trigger PT409');
  assert.equal(commitCommands[1]?.boothInfoUrl, undefined, 'second same-booth card must not overwrite boothInfoUrl');
});

test('Wave H: QQ/WeChat chat forward parser handles .txt, .html, .json, full-width codes, and multi-booth split', () => {
  assert.equal(normalizeChatHalfWidth('Ａ－１２ａ ￥１５００'), 'A-12a ¥1500');

  const qqTxt = [
    '消息记录（此消息记录为文本格式）',
    '================',
    '2026-12-26 14:20:01 小明(10086)',
    '[表情]',
    '东1 Ａ－１２ａ 新刊套装 ×2 ￥1500 https://x.com/circle1/status/111',
    '2026-12-26 14:21:15 小明(10086)',
    '西2 め-04b 亚克力立牌 1份 800円',
    '[图片]',
    '2026-12-26 14:22:00 小红(10087)',
    '南1 B-05b 画集 ×1 ¥2000',
  ].join('\n');

  assert.equal(isLikelyChatForwardText(qqTxt), true);
  assert.equal(isLikelyChatForwardText('帮我看一下今天的待办'), false);

  const parsedTxt = parseImportedChatContent(qqTxt, { fileName: 'qq_export.txt', locale: 'zh-CN' });
  assert.equal(parsedTxt.sourceKind, 'qq');
  assert.equal(parsedTxt.messageCount, 3);
  assert.deepEqual(parsedTxt.senders, ['小明', '小红']);
  assert.deepEqual(parsedTxt.detectedBoothCodes, ['A-12a', 'め-04b', 'B-05b']);
  assert.doesNotMatch(parsedTxt.cleanedText, /\[表情\]|\[图片\]/);

  const proposals = extractLocalChatBoothProposals(qqTxt, { teamId: 't1', eventId: 'e1', eventName: 'C109' });
  assert.equal(proposals.length, 3);
  assert.equal(proposals[0]?.boothCode, 'A-12a');
  assert.equal(proposals[0]?.customerName, '小明');
  assert.equal(proposals[0]?.items[0]?.quantity, 2);
  assert.equal(proposals[0]?.items[0]?.unitPriceMinor, 1500);
  assert.equal(proposals[0]?.boothInfoUrl, 'https://x.com/circle1/status/111');
  assert.equal(proposals[1]?.boothCode, 'め-04b');
  assert.equal(proposals[2]?.customerName, '小红');

  const wechatHtml = '<html><head><script>alert(1)</script><style>.x{color:red}</style></head><body><div>小明 14:20:01<br>A-12a 新刊 &amp; 徽章</div><div>小红 14:22:00<br>B-05b 画集</div></body></html>';
  const plainFromHtml = extractPlainTextFromChatHtml(wechatHtml);
  assert.doesNotMatch(plainFromHtml, /alert\(1\)|color:red/);
  assert.match(plainFromHtml, /新刊 & 徽章/);
  const parsedHtml = parseImportedChatContent(wechatHtml, { fileName: 'wechat.html' });
  assert.equal(parsedHtml.sourceKind, 'wechat');
  assert.deepEqual(parsedHtml.detectedBoothCodes, ['A-12a', 'B-05b']);

  // Malformed HTML with thousands of unclosed <script> tags must complete in linear time without leaking script body
  const started = performance.now();
  const maliciousHtml = `<div>A-12a 安全文本</div>${'<script>alert(1)'.repeat(4000)}`;
  const strippedMalicious = extractPlainTextFromChatHtml(maliciousHtml);
  assert.ok(performance.now() - started < 200, 'HTML stripping must run in linear time');
  assert.match(strippedMalicious, /A-12a 安全文本/);
  assert.doesNotMatch(strippedMalicious, /alert\(1\)/);

  const jsonExport = JSON.stringify({
    messages: [
      { senderName: '小明', time: '14:20', content: 'A-12a 场贩套装 ¥1500' },
      { senderName: '小明', time: '14:21', content: '[表情]' },
      { senderName: '小红', time: '14:22', content: 'C-09a 挂画 ×1 3000円' },
    ],
  });
  const parsedJson = parseImportedChatContent(jsonExport, { fileName: 'chat.json' });
  assert.equal(parsedJson.messageCount, 2);
  assert.deepEqual(extractBoothCodesFromText(parsedJson.cleanedText), ['A-12a', 'C-09a']);

  // Field labels like "时间:" / "商品:" must not overwrite sender, and Traditional Chinese noise tokens are stripped
  const labeledTxt = '2026-12-26 14:20:01 小明(10086)\n[圖片]\n时间: 14:20\n商品: A-12a 新刊\n[撤回了一條消息]';
  const parsedLabeled = parseImportedChatContent(labeledTxt, { fileName: 'qq.txt' });
  assert.deepEqual(parsedLabeled.senders, ['小明']);
  assert.doesNotMatch(parsedLabeled.cleanedText, /\[圖片\]|撤回了一條消息/);
});

test('Wave H: G1 catalog keywords splitting and dual persistence of catalogImages + blank boothInfoUrl', () => {
  assert.deepEqual(
    splitEventSearchKeywords('  C109, コミケ109、コミックマーケット109 / c109  '),
    ['C109', 'コミケ109', 'コミックマーケット109'],
  );
  assert.deepEqual(splitEventSearchKeywords('   '), []);

  const result: CatalogFinderResult = {
    confidence: 'high',
    boothCodeVerified: true,
    effectiveKeywords: ['C109', 'コミケ109'],
    reason: '已核实摊位号 A-01a',
    sourceUrl: 'https://x.com/artist/status/999',
    sourceTier: 'x_search',
    detectedEventLabel: 'C109',
    editionMismatch: false,
    searchedTiers: ['x_search'],
    images: [{
      index: 0,
      sourceUrl: 'https://pbs.twimg.com/media/cat.png',
      mimeType: 'image/png',
      byteSize: 16,
      dataBase64: 'iVBORw0KGgo=',
    }],
  };
  const draft = buildCatalogFinderDraft({
    booth: { boothId: 'b1', boothCode: 'A-01a', boothInfoUrl: null },
    result,
    expectedEventRevision: '12',
    applySourceUrl: true,
  });
  assert.equal(draft.catalogImages?.length, 1);
  assert.equal(draft.boothInfoUrl, 'https://x.com/artist/status/999');
  assert.equal(draft.items, undefined);

  // Unverified boothCodeVerified=false downgrades badge bucket to medium even if confidence==='high'
  assert.equal(catalogJobBucket({
    booth: { boothId: 'b1', physicalBoothId: 'b1', boothCode: 'A-01a', boothName: null, hallName: '东1', venueName: 'V', eventDay: null, boothInfoUrl: null, existingItems: [], tasks: [] },
    status: 'done',
    result: { ...result, confidence: 'high', boothCodeVerified: false },
    selected: false,
    applySourceUrl: true,
  }), 'medium');
});

test('Wave H: SSR component integration renders docked shell, guidance cards, multi-booth stack, chat import, and catalog finder UI', async () => {
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const [shellMod, stackMod, importMod, kwMod, cardMod] = await Promise.all([
      server.ssrLoadModule('/src/components/WorkspaceShell.tsx') as Promise<typeof import('../src/components/WorkspaceShell.tsx')>,
      server.ssrLoadModule('/src/components/copilot/CopilotMultiProposalStack.tsx') as Promise<typeof import('../src/components/copilot/CopilotMultiProposalStack.tsx')>,
      server.ssrLoadModule('/src/components/copilot/CopilotChatImportControl.tsx') as Promise<typeof import('../src/components/copilot/CopilotChatImportControl.tsx')>,
      server.ssrLoadModule('/src/components/task-management/CatalogKeywordsBar.tsx') as Promise<typeof import('../src/components/task-management/CatalogKeywordsBar.tsx')>,
      server.ssrLoadModule('/src/components/task-management/CatalogFinderCard.tsx') as Promise<typeof import('../src/components/task-management/CatalogFinderCard.tsx')>,
    ]);
    const noop = () => {};
    const noopAsync = async () => {};

    // 1. WorkspaceShell emits data-copilot-open="true" for docked split-pane reservation
    const shellHtml = renderToStaticMarkup(createElement(shellMod.default, {
      onBrandClick: noop,
      navSectionLabel: '团队',
      navItems: [],
      breadcrumbs: [{ label: '测试社团' }],
      copilotOpen: true,
      children: createElement('div', null, 'directory'),
    }));
    assert.match(shellHtml, /data-copilot-open="true"/);

    // 2. Multi-booth stack renders batch header, confirm-all CTA, and C109 in-place join guidance
    const p1 = makeProposal({ eventId: null, teamId: null, eventName: null, boothCode: 'A-12a' });
    const p2 = makeProposal({ eventId: null, teamId: null, eventName: null, boothCode: 'B-05b' });
    const stackHtml = renderToStaticMarkup(createElement(stackMod.CopilotMultiProposalStack, {
      proposals: [p1, p2],
      status: 'pending',
      executedResult: null,
      events: [{ id: 'ev-m', teamId: 't-1', name: 'C108', canManage: true, joined: true }],
      previewEvent: { teamId: 't-1', eventId: 'ev-c109', name: 'C109 预览', canJoinDirectly: true },
      hasSourceImages: true,
      onConfirmSingle: noopAsync,
      onConfirmBatch: async () => ({ outcomes: [], combinedResult: null, allSucceeded: false, messageFinalized: false }),
      onDismissAll: noopAsync,
      onJoinEvent: async () => ({ ok: false as const, reason: 'error' as const }),
      formatError: () => 'err',
    }));
    assert.match(stackHtml, /copilot-batch-wrap/);
    assert.match(stackHtml, /copilot-guide"[^>]*data-tone="info"/);
    assert.match(stackHtml, /C109 预览/);
    assert.match(stackHtml, /一键全部确认写入/);

    // 3. Passphrase guidance strictly uses zh-CN term「暗号」(never 口令/合言葉)
    const passHtml = renderToStaticMarkup(createElement(stackMod.CopilotMultiProposalStack, {
      proposals: [makeProposal({ eventId: 'ev-pass', teamId: 't-1', eventName: 'COMITIA155', eventAccessStatus: 'unjoined_passphrase', canJoinDirectly: false })],
      status: 'pending',
      executedResult: null,
      events: [],
      previewEvent: null,
      hasSourceImages: false,
      onConfirmSingle: noopAsync,
      onConfirmBatch: async () => ({ outcomes: [], combinedResult: null, allSucceeded: false, messageFinalized: false }),
      onDismissAll: noopAsync,
      onJoinEvent: async () => ({ ok: false as const, reason: 'invalid' as const }),
      formatError: () => 'err',
    }));
    assert.match(passHtml, /暗号/);
    assert.doesNotMatch(passHtml, /口令|合言葉/);

    // 4. Chat import control renders 6/8 counter and imported chat chip
    const importHtml = renderToStaticMarkup(createElement(importMod.CopilotChatImportControl, {
      text: '',
      imageCount: 6,
      importedChat: {
        sourceKind: 'qq', fileName: 'qq.txt', entries: [], messageCount: 3, senders: ['小明'],
        detectedBoothCodes: ['A-12a', 'B-05b'], cleanedText: 'x', promptText: 'x', truncated: false,
      },
      onAttachImages: noop,
      onApplyImportedChat: noop,
      onClearImportedChat: noop,
      onError: noop,
    }));
    assert.match(importHtml, /6\/8/);
    assert.match(importHtml, /qq\.txt/);
    assert.match(importHtml, /copilot-import-trigger/);

    // 5. CatalogKeywordsBar empty state shows quick-fill CTA, and CatalogFinderCard distinguishes high vs medium badges
    const kwEmptyHtml = renderToStaticMarkup(createElement(kwMod.CatalogKeywordsBar, {
      eventName: 'C108 冬コミ测试',
      keywords: null,
      hasSearchResults: true,
      canEdit: true,
      onSaveKeywords: noopAsync,
    }));
    assert.match(kwEmptyHtml, /data-empty="true"/);
    assert.match(kwEmptyHtml, /快捷填入别名/);

    const baseBooth = {
      boothId: 'b1', physicalBoothId: 'b1', boothCode: 'A-12a', boothName: '月光工坊',
      hallName: '东1', venueName: 'BigSight', eventDay: '2026-12-29', boothInfoUrl: null, existingItems: [], tasks: [],
    };
    const img = { index: 0, sourceUrl: 'https://x.com/i.png', mimeType: 'image/png' as const, byteSize: 16, dataBase64: 'iVBORw0KGgo=' };
    const highCardHtml = renderToStaticMarkup(createElement(cardMod.CatalogFinderCard, {
      job: {
        booth: baseBooth, status: 'done', selected: true, applySourceUrl: true,
        result: { confidence: 'high', boothCodeVerified: true, reason: 'ok', sourceUrl: 'https://x.com/a/1', sourceTier: 'x_search', detectedEventLabel: 'C108', editionMismatch: false, searchedTiers: ['x_search'], images: [img] },
      },
      locked: false, onPatch: noop, onRetry: noop, onPreview: noop,
    }));
    const medCardHtml = renderToStaticMarkup(createElement(cardMod.CatalogFinderCard, {
      job: {
        booth: { ...baseBooth, boothId: 'b2', boothCode: 'B-05b' }, status: 'done', selected: false, applySourceUrl: true,
        result: { confidence: 'medium', boothCodeVerified: false, reason: 'check', sourceUrl: 'https://x.com/b/2', sourceTier: 'x_profile', detectedEventLabel: 'C108', editionMismatch: false, searchedTiers: ['x_profile'], images: [img] },
      },
      locked: false, onPatch: noop, onRetry: noop, onPreview: noop,
    }));
    assert.match(highCardHtml, /已核实摊位号/);
    assert.match(highCardHtml, /<label class="bcf-card-head"><input[^>]*checked=""/);
    assert.match(highCardHtml, /<label class="bcf-apply"><input[^>]*checked=""/);
    assert.match(medCardHtml, /待核实摊号/);
    assert.doesNotMatch(medCardHtml, /<label class="bcf-card-head"><input[^>]*checked=""/);
    assert.match(medCardHtml, /<label class="bcf-apply"><input[^>]*checked=""/);
  } finally {
    await server.close();
  }
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { workspaceCopilotZh } from '../src/i18n/workspace-copilot-zh.ts';
import { workspaceCopilotJa } from '../src/i18n/workspace-copilot-ja.ts';
import { workspaceCopilotEn } from '../src/i18n/workspace-copilot-en.ts';
import {
  buildCopilotImagePath,
  shouldHideFloatingCopilotTrigger,
  type CopilotProposal,
} from '../src/lib/ai-copilot.ts';
import {
  copilotCropBoxToTweetAiCropBox,
  findCatalogBoothForProposal,
  validateCopilotProposal,
} from '../src/lib/ai-copilot-exec.ts';
import type { TaskEntryCatalog } from '../src/lib/task-entry.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

function extractPlaceholders(value: string): string[] {
  return [...value.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]!).sort();
}

test('Wave G2 Copilot i18n parity, forbidden terms, and line caps', () => {
  const zhKeys = Object.keys(workspaceCopilotZh).sort();
  assert.deepEqual(Object.keys(workspaceCopilotJa).sort(), zhKeys);
  assert.deepEqual(Object.keys(workspaceCopilotEn).sort(), zhKeys);

  for (const key of zhKeys) {
    const k = key as keyof typeof workspaceCopilotZh;
    assert.ok(workspaceCopilotZh[k].trim().length > 0, `empty zh key ${key}`);
    assert.ok(workspaceCopilotJa[k].trim().length > 0, `empty ja key ${key}`);
    assert.ok(workspaceCopilotEn[k].trim().length > 0, `empty en key ${key}`);
    assert.deepEqual(extractPlaceholders(workspaceCopilotJa[k]), extractPlaceholders(workspaceCopilotZh[k]), `ja placeholders ${key}`);
    assert.deepEqual(extractPlaceholders(workspaceCopilotEn[k]), extractPlaceholders(workspaceCopilotZh[k]), `en placeholders ${key}`);
    assert.equal(/口令|合言葉/.test(workspaceCopilotZh[k]), false, `forbidden zh term in ${key}`);
    assert.equal(/ブース/.test(workspaceCopilotJa[k]), false, `forbidden ja term ブース in ${key}`);
  }
});

test('Wave G2 Copilot components obey strict line caps, React.lazy split, and OKLCH-only CSS', () => {
  const checkedFiles: Array<[string, number]> = [
    ['src/lib/ai-copilot.ts', 360],
    ['src/lib/ai-copilot-exec.ts', 320],
    ['src/components/copilot/CopilotProposalCard.tsx', 350],
    ['src/components/copilot/CopilotDrawer.tsx', 400],
    ['src/components/copilot/CopilotEntryControls.tsx', 150],
    ['src/components/copilot/CopilotWorkspaceHost.tsx', 240],
    ['src/components/copilot/copilot-drawer.css', 350],
    ['src/components/copilot/copilot-entry.css', 200],
  ];

  for (const [rel, cap] of checkedFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.split('\n').length;
    assert.ok(lines <= cap, `${rel} is ${lines} lines (limit ${cap})`);
    if (rel.endsWith('.css')) {
      assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(src), false, `hex color in ${rel}`);
      assert.equal(/\b(?:rgba?|hsla?)\s*\(/i.test(src), false, `rgb/hsl color in ${rel}`);
      assert.equal(/var\(--ui-border\)/.test(src), false, `undefined --ui-border in ${rel}`);
    }
  }

  const hostSrc = fs.readFileSync(path.join(ROOT, 'src/components/copilot/CopilotWorkspaceHost.tsx'), 'utf8');
  assert.match(hostSrc, /lazy\(\(\)\s*=>\s*import\(['"]\.\/CopilotDrawer\.tsx['"]\)\)/, 'CopilotDrawer must be React.lazy split');

  const envSrc = fs.readFileSync(path.join(ROOT, 'src/components/EnvironmentPage.tsx'), 'utf8');
  assert.equal(/import\s+CopilotDrawer\b/.test(envSrc), false, 'EnvironmentPage must not statically import CopilotDrawer');

  const entryCss = fs.readFileSync(path.join(ROOT, 'src/components/copilot/copilot-entry.css'), 'utf8');
  assert.match(entryCss, /@media\s*\(max-width:\s*859px\)/, 'mobile must hide floating trigger');
  assert.match(entryCss, /\.map-editor-page-root/, 'floating trigger must hide on full-screen map editor');
  assert.match(entryCss, /\.field-bottom-nav/, 'floating trigger must hide in #field');
});

test('Wave G2 Copilot path builder, floating-trigger avoidance, crop conversion, and proposal validation', () => {
  const uid = '11111111-1111-4111-8111-111111111111';
  const tid = '22222222-2222-4222-8222-222222222222';
  const fid = '33333333-3333-4333-8333-333333333333';
  assert.equal(
    buildCopilotImagePath(uid.toUpperCase(), tid.toUpperCase(), 'image/webp', fid.toUpperCase()),
    `${uid}/${tid}/${fid}.webp`,
  );

  assert.equal(shouldHideFloatingCopilotTrigger({
    isMobileViewport: true, desktopEntryMode: 'floating', isFieldRoute: false, isMapEditorRoute: false,
  }), true);
  assert.equal(shouldHideFloatingCopilotTrigger({
    isMobileViewport: false, desktopEntryMode: 'sidebar', isFieldRoute: false, isMapEditorRoute: false,
  }), true);
  assert.equal(shouldHideFloatingCopilotTrigger({
    isMobileViewport: false, desktopEntryMode: 'floating', isFieldRoute: true, isMapEditorRoute: false,
  }), true);
  assert.equal(shouldHideFloatingCopilotTrigger({
    isMobileViewport: false, desktopEntryMode: 'floating', isFieldRoute: false, isMapEditorRoute: true,
  }), true);
  assert.equal(shouldHideFloatingCopilotTrigger({
    isMobileViewport: false, desktopEntryMode: 'floating', isFieldRoute: false, isMapEditorRoute: false,
  }), false);

  const converted = copilotCropBoxToTweetAiCropBox({ x: 0.1, y: 0.2, width: 0.5, height: 0.4 }, 1);
  assert.deepEqual(converted, { imageIndex: 1, xmin: 100, ymin: 200, xmax: 600, ymax: 600 });

  const baseProposal: CopilotProposal = {
    kind: 'task_batch_proposal',
    teamId: uid,
    eventId: tid,
    eventName: 'C109',
    eventDay: '2026-12-30',
    hallName: '东1',
    boothCode: 'A-12a',
    boothName: 'Sample Circle',
    boothInfoUrl: null,
    customerName: '小明',
    priority: 'high',
    orderNote: null,
    items: [{ itemName: '新刊套装', quantity: 1, unitPriceMinor: 1500 }],
  };
  assert.equal(validateCopilotProposal(baseProposal), null);
  assert.equal(validateCopilotProposal({ ...baseProposal, eventId: null }), 'MISSING_EVENT');
  assert.equal(validateCopilotProposal({ ...baseProposal, boothCode: '  ' }), 'MISSING_BOOTH');
  assert.equal(validateCopilotProposal({ ...baseProposal, customerName: '' }), 'MISSING_CUSTOMER');
  assert.equal(validateCopilotProposal({ ...baseProposal, items: [] }), 'MISSING_ITEMS');
});

test('Wave G2 proposal booth lookup respects explicit eventDay without silently falling back to another day', () => {
  const catalog: TaskEntryCatalog = {
    days: ['2026-12-30', '2026-12-31'],
    customers: ['小明'],
    canAdd: true,
    halls: [
      {
        id: 'hall-d1',
        day: '2026-12-30',
        name: '东1',
        venueName: 'Big Sight',
        boothsLoaded: true,
        booths: [{ id: 'b-d1', code: 'A-12a', prefix: 'A', number: 12, suffix: 'a' }],
      },
      {
        id: 'hall-d2',
        day: '2026-12-31',
        name: '东2',
        venueName: 'Big Sight',
        boothsLoaded: true,
        booths: [{ id: 'b-d2', code: 'B-05a', prefix: 'B', number: 5, suffix: 'a' }],
      },
    ],
  };

  const hit = findCatalogBoothForProposal(catalog, {
    boothCode: 'A12a', hallName: '东1', eventDay: '2026-12-30', boothMatch: null,
  });
  assert.equal(hit?.booth.id, 'b-d1');

  const wrongDay = findCatalogBoothForProposal(catalog, {
    boothCode: 'B-05a', hallName: '东2', eventDay: '2026-12-30', boothMatch: null,
  });
  assert.equal(wrongDay, null, 'must NOT silently match Day 2 booth when Day 1 was explicitly selected');

  const anyDay = findCatalogBoothForProposal(catalog, {
    boothCode: 'B-05a', hallName: null, eventDay: null, boothMatch: null,
  });
  assert.equal(anyDay?.booth.id, 'b-d2');
});

test('Wave G2 cross-device proposal execution is idempotent via server claim + deterministic operationId', async () => {
  const execMod = await import('../src/lib/ai-copilot-exec.ts') as Record<string, unknown>;
  assert.equal(
    typeof execMod.confirmCopilotProposalAtomically,
    'function',
    'ai-copilot-exec must export confirmCopilotProposalAtomically for cross-device idempotency',
  );
  const confirmAtomically = execMod.confirmCopilotProposalAtomically as (input: {
    client: unknown;
    userId: string;
    messageId: string;
    proposal: CopilotProposal;
    attachCatalogImages?: boolean;
  }) => Promise<{ status: string; executedResult?: unknown; alreadyResolved?: boolean }>;

  const uid = '11111111-1111-4111-8111-111111111111';
  const tid = '22222222-2222-4222-8222-222222222222';
  const eid = '33333333-3333-4333-8333-333333333333';
  const mid = '44444444-4444-4444-8444-444444444444';
  const boothId = '55555555-5555-4555-8555-555555555555';

  let activeClaimToken: string | null = null;
  let proposalStatus: 'pending' | 'executed' = 'pending';
  let storedResult: unknown = null;
  const taskEntryAddCalls: Array<{ opId: string; taskIds: string[] }> = [];

  function makeDeviceClient() {
    const rpc = (fn: string, params: Record<string, unknown> = {}) => {
      const execute = async () => {
        if (fn === 'ai_copilot_claim_proposal_execution') {
          if (proposalStatus !== 'pending') {
            return { data: { claimed: false, reason: 'already_resolved', proposalStatus, executedResult: storedResult }, error: null };
          }
          const token = String(params.p_claim_token ?? '');
          if (activeClaimToken && activeClaimToken !== token) {
            return { data: { claimed: false, reason: 'in_progress', proposalStatus: 'pending', executedResult: null }, error: null };
          }
          activeClaimToken = token;
          return { data: { claimed: true, claimToken: token, operationId: mid, proposalStatus: 'pending', executedResult: null }, error: null };
        }
        if (fn === 'ai_copilot_release_proposal_claim') {
          if (activeClaimToken === params.p_claim_token) activeClaimToken = null;
          return { data: { released: true }, error: null };
        }
        if (fn === 'ai_copilot_update_proposal_status') {
          proposalStatus = 'executed';
          storedResult = params.p_executed_result;
          activeClaimToken = null;
          return { data: { proposalStatus, executedResult: storedResult }, error: null };
        }
        if (fn === 'task_entry_catalog_meta' || fn === 'task_entry_catalog') {
          return {
            data: {
              days: ['2026-12-30'],
              customers: ['小明'],
              canAdd: true,
              halls: [{
                id: 'hall-1',
                day: '2026-12-30',
                name: '东1',
                venueName: 'Big Sight',
                boothsLoaded: true,
                booths: [{ id: boothId, code: 'A-12a', prefix: 'A', number: 12, suffix: 'a' }],
              }],
            },
            error: null,
          };
        }
        if (fn === 'task_entry_add') {
          await new Promise(resolve => setTimeout(resolve, 25));
          const cmd = params.p_command as { items: Array<{ taskId: string }> };
          const taskIds = cmd.items.map(i => i.taskId);
          taskEntryAddCalls.push({ opId: String(params.p_operation_id), taskIds });
          return { data: { taskIds }, error: null };
        }
        return { data: null, error: { code: '42883', message: `Unexpected RPC ${fn}` } };
      };
      const req = {
        setHeader() { return req; },
        abortSignal() { return execute(); },
        then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
          return execute().then(resolve, reject);
        },
      };
      return req;
    };
    return {
      auth: {
        async getSession() { return { data: { session: { access_token: 'tok', user: { id: uid } } }, error: null }; },
        async getUser() { return { data: { user: { id: uid } }, error: null }; },
      },
      rpc,
    };
  }

  const proposal: CopilotProposal = {
    kind: 'task_batch_proposal',
    teamId: tid,
    eventId: eid,
    eventName: 'C109',
    eventDay: '2026-12-30',
    hallName: '东1',
    boothCode: 'A-12a',
    boothName: 'Sample Circle',
    boothInfoUrl: null,
    customerName: '小明',
    priority: 'high',
    orderNote: null,
    items: [{ itemName: '新刊套装', quantity: 1, unitPriceMinor: 1500 }],
  };

  // Simulate two separate devices confirming the same cloud-synced proposal at the exact same instant
  const [res1, res2] = await Promise.all([
    confirmAtomically({ client: makeDeviceClient(), userId: uid, messageId: mid, proposal, attachCatalogImages: false }),
    confirmAtomically({ client: makeDeviceClient(), userId: uid, messageId: mid, proposal, attachCatalogImages: false }),
  ]);

  assert.equal(taskEntryAddCalls.length, 1, 'concurrent two-device confirmation must call task_entry_add exactly ONCE');
  assert.equal(taskEntryAddCalls[0]!.opId, mid, 'p_operation_id must be deterministically keyed to proposal messageId');
  const statuses = [res1.status, res2.status].sort();
  assert.deepEqual(statuses, ['executed', 'in_progress']);
});

test('Wave G2 field-mode Copilot navigation honors target route and event instead of always calling onBack', async () => {
  const copilotMod = await import('../src/lib/ai-copilot.ts') as Record<string, unknown>;
  assert.equal(
    typeof copilotMod.resolveFieldCopilotNavigation,
    'function',
    'ai-copilot must export resolveFieldCopilotNavigation for field-mode destination routing',
  );
  const resolveFieldNav = copilotMod.resolveFieldCopilotNavigation as (
    action: { label: string; route: string; teamId?: string; eventId?: string },
    current: { teamId: string; eventId: string },
  ) => Record<string, unknown>;

  const cur = { teamId: 't1', eventId: 'e1' };
  assert.deepEqual(resolveFieldNav({ label: '当前现场', route: 'field' }, cur), { kind: 'stay_in_field' });
  assert.deepEqual(resolveFieldNav({ label: '当前现场', route: 'field', eventId: 'e1', teamId: 't1' }, cur), { kind: 'stay_in_field' });
  assert.deepEqual(resolveFieldNav({ label: '工作台首页', route: 'directory' }, cur), { kind: 'directory' });
  assert.deepEqual(resolveFieldNav({ label: '任务管理', route: 'tasks' }, cur), { kind: 'task_management', teamId: 't1', eventId: 'e1', tab: 'tasks' });
  assert.deepEqual(resolveFieldNav({ label: '对照结算', route: 'reconciliation' }, cur), { kind: 'task_management', teamId: 't1', eventId: 'e1', tab: 'reconciliation' });
  assert.deepEqual(resolveFieldNav({ label: '另一活动任务', route: 'tasks', teamId: 't2', eventId: 'e2' }, cur), { kind: 'task_management', teamId: 't2', eventId: 'e2', tab: 'tasks' });
  assert.deepEqual(resolveFieldNav({ label: '另一活动无teamId', route: 'tasks', eventId: 'e2' }, cur), { kind: 'workspace_handoff', action: { label: '另一活动无teamId', route: 'tasks', eventId: 'e2' } });
  assert.deepEqual(resolveFieldNav({ label: '成员管理', route: 'members' }, cur), { kind: 'workspace_handoff', teamId: 't1', eventId: 'e1', action: { label: '成员管理', route: 'members' } });
  assert.deepEqual(resolveFieldNav({ label: '错团队同活动', route: 'tasks', teamId: 'other-team' }, cur), { kind: 'task_management', teamId: 't1', eventId: 'e1', tab: 'tasks' });
  assert.deepEqual(resolveFieldNav({ label: '另一活动现场', route: 'field', teamId: 't2', eventId: 'e2' }, cur), { kind: 'workspace_handoff', teamId: 't2', eventId: 'e2', action: { label: '另一活动现场', route: 'field', teamId: 't2', eventId: 'e2' } });

  const fieldSrc = fs.readFileSync(path.join(ROOT, 'src/components/EventFieldPage.tsx'), 'utf8');
  assert.equal(
    /onNavigate=\{\(\)\s*=>\s*\{\s*fieldCopilot\.setOpen\(false\);\s*onBack\(\);\s*\}\}/.test(fieldSrc),
    false,
    'EventFieldPage must NOT discard CopilotNavAction and unconditionally invoke onBack()',
  );
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
  assert.match(appSrc, /onCopilotNavigate/, 'App.tsx must wire onCopilotNavigate from EventFieldPage');
});

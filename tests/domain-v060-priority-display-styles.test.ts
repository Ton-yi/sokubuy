import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  comparePriority,
  createDefaultCustomPriorityTiers,
  decodeResolvedPriorityDisplayStyle,
  DEFAULT_PRIORITY_DISPLAY_STYLE,
  FIVE_TIER_PRIORITIES,
  findDuplicatePriorityTierLabels,
  highestPriority,
  isValidPriorityDisplayStyleName,
  isValidPriorityDisplayTierLabel,
  isValidPriorityDisplayTiers,
  PRIORITY_DISPLAY_PRESETS,
  PRIORITY_DISPLAY_TONES,
  PRIORITY_LABELS,
  PRIORITY_SHORT_LABELS,
  PRIORITY_VERBOSE_LABELS,
  PRIORITY_WEIGHT,
  resolvePriorityDisplayMap,
  resolvePriorityDisplayTier,
  resolvePriorityLabel,
  shouldShowPriority,
  THREE_TIER_PRIORITIES,
  validatePriorityDisplayStyleName,
  validatePriorityDisplayTierLabel,
  type DemandPriority,
  type PriorityDisplayTiers,
  type ResolvedPriorityDisplayStyle,
} from '../src/domain/priority.ts';
import {
  deleteTeamPriorityDisplayStyle,
  listTeamPriorityDisplayStyles,
  PriorityDisplayStyleAccessError,
  PriorityDisplayStyleConflictError,
  PriorityDisplayStyleLimitError,
  updateEventPriorityDisplayStyle,
  upsertTeamPriorityDisplayStyle,
} from '../src/lib/priority-display-style.ts';
import { decodePortalSnapshot } from '../src/lib/customer-portal/decode-snapshot.ts';
import { decodeLinksResponse } from '../src/lib/customer-portal/decode-links.ts';
import { decodeIntakeSnapshot } from '../src/lib/customer-portal-intake-model.ts';
import { summarizePortalPriority } from '../src/lib/customer-portal-settings.ts';
import { DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY } from '../src/lib/customer-portal/field-policy.ts';
import { parseTeamActivityDirectory } from '../src/lib/workspace-directory.ts';
import {
  buildExcelExportBundle,
  excelPriorityDropdownLabels,
  formatExcelPriority,
  normalizeExcelColumnOptions,
  parseExcelImportFiles,
  parseExcelPriority,
  type ExcelEventContext,
} from '../src/lib/excel/index.ts';
import { decodeXlsxWorkbook } from '../src/lib/excel/ooxml-reader.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import type { FieldTaskState } from '../src/lib/field-operations.ts';
import type { ManagedTask } from '../src/lib/task-management.ts';

const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const STYLE_ID = '44444444-4444-4444-8444-444444444444';
const LINK_ID = '55555555-5555-4555-8555-555555555555';

const CUSTOM_TIERS: PriorityDisplayTiers = {
  must: { label: '🔥最优先', tone: 'terracotta' },
  high: { label: '⚡高优', tone: 'indigo' },
  normal: { label: '📌标准', tone: 'pine' },
  low: { label: '🌱低优', tone: 'sky' },
  casual: { label: '🍀随缘', tone: 'accent' },
};

const CUSTOM_STYLE: ResolvedPriorityDisplayStyle = {
  preset: 'custom',
  styleId: STYLE_ID,
  styleName: '同人场冲锋标签',
  tiers: CUSTOM_TIERS,
};

function makeManagedTask(priority: DemandPriority, idx: number): ManagedTask {
  const taskId = `10000000-0000-4000-8000-00000000000${idx}`;
  const row: CloudDemandTask = {
    taskId,
    taskVersion: '1',
    requestId: `20000000-0000-4000-8000-00000000000${idx}`,
    eventMapId: 'map-e4-d1',
    eventBoothId: `b-d1-e4-a0${idx}a`,
    day: 1,
    eventDay: '2026-12-30',
    venueName: '東京ビッグサイト',
    hallName: '東4ホール',
    boothCode: `A-0${idx}a`,
    boothName: `社团${idx}`,
    boothInfoUrl: null,
    boothURL: null,
    customerRef: 'cust-1',
    customerName: '甲客户',
    itemName: `新刊${idx}`,
    quantityRequested: 1,
    unitLabel: '件',
    referenceUnitPriceMinor: 1000,
    maxUnitPriceMinor: null,
    priority,
    note: null,
    boothCustomerNote: null,
    boothIsMapped: true,
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
  };
  const state: FieldTaskState = {
    taskId,
    version: '1',
    assigneeIds: [],
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    provisional: null,
    purchase: null,
  };
  return { row, state };
}

function makeMockRpcClient(
  handler: (fn: string, args: Record<string, unknown>, authHeader: string | undefined) => { data: unknown; error: unknown },
): SupabaseClient {
  const client = {
    auth: {
      getSession: async () => ({
        data: {
          session: {
            access_token: 'mock-access-token',
            user: { id: USER_ID, is_anonymous: false },
          },
        },
        error: null,
      }),
    },
    rpc(fn: string, args: Record<string, unknown>) {
      let authHeader: string | undefined;
      const builder = {
        setHeader(name: string, value: string) {
          if (name.toLowerCase() === 'authorization') authHeader = value;
          return builder;
        },
        abortSignal(_signal: AbortSignal) {
          return builder;
        },
        then<TResult1 = unknown, TResult2 = never>(
          onfulfilled?: ((value: { data: unknown; error: unknown }) => TResult1 | PromiseLike<TResult1>) | null,
          onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
        ) {
          return Promise.resolve(handler(fn, args, authHeader)).then(onfulfilled, onrejected);
        },
      };
      return builder;
    },
  };
  return client as unknown as SupabaseClient;
}

describe('v0.6.0 Wave 8 — Priority Display Style Domain & Validation', () => {
  test('underlying priority enums, weights, comparison, and aggregation remain 100% unchanged', () => {
    assert.deepEqual(FIVE_TIER_PRIORITIES, ['must', 'high', 'normal', 'low', 'casual']);
    assert.deepEqual(THREE_TIER_PRIORITIES, ['high', 'normal', 'low']);
    assert.deepEqual(PRIORITY_WEIGHT, { must: 5, high: 4, normal: 3, low: 2, casual: 1 });
    assert.deepEqual([...FIVE_TIER_PRIORITIES].reverse().sort(comparePriority), FIVE_TIER_PRIORITIES);
    assert.equal(highestPriority(['casual', 'low', 'high']), 'high');
    assert.equal(highestPriority(['normal', 'must', 'high']), 'must');
    assert.deepEqual(PRIORITY_SHORT_LABELS, { must: '必得', high: '高', normal: '普通', low: '低', casual: '随缘' });
    assert.deepEqual(PRIORITY_LABELS, { must: '必得', high: '高优先', normal: '普通', low: '低优先', casual: '随缘' });
    assert.deepEqual(PRIORITY_VERBOSE_LABELS, { must: '必得', high: '高优先级', normal: '普通', low: '低优先级', casual: '随缘' });
    assert.deepEqual(PRIORITY_DISPLAY_PRESETS, ['standard', 'numeric_asc', 'numeric_desc', 'stars', 'custom']);
    assert.deepEqual(PRIORITY_DISPLAY_TONES, ['danger', 'warn', 'neutral', 'info', 'muted', 'accent', 'pine', 'sky', 'terracotta', 'indigo']);
  });

  test('standard preset resolves cleanly in both zh-CN and ja across modes', () => {
    const zhMap = resolvePriorityDisplayMap('five_tier', DEFAULT_PRIORITY_DISPLAY_STYLE, 'zh-CN');
    assert.deepEqual(
      FIVE_TIER_PRIORITIES.map(t => zhMap[t].label),
      ['必得', '高', '普通', '低', '随缘'],
    );
    assert.deepEqual(
      FIVE_TIER_PRIORITIES.map(t => zhMap[t].tone),
      ['danger', 'warn', 'neutral', 'info', 'muted'],
    );

    const jaMap = resolvePriorityDisplayMap('five_tier', DEFAULT_PRIORITY_DISPLAY_STYLE, 'ja');
    assert.deepEqual(
      FIVE_TIER_PRIORITIES.map(t => jaMap[t].label),
      ['必須', '高', '普通', '低', '任意'],
    );

    assert.equal(resolvePriorityLabel('high', { mode: 'three_tier', style: DEFAULT_PRIORITY_DISPLAY_STYLE, locale: 'zh-CN', variant: 'short' }), '高');
    assert.equal(resolvePriorityLabel('high', { mode: 'three_tier', style: DEFAULT_PRIORITY_DISPLAY_STYLE, locale: 'zh-CN', variant: 'label' }), '高优先');
    assert.equal(resolvePriorityLabel('high', { mode: 'three_tier', style: DEFAULT_PRIORITY_DISPLAY_STYLE, locale: 'zh-CN', variant: 'verbose' }), '高优先级');
    assert.equal(resolvePriorityLabel('must', { mode: 'five_tier', style: DEFAULT_PRIORITY_DISPLAY_STYLE, locale: 'ja', variant: 'short' }), '必須');
    assert.equal(resolvePriorityLabel('casual', { mode: 'five_tier', style: DEFAULT_PRIORITY_DISPLAY_STYLE, locale: 'ja', variant: 'label' }), '任意');
  });

  test('numeric_asc preset resolves 1..3 in three_tier (with sensible legacy fallbacks) and 1..5 in five_tier', () => {
    const asc: ResolvedPriorityDisplayStyle = { preset: 'numeric_asc', styleId: null, styleName: null, tiers: null };

    const five = resolvePriorityDisplayMap('five_tier', asc, 'zh-CN');
    assert.deepEqual(FIVE_TIER_PRIORITIES.map(t => five[t].label), ['1', '2', '3', '4', '5']);

    const three = resolvePriorityDisplayMap('three_tier', asc, 'ja');
    assert.deepEqual(THREE_TIER_PRIORITIES.map(t => three[t].label), ['1', '2', '3']);
    assert.equal(three.must.label, '1+');
    assert.equal(three.casual.label, '3-');
    assert.equal(resolvePriorityLabel('must', { mode: 'five_tier', style: asc, locale: 'ja', variant: 'verbose' }), '1');
  });

  test('numeric_desc preset resolves 3..1 in three_tier and 5..1 in five_tier', () => {
    const desc: ResolvedPriorityDisplayStyle = { preset: 'numeric_desc', styleId: null, styleName: null, tiers: null };

    const five = resolvePriorityDisplayMap('five_tier', desc, 'zh-CN');
    assert.deepEqual(FIVE_TIER_PRIORITIES.map(t => five[t].label), ['5', '4', '3', '2', '1']);

    const three = resolvePriorityDisplayMap('three_tier', desc, 'zh-CN');
    assert.deepEqual(THREE_TIER_PRIORITIES.map(t => three[t].label), ['3', '2', '1']);
    assert.equal(three.must.label, '3+');
    assert.equal(three.casual.label, '1-');
  });

  test('stars preset resolves ★★★..★ in three_tier and ★★★★★..★ in five_tier', () => {
    const stars: ResolvedPriorityDisplayStyle = { preset: 'stars', styleId: null, styleName: null, tiers: null };

    const five = resolvePriorityDisplayMap('five_tier', stars, 'zh-CN');
    assert.deepEqual(FIVE_TIER_PRIORITIES.map(t => five[t].label), ['★★★★★', '★★★★', '★★★', '★★', '★']);

    const three = resolvePriorityDisplayMap('three_tier', stars, 'ja');
    assert.deepEqual(THREE_TIER_PRIORITIES.map(t => three[t].label), ['★★★', '★★', '★']);
    assert.equal(three.must.label, '★★★+');
    assert.equal(three.casual.label, '☆');
  });

  test('custom team style renders custom 1..8 char/Emoji labels and tones, and falls back to standard when tiers missing/invalid', () => {
    const resolved = resolvePriorityDisplayMap('five_tier', CUSTOM_STYLE, 'zh-CN');
    assert.deepEqual(resolved, CUSTOM_TIERS);
    assert.equal(resolvePriorityDisplayTier('must', 'three_tier', CUSTOM_STYLE, 'ja').label, '🔥最优先');
    assert.equal(resolvePriorityDisplayTier('high', 'three_tier', CUSTOM_STYLE, 'ja').tone, 'indigo');

    // Deleted asset / null tiers safely falls back to standard without throwing
    const deletedCustom: ResolvedPriorityDisplayStyle = {
      preset: 'custom',
      styleId: STYLE_ID,
      styleName: '已删除样式',
      tiers: null,
    };
    assert.equal(resolvePriorityDisplayTier('must', 'five_tier', deletedCustom, 'zh-CN').label, '必得');
    assert.equal(resolvePriorityDisplayTier('must', 'five_tier', deletedCustom, 'ja').label, '必須');
    assert.equal(resolvePriorityDisplayTier('must', 'five_tier', deletedCustom, 'zh-CN').tone, 'danger');

    // Malformed tiers safely fall back to standard
    const brokenCustom = {
      preset: 'custom',
      styleId: STYLE_ID,
      styleName: '损坏样式',
      tiers: { must: { label: '', tone: 'danger' } },
    } as unknown as ResolvedPriorityDisplayStyle;
    assert.equal(resolvePriorityDisplayTier('high', 'three_tier', brokenCustom, 'zh-CN').label, '高');
  });

  test('off mode suppresses visibility cleanly without throwing or mutating priorities', () => {
    assert.equal(shouldShowPriority('off'), false);
    assert.equal(shouldShowPriority('three_tier'), true);
    assert.equal(shouldShowPriority('five_tier'), true);
    const tier = resolvePriorityDisplayTier('must', 'off', CUSTOM_STYLE, 'zh-CN');
    assert.equal(tier.label, '🔥最优先');
  });

  test('name and tier label validators match PostgreSQL char_length / btrim / cntrl constraints', () => {
    // 8 Unicode code points including surrogate-pair Emoji passes
    assert.equal(isValidPriorityDisplayTierLabel('🔥1234567'), true);
    assert.equal(isValidPriorityDisplayTierLabel('一二三四五六七八'), true);
    assert.equal(isValidPriorityDisplayTierLabel('一二三四五六七八九'), false);
    assert.equal(isValidPriorityDisplayTierLabel(''), false);
    assert.equal(isValidPriorityDisplayTierLabel(' 高 '), false);
    assert.equal(isValidPriorityDisplayTierLabel('高\n优'), false);

    assert.equal(validatePriorityDisplayTierLabel('  🔥最优先  ').ok, true);
    assert.equal(validatePriorityDisplayTierLabel('123456789').ok, false);

    assert.equal(isValidPriorityDisplayStyleName('A'.repeat(40)), true);
    assert.equal(isValidPriorityDisplayStyleName('A'.repeat(41)), false);
    assert.equal(isValidPriorityDisplayStyleName('bad\tname'), false);
    assert.equal(validatePriorityDisplayStyleName('  测试样式  ').ok, true);

    assert.equal(isValidPriorityDisplayTiers(CUSTOM_TIERS), true);
    assert.equal(isValidPriorityDisplayTiers(createDefaultCustomPriorityTiers('zh-CN')), true);
    assert.equal(isValidPriorityDisplayTiers(createDefaultCustomPriorityTiers('ja')), true);
    assert.equal(isValidPriorityDisplayTiers({ ...CUSTOM_TIERS, extra: { label: 'x', tone: 'info' } }), false);
    assert.equal(isValidPriorityDisplayTiers({ ...CUSTOM_TIERS, must: { label: '🔥', tone: 'rainbow' } }), false);
  });
});

describe('v0.6.0 Wave 8 — Decoders & RPC Wrappers', () => {
  test('decodeResolvedPriorityDisplayStyle defaults missing/null to standard and safely handles deleted custom assets', () => {
    assert.deepEqual(decodeResolvedPriorityDisplayStyle(undefined), DEFAULT_PRIORITY_DISPLAY_STYLE);
    assert.deepEqual(decodeResolvedPriorityDisplayStyle(null), DEFAULT_PRIORITY_DISPLAY_STYLE);
    assert.deepEqual(
      decodeResolvedPriorityDisplayStyle({ preset: 'stars', styleId: null, styleName: null, tiers: null }),
      { preset: 'stars', styleId: null, styleName: null, tiers: null },
    );
    assert.deepEqual(decodeResolvedPriorityDisplayStyle(CUSTOM_STYLE), CUSTOM_STYLE);
    // Deleted custom asset (tiers: null) safely degrades to standard
    assert.deepEqual(
      decodeResolvedPriorityDisplayStyle({ preset: 'custom', styleId: STYLE_ID, styleName: 'gone', tiers: null }),
      DEFAULT_PRIORITY_DISPLAY_STYLE,
    );
    assert.throws(() => decodeResolvedPriorityDisplayStyle({ preset: 'unknown_preset', styleId: null, styleName: null, tiers: null }));
    assert.throws(() => decodeResolvedPriorityDisplayStyle('stars'));
  });

  test('portal snapshot, portal links, intake snapshot, and team directory decoders preserve priorityDisplayStyle', () => {
    const basePortal = {
      linkId: LINK_ID,
      eventName: 'C109',
      eventStatus: 'prepared',
      eventClosed: false,
      eventFinalized: false,
      customerName: '甲客户',
      accessMode: 'editable',
      effectiveCanEdit: true,
      expiresAt: null,
      tokenHint: 'abcd',
      revision: '1',
      days: ['2026-12-30'],
      frozenDays: [],
      priorityMode: 'five_tier',
      allowedPriorities: [...FIVE_TIER_PRIORITIES],
      fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      notice: null,
      chatRooms: [],
    };
    // Omitted on standard -> defaults cleanly
    const standardSnap = decodePortalSnapshot({ portal: basePortal, tasks: [], catalog: null });
    assert.deepEqual(standardSnap.portal.priorityDisplayStyle, DEFAULT_PRIORITY_DISPLAY_STYLE);
    // Non-standard -> preserved cleanly
    const customSnap = decodePortalSnapshot({
      portal: { ...basePortal, priorityDisplayStyle: CUSTOM_STYLE },
      tasks: [],
      catalog: null,
    });
    assert.deepEqual(customSnap.portal.priorityDisplayStyle, CUSTOM_STYLE);

    // decodeLinksResponse
    const linksResp = decodeLinksResponse({
      eventId: EVENT_ID,
      eventName: 'C109',
      eventStatus: 'prepared',
      eventPriorityMode: 'five_tier',
      priorityDisplayStyle: { preset: 'stars', styleId: null, styleName: null, tiers: null },
      customers: [],
      links: [],
      recentEvents: [],
    }, EVENT_ID);
    assert.equal(linksResp.priorityDisplayStyle?.preset, 'stars');

    // decodeIntakeSnapshot
    const intakeSnap = decodeIntakeSnapshot({
      intakeId: LINK_ID,
      label: '公开招单',
      eventName: 'C109',
      eventStatus: 'prepared',
      eventPriorityMode: 'three_tier',
      priorityDisplayStyle: CUSTOM_STYLE,
      available: true,
      unavailableReason: null,
      canRecoverExisting: true,
      claimCount: 0,
      maxClaims: 10,
      accessMode: 'editable',
      verificationMode: 'none',
      verificationQuestion: '',
      notice: null,
      expiresAt: null,
    });
    assert.deepEqual(intakeSnap.priorityDisplayStyle, CUSTOM_STYLE);

    // parseTeamActivityDirectory
    const dir = parseTeamActivityDirectory({
      teamId: TEAM_ID,
      teamName: '星光队',
      teamRole: 'owner',
      canManage: true,
      events: [{
        id: EVENT_ID,
        name: 'C109',
        status: 'prepared',
        startsAt: null,
        priorityMode: 'five_tier',
        priorityDisplayStyle: CUSTOM_STYLE,
        days: ['2026-12-30'],
        locations: [],
        canEnter: true,
        canJoin: false,
        canManage: true,
        membershipMode: 'selected',
      }],
    }, TEAM_ID);
    assert.deepEqual(dir.events[0].priorityDisplayStyle, CUSTOM_STYLE);

    // summarizePortalPriority with custom style
    assert.equal(
      summarizePortalPriority('three_tier', { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, priority: 'optional' }, CUSTOM_STYLE),
      '优先级选填（⚡高优／📌标准／🌱低优）',
    );
  });

  test('RPC wrappers enforce exact contract, bearer pinning, and error mapping', async () => {
    const calls: { fn: string; args: Record<string, unknown>; auth: string | undefined }[] = [];
    const createdStyle = {
      id: STYLE_ID,
      teamId: TEAM_ID,
      name: '同人场冲锋标签',
      tiers: CUSTOM_TIERS,
      sortOrder: 0,
      revision: 1,
      createdAt: '2026-12-22T01:00:00Z',
      updatedAt: '2026-12-22T01:00:00Z',
    };

    const client = makeMockRpcClient((fn, args, auth) => {
      calls.push({ fn, args, auth });
      if (fn === 'list_team_priority_display_styles') {
        return { data: { teamId: TEAM_ID, canManage: true, styles: [createdStyle] }, error: null };
      }
      if (fn === 'upsert_team_priority_display_style') {
        return { data: createdStyle, error: null };
      }
      if (fn === 'delete_team_priority_display_style') {
        return { data: { deletedId: STYLE_ID, resetEventCount: 2 }, error: null };
      }
      if (fn === 'update_event_priority_display_style') {
        return {
          data: { teamId: TEAM_ID, eventId: EVENT_ID, priorityDisplayStyle: CUSTOM_STYLE },
          error: null,
        };
      }
      return { data: null, error: { code: '42883', message: 'not found' } };
    });

    const listed = await listTeamPriorityDisplayStyles(client, { teamId: TEAM_ID, userId: USER_ID });
    assert.equal(listed.canManage, true);
    assert.equal(listed.styles.length, 1);
    assert.equal(calls[0].fn, 'list_team_priority_display_styles');
    assert.equal(calls[0].auth, 'Bearer mock-access-token');

    const saved = await upsertTeamPriorityDisplayStyle(client, { teamId: TEAM_ID, userId: USER_ID }, {
      styleId: null,
      name: '  同人场冲锋标签  ',
      tiers: CUSTOM_TIERS,
    });
    assert.equal(saved.id, STYLE_ID);
    assert.equal(calls[1].args.p_name, '同人场冲锋标签');

    const updated = await updateEventPriorityDisplayStyle(client, { teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID }, {
      preset: 'custom',
      styleId: STYLE_ID,
    });
    assert.deepEqual(updated.priorityDisplayStyle, CUSTOM_STYLE);

    const deleted = await deleteTeamPriorityDisplayStyle(client, { teamId: TEAM_ID, userId: USER_ID }, STYLE_ID);
    assert.deepEqual(deleted, { deletedId: STYLE_ID, resetEventCount: 2 });

    // Error classes
    const conflictClient = makeMockRpcClient(() => ({ data: null, error: { code: 'PT409', message: 'conflict' } }));
    await assert.rejects(
      () => upsertTeamPriorityDisplayStyle(conflictClient, { teamId: TEAM_ID, userId: USER_ID }, {
        styleId: STYLE_ID,
        name: '同人场冲锋标签',
        tiers: CUSTOM_TIERS,
        expectedRevision: 1,
      }),
      PriorityDisplayStyleConflictError,
    );

    const limitClient = makeMockRpcClient(() => ({ data: null, error: { code: '23514', message: 'max 30' } }));
    await assert.rejects(
      () => upsertTeamPriorityDisplayStyle(limitClient, { teamId: TEAM_ID, userId: USER_ID }, {
        styleId: null,
        name: '第31套',
        tiers: CUSTOM_TIERS,
      }),
      PriorityDisplayStyleLimitError,
    );

    const deniedClient = makeMockRpcClient(() => ({ data: null, error: { code: '42501', message: 'denied' } }));
    await assert.rejects(
      () => deleteTeamPriorityDisplayStyle(deniedClient, { teamId: TEAM_ID, userId: USER_ID }, STYLE_ID),
      PriorityDisplayStyleAccessError,
    );

    // Graceful degradation when migration not yet deployed
    const undeployedClient = makeMockRpcClient(() => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }));
    const fallbackList = await listTeamPriorityDisplayStyles(undeployedClient, { teamId: TEAM_ID, userId: USER_ID });
    assert.equal(fallbackList.unsupported, true);
    assert.deepEqual(fallbackList.styles, []);
  });
});

describe('v0.6.0 Wave 8 — Excel Export & Lossless Round-Trip Import for Priority Display Styles', () => {
  const baseContext: ExcelEventContext = {
    eventId: EVENT_ID,
    eventName: 'C109 冬季即売会',
    days: ['2026-12-30'],
    halls: [{ day: '2026-12-30', venueName: '東京ビッグサイト', hallName: '東4ホール' }],
    assignmentEnabled: false,
    requireTaskProducts: false,
    priorityMode: 'five_tier',
  };

  test('formatExcelPriority, dropdown labels, and parseExcelPriority handle numeric_asc, numeric_desc, stars, custom, and standard keywords', () => {
    const asc: ResolvedPriorityDisplayStyle = { preset: 'numeric_asc', styleId: null, styleName: null, tiers: null };
    const desc: ResolvedPriorityDisplayStyle = { preset: 'numeric_desc', styleId: null, styleName: null, tiers: null };
    const stars: ResolvedPriorityDisplayStyle = { preset: 'stars', styleId: null, styleName: null, tiers: null };

    // numeric_asc 5-tier vs 3-tier
    assert.deepEqual(excelPriorityDropdownLabels('five_tier', 'zh-CN', asc), ['1', '2', '3', '4', '5']);
    assert.deepEqual(excelPriorityDropdownLabels('three_tier', 'zh-CN', asc), ['1', '2', '3']);
    assert.equal(parseExcelPriority('1', { mode: 'five_tier', style: asc }), 'must');
    assert.equal(parseExcelPriority('5', { mode: 'five_tier', style: asc }), 'casual');
    assert.equal(parseExcelPriority('1', { mode: 'three_tier', style: asc }), 'high');
    assert.equal(parseExcelPriority('3', { mode: 'three_tier', style: asc }), 'low');

    // numeric_desc 5-tier vs 3-tier
    assert.deepEqual(excelPriorityDropdownLabels('five_tier', 'zh-CN', desc), ['5', '4', '3', '2', '1']);
    assert.deepEqual(excelPriorityDropdownLabels('three_tier', 'zh-CN', desc), ['3', '2', '1']);
    assert.equal(parseExcelPriority('5', { mode: 'five_tier', style: desc }), 'must');
    assert.equal(parseExcelPriority('1', { mode: 'five_tier', style: desc }), 'casual');
    assert.equal(parseExcelPriority('3', { mode: 'three_tier', style: desc }), 'high');
    assert.equal(parseExcelPriority('1', { mode: 'three_tier', style: desc }), 'low');

    // stars 5-tier vs 3-tier
    assert.deepEqual(excelPriorityDropdownLabels('five_tier', 'ja', stars), ['★★★★★', '★★★★', '★★★', '★★', '★']);
    assert.deepEqual(excelPriorityDropdownLabels('three_tier', 'ja', stars), ['★★★', '★★', '★']);
    assert.equal(parseExcelPriority('★★★★★', { mode: 'five_tier', style: stars }), 'must');
    assert.equal(parseExcelPriority('★', { mode: 'five_tier', style: stars }), 'casual');
    assert.equal(parseExcelPriority('★★★', { mode: 'three_tier', style: stars }), 'high');
    assert.equal(parseExcelPriority('★', { mode: 'three_tier', style: stars }), 'low');

    // custom + standard bilingual/en fallback recognition
    assert.deepEqual(excelPriorityDropdownLabels('five_tier', 'zh-CN', CUSTOM_STYLE), ['🔥最优先', '⚡高优', '📌标准', '🌱低优', '🍀随缘']);
    assert.equal(parseExcelPriority('🔥最优先', { mode: 'five_tier', style: CUSTOM_STYLE }), 'must');
    assert.equal(parseExcelPriority('🍀随缘', { mode: 'five_tier', style: CUSTOM_STYLE }), 'casual');
    assert.equal(parseExcelPriority('必得', { mode: 'five_tier', style: CUSTOM_STYLE }), 'must');
    assert.equal(parseExcelPriority('必須', { mode: 'five_tier', style: CUSTOM_STYLE }), 'must');
    assert.equal(parseExcelPriority('must', { mode: 'five_tier', style: CUSTOM_STYLE }), 'must');
    assert.equal(parseExcelPriority('高', { mode: 'five_tier', style: CUSTOM_STYLE }), 'high');
    assert.equal(parseExcelPriority('普通', { mode: 'five_tier', style: CUSTOM_STYLE }), 'normal');
    assert.equal(parseExcelPriority('低', { mode: 'five_tier', style: CUSTOM_STYLE }), 'low');
    assert.equal(parseExcelPriority('任意', { mode: 'five_tier', style: CUSTOM_STYLE }), 'casual');
    assert.equal(parseExcelPriority('casual', { mode: 'five_tier', style: CUSTOM_STYLE }), 'casual');

    // off mode
    assert.equal(formatExcelPriority('must', 'zh-CN', { mode: 'off', style: CUSTOM_STYLE }), '');
    assert.deepEqual(excelPriorityDropdownLabels('off', 'zh-CN', CUSTOM_STYLE), []);
  });

  test('full XLSX export and lossless round-trip import across numeric_asc, numeric_desc, stars, and custom styles', async () => {
    const fiveTierTasks = FIVE_TIER_PRIORITIES.map((p, idx) => makeManagedTask(p, idx + 1));
    const threeTierTasks = THREE_TIER_PRIORITIES.map((p, idx) => makeManagedTask(p, idx + 1));

    const cases: readonly {
      name: string;
      mode: 'five_tier' | 'three_tier';
      style: ResolvedPriorityDisplayStyle;
      tasks: readonly ManagedTask[];
      expectedCells: readonly string[];
    }[] = [
      {
        name: 'numeric_asc 5-tier',
        mode: 'five_tier',
        style: { preset: 'numeric_asc', styleId: null, styleName: null, tiers: null },
        tasks: fiveTierTasks,
        expectedCells: ['1', '2', '3', '4', '5'],
      },
      {
        name: 'numeric_asc 3-tier',
        mode: 'three_tier',
        style: { preset: 'numeric_asc', styleId: null, styleName: null, tiers: null },
        tasks: threeTierTasks,
        expectedCells: ['1', '2', '3'],
      },
      {
        name: 'numeric_desc 5-tier',
        mode: 'five_tier',
        style: { preset: 'numeric_desc', styleId: null, styleName: null, tiers: null },
        tasks: fiveTierTasks,
        expectedCells: ['5', '4', '3', '2', '1'],
      },
      {
        name: 'numeric_desc 3-tier',
        mode: 'three_tier',
        style: { preset: 'numeric_desc', styleId: null, styleName: null, tiers: null },
        tasks: threeTierTasks,
        expectedCells: ['3', '2', '1'],
      },
      {
        name: 'stars 5-tier',
        mode: 'five_tier',
        style: { preset: 'stars', styleId: null, styleName: null, tiers: null },
        tasks: fiveTierTasks,
        expectedCells: ['★★★★★', '★★★★', '★★★', '★★', '★'],
      },
      {
        name: 'stars 3-tier',
        mode: 'three_tier',
        style: { preset: 'stars', styleId: null, styleName: null, tiers: null },
        tasks: threeTierTasks,
        expectedCells: ['★★★', '★★', '★'],
      },
      {
        name: 'custom 5-tier',
        mode: 'five_tier',
        style: CUSTOM_STYLE,
        tasks: fiveTierTasks,
        expectedCells: ['🔥最优先', '⚡高优', '📌标准', '🌱低优', '🍀随缘'],
      },
    ];

    for (const c of cases) {
      const ctx: ExcelEventContext = {
        ...baseContext,
        priorityMode: c.mode,
        priorityDisplayStyle: c.style,
      };
      const bundle = await buildExcelExportBundle({
        context: ctx,
        options: {
          mode: 'tasks',
          audience: 'admin',
          locale: 'zh-CN',
          splitMatrix: { byDay: 'none', byHall: 'none' },
          columns: normalizeExcelColumnOptions(ctx),
        },
        tasks: c.tasks,
      });

      // Verify raw exported XLSX cell text matches active style labels
      const sheets = await decodeXlsxWorkbook(bundle.bytes);
      const dataSheet = sheets[0];
      assert.ok(dataSheet, `${c.name}: data sheet must exist`);
      const headerRow = dataSheet.rows[1];
      let priorityCol = -1;
      for (const [colIdx, cell] of headerRow.cells.entries()) {
        if (cell.text === '优先级') priorityCol = colIdx;
      }
      assert.ok(priorityCol >= 0, `${c.name}: priority column must exist`);
      const exportedLabels = c.tasks.map((_, i) => dataSheet.rows[3 + i].cells.get(priorityCol)?.text);
      assert.deepEqual(exportedLabels, c.expectedCells, `${c.name}: exported cell labels must match active style`);

      // Lossless round-trip import with same context
      const parsed = await parseExcelImportFiles([{ name: bundle.fileName, bytes: bundle.bytes }], ctx);
      assert.equal(parsed.rows.length, c.tasks.length, `${c.name}: row count preserved`);
      assert.deepEqual(
        parsed.rows.map(r => r.priority),
        c.tasks.map(t => t.row.priority),
        `${c.name}: round-trip priorities must match original DemandPriority exactly`,
      );

      // Even if event style later switched back to standard, workbook meta preserves lossless round-trip!
      const switchedCtx: ExcelEventContext = {
        ...baseContext,
        priorityMode: c.mode,
        priorityDisplayStyle: DEFAULT_PRIORITY_DISPLAY_STYLE,
      };
      const parsedAfterStyleSwitch = await parseExcelImportFiles([{ name: bundle.fileName, bytes: bundle.bytes }], switchedCtx);
      assert.deepEqual(
        parsedAfterStyleSwitch.rows.map(r => r.priority),
        c.tasks.map(t => t.row.priority),
        `${c.name}: workbook meta must keep round-trip lossless even after event switches style`,
      );
    }
  });
});

describe('v0.6.0 Wave 8 — SSR Rendering of Pills, Picker, TeamPriorityStyleManager & EventPriorityStyleSelector', () => {
  test('renders FieldPriorityPill, TaskPriorityPicker, TeamPriorityStyleManager, and EventPriorityStyleSelector without runtime or nested-button issues', async () => {
    const server = await createServer({
      configFile: false,
      appType: 'custom',
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    try {
      const [pillMod, pickerMod, mgrMod, ctxMod] = await Promise.all([
        server.ssrLoadModule('/src/components/FieldPriorityPill.tsx'),
        server.ssrLoadModule('/src/components/TaskPriorityPicker.tsx'),
        server.ssrLoadModule('/src/components/PriorityStyleManager.tsx'),
        server.ssrLoadModule('/src/lib/priority-display-style.ts'),
      ]);
      const { FieldPriorityPill } = pillMod;
      const TaskPriorityPicker = pickerMod.default;
      const { TeamPriorityStyleManager, EventPriorityStyleSelector } = mgrMod;
      const { PriorityDisplayStyleProvider } = ctxMod;

      // Custom style pill & picker
      const customHtml = renderToStaticMarkup(
        createElement(
          PriorityDisplayStyleProvider,
          { mode: 'five_tier', style: CUSTOM_STYLE, locale: 'zh-CN' },
          createElement('div', null,
            createElement(FieldPriorityPill, { priority: 'must', showNormal: true }),
            createElement(FieldPriorityPill, { priority: 'casual', showNormal: true }),
            createElement(TaskPriorityPicker, { mode: 'five_tier', value: 'must', onChange: () => {} }),
          ),
        ),
      );
      assert.match(customHtml, /🔥最优先/);
      assert.match(customHtml, /🍀随缘/);
      assert.match(customHtml, /data-tone="terracotta"/);
      assert.match(customHtml, /data-tone="indigo"/);
      assert.match(customHtml, /data-tone="pine"/);
      assert.match(customHtml, /data-tone="sky"/);
      assert.match(customHtml, /data-tone="accent"/);

      // numeric_asc 3-tier renders 1 / 2 / 3
      const asc3Html = renderToStaticMarkup(
        createElement(
          PriorityDisplayStyleProvider,
          { mode: 'three_tier', style: { preset: 'numeric_asc', styleId: null, styleName: null, tiers: null }, locale: 'zh-CN' },
          createElement(TaskPriorityPicker, { mode: 'three_tier', value: 'high', onChange: () => {} }),
        ),
      );
      assert.match(asc3Html, />1</);
      assert.match(asc3Html, />2</);
      assert.match(asc3Html, />3</);

      // off mode suppresses pill & picker completely
      const offHtml = renderToStaticMarkup(
        createElement(
          PriorityDisplayStyleProvider,
          { mode: 'off', style: CUSTOM_STYLE, locale: 'zh-CN' },
          createElement('div', null,
            createElement(FieldPriorityPill, { priority: 'must', showNormal: true }),
            createElement(TaskPriorityPicker, { mode: 'off', value: 'must', onChange: () => {} }),
          ),
        ),
      );
      assert.equal(offHtml, '<div></div>');

      // TeamPriorityStyleManager & EventPriorityStyleSelector SSR render cleanly with zero nested buttons
      const mockClient = makeMockRpcClient(() => ({ data: null, error: null }));
      const assertNoNestedButtons = (html: string, label: string) => {
        let depth = 0;
        for (const match of html.matchAll(/<\/?button\b[^>]*>/gi)) {
          if (match[0].toLowerCase().startsWith('<button')) {
            assert.equal(depth, 0, `${label}: nested <button> detected`);
            depth += 1;
          } else {
            depth = Math.max(0, depth - 1);
          }
        }
      };

      const teamMgrHtml = renderToStaticMarkup(
        createElement(TeamPriorityStyleManager, {
          client: mockClient,
          userId: USER_ID,
          teamId: TEAM_ID,
          canManage: true,
        }),
      );
      assert.match(teamMgrHtml, /优先级展示样式库/);
      assertNoNestedButtons(teamMgrHtml, 'TeamPriorityStyleManager');

      for (const mode of ['five_tier', 'three_tier', 'off'] as const) {
        const selectorHtml = renderToStaticMarkup(
          createElement(EventPriorityStyleSelector, {
            client: mockClient,
            userId: USER_ID,
            teamId: TEAM_ID,
            eventId: EVENT_ID,
            priorityMode: mode,
            value: CUSTOM_STYLE,
          }),
        );
        assert.match(selectorHtml, /优先级展示样式/);
        assert.match(selectorHtml, /内置预设/);
        assertNoNestedButtons(selectorHtml, `EventPriorityStyleSelector(${mode})`);
      }
    } finally {
      await server.close();
    }
  });
});

describe('v0.6.0 Wave 8 — Codex review regressions (label collisions & standard workbook precedence)', () => {
  test('rejects normalized (NFKC + case-folded) label collisions across custom tiers', () => {
    const colliding = {
      must: { label: 'S', tone: 'danger' as const },
      high: { label: 'A', tone: 'warn' as const },
      normal: { label: 'ａ', tone: 'neutral' as const },
      low: { label: 'B', tone: 'info' as const },
      casual: { label: 'C', tone: 'muted' as const },
    };
    assert.equal(isValidPriorityDisplayTiers(colliding), false);
    assert.deepEqual(findDuplicatePriorityTierLabels(colliding), ['high', 'normal']);
  });

  test('honors explicit standard workbook metadata before current event custom overrides', () => {
    // Event reassigned the label '高' to its low tier after a standard workbook was exported.
    const reassignedEventStyle: ResolvedPriorityDisplayStyle = {
      preset: 'custom',
      styleId: STYLE_ID,
      styleName: '重映射样式',
      tiers: {
        must: { label: '顶', tone: 'danger' },
        high: { label: '优', tone: 'warn' },
        normal: { label: '中', tone: 'neutral' },
        low: { label: '高', tone: 'info' },
        casual: { label: '末', tone: 'muted' },
      },
    };
    assert.equal(
      parseExcelPriority('高', {
        mode: 'three_tier',
        style: reassignedEventStyle,
        workbookMode: 'three_tier',
        workbookStyle: DEFAULT_PRIORITY_DISPLAY_STYLE,
      }),
      'high',
    );
    // Without workbook standard metadata, the current event's custom label still maps to low.
    assert.equal(
      parseExcelPriority('高', {
        mode: 'three_tier',
        style: reassignedEventStyle,
      }),
      'low',
    );
  });

  test('treats legacy sokubuy.excel.v1 metadata without priorityDisplayStyle as standard', async () => {
    const { encodeXlsxWorkbook } = await import('../src/lib/excel/ooxml-writer.ts');
    const { EXCEL_META_SHEET_NAME } = await import('../src/lib/excel/bilingual-dictionary.ts');
    const { parseExcelImportFiles } = await import('../src/lib/excel/workbook-parser.ts');

    const legacyMeta = JSON.stringify({
      format: 'sokubuy.excel.v1',
      eventId: EVENT_ID,
      eventName: 'C109',
      exportedAt: '2026-12-01T00:00:00.000Z',
      locale: 'zh-CN',
      splitMode: 'single',
      columns: {
        day: true, hall: true, boothCode: true, circleName: true, customerName: true,
        itemName: true, quantityRequested: true, referenceUnitPriceMinor: true,
        maxUnitPriceMinor: false, priority: true, note: false, boothInfoUrl: false,
        priorityTierOverride: 'three_tier',
      },
    });
    const s = (value: string) => ({ kind: 'string' as const, value });
    const n = (value: number) => ({ kind: 'number' as const, value });
    const dataSheet = {
      name: '需求清单',
      rows: [
        [s('举办日'), s('展厅'), s('摊位号'), s('社团名'), s('客户'), s('商品名'), s('数量'), s('优先级')],
        [s('2026-12-30'), s('东1'), s('A-01a'), s('测试社团'), s('小王'), s('新刊'), n(1), s('高')],
      ],
    };
    const legacyBytes = await encodeXlsxWorkbook([
      dataSheet,
      {
        name: EXCEL_META_SHEET_NAME,
        state: 'veryHidden',
        rows: [[s('meta_json'), s(legacyMeta)]],
      },
    ]);
    const plainBytes = await encodeXlsxWorkbook([dataSheet]);

    const reassignedEventStyle: ResolvedPriorityDisplayStyle = {
      preset: 'custom',
      styleId: STYLE_ID,
      styleName: '重映射样式',
      tiers: {
        must: { label: '顶', tone: 'danger' },
        high: { label: '优', tone: 'warn' },
        normal: { label: '中', tone: 'neutral' },
        low: { label: '高', tone: 'info' },
        casual: { label: '末', tone: 'muted' },
      },
    };
    const parseContext = {
      eventId: EVENT_ID,
      eventName: 'C109',
      days: ['2026-12-30'],
      halls: [{ mapId: '00000000-0000-4000-8000-000000000099', day: '2026-12-30', venueName: 'Big Sight', hallName: '东1' }],
      priorityMode: 'three_tier' as const,
      priorityDisplayStyle: reassignedEventStyle,
      assignmentEnabled: true,
      requireTaskProducts: true,
    };
    const parsedLegacy = await parseExcelImportFiles([{ name: 'legacy.xlsx', bytes: legacyBytes }], parseContext);
    assert.equal(parsedLegacy.rows.length, 1);
    assert.equal(parsedLegacy.rows[0]?.priority, 'high');

    // External workbook without sokubuy metadata continues to infer against current event's custom style.
    const parsedPlain = await parseExcelImportFiles([{ name: 'external.xlsx', bytes: plainBytes }], parseContext);
    assert.equal(parsedPlain.rows.length, 1);
    assert.equal(parsedPlain.rows[0]?.priority, 'low');
  });
});

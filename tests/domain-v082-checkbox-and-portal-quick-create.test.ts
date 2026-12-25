import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DEFAULT_EVENT_SETTINGS } from '../src/components/customer-portal-links/model.ts';
import type { RuleContext, Rules } from '../src/components/customer-portal-links/rule-model.tsx';
import {
  countLinkRuleOverrides,
  formatEffectiveLinkSummary,
  formatGlobalDefaultsSummary,
} from '../src/components/customer-portal-links/defaults-summary.ts';
import { defaultExpiryDaysToLinkExpiryState } from '../src/lib/customer-portal-settings.ts';
import { tasksZh, tasksJa, tasksEn } from '../src/i18n/tasks.ts';

function sampleContext(overrides: Partial<RuleContext> = {}): RuleContext {
  return {
    eventSettings: {
      ...DEFAULT_EVENT_SETTINGS,
      defaultAccessMode: 'editable',
      defaultExpiryDays: 30,
      allowRealtimeImport: true,
      cutoffLocked: false,
      notice: { enabled: false, title: '', body: '', images: [], version: 0 },
    },
    chatRooms: [],
    supportsStage8fControls: true,
    supportsStage8mControls: true,
    supportsPriorityControls: true,
    supportsProductQuickPresets: true,
    supportsPublicIntake: true,
    teamProfiles: [],
    eventStartsAt: null,
    eventEndsAt: null,
    eventDays: [],
    eventStartDate: null,
    eventEndDate: null,
    supportsPortalV050Controls: true,
    supportsIntakeUntilEventEnd: true,
    eventClosed: false,
    eventPriorityMode: 'three_tier',
    ...overrides,
  };
}

function makeBaseRules(ctx: RuleContext): Rules {
  const mapped = defaultExpiryDaysToLinkExpiryState(ctx.eventSettings.defaultExpiryDays);
  return {
    accessMode: ctx.eventSettings.defaultAccessMode,
    expiry: mapped.expiry,
    customExpiry: mapped.custom,
    preservedPresetExpiry: mapped.preservedPresetExpiry,
    realtime: null,
    cutoff: false,
    policyMode: 'inherit',
    policy: ctx.eventSettings.fieldPolicy,
    showProductQuickPresets: ctx.eventSettings.showProductQuickPresets,
    noticeMode: 'inherit',
    notice: { enabled: false, title: '', body: '', images: [] },
    chatMode: 'inherit',
    grants: [],
  };
}

test('v0.8.2 defaults summary & override counter stay pure and accurate including 14d custom expiry defaults', () => {
  const ctx30 = sampleContext();
  const base30 = makeBaseRules(ctx30);
  assert.equal(countLinkRuleOverrides(base30, ctx30), 0);

  // 14-day custom expiry default must not falsely report as customized when untouched
  const ctx14 = sampleContext({
    eventSettings: { ...sampleContext().eventSettings, defaultExpiryDays: 14 },
  });
  const base14 = { ...makeBaseRules(ctx14), customExpiry: '2026-12-31T00:00' };
  assert.equal(countLinkRuleOverrides(base14, ctx14), 0);

  const customized: Rules = {
    ...base30,
    accessMode: 'read_only',
    policyMode: 'custom',
    noticeMode: 'custom',
    notice: { enabled: true, title: 'Note', body: 'Hi', images: [] },
  };
  assert.equal(countLinkRuleOverrides(customized, ctx30), 3);

  for (const locale of ['zh-CN', 'ja', 'en'] as const) {
    const line = formatGlobalDefaultsSummary(ctx30, locale);
    const eff = formatEffectiveLinkSummary(customized, ctx30, locale);
    assert.ok(line.includes('·'), `expected middle-dot separator for ${locale}: ${line}`);
    assert.notEqual(eff, line, `effective summary should reflect customized rules for ${locale}`);
  }

  for (const key of ['cplQuickCreateBtn', 'cpgDefaultsSummaryTitle', 'cpgToggleCustomOpen'] as const) {
    assert.ok(tasksZh[key] && tasksJa[key] && tasksEn[key], `missing trilingual key ${key}`);
  }
});

test('v0.8.2 unified checkbox stylesheet uses low-specificity :where() and forced-colors fallback', () => {
  const foundation = readFileSync('src/styles/ui-foundation.css', 'utf8');
  assert.match(foundation, /@import\s+['"]\.\.\/ui\/checkbox\.css['"]\s+layer\(ui-components\)/, 'ui-foundation.css must import ../ui/checkbox.css in layer(ui-components)');
  const css = readFileSync('src/ui/checkbox.css', 'utf8');
  assert.match(css, /:where\(input\[type=['"]checkbox['"]\]\)/, 'checkbox base must use :where() so custom toggle switches win cleanly');
  assert.match(css, /appearance:\s*none/, 'checkbox must opt out of OS default chrome');
  assert.match(css, /:checked/, 'checkbox must style :checked state');
  assert.match(css, /:indeterminate/, 'checkbox must style :indeterminate state');
  assert.match(css, /forced-colors:\s*active/, 'checkbox must preserve high-contrast forced-colors support');
});

test('v0.8.2 customer portal creation defaults to compact summary and wires quick-create bar', () => {
  const dialog = readFileSync('src/components/customer-portal-links/GenerateDialog.tsx', 'utf8');
  assert.match(dialog, /customizeOpen/, 'GenerateDialog should collapse individual rule overrides behind customizeOpen');
  assert.match(dialog, /countLinkRuleOverrides/, 'GenerateDialog should surface custom override count');
  assert.match(dialog, /formatGlobalDefaultsSummary/, 'GenerateDialog should render global defaults summary line');

  const quickBar = readFileSync('src/components/customer-portal-links/PortalQuickCreateBar.tsx', 'utf8');
  assert.match(quickBar, /findMatchingCustomers/, 'Quick-create bar must hand off duplicate names to GenerateDialog');
  assert.match(quickBar, /createCustomerPortalLink/, 'Quick-create bar must create customer link using global defaults');

  const page = readFileSync('src/components/CustomerPortalLinksPage.tsx', 'utf8');
  assert.match(page, /PortalQuickCreateBar/, 'CustomerPortalLinksPage must render PortalQuickCreateBar');
});

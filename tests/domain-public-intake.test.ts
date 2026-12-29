import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCustomerPortalIntakeUrl,
  decodeCustomerIdentity,
  decodeIntakeDefaults,
  decodeIntakeSnapshot,
  decodeRecoveryPinStatus,
  formatCustomerPortalIntakeHash,
  getIntakeQuotaProgress,
  isValidCustomerSuffix,
  isValidSixDigitPin,
  parseCustomerPortalIntakeHash,
  sameCustomerPortalIntakeDefaults,
  summarizeIntakeVerification,
  validateIntakeDefaultsInput,
  DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS,
} from '../src/lib/customer-portal-intake-model.ts';

const VALID_TOKEN = 'a'.repeat(64);
const MIXED_TOKEN = 'AbCdEf0123456789'.repeat(4);

test('intake hash parsing & URL builder reject malformed tokens and query leaks', () => {
  assert.equal(parseCustomerPortalIntakeHash(`#intake=${MIXED_TOKEN}`), MIXED_TOKEN.toLowerCase());
  assert.equal(parseCustomerPortalIntakeHash(`#portal=${VALID_TOKEN}`), null);
  assert.equal(parseCustomerPortalIntakeHash('#intake=short'), null);
  const shortHash = `#i/${Buffer.from(MIXED_TOKEN, 'hex').toString('base64url')}`;
  assert.equal(formatCustomerPortalIntakeHash(MIXED_TOKEN), shortHash);
  assert.equal(parseCustomerPortalIntakeHash(shortHash), MIXED_TOKEN.toLowerCase());

  const url = buildCustomerPortalIntakeUrl('https://s.bbeday.cc', '/', MIXED_TOKEN);
  assert.equal(url, `https://s.bbeday.cc/${shortHash}`);
  assert.throws(() => buildCustomerPortalIntakeUrl('javascript:alert(1)', '/', VALID_TOKEN));
  assert.throws(() => buildCustomerPortalIntakeUrl('https://s.bbeday.cc', '/?leak=1', VALID_TOKEN));
});

test('6-digit PIN and collision suffix validation', () => {
  assert.equal(isValidSixDigitPin('012345'), true);
  assert.equal(isValidSixDigitPin('999999'), true);
  assert.equal(isValidSixDigitPin('12345'), false);
  assert.equal(isValidSixDigitPin('1234567'), false);
  assert.equal(isValidSixDigitPin('12345a'), false);
  assert.equal(isValidSixDigitPin(''), false);

  assert.equal(isValidCustomerSuffix('A3F7'), true);
  assert.equal(isValidCustomerSuffix('大阪'), true);
  assert.equal(isValidCustomerSuffix('  ok  '), true);
  assert.equal(isValidCustomerSuffix('A 1'), false);
  assert.equal(isValidCustomerSuffix('A　1'), false);
  assert.equal(isValidCustomerSuffix(''), false);
  assert.equal(isValidCustomerSuffix('A#1'), false);
  assert.equal(isValidCustomerSuffix('12345678901234567'), false);
});

test('intake defaults validation & equality (passcode + multi-answer Q&A)', () => {
  const noneOk = validateIntakeDefaultsInput(DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS);
  assert.equal(noneOk.ok, true);

  const passBad = validateIntakeDefaultsInput({
    ...DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS,
    verificationMode: 'passcode',
    passcode: '   ',
  });
  assert.equal(passBad.ok, false);

  const qaOk = validateIntakeDefaultsInput({
    maxClaims: 30,
    maxVisits: 300,
    verificationMode: 'qa',
    verificationQuestion: '群主昵称是什么？',
    passcode: 'ignored',
    answers: ['ソクバイ', ' sokubuy ', 'SOKUBUY', ''],
  });
  assert.equal(qaOk.ok, true);
  if (qaOk.ok) {
    assert.deepEqual(qaOk.value.answers, ['ソクバイ', 'sokubuy']);
    assert.equal(qaOk.value.passcode, '');
    assert.equal(summarizeIntakeVerification(qaOk.value), '安全问答（2 个答案）');
  }

  assert.equal(
    sameCustomerPortalIntakeDefaults(
      { maxClaims: 10, maxVisits: 0, verificationMode: 'passcode', verificationQuestion: '', passcode: 'abc', answers: [] },
      { maxClaims: 10, maxVisits: 0, verificationMode: 'passcode', verificationQuestion: 'x', passcode: ' abc ', answers: ['y'] },
    ),
    true,
  );
  assert.equal(
    sameCustomerPortalIntakeDefaults(
      { maxClaims: 10, maxVisits: 0, verificationMode: 'passcode', verificationQuestion: '', passcode: 'abc', answers: [] },
      { maxClaims: 20, maxVisits: 0, verificationMode: 'passcode', verificationQuestion: '', passcode: 'abc', answers: [] },
    ),
    false,
  );
});

test('quota progress bar calculation handles unlimited, normal, warning and full', () => {
  assert.deepEqual(getIntakeQuotaProgress(12, 0), { unlimited: true, percent: 0, tone: 'normal' });
  assert.deepEqual(getIntakeQuotaProgress(10, 30), { unlimited: false, percent: 33, tone: 'normal' });
  assert.deepEqual(getIntakeQuotaProgress(24, 30), { unlimited: false, percent: 80, tone: 'warn' });
  assert.deepEqual(getIntakeQuotaProgress(30, 30), { unlimited: false, percent: 100, tone: 'full' });
  assert.deepEqual(getIntakeQuotaProgress(35, 30), { unlimited: false, percent: 100, tone: 'full' });
});

test('decoders accept valid payloads and reject malformed data', () => {
  const snap = decodeIntakeSnapshot({
    intakeId: '00000000-0000-4000-8000-000000000001',
    label: '公开招单',
    eventName: 'C107',
    eventStatus: 'prepared',
    eventPriorityMode: 'five_tier',
    available: true,
    unavailableReason: null,
    canRecoverExisting: true,
    claimCount: 3,
    maxClaims: 30,
    accessMode: 'editable',
    verificationMode: 'qa',
    verificationQuestion: '暗号是什么？',
    notice: null,
    expiresAt: null,
  });
  assert.equal(snap.eventPriorityMode, 'five_tier');
  assert.equal(snap.verificationMode, 'qa');

  const identity = decodeCustomerIdentity({
    baseName: '小明',
    nameSuffix: 'A3F7',
    hasCollision: true,
    displayName: '小明 #A3F7',
    canEditIdentity: true,
  }, 'bad');
  assert.equal(identity?.displayName, '小明 #A3F7');

  const pin = decodeRecoveryPinStatus({
    enabled: true,
    updatedAt: '2026-12-01T00:00:00Z',
    locked: false,
    fromPublicIntake: true,
  }, 'bad');
  assert.equal(pin?.enabled, true);

  const defs = decodeIntakeDefaults({
    maxClaims: 25,
    maxVisits: 300,
    verificationMode: 'passcode',
    verificationQuestion: '',
    passcode: 'secret',
    answers: [],
  }, 'bad');
  assert.equal(defs.maxClaims, 25);
  assert.equal(defs.maxVisits, 300);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  clearLastFieldLocation,
  LAST_FIELD_LOCATION_STORAGE_KEY,
  LAST_FIELD_LOCATION_TTL_MS,
  markFieldLocationInactive,
  readLastFieldLocation,
  readLastFieldLocationRecord,
  resolveAutoResumeFieldLocation,
  resolveOfflineLastFieldLocation,
  saveLastFieldLocation,
  shouldAutoResumeLastField,
  shouldAutoResumeLastFieldOffline,
  updateLastFieldProgress,
  type LastFieldProgress,
} from '../src/lib/field-last-location.ts';

const scope = { projectRef: 'example-project', userId: 'member-a' };
const location = {
  teamId: 'aaaaaaaa-0000-4000-8000-000000000001',
  eventId: 'bbbbbbbb-0000-4000-8000-000000000002',
  mapId: 'cccccccc-0000-4000-8000-000000000003',
};
const otherId = 'dddddddd-0000-4000-8000-000000000004';
const progress: LastFieldProgress = {
  selectedDay: '2026-12-30', dayWithoutMap: null, tab: 'tasks', deferredListId: 'signing', liveRouteId: 'route-1',
};
const now = Date.UTC(2026, 11, 30, 6);
const input = { ...scope, ...location, now, progress };
const authKey = 'stallrun-staging-' + scope.projectRef + '-auth';
const key = LAST_FIELD_LOCATION_STORAGE_KEY;

function memoryStorage() {
  const entries = new Map<string, string>();
  return {
    get length() { return entries.size; },
    key(index: number) { return [...entries.keys()][index] ?? null; },
    getItem(name: string) { return entries.get(name) ?? null; },
    setItem(name: string, value: string) { entries.set(name, value); },
    removeItem(name: string) { entries.delete(name); },
  };
}

function session(id = scope.userId, anonymous = false) {
  return JSON.stringify({ user: { id, is_anonymous: anonymous }, refresh_token: 'test-fixture', expires_at: 1 });
}

function activeField() {
  const storage = memoryStorage();
  storage.setItem(authKey, session());
  saveLastFieldLocation(input, storage);
  return { projectRef: scope.projectRef, environment: 'staging', now, storage };
}

test('save, map load and partial updates preserve only the current event’s progress', () => {
  const { storage } = activeField();
  assert.equal(key, 'sokubuy.last-field-location.v1');
  assert.deepEqual(readLastFieldLocationRecord(scope, storage), {
    ...scope, ...location, activeInField: true, updatedAt: now, progress,
  });
  assert.deepEqual(readLastFieldLocation(scope, storage), location);
  const nextMap = { ...location, mapId: otherId };
  saveLastFieldLocation({
    ...scope, ...nextMap, teamId: location.teamId.toUpperCase(), eventId: location.eventId.toUpperCase(), now: now + 1,
  }, storage);
  assert.deepEqual(readLastFieldLocationRecord(scope, storage), {
    ...scope, ...nextMap, activeInField: true, updatedAt: now + 1, progress,
  });
  const changes = { tab: 'differences', deferredListId: null, liveRouteId: null } as const;
  updateLastFieldProgress({ ...scope, ...nextMap, progress: changes, activeInField: false, now: now + 2 }, storage);
  assert.deepEqual(readLastFieldLocationRecord(scope, storage), {
    ...scope, ...nextMap, activeInField: false, updatedAt: now + 2, progress: { ...progress, ...changes },
  });
  updateLastFieldProgress({ ...scope, ...nextMap, progress: { dayWithoutMap: '2026-12-31' } }, storage);
  const latest = readLastFieldLocationRecord(scope, storage);
  assert.equal(latest?.activeInField, true);
  assert.equal(latest?.progress?.dayWithoutMap, '2026-12-31');
  assert.equal(latest?.progress?.tab, 'differences');
  assert.ok(latest && latest.updatedAt > 0 && latest.updatedAt <= Date.now());
  saveLastFieldLocation({ ...scope, ...nextMap, progress: { tab: 'map' } }, storage);
  assert.deepEqual(readLastFieldLocationRecord(scope, storage)?.progress, { tab: 'map' });
});

test('changes to any event scope field prevent both map-load carryover and partial merges', () => {
  for (const change of [{ projectRef: 'other' }, { userId: 'member-b' }, { teamId: otherId }, { eventId: otherId }]) {
    const { storage } = activeField();
    const next = { ...scope, ...location, ...change };
    saveLastFieldLocation(next, storage);
    assert.equal(readLastFieldLocationRecord(next, storage)?.progress, undefined);
    saveLastFieldLocation(input, storage);
    updateLastFieldProgress({ ...next, progress: { tab: 'chat' } }, storage);
    assert.deepEqual(readLastFieldLocationRecord(next, storage)?.progress, { tab: 'chat' });
  }
});

test('stored progress is allowlisted, including explicit nulls, and corrupt locations fail closed', () => {
  const options = activeField();
  const { storage } = options;
  const record = readLastFieldLocationRecord(scope, storage)!;
  const write = (patch: object) => storage.setItem(key, JSON.stringify({ ...record, ...patch }));
  write({ progress: { selectedDay: 7, dayWithoutMap: '2026-12-31', tab: 'admin', deferredListId: {}, liveRouteId: null, extra: 1 } });
  assert.deepEqual(resolveAutoResumeFieldLocation(options)?.progress, { dayWithoutMap: '2026-12-31', liveRouteId: null });
  write({ progress: { selectedDay: null, dayWithoutMap: [], tab: 'chat', deferredListId: null, liveRouteId: false } });
  assert.deepEqual(resolveAutoResumeFieldLocation(options)?.progress, { selectedDay: null, tab: 'chat', deferredListId: null });
  for (const invalid of [null, 42, 'tasks', ['chat'], { tab: 'Map' }]) {
    write({ progress: invalid });
    assert.equal(readLastFieldLocationRecord(scope, storage)?.progress, undefined);
  }
  for (const invalid of [{ mapId: 'bad' }, { teamId: null }, { eventId: '' }, { userId: ' ' }, { projectRef: '' }]) {
    write(invalid);
    assert.equal(readLastFieldLocationRecord(scope, storage), null);
    assert.equal(resolveAutoResumeFieldLocation(options), null);
  }
  storage.setItem(key, '{invalid JSON');
  assert.equal(resolveOfflineLastFieldLocation(options), null);
  assert.doesNotThrow(() => markFieldLocationInactive({}, storage));
});

test('legacy and non-boolean activation flags allow manual offline entry only', () => {
  const options = activeField();
  for (const activeInField of [undefined, null, 1, 'true', false]) {
    options.storage.setItem(key, JSON.stringify({ ...scope, ...location, updatedAt: now, activeInField }));
    assert.equal(readLastFieldLocationRecord(scope, options.storage)?.activeInField, false);
    assert.equal(resolveAutoResumeFieldLocation(options), null);
    assert.deepEqual(resolveOfflineLastFieldLocation(options), location);
  }
});

test('Back deactivates only the matching scope without refreshing the TTL or losing the manual fallback', () => {
  const options = activeField();
  const { storage } = options;
  const original = readLastFieldLocationRecord(scope, storage)!;
  for (const mismatch of [{ projectRef: 'other' }, { userId: 'member-b' }, { teamId: otherId }, { eventId: otherId }]) {
    markFieldLocationInactive({ ...scope, teamId: location.teamId, eventId: location.eventId, ...mismatch }, storage);
    assert.deepEqual(readLastFieldLocationRecord(scope, storage), original);
  }
  for (const filter of [
    { ...scope, teamId: location.teamId.toUpperCase(), eventId: location.eventId.toUpperCase() },
    { projectRef: scope.projectRef }, { userId: scope.userId }, { teamId: location.teamId }, { eventId: location.eventId },
    {}, undefined,
  ]) {
    saveLastFieldLocation(input, storage);
    markFieldLocationInactive(filter, storage);
    assert.deepEqual(readLastFieldLocationRecord(scope, storage), { ...original, activeInField: false });
    assert.equal(resolveAutoResumeFieldLocation(options), null);
    assert.deepEqual(resolveOfflineLastFieldLocation(options), location);
  }
  clearLastFieldLocation({ storage });
  markFieldLocationInactive(undefined, storage);
  assert.equal(storage.getItem(key), null);
});

test('auto-resume includes the complete record through exactly 48 hours, rejecting future and invalid timestamps', () => {
  const options = activeField();
  const record = readLastFieldLocationRecord(scope, options.storage);
  const ttl = 48 * 60 * 60 * 1000;
  assert.equal(LAST_FIELD_LOCATION_TTL_MS, ttl);
  for (const age of [0, 1, ttl - 1, ttl]) {
    assert.deepEqual(resolveAutoResumeFieldLocation({ ...options, now: now + age }), { location, progress, record });
  }
  for (const age of [-1, ttl + 1]) {
    assert.equal(resolveAutoResumeFieldLocation({ ...options, now: now + age }), null);
  }
  assert.equal(resolveAutoResumeFieldLocation({ ...options, ttlMs: 0, now: now + 1 }), null);
  for (const updatedAt of [0, -1, undefined, 'invalid', null]) {
    options.storage.setItem(key, JSON.stringify({ ...record, updatedAt }));
    assert.equal(resolveAutoResumeFieldLocation({ ...options, ttlMs: now + 1 }), null);
    assert.deepEqual(resolveOfflineLastFieldLocation(options), location);
  }
});

test('auto-resume requires a matching persisted, non-anonymous Supabase session', () => {
  const options = activeField();
  const { storage } = options;
  storage.removeItem(authKey);
  assert.equal(resolveAutoResumeFieldLocation(options), null);
  for (const invalid of ['{', '{}', JSON.stringify({ user: { id: scope.userId } }), session('member-b'), session(scope.userId, true)]) {
    storage.setItem(authKey, invalid);
    assert.equal(resolveAutoResumeFieldLocation(options), null);
  }
  storage.setItem(authKey, session());
  storage.setItem('stallrun-staging-other-auth', session());
  assert.equal(resolveAutoResumeFieldLocation({ ...options, projectRef: 'other' }), null);
  assert.equal(resolveAutoResumeFieldLocation({ ...options, storageKey: 'unknown' }), null);
  storage.setItem('custom', JSON.stringify({ currentSession: JSON.parse(session()) }));
  assert.deepEqual(resolveAutoResumeFieldLocation({ ...options, storageKey: 'custom' })?.location, location);
  clearLastFieldLocation({ storage });
  assert.equal(resolveAutoResumeFieldLocation(options), null);
});

test('unavailable storage never blocks startup, writes or sign-out', () => {
  const fail = () => { throw new Error('Storage disabled'); };
  for (const storage of [null, { getItem: fail, setItem: fail, removeItem: fail }]) {
    saveLastFieldLocation(input, storage);
    updateLastFieldProgress(input, storage);
    markFieldLocationInactive(scope, storage);
    assert.equal(readLastFieldLocationRecord(scope, storage), null);
    assert.equal(resolveAutoResumeFieldLocation({ ...scope, environment: 'staging', storage }), null);
    clearLastFieldLocation({ storage });
  }
});

test('root entry is eligible online and offline, with workspace and login reserved online', () => {
  assert.equal(shouldAutoResumeLastFieldOffline, shouldAutoResumeLastField);
  for (const pathname of ['/', '/index.html']) {
    for (const onLine of [true, false]) {
      const base = { pathname, search: '?lang=ja', hasCleanRoute: false, onLine };
      for (const hash of ['', '#', '#?lang=en']) {
        assert.equal(shouldAutoResumeLastField({ ...base, hash }), true);
      }
      for (const hash of ['#environment', '#login', '#ENVIRONMENT?lang=ja', '#Login']) {
        assert.equal(shouldAutoResumeLastFieldOffline({ ...base, hash }), !onLine);
      }
    }
  }
});

test('OAuth, clean paths, explicit routes and deep links always win over auto-resume', () => {
  for (const onLine of [true, false]) {
    const base = { pathname: '/', hash: '', search: '', hasCleanRoute: false, onLine };
    for (const name of ['code', 'error', 'error_code', 'error_description', 'token_hash', 'type']) {
      for (const hash of ['', '#environment', '#login']) {
        assert.equal(shouldAutoResumeLastField({ ...base, hash, search: '?lang=ja&' + name + '=' }), false, name);
      }
    }
    assert.equal(shouldAutoResumeLastField({ ...base, hasCleanRoute: true }), false);
    for (const pathname of ['/ja', '/team/event', '/index.html/']) {
      assert.equal(shouldAutoResumeLastField({ ...base, pathname }), false, pathname);
    }
    for (const hash of [
      '#p/abc', '#portal=abc', '#i/abc', '#intake=abc', '#task-management/team/event',
      '#promo', '#glossary', '#ux-lab', '#maps', '#team-maps/team', '#join=token',
      '#field', '#field/team/event/map', '#environment/team/event', '#error=denied', '#unknown',
    ]) {
      assert.equal(shouldAutoResumeLastField({ ...base, hash }), false, hash);
    }
  }
});

function source(path: string) {
  return readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
}

function between(text: string, start: string, end: string) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, 'Missing source section ' + start + ' … ' + end);
  return text.slice(from, to);
}

test('App resolves and replaces the field URL synchronously on frame zero without a hidden workspace', () => {
  const app = source('App.tsx');
  const boot = between(app, 'const [initialBoot]', 'const [page, setPage]');
  assert.match(boot, /useState<[\s\S]*!parsedField\s*&& shouldAutoResumeLastField\(/);
  assert.match(boot, /hasCleanRoute: Boolean\(cleanRoute\)/);
  assert.match(boot, /onLine: typeof navigator === 'undefined' \? true : navigator.onLine !== false/);
  assert.match(boot, /resolveAutoResumeFieldLocation\([\s\S]*try \{\s*window.history.replaceState\(window.history.state, '', formatFieldReminderLocation\(resumed.location\)\)/);
  assert.match(boot, /page: 'field', fieldLocation: resumed.location, initialFieldProgress: resumed.progress/);
  assert.doesNotMatch(boot, /useEffect|\bawait\b/);
  const mount = between(app, 'const [workspaceMountedOnce', 'const [selectedRef');
  assert.doesNotMatch(mount, /'field'|fieldLocation/);
  assert.match(app, /workspaceMountedOnce && page === 'field' && Boolean\(fieldLocation\)/);
  assert.match(app, /useState\(initialBoot.initialFieldProgress\)/);
  assert.match(app, /<EventFieldPage[\s\S]*initialProgress=\{initialFieldProgress\}/);
  const early = app.indexOf("if (page === 'portal')");
  assert.ok(early > 0);
  assert.doesNotMatch(app.slice(early), /\buse[A-Z]\w*(?:<[^>]*>)?\s*\(/);
});

test('App deactivates on field exits after draft guards, and scopes initial progress across event navigation', () => {
  const app = source('App.tsx');
  const leave = between(app, 'function leaveEventField()', 'function clearProgressForOtherEvent');
  assert.match(leave, /markFieldLocationInactive\(\{ projectRef \}\)/);
  assert.match(leave, /setInitialFieldProgress\(undefined\)/);
  const change = between(app, 'function clearProgressForOtherEvent', 'function onHashChange');
  assert.match(change, /location.teamId !== fieldLocation\?\.teamId \|\| location.eventId !== fieldLocation.eventId/);
  assert.match(change, /setInitialFieldProgress\(undefined\)/);
  const openEvent = between(app, 'function openEventField(', 'function openTaskManagement(');
  assert.match(openEvent, /mapDraftLocked[\s\S]*return;[\s\S]*clearProgressForOtherEvent\(location\)/);
  for (const name of ['navigate', 'openWorkspace', 'openTeamMaps', 'openTaskManagement']) {
    const handler = between(app, 'function ' + name + '(', '\n  }');
    assert.match(handler, /if \(mapDraftLocked[\s\S]*return;[\s\S]*leaveEventField\(\)[\s\S]*window.location.hash =/, name);
  }
  const back = between(app, '<EventFieldPage', 'onCopilotNavigate=');
  assert.match(back, /onBack=\{\(\) => \{\s*if \(!mapDraftLocked\) leaveEventField\(\);\s*openWorkspace\(/);
  const copilot = between(app, 'function handleFieldCopilotNavigate(', 'function openMapWorkspace(');
  assert.match(copilot, /if \(target.kind === 'stay_in_field'\) return;\s*if \(!mapDraftLocked\) leaveEventField\(\)/);
  const hash = between(app, 'function onHashChange()', 'function onPopState()');
  assert.match(hash, /if \(mapDraftLocked[\s\S]*return;[\s\S]*if \(next !== 'field' \|\| !location\) leaveEventField\(\);\s*else clearProgressForOtherEvent\(location\)/);
  const pop = between(app, 'function onPopState()', "window.addEventListener('hashchange'");
  assert.match(pop, /if \(incoming\)[\s\S]*mapDraftLocked[\s\S]*return;[\s\S]*leaveEventField\(\)[\s\S]*setPage\('environment'\)[\s\S]*onHashChange\(\)/);
});

test('sign-out, account changes, permanent auth failure and denied access protect the saved location', () => {
  const event = source('components/EventFieldPage.tsx');
  const workspace = source('components/EnvironmentPage.tsx');
  for (const page of [event, workspace]) {
    assert.match(page, /if \(event === 'SIGNED_OUT'\) \{\s*clearLastFieldLocation\(\)/);
  }
  const signOut = between(workspace, 'async function signOut()', 'function editTeamCreate(');
  assert.match(signOut, /await client.auth.signOut\([\s\S]*if \(!signOutError\) clearLastFieldLocation\(\)/);
  assert.match(event, /if \(resumedUserId\) identity.observe\(resumedUserId\)/);
  assert.match(between(event, 'function accountChanged()', 'client.auth.onAuthStateChange'), /clearFieldOfflineReadCache\(\)/);
  const auth = between(event, 'if (!retryable) {', 'needsLogin: true');
  assert.match(auth, /markFieldLocationInactive\(\{ projectRef \}\)/);
  assert.match(auth, /clearFieldOfflineReadCache\(\)/);
  assert.match(event, /if \(accessDenied\) \{[^]*?purgeEventFieldOfflineCaches\(readCacheScope\)/);
  assert.match(event, /if \(!userId \|\| isAccessLost \|\| !currentLoaded\) return;\s*if \(liveAccessLost.current\) return;\s*saveLastFieldLocation\(\{ projectRef, userId, teamId, eventId, mapId \}\)/);
  assert.match(event, /<FieldPriorityDisplayShell[\s\S]*initialProgress=\{initialProgress\}/);
  assert.match(event, /<LiveFieldPage[^>]*\{\.\.\.liveProps\}/);
  const live = source('components/LiveFieldPage.tsx');
  const lost = between(live, 'const handleAccessLost = useCallback(', 'const boothQueue =');
  assert.match(lost, /liveAccessLost.current = true[\s\S]*purgeEventFieldOfflineCaches[\s\S]*setAccessLost\(true\)/);
  const resumeProgress = source('components/live-field/fieldResumeProgress.ts');
  const persist = resumeProgress.slice(resumeProgress.indexOf('export function useFieldProgress('));
  assert.match(persist, /if \(accessLost\) return;[\s\S]*liveAccessLost.current\) return;[\s\S]*saveLastFieldLocation\(/);
  assert.match(persist, /activeInField: true[\s\S]*selectedDay[\s\S]*dayWithoutMap[\s\S]*tab, deferredListId, liveRouteId/);
});

test('field initialization respects explicit reminders, hidden tabs and days without a map', () => {
  const state = source('components/live-field/fieldPageState.tsx');
  const init = between(state, 'const [tab, setTab]', 'const deferred =');
  assert.match(init, /location.view === 'chat'[\s\S]*location.view === 'deferred'[\s\S]*resolveVisibleFieldTab\(preferences.nav, initialProgress.tab\)/);
  assert.match(init, /initialProgress\?\.dayWithoutMap \|\| undefined/);
  assert.match(init, /!preferences.deferral.enabled[\s\S]*location.view === 'deferred'[\s\S]*initialProgress\?\.deferredListId !== undefined \? initialProgress.deferredListId : saved.deferralListId/);
  const nav = source('components/live-field/fieldNavigation.tsx');
  const reset = between(nav, 'const previousLocation = useRef(location)', 'setReminderRoom(undefined)');
  assert.match(reset, /if \(previous.mapId !== mapId[\s\S]*previous.view !== location.view[\s\S]*\{\s*setDayWithoutMap\(undefined\)/);
  const resumeProgress = source('components/live-field/fieldResumeProgress.ts');
  assert.match(resumeProgress, /if \(!mapsLoaded\) return;[\s\S]*if \(dayWithoutMap\) \{[\s\S]*maps\.find\(map => map\.event_day === savedDayWithoutMap\)[\s\S]*onMapChange\(published\.id\)[\s\S]*setDayWithoutMap\(undefined\)[\s\S]*if \(!savedDay \|\| mapsById\.has\(mapId\)\) return;[\s\S]*maps\.find\(map => map\.event_day === savedDay\)[\s\S]*onMapChange\(replacement\.id\)[\s\S]*setDayWithoutMap\(savedDay\)/);
});

test('live route restore stays pending through loading, respects manual actions and consumes a match only once', () => {
  const resumeProgress = source('components/live-field/fieldResumeProgress.ts');
  const restore = between(resumeProgress, 'export function useInitialLiveRoute(', 'export function useFieldProgress(');
  assert.match(restore, /initialProgress\?\.liveRouteId/);
  assert.match(restore, /accessLost \|\| dayWithoutMap[\s\S]*pending\?\.mapId !== mapId \|\| routeVisitState \|\| loadingRoute \|\| routeDraftState/);
  assert.match(restore, /mapsLoaded && \(!useCloudRoutes[\s\S]*!cloudRoutes\.loading/);
  assert.match(restore, /const blockedByWrite = busy \|\| batchBusy;\s*const uiOccupied = sheetStack\.length > 0 \|\| mapSearch;/);
  assert.match(restore, /attempted\.current \|\| \(!cancelled && \(!routesLoaded \|\| blockedByWrite\)\)[\s\S]*attempted\.current = true;\s*setPending\(null\);\s*if \(cancelled\) return;/);
  assert.match(restore, /availableRoutes\.find\(item => item\.id === pending\.id\)[\s\S]*!dayMapIds\.has\(matched\.mapId\) \|\| !matched\.stops\.length/);
  assert.match(restore, /if \(!uiOccupied &&[\s\S]*startRoute\(matched, 'live'\)[\s\S]*matched\.mapId === mapId[\s\S]*firstLiveRouteIndex\([\s\S]*setRouteVisit\(\{ route: matched, mode: 'live', index \}\)/);
  assert.match(resumeProgress, /routeVisit\?\.mode === 'live' \? routeVisit\.route\.id : loadingRoute\?\.id \?\? pendingInitialLiveRouteId/);
  const live = source('components/LiveFieldPage.tsx');
  assert.match(live, /const pendingInitialLiveRouteId = useInitialLiveRoute\([\s\S]*useFieldProgress\([\s\S]*pendingInitialLiveRouteId\)/);
});

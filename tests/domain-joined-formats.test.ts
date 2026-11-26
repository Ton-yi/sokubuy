import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateBoothUnits } from '../src/domain/booths.ts';
import type { EventMapSnapshot, NumberingRule } from '../src/domain/types.ts';
import { createFieldChatBoothIndex, filterFieldChatBooths, findFieldChatBoothQuery, splitFieldChatBoothText, type FieldChatBooth } from '../src/lib/field-chat-booths.ts';
import { fieldJoinedBooths } from '../src/lib/field-joined-booths.ts';
import { splitTaskEntryBoothInput, taskEntryBoothCandidates } from '../src/lib/task-entry-booth.ts';
import type { TaskEntryBooth } from '../src/lib/task-entry.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadFieldChatBoothCatalog } from '../src/lib/field-chat-booth-catalog.ts';

const increment = { format: 'hyphenated', numberWidth: 2, splitNumbering: 'increment' } as const;
const suffix = { format: 'hyphenated', numberWidth: 2 } as const;
const geometry = { x: 0.25, y: 0.125, width: 0.25, height: 0.5 };
const pairs = (prefix: string, numbering: NumberingRule = increment, number = 1) => generateBoothUnits([
  { id: 'table', number, prefix, split: 'double', splitDirection: 'vertical', splitReversed: true, geometry },
], numbering);

test('all explicit and concatenated task-entry formats return the same ordered physical pair', () => {
  for (const p of ['A', 'AB', 'あ', 'ア', '東', '𠀀', '神', '가', 'ㄱ', '東가A']) {
    const [left, right] = pairs(p);
    const aliases = [`${p}01${p}02`, `${p}-01${p}-02`, `${p}0102`, `${p}-0102`];
    for (const separator of ['+', '.', '·', '・', '/', '-', '＋', '．', '－']) {
      aliases.push(`${p}01${separator}${p}02`, `${p}-01${separator}02`, `${p}02${separator}${p}01`);
    }
    for (const alias of aliases) {
      assert.deepEqual(taskEntryBoothCandidates([right, left], alias, increment), {
        joinedRequested: true, suggestions: [], joined: { left, right, code: p + '-01·02' },
      }, alias);
      assert.deepEqual(splitTaskEntryBoothInput(alias + '　青空 工房'), {
        code: alias, suffix: '　青空 工房', boothName: '青空 工房',
      });
    }
    const [a, b] = pairs(p, suffix);
    for (const alias of [p + '01ab', p + '-01ab']) {
      assert.deepEqual(taskEntryBoothCandidates([b, a], alias).joined, { left: a, right: b, code: p + '-01ab' });
    }
  }
  assert.equal(taskEntryBoothCandidates(pairs('가'), '가０１．가０２').joined?.code, '가-01·02');
  assert.equal(taskEntryBoothCandidates(pairs('ㄱ'), 'ﾡ０１＋０２').joined?.code, 'ㄱ-01·02');
  assert.equal(taskEntryBoothCandidates(pairs('神'), '神01+02').joined, undefined);
  assert.equal(splitTaskEntryBoothInput('가0102 별빛').boothName, '별빛');
  assert.deepEqual(splitTaskEntryBoothInput('東01 ＋ 東02 星屑堂'), {
    code: '東01 ＋ 東02', suffix: ' 星屑堂', boothName: '星屑堂',
  });
});

test('pair recognition checks both physical units, safe numbers, case and canonical concatenation width', () => {
  const [a, b] = pairs('A');
  const standalone: TaskEntryBooth = { ...a, id: 'single', cellId: 'other', number: 102, code: 'A-0102' };
  const otherSuffixes = pairs('A', suffix, 102);
  for (const query of ['A0102', 'A-0102']) {
    assert.deepEqual(taskEntryBoothCandidates([a, b, standalone], query, increment), { match: standalone, suggestions: [standalone] });
    assert.equal(taskEntryBoothCandidates([a, b], query, increment).joined?.code, 'A-01·02');
    assert.equal(taskEntryBoothCandidates([a, b, ...otherSuffixes], query, increment).joined?.code, 'A-01·02');
    assert.equal(taskEntryBoothCandidates([a, { ...b, cellId: 'other' }], query, increment).joined, undefined);
  }
  for (const invalid of [[a], [a, { ...b, cellId: 'other' }], [a, { ...b, id: a.id }],
    [a, { ...b, suffix: 'b' }], [a, { ...b, prefix: 'a' }], [a, { ...b, number: 3 }]]) {
    assert.deepEqual(taskEntryBoothCandidates(invalid, 'A01+02'), { joinedRequested: true, suggestions: [] });
  }
  for (const code of ['A001002', 'A00102', 'A0103', 'A01+a02', 'A9007199254740991+9007199254740992']) {
    assert.equal(taskEntryBoothCandidates([a, b], code, increment).joined, undefined);
  }
  const width3 = { ...increment, format: 'compact', numberWidth: 3 } as const;
  assert.equal(taskEntryBoothCandidates(pairs('A', width3), 'A001002', width3).joined?.code, 'A001·002');
  assert.equal(taskEntryBoothCandidates(pairs('A', width3), 'A001002').joined?.code, 'A001·002');
  for (const [start, query, expected] of [[9, 'A0910', 'A-09·10'], [10, 'A1011', 'A-10·11'], [100, 'A100101', 'A-100·101']] as const) {
    assert.equal(taskEntryBoothCandidates(pairs('A', increment, start), query, increment).joined?.code, expected);
  }
});

test('concatenated width rollovers match in either order and defer to an existing single', () => {
  for (const [width, first, forward, backward] of [[2, 99, 'A99100', 'A10099'], [1, 9, 'A910', 'A109']] as const) {
    const rules = { ...increment, numberWidth: width };
    const [left, right] = pairs('A', rules, first);
    for (const code of [forward, backward]) {
      assert.deepEqual(taskEntryBoothCandidates([right, left], code, rules).joined, { left, right, code: left.code + '·' + right.number });
      assert.equal(taskEntryBoothCandidates([left, { ...right, cellId: 'other' }], code, rules).joined, undefined);
    }
    const single = { ...left, id: 'single', cellId: 'other', number: Number(forward.slice(1)), code: 'A-' + forward.slice(1) };
    assert.deepEqual(taskEntryBoothCandidates([right, left, single], forward, rules), { match: single, suggestions: [single] });
  }
  const [left, right] = pairs('A');
  const single = { ...left, id: 'other', number: 10002, code: 'A-10002' };
  const invalid = taskEntryBoothCandidates([left, right, single], 'A-00010002', increment);
  assert.equal(invalid.match, undefined);
  assert.equal(invalid.joined, undefined);
});

test('chat catalog accepts a long joined display but enforces the display and physical alias limits', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const prefix = 'X'.repeat(75);
  const single = { mapId: id, code: prefix + '-0001', hallName: 'East', eventDay: null };
  const joined = { ...single, code: single.code + '·0002', aliases: [single.code, prefix + '-0002'] };
  function load(booths: unknown[]) {
    const client = {
      auth: { getSession: async () => ({ data: { session: { user: { id }, access_token: 'test' } } }) },
      rpc: () => ({ setHeader: () => ({ abortSignal: async () => ({ data: { booths, next: null } }) }) }),
    } as unknown as SupabaseClient;
    return loadFieldChatBoothCatalog(client, { teamId: id, eventId: id, userId: id }, new AbortController().signal);
  }
  assert.equal(joined.code.length, 85);
  assert.deepEqual(await load([single, joined]), [single, joined]);
  for (const invalid of [{ ...single, code: joined.code }, { ...joined, code: 'X'.repeat(101) },
    { ...joined, aliases: [joined.code, single.code] }, { ...joined, aliases: [single.code] }]) {
    await assert.rejects(load([single, invalid]), /展位清单/);
  }
});

test('field joined booths retain the full physical area and distinguish suffix and increment pairs', () => {
  for (const [p, rule, n, code] of [
    ['T', suffix, 2, 'T-02ab'], ['A', increment, 1, 'A-01·02'], ['東', increment, 1, '東-01·02'],
    ['가', { ...increment, format: 'compact' }, 9, '가09·10'],
  ] as const) {
    const units = pairs(p, rule, n);
    const map: EventMapSnapshot = {
      id: 'map', name: 'Map', eventId: 'event', hallId: 'hall', templateId: 'template', templateVersionId: 'version',
      createdAt: '2026-11-26T00:00:00Z', numbering: rule, units,
    };
    const [a, b] = units;
    const row = { eventMapId: map.id, eventBoothId: 'pair', boothCode: code, joinedBoothIds: [a.id, b.id] as [string, string] };
    assert.deepEqual(fieldJoinedBooths(map, [row]).get(code), { id: 'pair', code, halves: [a, b], area: geometry });
    assert.equal(fieldJoinedBooths(map, [{ ...row, joinedBoothIds: [b.id, a.id] }]).size, 0);
    assert.equal(fieldJoinedBooths(map, [{ ...row, boothCode: a.code }]).size, 0);
    assert.equal(fieldJoinedBooths({ ...map, units: [a, { ...b, cellId: 'other' }] }, [row]).size, 0);
  }
});

test('chat recognizes Han and Hangul singles and increment codes in prose and in the @@ picker', () => {
  const spellings = [
    ['A-01·02', 'Ａ－０１・０２'], ['東01·02', '東０１·０２'], ['가01·02', '가０１・０２'],
    ['ㄱ-01', 'ﾡ－０１'], ['𠀀-01', '𠀀０１'], ['神-01', '神０１'], ['神-01', '神０１'],
  ] as const;
  const booths: FieldChatBooth[] = spellings.map(([code]) => ({ code, hallName: 'hall', mapId: 'map', eventDay: null, status: 'pending' }));
  const index = createFieldChatBoothIndex(booths);
  for (const [i, [, alias]] of spellings.entries()) {
    for (const raw of [alias, '@@' + alias]) {
      assert.deepEqual(splitFieldChatBoothText('去' + raw + '。', index), [
        { kind: 'text', text: '去' }, { kind: 'booth', text: alias, booth: booths[i] }, { kind: 'text', text: '。' },
      ]);
    }
    const input = '@@' + alias;
    const query = findFieldChatBoothQuery(input, input.length);
    assert.equal(query?.text, alias);
    assert.deepEqual(filterFieldChatBooths(index, query!.text), [booths[i]]);
  }
});

test('chat links the longest known booth after mixed Latin and CJK prose', () => {
  const booths: FieldChatBooth[] = ['A-01', '東-01', '東-01·02', '가-01·02', 'ならA-01'].map(code => ({
    code, hallName: 'hall', mapId: 'map', eventDay: null, status: 'pending',
  }));
  const index = createFieldChatBoothIndex(booths);
  for (const [prose, code, booth] of [
    ['OK去', 'A01', booths[0]], ['去', '東01', booths[1]], ['OK去', '東01·02', booths[2]],
    ['OK', '가01·02', booths[3]], ['OK次', 'ならA01', booths[4]],
    ['x'.repeat(250) + '去', 'A01', booths[0]], ['OK去'.repeat(150), '東01', booths[1]],
  ] as const) {
    assert.deepEqual(splitFieldChatBoothText(prose + code, index), [
      { kind: 'text', text: prose }, { kind: 'booth', text: code, booth },
    ]);
  }
  for (const raw of ['fooA01', '去fooA01', '@@OK去A01', 'OK去A01@example.com', 'https://example.com/OK去A01']) {
    assert.deepEqual(splitFieldChatBoothText(raw, index), [{ kind: 'text', text: raw }]);
  }
  const mixed = { ...booths[0], code: 'OK去A-01' };
  const raw = 'OK去A01';
  assert.deepEqual(splitFieldChatBoothText(raw, createFieldChatBoothIndex([...booths, mixed])), [
    { kind: 'booth', text: raw, booth: mixed },
  ]);
  const ambiguous = createFieldChatBoothIndex([...booths, mixed, { ...mixed, mapId: 'other' }]);
  assert.deepEqual(splitFieldChatBoothText(raw, ambiguous), [{ kind: 'text', text: raw }]);
});

test('chat checks the neighbors of each booth after a number and intervening prose', () => {
  const booths: FieldChatBooth[] = ['A-01', 'B-02', '02'].map(code => ({
    code, hallName: 'hall', mapId: 'map', eventDay: null, status: 'pending',
  }));
  const index = createFieldChatBoothIndex(booths);
  assert.deepEqual(splitFieldChatBoothText('A-01去B-02', index), [
    { kind: 'booth', text: 'A-01', booth: booths[0] }, { kind: 'text', text: '去' },
    { kind: 'booth', text: 'B-02', booth: booths[1] },
  ]);
  for (const raw of ['fooA01', 'abcB-02', 'A-01B-02']) {
    assert.deepEqual(splitFieldChatBoothText(raw, index), [{ kind: 'text', text: raw }]);
  }
});

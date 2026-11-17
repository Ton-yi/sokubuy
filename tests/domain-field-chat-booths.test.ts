import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createFieldChatBoothIndex, editFieldChatBoothPicks, fieldChatBoothKey, fieldChatBoothPlainText, filterFieldChatBooths,
  findFieldChatBoothQuery, rebaseFieldChatBoothPicks, resolveFieldChatBooth, serializeFieldChatBoothBody,
  serializeFieldChatBoothReference, splitFieldChatBoothText, type FieldChatBooth,
} from '../src/lib/field-chat-booths.ts';

function booth(code: string, extra: Partial<FieldChatBooth> = {}): FieldChatBooth {
  return { code, mapId: 'east', eventDay: '2026-11-17', hallName: '東', status: 'empty', ...extra };
}

const east = booth('A-01', { status: 'pending' });
const west = booth('A-01', { mapId: 'west', hallName: '西', status: 'complete' });
const newer = booth('A01', { mapId: 'another-day', eventDay: '2026-11-18', hallName: '南' });

test('recognizes the double-at cursor range without changing member or email tokens', () => {
  assert.deepEqual(findFieldChatBoothQuery('先去，@@A-012 再回来', 9), { start: 3, end: 10, text: 'A-01' });
  assert.deepEqual(findFieldChatBoothQuery('＠@', 2), { start: 0, end: 2, text: '' });
  assert.deepEqual(findFieldChatBoothQuery('去@@F-01', 7), { start: 1, end: 7, text: 'F-01' });
  assert.deepEqual(findFieldChatBoothQuery('次の@@A', 5), { start: 2, end: 5, text: 'A' });
  assert.equal(findFieldChatBoothQuery('@A-01', 5), undefined);
  assert.equal(findFieldChatBoothQuery('name@@west', 10), undefined);
  assert.equal(findFieldChatBoothQuery('https://shop.test/@@west', 23), undefined);
  assert.equal(findFieldChatBoothQuery('@@@', 3), undefined);
  assert.equal(findFieldChatBoothQuery('@@A01。', 6), undefined);
});

test('looks up known empty and task booth codes, including formatted aliases', () => {
  const joined = booth('Q-25ab', { status: 'partial', aliases: ['Q-25a', 'Q-25b'] });
  const kana = booth('ア-05');
  const differentCase = booth('a-01', { status: 'unavailable' });
  const index = createFieldChatBoothIndex([east, joined, kana, differentCase]);
  const tokens = splitFieldChatBoothText('A1，@@Ｑ－２５ｂ と ｱ-05。 a-01、未知 @@B-08', index);
  assert.deepEqual(tokens, [
    { kind: 'booth', text: 'A1', booth: east },
    { kind: 'text', text: '，' },
    { kind: 'booth', text: 'Ｑ－２５ｂ', booth: joined },
    { kind: 'text', text: ' と ' },
    { kind: 'booth', text: 'ｱ-05', booth: kana },
    { kind: 'text', text: '。 ' },
    { kind: 'booth', text: 'a-01', booth: differentCase },
    { kind: 'text', text: '、未知 @@B-08' },
  ]);
});

test('uses day scope before formatting and never guesses a duplicate hall in a message', () => {
  const index = createFieldChatBoothIndex([east, west, newer]);
  assert.equal(resolveFieldChatBooth(index, 'A01', { eventDay: east.eventDay }), undefined);
  assert.equal(resolveFieldChatBooth(index, 'A-01', { eventDay: newer.eventDay }), newer);
  assert.equal(resolveFieldChatBooth(index, 'A-01', { eventDay: east.eventDay, mapId: west.mapId }), west);
  assert.deepEqual(splitFieldChatBoothText('A-01', index, { eventDay: east.eventDay }), [{ kind: 'text', text: 'A-01' }]);
  assert.deepEqual(filterFieldChatBooths(index, 'A-01', { eventDay: east.eventDay, mapId: west.mapId }), [west, east, newer]);
  assert.deepEqual(filterFieldChatBooths(index, '西', {}, 1), [west]);
});

test('places task booths before empty booths before applying the picker limit', () => {
  const empty = booth('A-02');
  const task = booth('A-021', { status: 'unavailable' });
  const index = createFieldChatBoothIndex([empty, task, west, east]);
  assert.deepEqual(filterFieldChatBooths(index, '', { eventDay: east.eventDay, mapId: west.mapId }, 3), [west, east, task]);
  assert.deepEqual(filterFieldChatBooths(index, 'A-02'), [task, empty]);
  assert.equal(resolveFieldChatBooth(index, 'A-02'), empty);
});

test('does not link email addresses, URLs or longer identifiers', () => {
  const index = createFieldChatBoothIndex([east]);
  const body = 'some-A01@example.com https://event.test/A01?query=A01 www.event.test/A-01 id_A01_01 A-01ZZQ A010 @@@A01';
  assert.deepEqual(splitFieldChatBoothText(body, index), [{ kind: 'text', text: body }]);
});

test('recognizes a known numeric-only relocated booth without mistaking a date or amount', () => {
  const unmapped = booth('12', { mapId: null, groupId: 'manual', status: 'pending' });
  const index = createFieldChatBoothIndex([east, unmapped]);
  assert.deepEqual(splitFieldChatBoothText('去12，@@１２', index), [
    { kind: 'text', text: '去' }, { kind: 'booth', text: '12', booth: unmapped },
    { kind: 'text', text: '，' }, { kind: 'booth', text: '１２', booth: unmapped },
  ]);
  const body = '2026-12-23 12:12 ￥12 12円 12.50 12%';
  assert.deepEqual(splitFieldChatBoothText(body, index), [{ kind: 'text', text: body }]);
});

test('recognizes a Latin code next to prose while preserving real mixed-language booth prefixes', () => {
  const plain = createFieldChatBoothIndex([east]);
  assert.deepEqual(splitFieldChatBoothText('次ならA-01へ', plain), [
    { kind: 'text', text: '次なら' }, { kind: 'booth', text: 'A-01', booth: east }, { kind: 'text', text: 'へ' },
  ]);
  assert.deepEqual(splitFieldChatBoothText('@@ならA-01', plain), [{ kind: 'text', text: '@@ならA-01' }]);
  const mixed = booth('ならA-01');
  assert.deepEqual(splitFieldChatBoothText('次ならA-01へ', createFieldChatBoothIndex([east, mixed])), [
    { kind: 'text', text: '次' }, { kind: 'booth', text: 'ならA-01', booth: mixed }, { kind: 'text', text: 'へ' },
  ]);
});

test('stores an explicit map or grouped booth independent of reader defaults and hides inaccessible locators', () => {
  const unknownLocation = booth('M-05', { mapId: null, groupId: '2030-11-17|東(1)|M-05', status: 'pending' });
  const index = createFieldChatBoothIndex([east, west, unknownLocation]);
  const stored = '先去 ' + serializeFieldChatBoothReference(west) + ' 再看 ' + serializeFieldChatBoothReference(unknownLocation);
  assert.deepEqual(splitFieldChatBoothText(stored, index, { mapId: east.mapId }), [
    { kind: 'text', text: '先去 ' }, { kind: 'booth', text: 'A-01', booth: west },
    { kind: 'text', text: ' 再看 ' }, { kind: 'booth', text: 'M-05', booth: unknownLocation },
  ]);
  assert.deepEqual(splitFieldChatBoothText(stored, createFieldChatBoothIndex([east])), [
    { kind: 'text', text: '先去 A-01 再看 M-05' },
  ]);
  assert.equal(fieldChatBoothPlainText(stored), '先去 A-01 再看 M-05');
  assert.equal(fieldChatBoothKey(east), fieldChatBoothKey({ ...east, groupId: 'room-group' }));
  assert.notEqual(fieldChatBoothKey(east), fieldChatBoothKey(west));
});

test('keeps selected booth references during surrounding edits and drops overwritten tokens', () => {
  const text = 'A-01 和 A-01';
  const picks = [{ start: 0, end: 4, booth: east }, { start: 7, end: 11, booth: west }];
  const moved = editFieldChatBoothPicks(picks, text, '去 ' + text);
  assert.deepEqual(moved.map(({ start, end }) => [start, end]), [[2, 6], [9, 13]]);
  assert.equal(serializeFieldChatBoothBody('去 ' + text, moved),
    '去 ' + serializeFieldChatBoothReference(east) + ' 和 ' + serializeFieldChatBoothReference(west));
  const edited = rebaseFieldChatBoothPicks(moved, 11, 12, 1);
  assert.deepEqual(edited.map(pick => pick.booth), [east]);
  assert.equal(serializeFieldChatBoothBody('去 A-010 和 A-01', moved), '去 A-010 和 A-01');
});

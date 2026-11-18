import test from 'node:test';
import assert from 'node:assert/strict';
import { fieldChatHallContent, findFieldChatMentions } from '../src/lib/field-chat-hall-mentions.ts';

const west = { mapId: 'map-west', hallId: 'west', hallName: '西館', boothId: null, boothNumber: null };
const venues = new Map([['west', '東京'], ['west2', '大阪']]);
const ref = { label: '西館', target: west };
const text = (value: string) => ({ kind: 'text', text: value });
const hall = (reference: { label: string; target?: typeof west }) => ({ kind: 'hall', reference });

test('a hall mark, persisted mention, and body token display once as an inline map target', () => {
  const message = { body: '集合\n@西館 快到这里', marks: [west], mentionLabels: ['林', '西館'], hallMentionLabels: ['西館'] };
  const expected = { pieces: [text('集合\n'), hall(ref), text(' 快到这里')], tags: ['林'], leading: [] };
  assert.deepEqual(fieldChatHallContent(message, venues), expected);
  assert.deepEqual(fieldChatHallContent({ ...message, hallMentionLabels: undefined }, venues), expected);
  assert.deepEqual(fieldChatHallContent({ ...message, body: '', mentionLabels: [], hallMentionLabels: [] }, venues),
    { pieces: [], tags: [], leading: [ref] });
});

test('an original recipient label survives a rename or unavailable map without acquiring navigation', () => {
  const message = { body: '@旧展厅（东京） 请确认', mentionLabels: ['旧展厅'], hallMentionLabels: ['旧展厅'] };
  const historical = { label: '旧展厅', target: undefined };
  assert.deepEqual(fieldChatHallContent(message, new Map()), {
    pieces: [hall(historical), text(' 请确认')], tags: [], leading: [],
  });
  assert.deepEqual(fieldChatHallContent({ ...message, body: '请确认' }, new Map()), {
    pieces: [text('请确认')], tags: [], leading: [historical],
  });
  assert.deepEqual(fieldChatHallContent({ ...message, hallMentionLabels: [] }, new Map()), {
    pieces: [text(message.body)], tags: ['旧展厅'], leading: [],
  });
});

test('typed hall labels do not remove the same-named person or conflate identically named halls', () => {
  const message = { body: '@西館 @西館（東京）', marks: [west], mentionLabels: ['西館', '西館'], hallMentionLabels: ['西館'] };
  assert.deepEqual(fieldChatHallContent(message, venues), { pieces: [text('@西館 '), hall(ref)], tags: ['西館'], leading: [] });
  const second = { ...west, hallId: 'west2', mapId: 'map2' };
  const labels = ['西館（大阪）', '西館（東京）'];
  const result = fieldChatHallContent({ ...message, body: '@西館（東京） / @西館（大阪）', marks: [west, second],
    mentionLabels: labels, hallMentionLabels: labels }, venues);
  assert.deepEqual(result.pieces, [hall({ label: labels[1], target: west }), text(' / '), hall({ label: labels[0], target: second })]);
  assert.deepEqual(result.leading, []);
});

test('composer and body matching respect selected labels, punctuation, longer names and booth/URL boundaries', () => {
  const body = 'foo@东1 @@东1 https://x.test/@东1 @东1234\n@东123，@东1\n@东1! @Big Hall';
  assert.deepEqual(findFieldChatMentions(body, ['东1', '东123', 'Big Hall']).map(r => body.slice(r.start, r.end)), ['@东123', '@东1', '@东1', '@Big Hall']);
});

test('CJK punctuation can surround single or successive mentions while URLs, emails and booth references remain intact', () => {
  const body = '请到（@东一厅）集合。@东一厅，@西三厅！「＠东一厅」 https://x.test/(@东一厅) a.b@example.jp @@东一厅';
  assert.deepEqual(findFieldChatMentions(body, ['东一厅', '西三厅', 'example']).map(range => range.label), ['东一厅', '东一厅', '西三厅', '东一厅']);
});

test('an old qualified label can locate a unique authorized hall after its venue changes name', () => {
  const label = '西館（旧会場）';
  const message = { body: `@${label} 注意`, marks: [west], mentionLabels: [label], hallMentionLabels: [label] };
  assert.deepEqual(fieldChatHallContent(message, venues), { pieces: [hall({ label, target: west }), text(' 注意')], tags: [], leading: [] });
});

test('two ambiguous historical labels are preserved once each without guessing a destination', () => {
  const labels = ['西館（旧会場一）', '西館（旧会場二）'];
  const second = { ...west, hallId: 'west2', mapId: 'map2' };
  const message = { body: labels.map(name => '@' + name).join('、'), marks: [west, second], mentionLabels: labels, hallMentionLabels: labels };
  const shown = fieldChatHallContent(message, venues);
  assert.deepEqual(shown.leading, []);
  assert.deepEqual(shown.pieces, [hall({ label: labels[0], target: undefined }), text('、'), hall({ label: labels[1], target: undefined })]);
});

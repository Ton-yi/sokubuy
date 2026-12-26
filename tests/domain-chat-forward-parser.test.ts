import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChatForward, readChatExport } from '../src/lib/chat-forward-parser.ts';

test('QQ logs preserve each sender and multiline order without roles or account numbers', () => {
  const parsed = parseChatForward([
    '消息分组：我的好友',
    '消息对象：冬展',
    '=====================',
    '2026-12-26 09:18:11 【群主】阿晴(12345678)',
    'B-41 新刊 ×2',
    'https://x.com/circle/status/123',
    '【管理员】小明（345678） 2026/12/26 9:20',
    'B-27 徽章 3 个',
    '小明撤回了一条消息',
  ].join('\r\n'));
  assert.equal(parsed.recognized, true);
  assert.deepEqual(parsed.messages, [
    { sender: '阿晴', text: 'B-41 新刊 ×2\nhttps://x.com/circle/status/123' },
    { sender: '小明', text: 'B-27 徽章 3 个' },
  ]);
  assert.equal(parsed.text, '阿晴：B-41 新刊 ×2\nhttps://x.com/circle/status/123\n小明：B-27 徽章 3 个');
});

test('WeChat merged messages retain labels inside an order and discard system noise', () => {
  const parsed = parseChatForward([
    '山田 和 Alice 的聊天记录', '昨天 12:04', '山田：', '摊位：東Ａ12a', '数量：2', '[图片]',
    'Alice: C-05 新刊 1 件', '系统消息：你已加入群聊', 'https://example.org/books?id=1',
  ].join('\n'));
  assert.deepEqual(parsed.messages, [
    { sender: '山田', text: '摊位：東Ａ12a\n数量：2' },
    { sender: 'Alice', text: 'C-05 新刊 1 件\nhttps://example.org/books?id=1' },
  ]);
});

test('bracketed times and name-first records are recognized without a title', () => {
  assert.equal(parseChatForward('[09:23] 小王: 東A-12 新刊 1\n小周 09:32:45\nB-18 セット ×3').text,
    '小王：東A-12 新刊 1\n小周：B-18 セット ×3');
});

test('day separators, separate timestamp lines and inline orders retain the right speaker', () => {
  const parsed = parseChatForward([
    '————— 2026-12-25 —————', '2026-12-25 14:03:02', '小王：B-12 新刊',
    '小周 14:05 C-12 画集 ×2', '小晴 14:07', 'D-01 立牌 x3',
  ].join('\n'));
  assert.equal(parsed.recognized, true);
  assert.deepEqual(parsed.messages, [
    { sender: '小王', text: 'B-12 新刊' },
    { sender: '小周', text: 'C-12 画集 ×2' },
    { sender: '小晴', text: 'D-01 立牌 x3' },
  ]);
});

test('untitled QQ role and numeric id are enough to recognize a pasted chat', () => {
  assert.equal(parseChatForward('【群主】小美(1234567)：B-41 标准版\n【管理员】Alice(3456789)：東B-20 新刊').text,
    '小美：B-41 标准版\nAlice：東B-20 新刊');
});

test('regular prompts, lists and schedule times do not trigger chat rewriting', () => {
  for (const prompt of [
    '  请问 09:00 怎么入场？  ', '时间：12:30\n摊位：B-41\n链接：https://x.com/artist',
    '09:00 入场\n10:20 签名', '中文：请翻译\nEnglish: Hello!', 'https://example.org/path?a=1&b=2',
    '把截止时间改成 12:30', '明天 10:30 签名开始了吗？', '帮我安排日程\n10:20 到场\n11:00 出发',
  ]) {
    const parsed = parseChatForward(prompt);
    assert.equal(parsed.recognized, false);
    assert.equal(parsed.text, prompt);
  }
});

test('JSON nested messages keep only order text, sender and text segments', () => {
  const input = {
    data: { messages: [
      { sender: { nickname: '小周' }, message: [{ type: 'text', data: { text: 'C-10 新刊×2' } }] },
      { nickname: '系统', type: 'system', content: '加群通知' },
      { groupNickname: 'Alice', sender: '10123456', content: 'D-33 #2 https://example.org/2', timestamp: 12 },
    ] }, other: 'unrelated',
  };
  assert.equal(parseChatForward(JSON.stringify(input), 'json').text,
    '小周：C-10 新刊×2\nAlice：D-33 #2 https://example.org/2');
});

test('HTML imports discard non-message markup, decode entities and retain source links as text', () => {
  const html = '<head><title>messages</title><style>body {}</style></head>'
    + '<script>window.alert("ignore")</script><p>【微信合并转发】</p>'
    + '<div>小王：西A-20 新刊 &amp; 特典 &#215;2<br>'
    + '<a href="https://example.org/1?a=1&amp;b=2">品书</a></div>'
    + '<img src="https://example.org/no"><div>Alice: 西B-02 徽章 ×3</div>';
  assert.equal(parseChatForward(html, 'html').text,
    '小王：西A-20 新刊 & 特典 ×2\n品书 https://example.org/1?a=1&b=2\nAlice：西B-02 徽章 ×3');
});

test('export files report invalid formats and limits rather than truncating orders', async () => {
  await assert.rejects(readChatExport(new File(['{'], 'chat.json')), /INVALID_FORMAT/);
  await assert.rejects(readChatExport(new File(['{"metadata":"not a chat"}'], 'chat.json')), /EMPTY_CHAT/);
  await assert.rejects(readChatExport(new File(['text'], 'chat.pdf')), /INVALID_FORMAT/);
  await assert.rejects(readChatExport(new File(['\0binary'], 'chat.txt')), /INVALID_FORMAT/);
  await assert.rejects(readChatExport(new File([' '.repeat(1_048_577)], 'chat.txt')), /FILE_TOO_LARGE/);
  const file = new File(['\uFEFF【合并转发】\n小王：B-41 新刊 ×2'], '微信.TXT');
  assert.equal(await readChatExport(file), '小王：B-41 新刊 ×2');
});

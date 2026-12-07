import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  parseSafeMarkdown,
  sanitizeMarkdownUrl,
  type SafeMarkdownBlock,
  type SafeMarkdownInline,
} from '../src/lib/safe-markdown.ts';

type AnyNode = SafeMarkdownBlock | SafeMarkdownInline;

function walk(nodes: readonly AnyNode[], visit: (node: AnyNode) => void): void {
  for (const node of nodes) {
    visit(node);
    if ('children' in node) walk(node.children as AnyNode[], visit);
    if (node.type === 'list') {
      for (const item of node.items) walk(item, visit);
    }
  }
}

function countType(nodes: readonly AnyNode[], type: string): number {
  let count = 0;
  walk(nodes, node => {
    if (node.type === type) count += 1;
  });
  return count;
}

function paragraph(source: string): SafeMarkdownInline[] {
  const blocks = parseSafeMarkdown(source);
  assert.equal(blocks.length, 1, `expected a single block for ${JSON.stringify(source)}`);
  const [block] = blocks;
  assert.ok(block && block.type === 'paragraph', `expected paragraph for ${JSON.stringify(source)}`);
  return block.children;
}

const text = (value: string): SafeMarkdownInline => ({ type: 'text', value });
const link = (href: string, value: string): SafeMarkdownInline => ({ type: 'link', href, children: [text(value)] });

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

test('empty or whitespace-only input yields no blocks', () => {
  assert.deepEqual(parseSafeMarkdown(''), []);
  assert.deepEqual(parseSafeMarkdown('  \n\t \n'), []);
});

test('headings h1-h6 are parsed, closing hashes stripped', () => {
  const blocks = parseSafeMarkdown('# 一级\n## 二级\n### 三级\n#### 四级\n##### 五级\n###### 六级');
  assert.deepEqual(
    blocks.map(block => (block.type === 'heading' ? block.level : 0)),
    [1, 2, 3, 4, 5, 6],
  );
  assert.deepEqual(blocks[0], { type: 'heading', level: 1, children: [text('一级')] });
  assert.deepEqual(parseSafeMarkdown('## 标题 ##'), [{ type: 'heading', level: 2, children: [text('标题')] }]);
  assert.deepEqual(parseSafeMarkdown('## **重点** 通知'), [
    { type: 'heading', level: 2, children: [{ type: 'strong', children: [text('重点')] }, text(' 通知')] },
  ]);
});

test('#hashtag without a space and seven hashes stay paragraph text', () => {
  assert.deepEqual(paragraph('#hashtag 内容'), [text('#hashtag 内容')]);
  assert.deepEqual(paragraph('####### 七'), [text('####### 七')]);
});

test('paragraph soft line breaks become break nodes (CJK friendly)', () => {
  assert.deepEqual(paragraph('今天第一场\n下午两点集合'), [text('今天第一场'), { type: 'break' }, text('下午两点集合')]);
  assert.deepEqual(paragraph('a\r\nb\rc'), [text('a'), { type: 'break' }, text('b'), { type: 'break' }, text('c')]);
  const blocks = parseSafeMarkdown('第一段\n\n第二段');
  assert.deepEqual(blocks, [
    { type: 'paragraph', children: [text('第一段')] },
    { type: 'paragraph', children: [text('第二段')] },
  ]);
});

test('bold, italic, bold+italic and strikethrough', () => {
  assert.deepEqual(paragraph('**粗体** 与 __也是粗体__'), [
    { type: 'strong', children: [text('粗体')] },
    text(' 与 '),
    { type: 'strong', children: [text('也是粗体')] },
  ]);
  assert.deepEqual(paragraph('*斜体* 和 _斜体_'), [
    { type: 'em', children: [text('斜体')] },
    text(' 和 '),
    { type: 'em', children: [text('斜体')] },
  ]);
  assert.deepEqual(paragraph('***重要***'), [
    { type: 'em', children: [{ type: 'strong', children: [text('重要')] }] },
  ]);
  assert.deepEqual(paragraph('~~取消~~的场次'), [{ type: 'del', children: [text('取消')] }, text('的场次')]);
  assert.deepEqual(paragraph('这是**重点**内容'), [
    text('这是'),
    { type: 'strong', children: [text('重点')] },
    text('内容'),
  ]);
});

test('mid-word underscores, single tildes and escapes stay literal', () => {
  assert.deepEqual(paragraph('foo_bar_baz'), [text('foo_bar_baz')]);
  assert.deepEqual(paragraph('10:00~12:00'), [text('10:00~12:00')]);
  assert.deepEqual(paragraph('\\*不是斜体\\*'), [text('*不是斜体*')]);
  assert.deepEqual(paragraph('\\[a\\]\\(b\\) \\_c\\_ \\~\\~d\\~\\~ \\`e\\` \\\\'), [text('[a](b) _c_ ~~d~~ `e` \\')]);
  assert.deepEqual(paragraph('2 * 3 * 4'), [text('2 * 3 * 4')]);
});

test('unordered lists with -, * and + markers', () => {
  assert.deepEqual(parseSafeMarkdown('- 苹果\n* 香蕉\n+ 橙子'), [
    { type: 'list', ordered: false, items: [[text('苹果')], [text('香蕉')], [text('橙子')]] },
  ]);
  // 空行隔开的列表项仍属于同一列表
  assert.deepEqual(parseSafeMarkdown('- a\n\n- b'), [
    { type: 'list', ordered: false, items: [[text('a')], [text('b')]] },
  ]);
  // 缩进续行并入当前项
  assert.deepEqual(parseSafeMarkdown('- 第一项\n  补充说明\n- 第二项'), [
    {
      type: 'list',
      ordered: false,
      items: [[text('第一项'), { type: 'break' }, text('补充说明')], [text('第二项')]],
    },
  ]);
});

test('ordered lists keep custom start values', () => {
  assert.deepEqual(parseSafeMarkdown('1. 排队\n2. 购买'), [
    { type: 'list', ordered: true, items: [[text('排队')], [text('购买')]] },
  ]);
  assert.deepEqual(parseSafeMarkdown('3. 第三\n4. 第四'), [
    { type: 'list', ordered: true, start: 3, items: [[text('第三')], [text('第四')]] },
  ]);
});

test('lists interrupt paragraphs, except ordered lists not starting at 1', () => {
  assert.deepEqual(parseSafeMarkdown('购买清单：\n- A\n- B'), [
    { type: 'paragraph', children: [text('购买清单：')] },
    { type: 'list', ordered: false, items: [[text('A')], [text('B')]] },
  ]);
  assert.deepEqual(paragraph('说明\n3. 不打断'), [text('说明'), { type: 'break' }, text('3. 不打断')]);
});

test('multi-line blockquotes with nested formatting and nesting', () => {
  assert.deepEqual(parseSafeMarkdown('> 第一行\n> **重点**提醒'), [
    {
      type: 'blockquote',
      children: [
        {
          type: 'paragraph',
          children: [text('第一行'), { type: 'break' }, { type: 'strong', children: [text('重点')] }, text('提醒')],
        },
      ],
    },
  ]);
  assert.deepEqual(parseSafeMarkdown('> 外层\n>\n> > 内层'), [
    {
      type: 'blockquote',
      children: [
        { type: 'paragraph', children: [text('外层')] },
        { type: 'blockquote', children: [{ type: 'paragraph', children: [text('内层')] }] },
      ],
    },
  ]);
});

test('pathologically nested blockquotes are capped without throwing', () => {
  const blocks = parseSafeMarkdown(`${'>'.repeat(40)} 深`);
  let depth = 0;
  let current: SafeMarkdownBlock[] = blocks;
  while (current.length === 1) {
    const only = current[0];
    if (!only || only.type !== 'blockquote') break;
    depth += 1;
    current = only.children;
  }
  assert.ok(depth >= 1 && depth <= 6, `blockquote depth ${depth} should be capped at 6`);
  assert.ok(JSON.stringify(blocks).includes('深'));
});

test('inline code keeps emphasis markers and URLs literal', () => {
  assert.deepEqual(paragraph('`**not bold**` 与 `https://not-a-link.test`'), [
    { type: 'code', value: '**not bold**' },
    text(' 与 '),
    { type: 'code', value: 'https://not-a-link.test' },
  ]);
  assert.deepEqual(paragraph('``a ` b``'), [{ type: 'code', value: 'a ` b' }]);
  assert.deepEqual(paragraph('`<script>alert(1)</script>`'), [{ type: 'code', value: '<script>alert(1)</script>' }]);
  assert.deepEqual(paragraph('未闭合 `code'), [text('未闭合 `code')]);
});

test('fenced code blocks preserve raw code and HTML verbatim', () => {
  assert.deepEqual(parseSafeMarkdown('```ts\nconst a = 1;\n<script>alert(1)</script>\n**raw** https://x.test\n```'), [
    {
      type: 'code_block',
      language: 'ts',
      value: 'const a = 1;\n<script>alert(1)</script>\n**raw** https://x.test',
    },
  ]);
  assert.deepEqual(parseSafeMarkdown('~~~\nplain\n~~~'), [{ type: 'code_block', value: 'plain' }]);
  assert.deepEqual(parseSafeMarkdown('```\nunclosed\nline'), [{ type: 'code_block', value: 'unclosed\nline' }]);
  // 非法语言标识被丢弃
  assert.deepEqual(parseSafeMarkdown('```<img src=x>\ncode\n```'), [{ type: 'code_block', value: 'code' }]);
  assert.deepEqual(parseSafeMarkdown('```js onload="x"\ncode\n```'), [{ type: 'code_block', language: 'js', value: 'code' }]);
});

test('horizontal rules', () => {
  for (const rule of ['---', '***', '___', '- - -', '* * *', '_ _ _']) {
    assert.deepEqual(parseSafeMarkdown(rule), [{ type: 'hr' }], rule);
  }
  assert.deepEqual(parseSafeMarkdown('上\n\n---\n\n下'), [
    { type: 'paragraph', children: [text('上')] },
    { type: 'hr' },
    { type: 'paragraph', children: [text('下')] },
  ]);
});

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

test('explicit http(s) links', () => {
  assert.deepEqual(paragraph('[官网](https://example.com/path?a=1)'), [
    link('https://example.com/path?a=1', '官网'),
  ]);
  assert.deepEqual(paragraph('[旧站](http://example.com)'), [link('http://example.com/', '旧站')]);
  assert.deepEqual(paragraph('[维基](https://en.wikipedia.org/wiki/Foo_(bar))'), [
    link('https://en.wikipedia.org/wiki/Foo_(bar)', '维基'),
  ]);
  assert.deepEqual(paragraph('[a](<https://example.com/x>)'), [link('https://example.com/x', 'a')]);
  assert.deepEqual(paragraph('[a](https://example.com/ "标题")'), [link('https://example.com/', 'a')]);
  assert.deepEqual(paragraph('[**粗**](https://example.com/)'), [
    { type: 'link', href: 'https://example.com/', children: [{ type: 'strong', children: [text('粗')] }] },
  ]);
});

test('link labels never contain nested links or auto-links', () => {
  const children = paragraph('[https://a.example.com](https://b.example.com/)');
  assert.equal(countType(children, 'link'), 1);
  assert.deepEqual(children, [link('https://b.example.com/', 'https://a.example.com')]);
});

test('bare auto-links trim trailing CJK and ASCII punctuation', () => {
  assert.deepEqual(paragraph('详情见 https://example.com/a。'), [
    text('详情见 '),
    link('https://example.com/a', 'https://example.com/a'),
    text('。'),
  ]);
  assert.deepEqual(paragraph('https://example.com/b，下一句'), [
    link('https://example.com/b', 'https://example.com/b'),
    text('，下一句'),
  ]);
  assert.deepEqual(paragraph('（https://example.com/c）'), [
    text('（'),
    link('https://example.com/c', 'https://example.com/c'),
    text('）'),
  ]);
  assert.deepEqual(paragraph('see https://example.com/d.'), [
    text('see '),
    link('https://example.com/d', 'https://example.com/d'),
    text('.'),
  ]);
  assert.deepEqual(paragraph('a https://example.com/e, b'), [
    text('a '),
    link('https://example.com/e', 'https://example.com/e'),
    text(', b'),
  ]);
  assert.deepEqual(paragraph('(https://example.com/f)'), [
    text('('),
    link('https://example.com/f', 'https://example.com/f'),
    text(')'),
  ]);
  assert.deepEqual(paragraph('<https://example.com/g>'), [link('https://example.com/g', 'https://example.com/g')]);
  assert.deepEqual(paragraph('xhttps://example.com'), [text('xhttps://example.com')]);
});

test('auto-links keep balanced parentheses', () => {
  const url = 'https://en.wikipedia.org/wiki/Foo_(bar)';
  assert.deepEqual(paragraph(url), [link(url, url)]);
  assert.deepEqual(paragraph(`(见 ${url})`), [text('(见 '), link(url, url), text(')')]);
});

test('markdown images never produce image or link nodes', () => {
  for (const source of [
    '![追踪](https://evil.test/track.png)',
    '![x](data:image/svg+xml,...)',
    '![x](data:image/svg+xml,<svg onload=alert(1)>)',
    '![](javascript:alert(1))',
  ]) {
    const blocks = parseSafeMarkdown(source);
    assert.equal(countType(blocks, 'link'), 0, source);
    assert.equal(countType(blocks, 'image'), 0, source);
    assert.ok(!JSON.stringify(blocks).includes('"href"'), source);
  }
  assert.deepEqual(paragraph('![追踪](https://evil.test/track.png)'), [text('![追踪](https://evil.test/track.png)')]);
  assert.deepEqual(paragraph('前 ![a](https://evil.test/x.png) 后'), [text('前 ![a](https://evil.test/x.png) 后')]);
});

// ---------------------------------------------------------------------------
// XSS & protocol blocking
// ---------------------------------------------------------------------------

test('raw HTML stays inert text', () => {
  for (const payload of [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<svg onload=alert(1)>',
    '<svg/onload=alert(1)>',
    '<iframe src="javascript:alert(1)"></iframe>',
    '<a href="javascript:alert(1)">x</a>',
  ]) {
    const children = paragraph(payload);
    assert.deepEqual(children, [text(payload)], payload);
    assert.equal(countType(children, 'link'), 0, payload);
  }
});

const DANGEROUS_URLS = [
  'javascript:alert(1)',
  'JAVASCRIPT:alert(1)',
  'java\tscript:alert(1)',
  'java\nscript:alert(1)',
  'java\rscript:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  'vbscript:msgbox(1)',
  'file:///etc/passwd',
  'blob:https://example.com/123',
  'mailto:test@example.com',
  '//evil.com/x',
  '/relative/path',
  '&#106;avascript:alert(1)',
  '&#x6a;avascript:alert(1)',
  'java​script:alert(1)',
];

test('sanitizeMarkdownUrl rejects dangerous and non-http(s) URLs', () => {
  for (const url of DANGEROUS_URLS) {
    assert.equal(sanitizeMarkdownUrl(url), null, JSON.stringify(url));
  }
  for (const url of [
    '',
    '   ',
    './bar',
    'ftp://example.com',
    'http://',
    'https://example.com/a b',
    'java script:alert(1)',
    'https://exa\u0000mple.com',
    'https://example.com/﻿a',
    'https://exa‍mple.com',
  ]) {
    assert.equal(sanitizeMarkdownUrl(url), null, JSON.stringify(url));
  }
  assert.equal(sanitizeMarkdownUrl(42 as unknown as string), null);
});

test('sanitizeMarkdownUrl accepts and normalizes http(s) URLs', () => {
  assert.equal(sanitizeMarkdownUrl('https://example.com'), 'https://example.com/');
  assert.equal(sanitizeMarkdownUrl('http://example.com/a?b=1#c'), 'http://example.com/a?b=1#c');
  assert.equal(sanitizeMarkdownUrl('  HTTPS://Example.com/a  '), 'https://example.com/a');
});

test('dangerous URLs inside [label](url) never produce link nodes', () => {
  for (const url of DANGEROUS_URLS) {
    const source = `[click](${url})`;
    const blocks = parseSafeMarkdown(source);
    assert.equal(countType(blocks, 'link'), 0, JSON.stringify(source));
  }
  assert.deepEqual(paragraph('[click](javascript:alert(1))'), [text('click')]);
  assert.deepEqual(paragraph('前[**点我**](vbscript:msgbox(1))后'), [
    text('前'),
    { type: 'strong', children: [text('点我')] },
    text('后'),
  ]);
});

test('large adversarial inputs finish quickly', () => {
  const inputs = [
    '*a '.repeat(4000),
    '_a '.repeat(4000),
    '['.repeat(4000),
    '`a '.repeat(4000),
    '~~a '.repeat(3000),
    `${'*'.repeat(60)}x${'*'.repeat(60)}`,
    'https://example.com/'.repeat(500),
    '- a\n'.repeat(3000),
  ];
  const started = Date.now();
  for (const input of inputs) parseSafeMarkdown(input);
  assert.ok(Date.now() - started < 5000, 'parser should stay roughly linear');
});

// ---------------------------------------------------------------------------
// Static source guard
// ---------------------------------------------------------------------------

test('SafeMarkdown.tsx never injects raw HTML and hardens links', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(path.join(here, '..', 'src', 'components', 'SafeMarkdown.tsx'), 'utf8');
  assert.equal(source.split('dangerouslySetInnerHTML').length - 1, 0);
  assert.ok(source.includes('rel="noopener noreferrer"'));
  assert.ok(source.includes('target="_blank"'));
});

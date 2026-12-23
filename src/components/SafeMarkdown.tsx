import { useMemo, type ReactNode } from 'react';
import { Eye, Pencil } from 'lucide-react';
import {
  SAFE_MARKDOWN_SYNTAX_HINT,
  parseSafeMarkdown,
  type SafeMarkdownBlock,
  type SafeMarkdownInline,
} from '../lib/safe-markdown.ts';
import { SegmentedControl, SegmentedControlItem } from '../ui/index.ts';
import { useLocale } from '../i18n/index.ts';
import './safe-markdown.css';

/**
 * 安全 Markdown 渲染：只把受限 AST 转成 React 元素，文本全部交由 React 转义，
 * 不注入任何原始 HTML。链接仅限经过校验的 http(s) 地址，并在新窗口打开。
 */

function joinClassNames(...names: Array<string | false | null | undefined>): string {
  return names.filter(Boolean).join(' ');
}

type HeadingTag = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';

function headingTag(level: number, offset: number): HeadingTag {
  const safeOffset = Number.isFinite(offset) ? Math.trunc(offset) : 0;
  const resolved = Math.min(6, Math.max(1, level + safeOffset));
  return `h${resolved}` as HeadingTag;
}

function renderInlines(nodes: SafeMarkdownInline[]): ReactNode[] {
  return nodes.map((node, index) => renderInline(node, index));
}

function renderInline(node: SafeMarkdownInline, key: number): ReactNode {
  switch (node.type) {
    case 'text':
      return node.value;
    case 'break':
      return <br key={key} />;
    case 'code':
      return <code key={key}>{node.value}</code>;
    case 'strong':
      return <strong key={key}>{renderInlines(node.children)}</strong>;
    case 'em':
      return <em key={key}>{renderInlines(node.children)}</em>;
    case 'del':
      return <del key={key}>{renderInlines(node.children)}</del>;
    case 'link':
      return (
        <a key={key} href={node.href} target="_blank" rel="noopener noreferrer">
          {renderInlines(node.children)}
        </a>
      );
    default:
      return null;
  }
}

function renderBlock(block: SafeMarkdownBlock, key: number, headingOffset: number): ReactNode {
  switch (block.type) {
    case 'heading': {
      const Tag = headingTag(block.level, headingOffset);
      return <Tag key={key}>{renderInlines(block.children)}</Tag>;
    }
    case 'paragraph':
      return <p key={key}>{renderInlines(block.children)}</p>;
    case 'list': {
      const items = block.items.map((item, itemIndex) => (
        <li key={itemIndex}>{renderInlines(item)}</li>
      ));
      return block.ordered ? (
        <ol key={key} start={block.start}>{items}</ol>
      ) : (
        <ul key={key}>{items}</ul>
      );
    }
    case 'blockquote':
      return (
        <blockquote key={key}>
          {block.children.map((child, childIndex) => renderBlock(child, childIndex, headingOffset))}
        </blockquote>
      );
    case 'code_block':
      return (
        <pre key={key} data-language={block.language}>
          <code>{block.value}</code>
        </pre>
      );
    case 'hr':
      return <hr key={key} />;
    default:
      return null;
  }
}

export type SafeMarkdownProps = {
  content: string;
  className?: string;
  compact?: boolean;
  headingOffset?: number;
  emptyFallback?: ReactNode;
};

export function SafeMarkdown({
  content,
  className,
  compact = false,
  headingOffset = 0,
  emptyFallback = null,
}: SafeMarkdownProps) {
  const blocks = useMemo(() => parseSafeMarkdown(content), [content]);

  if (blocks.length === 0) {
    return <>{emptyFallback ?? null}</>;
  }

  return (
    <div className={joinClassNames('safe-markdown', compact && 'safe-markdown--compact', className)}>
      {blocks.map((block, index) => renderBlock(block, index, headingOffset))}
    </div>
  );
}

export type MarkdownEditorMode = 'edit' | 'preview';

export type MarkdownModeToggleProps = {
  mode: MarkdownEditorMode;
  onModeChange: (mode: MarkdownEditorMode) => void;
  disabled?: boolean;
  hint?: string | boolean;
  className?: string;
  scene?: 'crisp' | 'expressive';
};

export function MarkdownModeToggle({
  mode,
  onModeChange,
  disabled = false,
  hint,
  className,
  scene = 'crisp',
}: MarkdownModeToggleProps) {
  const { locale } = useLocale();
  const defaultHint = locale === 'ja'
    ? '太字 **text**・見出し・箇条書き・リンクに対応'
    : locale === 'en'
      ? 'Supports **bold**, headings, lists, and links'
      : SAFE_MARKDOWN_SYNTAX_HINT;
  const hintText =
    hint === true ? defaultHint : typeof hint === 'string' && hint.trim() ? hint : '';

  return (
    <div className={joinClassNames('safe-markdown-toggle', className)}>
      <SegmentedControl<MarkdownEditorMode>
        value={mode}
        onValueChange={onModeChange}
        size="sm"
        scene={scene}
        disabled={disabled}
        aria-label={locale === 'ja' ? '編集とプレビューの切り替え' : locale === 'en' ? 'Switch edit and preview mode' : '切换编辑与预览模式'}
      >
        <SegmentedControlItem<MarkdownEditorMode> value="edit">
          <span className="safe-markdown-toggle__label">
            <Pencil size={12} aria-hidden="true" />{locale === 'ja' ? '編集' : locale === 'en' ? 'Edit' : '编辑'}
          </span>
        </SegmentedControlItem>
        <SegmentedControlItem<MarkdownEditorMode> value="preview">
          <span className="safe-markdown-toggle__label">
            <Eye size={12} aria-hidden="true" />{locale === 'ja' ? 'プレビュー' : locale === 'en' ? 'Preview' : '预览'}
          </span>
        </SegmentedControlItem>
      </SegmentedControl>
      {hintText && <span className="safe-markdown-toggle__hint">{hintText}</span>}
    </div>
  );
}

export default SafeMarkdown;

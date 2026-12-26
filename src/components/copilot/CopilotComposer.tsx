import { useEffect, useRef, useState } from 'react';
import { FileText } from 'lucide-react';
import { useLocale } from '../../i18n/index.ts';
import { parseChatForward, readChatExport } from '../../lib/chat-forward-parser.ts';
import { UnifiedChatComposer, type UnifiedChatComposerProps } from '../chat-composer/UnifiedChatComposer.tsx';

const copy = {
  'zh-CN': {
    import: '导入 QQ / 微信聊天记录', reading: '正在读取聊天记录…',
    invalid: '无法读取聊天记录，请选择 TXT、JSON 或 HTML 文本文件。',
    empty: '没有找到可导入的聊天文字。', size: '请选择不超过 1 MiB 的聊天记录文件。',
    length: '消息过长，请分段导入或粘贴。', changed: '输入内容已更改，请重新导入。',
  },
  ja: {
    import: 'QQ / WeChat の履歴を読み込む', reading: '履歴を読み込んでいます…',
    invalid: '履歴を読み込めません。TXT、JSON または HTML のテキストファイルを選んでください。',
    empty: '読み込めるメッセージがありません。', size: '1 MiB 以下の履歴ファイルを選んでください。',
    length: 'メッセージが長すぎます。分けて読み込むか貼り付けてください。', changed: '入力内容が変更されました。もう一度読み込んでください。',
  },
  en: {
    import: 'Import QQ / WeChat messages', reading: 'Reading messages…',
    invalid: 'Could not read the chat. Choose a TXT, JSON or HTML text file.',
    empty: 'No chat text found.', size: 'Choose a chat export up to 1 MiB.',
    length: 'Message too long. Import or paste in smaller parts.', changed: 'Your draft changed. Import the file again.',
  },
};

type Props = Omit<UnifiedChatComposerProps, 'onChange'> & {
  onChange: (value: string) => void;
  onImportError: (message: string) => void;
};

export function CopilotComposer({ onChange, onImportError, ...props }: Props) {
  const { locale } = useLocale();
  const labels = copy[locale];
  const picker = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const mounted = useRef(false);
  const latestDraft = useRef(props.value);
  latestDraft.current = props.value;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const limit = props.maxLength ?? 8000;
  const locked = reading || props.disabled || props.readOnly || props.sending;

  async function importFile(file: File) {
    if (locked) return;
    setReading(true);
    try {
      const text = await readChatExport(file);
      if (!mounted.current) return;
      if (latestDraft.current !== props.value) return onImportError(labels.changed);
      const next = props.value ? props.value + '\n' + text : text;
      if (next.length > limit) return onImportError(labels.length);
      onChange(next);
    } catch (cause) {
      if (!mounted.current) return;
      const code = cause instanceof Error ? cause.message : '';
      onImportError(code === 'FILE_TOO_LARGE' ? labels.size : code === 'EMPTY_CHAT' ? labels.empty : labels.invalid);
    } finally {
      if (mounted.current) setReading(false);
    }
  }

  return <UnifiedChatComposer {...props} onChange={onChange}
    disabled={props.disabled || reading} canSendOverride={reading ? false : props.canSendOverride}
    topSlot={<>
      {props.topSlot}
      <button type="button" className="copilot-text-btn" disabled={locked} onClick={() => picker.current?.click()}>
        <FileText size={15} aria-hidden="true" />{reading ? labels.reading : labels.import}
      </button>
      <input hidden ref={picker} type="file" accept=".txt,.json,.html" onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void importFile(file);
      }} />
    </>}
    onPasteCustom={event => {
      props.onPasteCustom?.(event);
      if (event.defaultPrevented || locked || event.clipboardData.files.length) return;
      const raw = event.clipboardData.getData('text/plain');
      if (!raw) return;
      const { selectionStart, selectionEnd } = event.currentTarget;
      const room = limit - props.value.length + selectionEnd - selectionStart;
      if (raw.length > 1024 * 1024) { event.preventDefault(); onImportError(labels.length); return; }
      const parsed = parseChatForward(raw);
      if (!parsed.recognized && raw.length <= room) return;
      event.preventDefault();
      if (parsed.text.length > room) return onImportError(labels.length);
      if (!parsed.text) return onImportError(labels.empty);
      const field = event.currentTarget;
      const next = props.value.slice(0, selectionStart) + parsed.text + props.value.slice(selectionEnd);
      onChange(next);
      requestAnimationFrame(() => {
        if (field.value === next && document.activeElement === field) {
          const caret = selectionStart + parsed.text.length;
          field.setSelectionRange(caret, caret);
        }
      });
    }} />;
}

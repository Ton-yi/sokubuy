import { viewerHintText, type ViewerInput } from '../../lib/image-viewer-chrome.ts';
import { useFieldDeepMessages } from '../../i18n/field-deep.ts';
import { fieldDeepViewerHintText } from '../../i18n/field-deep-helpers.ts';

type Props = {
  input: ViewerInput;
  multiple: boolean;
  visible: boolean;
  /** Fading out before unmount. */
  leaving?: boolean;
};

/** First-run hint in the status slot; never intercepts pointers. */
export default function ViewerHintBar({ input, multiple, visible, leaving = false }: Props) {
  const { locale } = useFieldDeepMessages();
  if (!visible) return null;
  const lines = locale === 'zh-CN' ? viewerHintText(input, { multiple }) : fieldDeepViewerHintText(locale, input, multiple);
  return <div className="field-image-viewer__hint" role="status" data-input={input} data-leaving={leaving || undefined}>
    {lines.map(line => <span key={line} className="field-image-viewer__hint-line">{line}</span>)}
  </div>;
}

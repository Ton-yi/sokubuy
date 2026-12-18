import { viewerHintText, type ViewerInput } from '../../lib/image-viewer-chrome.ts';

type Props = {
  input: ViewerInput;
  multiple: boolean;
  visible: boolean;
  /** Fading out before unmount. */
  leaving?: boolean;
};

/** First-run hint in the status slot; never intercepts pointers. */
export default function ViewerHintBar({ input, multiple, visible, leaving = false }: Props) {
  if (!visible) return null;
  return <div className="field-image-viewer__hint" role="status" data-input={input} data-leaving={leaving || undefined}>
    {viewerHintText(input, { multiple }).map(line => <span key={line} className="field-image-viewer__hint-line">{line}</span>)}
  </div>;
}

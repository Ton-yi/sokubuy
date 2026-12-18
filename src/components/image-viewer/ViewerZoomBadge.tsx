import { useEffect, useRef, useState } from 'react';
import { formatZoomPercent, VIEWER_ZOOM_BADGE_MS } from '../../lib/image-viewer-chrome.ts';

type Props = {
  ratio: number;
  /** A toast owns the status slot. */
  suppressed?: boolean;
};

/**
 * Transient zoom level shown after each change. Remount per image so switching never flashes 100%.
 * Hidden from screen readers; the reset button label carries the level.
 */
export default function ViewerZoomBadge({ ratio, suppressed = false }: Props) {
  const text = formatZoomPercent(ratio);
  const baseline = useRef(text);
  const [shown, setShown] = useState({ text, visible: false });

  useEffect(() => {
    // Sub-percent drift (resize, rotation) keeps the same text and stays silent.
    if (text === baseline.current) return;
    baseline.current = text;
    setShown({ text, visible: true });
    const timer = setTimeout(() => setShown(current => ({ ...current, visible: false })), VIEWER_ZOOM_BADGE_MS);
    return () => clearTimeout(timer);
  }, [text]);

  return <div className="field-image-viewer__zoom-badge" aria-hidden="true" data-visible={(shown.visible && !suppressed) || undefined}>
    {shown.text}
  </div>;
}

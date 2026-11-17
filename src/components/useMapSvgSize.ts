import { useLayoutEffect, useRef, useState } from 'react';
import type { MapEditorSize } from '../lib/map-editor-zoom.ts';

export function useMapSvgSize(enabled = true) {
  const ref = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState<MapEditorSize>({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const node = ref.current;
    if (!enabled || !node) return;
    const resize = () => {
      const { width, height } = node.getBoundingClientRect();
      setSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled]);

  return [ref, size] as const;
}

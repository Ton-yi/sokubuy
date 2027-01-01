import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { memo, useMemo, useState } from 'react';
import {
  countSplitBoothLabels, defaultMapLabelStyle, layoutMapBoothLabels,
  type MapBoothLabel, type MapBoothLabelLayout, type MapCellLabelStyle, type MapLabelStyle,
} from '../domain/map-label-style.ts';
import type { BoothUnit, NumberingRule } from '../domain/types.ts';
import { computeBoothLabelStrokeWidth, selectVisibleBoothLabels, type LabelViewportBounds } from '../lib/map-label-culling.ts';

interface Props {
  units: readonly BoothUnit[];
  numbering: NumberingRule;
  canvas: { width: number; height: number };
  labelStyle?: MapLabelStyle;
  cellLabelStyles?: Readonly<Record<string, MapCellLabelStyle>>;
  showPrefixOverride?: boolean;
  zoom: number;
  pixelsPerUnit: number;
  viewportBounds?: LabelViewportBounds;
  priorityCodes?: ReadonlySet<string>;
  renderedCodes?: ReadonlySet<string>;
  className?: string;
  tone?: (code: string) => string;
  /** Hides priority labels smaller than this many screen pixels (0 keeps them forced visible). */
  minPriorityReadablePx?: number;
}

export default memo(function MapBoothLabels({
  units, numbering, canvas, labelStyle = defaultMapLabelStyle, cellLabelStyles, showPrefixOverride, zoom, pixelsPerUnit, viewportBounds, priorityCodes, renderedCodes, className, tone,
  minPriorityReadablePx,
}: Props) {
  const displayCode = useBoothCodeDisplay();
  const { width, height } = canvas;
  const layout = useMemo(() => layoutMapBoothLabels(units, numbering, { width, height }, labelStyle, cellLabelStyles, showPrefixOverride),
    [units, numbering, width, height, labelStyle, cellLabelStyles, showPrefixOverride]);
  const [view, setView] = useState<{ layout: MapBoothLabelLayout; splitCount: number }>(() => ({
    layout, splitCount: countSplitBoothLabels(layout.auto, 0, zoom, labelStyle.splitZoom, pixelsPerUnit),
  }));
  const splitCount = countSplitBoothLabels(layout.auto, view.layout === layout ? view.splitCount : 0, zoom, labelStyle.splitZoom, pixelsPerUnit);
  if (view.layout !== layout || view.splitCount !== splitCount) setView({ layout, splitCount });

  const labels = useMemo(() => layout.fixed.concat(layout.auto.flatMap((pair, index) =>
    index < splitCount ? pair.separated : [pair.merged])), [layout, splitCount]);
  const indexed = renderedCodes !== undefined;
  // Keep sibling-aware layout stable across pans. Both halves resolve to the same merged label.
  const byCode = useMemo(() => {
    if (!indexed) return;
    const result = new Map<string, MapBoothLabel>();
    for (const label of labels) {
      result.set(label.code, label);
      for (const code of label.codes ?? []) result.set(code, label);
    }
    return result;
  }, [indexed, labels]);
  const visibleLabels = useMemo(() => {
    if (!byCode || !renderedCodes) return selectVisibleBoothLabels(labels, { viewportBounds, pixelsPerUnit, priorityCodes, minPriorityReadablePx });
    const candidates = new Set<MapBoothLabel>();
    for (const code of renderedCodes) {
      const label = byCode.get(code);
      if (label) candidates.add(label);
    }
    // Geometry has already paid the overview density budget. Do not truncate the readable tail again.
    return selectVisibleBoothLabels([...candidates], {
      viewportBounds, pixelsPerUnit, priorityCodes, minPriorityReadablePx,
      largeMapThreshold: priorityCodes ? 0 : Infinity, maxNonPriority: Infinity,
    });
  }, [labels, byCode, renderedCodes, viewportBounds, pixelsPerUnit, priorityCodes, minPriorityReadablePx]);

  return useMemo(() => <g className={className ? `map-booth-labels ${className}` : 'map-booth-labels'} aria-hidden="true" pointerEvents="none">
    {visibleLabels.map(label => {
      const labelTone = tone?.(label.code);
      // Presentation attributes on <text> win over the stroke inherited from the group's stylesheet rule.
      const haloWidth = computeBoothLabelStrokeWidth(label.fontSize, pixelsPerUnit);
      return <text key={label.key} className={labelTone ? `map-booth-label ${labelTone}` : 'map-booth-label'}
        x={label.x} y={label.y} fontSize={label.fontSize} fontWeight={600} textAnchor="middle" dominantBaseline="central"
        stroke={haloWidth <= 0 ? 'none' : undefined} strokeWidth={haloWidth > 0 ? haloWidth : undefined}>{displayCode(label.text)}</text>;
    })}
  </g>, [visibleLabels, className, tone, pixelsPerUnit, displayCode]);
});

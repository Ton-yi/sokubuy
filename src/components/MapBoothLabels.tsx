import { memo, useMemo, useState } from 'react';
import {
  countSplitBoothLabels, defaultMapLabelStyle, layoutMapBoothLabels,
  type MapBoothLabelLayout, type MapCellLabelStyle, type MapLabelStyle,
} from '../domain/map-label-style.ts';
import type { BoothUnit, NumberingRule } from '../domain/types.ts';
import { selectVisibleBoothLabels, type LabelViewportBounds } from '../lib/map-label-culling.ts';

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
  className?: string;
  tone?: (code: string) => string;
}

export default memo(function MapBoothLabels({
  units, numbering, canvas, labelStyle = defaultMapLabelStyle, cellLabelStyles, showPrefixOverride, zoom, pixelsPerUnit, viewportBounds, priorityCodes, className, tone,
}: Props) {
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
  const visibleLabels = useMemo(() => selectVisibleBoothLabels(labels, {
    viewportBounds,
    pixelsPerUnit,
    priorityCodes,
  }), [labels, viewportBounds, pixelsPerUnit, priorityCodes]);

  return useMemo(() => <g className={className ? `map-booth-labels ${className}` : 'map-booth-labels'} aria-hidden="true" pointerEvents="none">
    {visibleLabels.map(label => {
      const labelTone = tone?.(label.code);
      return <text key={label.key} className={labelTone ? `map-booth-label ${labelTone}` : 'map-booth-label'}
        x={label.x} y={label.y} fontSize={label.fontSize} fontWeight={600} textAnchor="middle" dominantBaseline="central">{label.text}</text>;
    })}
  </g>, [visibleLabels, className, tone]);
});

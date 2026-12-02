import { useMemo } from 'react';
import { boothHitPolygon, generateBoothUnits } from '../domain/booths.ts';
import type { MapTemplateFile } from '../domain/map-template-file.ts';
import { fieldMapCanvasSize } from '../lib/field-map-camera.ts';
import { mapEditorFraming, mapFitScale } from '../lib/map-editor-zoom.ts';
import MapBoothLabels from './MapBoothLabels.tsx';
import { useMapSvgSize } from './useMapSvgSize.ts';

const countBooths = (file: MapTemplateFile) => file.cells.reduce((count, cell) => count + (cell.split === 'double' ? 2 : 1), 0);

/** Renders the saved geometry, including actual a/b split directions. No preview data is synthesized. */
export function MapGeometryPreview({ file, large = false }: { file: MapTemplateFile; large?: boolean }) {
  const shapes = useMemo(() => file.cells.flatMap((cell, index) => {
    try { return generateBoothUnits([cell], file.numbering).map(unit => ({ unit, key: `${index}:${unit.id}` })); }
    catch { return [{ unit: { id: cell.id, cellId: cell.id, prefix: cell.prefix, number: cell.number, suffix: '', code: '', hitArea: cell.geometry }, key: `${index}:raw` }]; }
  }), [file]);
  const [svgRef, svgSize] = useMapSvgSize(large);
  const canvas = useMemo(() => fieldMapCanvasSize(file.background), [file.background]);
  const { width, height } = canvas;
  const units = useMemo(() => shapes.map(({ unit }) => unit).filter(unit => unit.code), [shapes]);
  const cellLabelStyles = useMemo(() => Object.fromEntries(file.cells.flatMap(cell =>
    cell.labelStyle ? [[cell.id, cell.labelStyle] as const] : [])), [file.cells]);

  return <div className={`map-management-geometry${large ? ' is-large' : ''}`}>
    <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" aria-label={`${file.name}，${countBooths(file)} 个摊位`} role="img">
      <rect className="map-management-canvas" width={width} height={height} />
      {shapes.map(({ unit, key }) => {
        const area = unit.hitArea;
        const polygon = boothHitPolygon(area);
        return polygon ? <polygon key={key} className="map-management-booth" points={polygon.map(point => `${point.x * width},${point.y * height}`).join(' ')} />
          : <rect key={key} className="map-management-booth" x={area.x * width} y={area.y * height} width={area.width * width} height={area.height * height} />;
      })}
      {large && <MapBoothLabels units={units} canvas={canvas} numbering={file.numbering} labelStyle={file.labelStyle}
        cellLabelStyles={cellLabelStyles} zoom={mapEditorFraming} pixelsPerUnit={mapFitScale(svgSize, canvas)} />}
    </svg>
    {!file.cells.length && <span>空白地图 · 尚未添加摊位</span>}
  </div>;
}

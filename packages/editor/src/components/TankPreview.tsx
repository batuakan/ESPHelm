// Tank tile preview (ADR-0067): drawn in the display's pixels as widget_tank.cpp and mono_tank.cpp
// draw it, with the rows tankRows() keeps, the colours and text tank.ts defines.
import {
  DEFAULT_FONT_LINE_HEIGHTS,
  historyEnabled,
  tankColor,
  tankFluid,
  tankFraction,
  tankRows,
  tankVolume,
  textOnFill,
  toDisplay,
  UNITS,
  valueZoneState,
  volumeText,
  type TankTile,
} from '@esphelm/schema';
import { useId } from 'react';
import { formatValue } from '../format';
import { elide, LINE_PER_SIZE, measure, useDisplayFont } from './Previews';

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

/** The colour names of a value tile, as the day theme draws them (tiles_color.cpp). */
const PALETTE: Record<string, number> = {
  blue: 0x0a6cd6,
  green: 0x1d8a4f,
  yellow: 0xa68a00,
  orange: 0xd96c00,
  red: 0xd32f2f,
  purple: 0x8e24aa,
};

/** What a tank tile shows for these values (tank_values.h). */
export function tankTexts(tile: TankTile, values: Map<string, unknown>) {
  const level = num(values.get(tile.path));
  const volume = tile.volume?.path ? num(values.get(tile.volume.path)) : undefined;
  const capacity = tile.capacityPath ? num(values.get(tile.capacityPath)) : undefined;
  const hasVolumeRow = !!tile.volume || !!tile.capacityPath;
  const m3 = tankVolume(level ?? null, volume ?? null, capacity ?? null);
  const unit = tile.volume?.unit ?? 'L';
  return {
    live: level !== undefined,
    fraction: tankFraction(level ?? null) ?? 0,
    display: level === undefined ? undefined : tile.unit ? toDisplay(level, tile.unit) : level,
    number: level === undefined ? '--' : formatValue(level, tile.unit, tile.decimals),
    suffix: tile.unit ? UNITS[tile.unit].label : '',
    volume: m3 !== null ? volumeText(m3, unit, tile.volume?.decimals) : hasVolumeRow ? '--' : '',
    hasVolumeRow,
  };
}

/** The largest full font, of line height at most `h`, in which `text` is at most `w` wide (fit_font). */
function fitLine(ladder: readonly number[], text: string, w: number, h: number): number {
  const sorted = [...ladder].sort((x, y) => x - y);
  for (let i = sorted.length - 1; i >= 0; i--) {
    const l = sorted[i]!;
    if (l <= h && measure(text, l) <= w) return l;
  }
  return sorted[0] ?? 26;
}

const hex = (rgb: number) => `#${rgb.toString(16).padStart(6, '0')}`;

export function TankPreview(props: {
  tile: TankTile;
  values: Map<string, unknown>;
  box: { width: number; height: number };
  fontLines?: readonly number[];
}) {
  useDisplayFont();
  const clip = useId();
  const { tile } = props;
  const W = Math.max(1, props.box.width);
  const H = Math.max(1, props.box.height);
  const ladder = props.fontLines ?? DEFAULT_FONT_LINE_HEIGHTS;
  const t = tankTexts(tile, props.values);
  const rows = tankRows(W, H, ladder, { label: !!tile.label, volume: t.hasVolumeRow });
  const line = rows.line;
  // widget_tank.cpp: rules above and below the column, a little apart from it.
  const rule = Math.max(2, Math.floor(rows.width / 40));
  const gap = rule + 1;
  const top = rows.top + gap + rule;
  const colH = Math.max(0, rows.height - 2 * (gap + rule));
  const unitH = t.suffix ? line : 0;
  const nl = fitLine(ladder, '100', (rows.width * 80) / 100, Math.max(8, colH / 2 - unitH));
  const numberY = Math.floor((colH - nl - unitH) / 2);
  const unitY = numberY + nl - Math.floor(nl / 8);
  const fh = Math.round(colH * t.fraction);
  const zone = t.display === undefined ? undefined : valueZoneState(t.display, tile.zones);
  const state = !t.live ? 'stale' : (zone ?? 'normal');
  const fluid = tankColor(tankFluid(tile.path, tile.fluid));
  const normal = tile.color ? (PALETTE[tile.color] ?? fluid) : fluid;
  const on = state === 'normal' ? textOnFill(normal) : 'white';
  const size = (l: number) => l / LINE_PER_SIZE;
  const x = rows.left;
  const texts = (cls: string) => (
    <>
      <text x={x + rows.width / 2} y={top + numberY + nl / 2} fontSize={size(nl)} textAnchor="middle" className={cls}>
        {t.number}
      </text>
      {t.suffix && (
        <text x={x + rows.width / 2} y={top + unitY + line / 2} fontSize={size(line)} textAnchor="middle" className={cls}>
          {t.suffix}
        </text>
      )}
    </>
  );
  return (
    <span
      className={`tile-graphic tank-preview tank-zone-${state}`}
      style={{ ['--tank-fluid' as string]: hex(normal) }}
      data-testid={`tank-${tile.id}`}
    >
      <svg viewBox={`0 0 ${W} ${H}`}>
        <defs>
          <clipPath id={clip}>
            <rect x={x} y={top + colH - fh} width={rows.width} height={fh} />
          </clipPath>
        </defs>
        {rows.label && tile.label && (
          <text x={W / 2} y={line / 2} fontSize={size(line)} textAnchor="middle" className="tank-muted">
            {elide(tile.label, historyEnabled(tile) ? W - 48 : W, line)}
          </text>
        )}
        <rect className={`tank-rule zone-${state}`} x={x} y={rows.top} width={rows.width} height={rule} />
        <rect className={`tank-rule zone-${state}`} x={x} y={top + colH + gap} width={rows.width} height={rule} />
        <rect
          className={`tank-column zone-${state}`}
          x={x}
          y={top}
          width={rows.width}
          height={colH}
          rx={Math.max(2, rule)}
          strokeWidth={state === 'warn' || state === 'alarm' || state === 'emergency' ? rule * 2 : 0}
        />
        <rect
          className={`tank-fill zone-${state}`}
          x={x}
          y={top + colH - fh}
          width={rows.width}
          height={fh}
          data-testid={`tank-fill-${tile.id}`}
        />
        {texts(t.live ? 'tank-text' : 'tank-muted')}
        <g clipPath={`url(#${clip})`}>{texts(`tank-on tank-on-${on}`)}</g>
        {historyEnabled(tile) && (
          <polyline
            className="battery-history-mark"
            transform={`translate(${W - 20} 0)`}
            points="1,9 6,4 12,7 19,1"
            data-testid={`tank-mark-${tile.id}`}
          />
        )}
        {rows.volume && (
          <text x={W / 2} y={rows.top + rows.height + line / 2} fontSize={size(line)} textAnchor="middle" className="tank-text">
            {t.volume}
          </text>
        )}
      </svg>
    </span>
  );
}

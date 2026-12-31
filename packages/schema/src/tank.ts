/**
 * Tank tile colours, text and rows (ADR-0067), the one definition shared by the editor preview and
 * the firmware (firmware/components/esphelm_runtime/esphelm_tank.h mirrors it;
 * fixtures/tank.cases.json proves they agree).
 */
import { TANK_FIT, TANK_FLUIDS, type TankFluid } from './tiles.js';
import { toDisplay, UNITS } from './units.js';
import type { UnitId } from './primitives.js';

/**
 * The fill colour of each fluid at a normal level (0xRRGGBB), in TANK_FLUIDS order and then one
 * for an unknown fluid, by day and in the dark theme; the night theme fills with its text red.
 * Red is left to the alarm zone, so a full waste tank still stands out.
 */
export const TANK_COLORS: readonly number[] = [
  0x2fb8b0, // freshWater: teal
  0x9a7650, // wasteWater: brown
  0x6b4c3a, // blackWater: dark brown
  0xf08a24, // fuel: orange
  0xb3a03a, // lubrication: olive
  0x3a8ee0, // liveWell: blue
  0x4aa8d8, // baitWell: light blue
  0x9c6ad6, // gas: purple
  0x6f86a0, // ballast: slate
  0x8a96a3, // unknown: grey
];

/** The tank's fluid: `fluid` when set, else the path's tanks.<fluid>.… segment, else null. */
export function tankFluid(path: string, fluid?: TankFluid): TankFluid | null {
  if (fluid) return fluid;
  const m = /^tanks\.([A-Za-z]+)\./.exec(path);
  const f = m?.[1];
  return f !== undefined && (TANK_FLUIDS as readonly string[]).includes(f)
    ? (f as TankFluid)
    : null;
}

/** A fluid's fill colour (0xRRGGBB); grey for none. */
export function tankColor(fluid: TankFluid | null): number {
  const i = fluid === null ? -1 : TANK_FLUIDS.indexOf(fluid);
  return TANK_COLORS[i < 0 ? TANK_FLUIDS.length : i]!;
}

/** The text colour on a fill of `rgb`: black on a light fill, white on a dark one. */
export function textOnFill(rgb: number): 'black' | 'white' {
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  return 299 * r + 587 * g + 114 * b >= 170_000 ? 'black' : 'white';
}

/** How full the column is drawn, 0..1, from the level (a SignalK ratio); null when unknown. */
export function tankFraction(level: number | null | undefined): number | null {
  if (typeof level !== 'number' || !Number.isFinite(level)) return null;
  return Math.min(1, Math.max(0, level));
}

/**
 * The tank's volume in m3: `volume` when known and not negative, else the level (clamped to 0..1)
 * times a positive `capacity`; null when neither.
 */
export function tankVolume(
  level: number | null | undefined,
  volume: number | null | undefined,
  capacity: number | null | undefined,
): number | null {
  if (typeof volume === 'number' && Number.isFinite(volume) && volume >= 0) return volume;
  const f = tankFraction(level);
  if (f === null || typeof capacity !== 'number' || !Number.isFinite(capacity) || !(capacity > 0))
    return null;
  return f * capacity;
}

/** A volume in m3 as "102 L" in `unit` with `decimals` (default 0); "" when null. */
export function volumeText(m3: number | null, unit: UnitId, decimals?: number): string {
  if (m3 === null) return '';
  const d = decimals ?? 0;
  let v = toDisplay(m3, unit);
  if (Math.abs(v) < 0.5 * 10 ** -d) v = 0;
  return `${v.toFixed(d)} ${UNITS[unit].label}`;
}

/** Which rows a tank tile shows and where its column goes, in device pixels. */
export interface TankRows {
  /** Line height of the rows' font. */
  line: number;
  /** The label above the column, the volume below it. */
  label: boolean;
  volume: boolean;
  /** The column: top below the content top, height, width and left edge. */
  top: number;
  height: number;
  width: number;
  left: number;
}

/**
 * Rows for a content box of `width` x `height` (device pixels) with the font line heights `ladder`
 * (full fonts only), of the rows the tile has (`want`): the rows' font is the largest at most
 * TANK_FIT.linePercent % of the height that fits TANK_FIT.lineWidths times in the width; rows are
 * dropped (the volume, then the label) while the column would be under TANK_FIT.minBody. The column
 * is at most TANK_FIT.columnAspect % of its height wide, centred.
 */
export function tankRows(
  width: number,
  height: number,
  ladder: readonly number[],
  want: { label: boolean; volume: boolean },
): TankRows {
  const sorted = [...ladder].sort((a, b) => a - b);
  let line = sorted[0] ?? 0;
  for (const l of sorted) {
    if (l * 100 <= height * TANK_FIT.linePercent && l * TANK_FIT.lineWidths <= width) line = l;
  }
  const rows = { ...want };
  const count = () => (rows.label ? 1 : 0) + (rows.volume ? 1 : 0);
  for (const k of ['volume', 'label'] as const) {
    if (height - count() * line >= TANK_FIT.minBody) break;
    rows[k] = false;
  }
  const h = Math.max(0, height - count() * line);
  const w = Math.max(0, Math.min(width, Math.floor((h * TANK_FIT.columnAspect) / 100)));
  return {
    line,
    ...rows,
    top: rows.label ? line : 0,
    height: h,
    width: w,
    left: Math.floor((width - w) / 2),
  };
}

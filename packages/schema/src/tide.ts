/**
 * Tide tile (ADR-0057): the answer the plugin sends, the curve's maths and the tile's text and
 * layout, the one definition shared by the plugin, the editor preview and the firmware
 * (firmware/components/esphelm_runtime/esphelm_tide.h mirrors the maths, text and layout,
 * tide_parse.h reads the answer; fixtures/tide.cases.json proves they agree).
 */
import Type from 'typebox';
import { clockTime } from './clock.js';
import { TIDE_FETCH, TIDE_FIT, TIDE_KEEL } from './tiles.js';

/** A high or low water of the answer. */
export const TideExtreme = Type.Object(
  {
    time: Type.String({ description: 'When, ISO 8601 UTC.' }),
    level: Type.Number({ description: 'The height above the datum, m.' }),
    high: Type.Boolean({ description: 'High water; false: low water.' }),
  },
  { additionalProperties: false },
);
export type TideExtreme = Type.Static<typeof TideExtreme>;

/**
 * GET /signalk/v1/api/esphelm/devices/:id/tide (the display) and GET /plugins/esphelm/api/tide
 * (the editor's preview): the predicted height every `step` seconds from `start`, and the highs and
 * lows in that time, for the station signalk-tides picks for the vessel.
 */
export const Tide = Type.Object(
  {
    updated: Type.String({ description: 'When the plugin asked, ISO 8601 UTC.' }),
    station: Type.Optional(
      Type.String({
        maxLength: TIDE_FETCH.stationMax,
        pattern: '^[\\x20-\\x7E]*$',
        description: 'The tide station, printable ASCII.',
      }),
    ),
    datum: Type.Optional(
      Type.String({
        maxLength: 8,
        pattern: '^[\\x20-\\x7E]*$',
        description: 'The vertical datum of the heights (LAT, MLLW, CD, MSL).',
      }),
    ),
    start: Type.String({ description: 'The time of the first level, ISO 8601 UTC.' }),
    step: Type.Integer({ minimum: 60, maximum: 3600, description: 'Seconds between levels.' }),
    levels: Type.Array(Type.Number(), {
      minItems: 2,
      maxItems: TIDE_FETCH.maxLevels,
      description: 'Heights above the datum, m.',
    }),
    extremes: Type.Array(TideExtreme, {
      maxItems: TIDE_FETCH.maxExtremes,
      description: 'The highs and lows in time order.',
    }),
  },
  { additionalProperties: false },
);
export type Tide = Type.Static<typeof Tide>;

/** The levels as numbers: `start` in Unix seconds. */
export interface TideSeries {
  start: number;
  step: number;
  levels: number[];
}

/** A high or low with its time in Unix seconds. */
export interface TideMark {
  time: number;
  level: number;
  high: boolean;
}

/** The height at `t` (Unix seconds), linear between levels; null outside them. */
export function tideLevelAt(series: TideSeries, t: number): number | null {
  const n = series.levels.length;
  if (n < 2 || series.step <= 0) return null;
  const x = (t - series.start) / series.step;
  if (x < 0 || x > n - 1) return null;
  const i = Math.min(n - 2, Math.floor(x));
  const f = x - i;
  return series.levels[i]! + (series.levels[i + 1]! - series.levels[i]!) * f;
}

/** The first high and the first low after `t`; null for one there isn't. */
export function tideNext(
  extremes: TideMark[],
  t: number,
): { high: TideMark | null; low: TideMark | null } {
  let high: TideMark | null = null;
  let low: TideMark | null = null;
  for (const e of extremes) {
    if (e.time <= t) continue;
    if (e.high && (!high || e.time < high.time)) high = e;
    if (!e.high && (!low || e.time < low.time)) low = e;
  }
  return { high, low };
}

/**
 * Whether the tide rises at `t`: true when the next extreme is a high, false when a low; without
 * one, from the levels (the height a step later); null when neither says.
 */
export function tideRising(series: TideSeries, extremes: TideMark[], t: number): boolean | null {
  const { high, low } = tideNext(extremes, t);
  if (high && (!low || high.time < low.time)) return true;
  if (low) return false;
  const a = tideLevelAt(series, t);
  const b = tideLevelAt(series, t + series.step);
  if (a === null || b === null || a === b) return null;
  return b > a;
}

/**
 * The height range a curve from `from` to `to` is drawn in: the lowest and highest of its levels,
 * its ends and the extremes in it, and the keel's level when it is shown (ADR-0058), a tenth of the
 * span (at least 5 cm) added above and below. null when the levels don't reach into that time.
 */
export function tideRange(
  series: TideSeries,
  extremes: TideMark[],
  from: number,
  to: number,
  keel?: number,
): { lo: number; hi: number } | null {
  let lo = Infinity;
  let hi = -Infinity;
  const take = (v: number | null) => {
    if (v === null) return;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  };
  take(tideLevelAt(series, from));
  take(tideLevelAt(series, to));
  series.levels.forEach((v, i) => {
    const t = series.start + i * series.step;
    if (t >= from && t <= to) take(v);
  });
  for (const e of extremes) if (e.time >= from && e.time <= to) take(e.level);
  if (lo > hi) return null;
  if (keel !== undefined && Number.isFinite(keel)) take(keel);
  const pad = Math.max((hi - lo) * 0.1, 0.05);
  return { lo: lo - pad, hi: hi + pad };
}

/** The keel against the tide (ADR-0058). */
export interface TideKeel {
  /** The keel's height above the datum, m: the height now less the water under the keel. */
  level: number;
  /** The least water under the keel from now to the curve's end, m; below 0 it touches bottom. */
  least: number;
  /** When the water first drops below the keel (Unix seconds), null when it doesn't by then. */
  dry: number | null;
}

/**
 * The keel's level with `underKeel` m of water under it now, and what the tide does to it from
 * `now` to `to`, assuming the boat stays where it is: the levels and the extremes in that time, in
 * time order, with the heights at `now` and `to`. null when the levels don't reach now or the depth
 * isn't a number.
 */
export function tideKeel(
  series: TideSeries,
  extremes: TideMark[],
  now: number,
  to: number,
  underKeel: number,
): TideKeel | null {
  const atNow = tideLevelAt(series, now);
  if (atNow === null || !Number.isFinite(underKeel)) return null;
  const level = atNow - underKeel;
  let least = underKeel;
  let dry: number | null = underKeel < 0 ? now : null;
  let pt = now;
  let pv = atNow;
  const visit = (t: number, v: number) => {
    least = Math.min(least, v - level);
    if (dry === null && pv >= level && v < level)
      dry = v === pv ? t : pt + ((pv - level) / (pv - v)) * (t - pt);
    pt = t;
    pv = v;
  };
  // The levels and the extremes after now, merged in time order (the extremes arrive in order).
  let j = 0;
  for (let i = 0; i < series.levels.length; i++) {
    const t = series.start + i * series.step;
    if (t <= now) continue;
    if (t > to) break;
    for (; j < extremes.length && extremes[j]!.time < t; j++)
      if (extremes[j]!.time > now) visit(extremes[j]!.time, extremes[j]!.level);
    visit(t, series.levels[i]!);
  }
  for (; j < extremes.length && extremes[j]!.time < to; j++)
    if (extremes[j]!.time > now) visit(extremes[j]!.time, extremes[j]!.level);
  const end = tideLevelAt(series, to);
  if (end !== null && to > pt) visit(to, end);
  return { level, least, dry: dry === null ? null : Math.round(dry) };
}

/**
 * Whether the keel is shown: the least water under it ahead is under `shallow` m, and the boat
 * isn't moving faster than TIDE_KEEL.maxSpeed m/s (`speed` null: not known, not checked).
 */
export function tideKeelShown(
  keel: TideKeel | null,
  shallow: number,
  speed: number | null,
): boolean {
  return keel !== null && keel.least < shallow && (speed === null || speed <= TIDE_KEEL.maxSpeed);
}

/** The keel's text: "Aground 14:20" (or "Aground now") when it will touch bottom, else "Least 0.4 m". */
export function tideKeelText(
  keel: TideKeel,
  now: number,
  offset: number,
  hour12: boolean,
  unit: 'm' | 'ft',
): string {
  if (keel.dry !== null)
    return keel.dry <= now ? 'Aground now' : `Aground ${tideTime(keel.dry, offset, hour12)}`;
  return `Least ${tideHeight(keel.least, unit)}`;
}

/** How a tide tile is laid out. */
export interface TideFit {
  /** The curve's height in px, 0 for text only. */
  plot: number;
  /** Text rows under the curve (or alone): 0, 1 or 2. */
  rows: number;
  /** The next high and low share one row. */
  oneRow: boolean;
  /** Long texts ("High 14:32 2.1 m"), else short ("H 14:32"). */
  long: boolean;
  /** The times of the highs and lows on the curve. */
  labels: boolean;
}

/**
 * The layout of a tide tile's content box (ADR-0057): `width` x `height` px, a caption `header`
 * px tall (0 without), text lines `line` px.
 */
export function tideFit(width: number, height: number, line: number, header: number): TideFit {
  const f = TIDE_FIT;
  const avail = Math.max(0, height - header);
  const oneRow = width >= f.oneRowWidth;
  const rows = oneRow ? 1 : 2;
  const plot = avail - rows * line;
  if (plot < f.minPlot) {
    // Text only: one line holds both texts, so long ones need twice the width.
    const textRows = Math.max(0, Math.min(2, Math.floor(avail / Math.max(1, line))));
    return {
      plot: 0,
      rows: textRows,
      oneRow: false,
      long: (textRows >= 2 ? width : Math.floor(width / 2)) >= f.longTextWidth,
      labels: false,
    };
  }
  return {
    plot,
    rows,
    oneRow,
    long: (oneRow ? Math.floor(width / 2) : width) >= f.longTextWidth,
    labels: plot >= f.labelsPlot && width >= f.labelsWidth,
  };
}

/** Metres to feet, as the units table converts (`ft`). */
const FEET_PER_METRE = 3.280839895013123;

/** A height in metres as text: "1.4 m", "4.6 ft"; "--" when not a finite number. */
export function tideHeight(m: unknown, unit: 'm' | 'ft'): string {
  if (typeof m !== 'number' || !Number.isFinite(m)) return '--';
  const v = unit === 'ft' ? m * FEET_PER_METRE : m;
  return `${v.toFixed(1)} ${unit}`;
}

/** A time of a high or low: "14:32", or "2:32 PM" in 12-hour time. */
export function tideTime(utc: number, offset: number, hour12: boolean): string {
  const { text, suffix } = clockTime(utc + offset, hour12, false);
  return suffix ? `${text} ${suffix}` : text;
}

/** The caption when signalk-tides has no station near the vessel; the tile is drawn stale. */
export const TIDE_NO_STATION = 'No station near';

/**
 * The tile's caption: the station the tide is for ("Euro Platform") in place of the label,
 * TIDE_NO_STATION when signalk-tides has none near the vessel, else the label.
 */
export function tideCaption(
  label: string,
  station: string | undefined,
  noStation: boolean,
): string {
  if (noStation) return TIDE_NO_STATION;
  return station ? station : label;
}

/** A high or low as text: "High 14:32 2.1 m" (long) or "H 14:32". */
export function tideExtremeText(
  high: boolean,
  time: string,
  height: string,
  long: boolean,
): string {
  if (!long) return `${high ? 'H' : 'L'} ${time}`;
  return `${high ? 'High' : 'Low'} ${time} ${height}`;
}

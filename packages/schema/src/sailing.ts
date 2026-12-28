/**
 * Performance and tack tiles (ADR-0062): their maths, text and rows, the one definition shared by
 * the editor preview and the firmware (firmware/components/esphelm_runtime/esphelm_sailing.h
 * mirrors it; fixtures/sailing.cases.json proves they agree). Angles in degrees, distances in
 * metres and speeds in m/s unless a unit is named.
 */
import { timeLeft } from './battery.js';
import { SAILING_FIT, WIND_ROSE_TACK } from './tiles.js';
import { UNITS, toDisplay } from './units.js';
import { roseLaylines, trueWindAngle } from './windRose.js';

function norm(v: number): number {
  return ((v % 360) + 360) % 360;
}
const finite = (v: number | null | undefined): v is number =>
  typeof v === 'number' && Number.isFinite(v);
/** Rounded half up, as the firmware's floor(v + 0.5). */
const round = (v: number) => Math.floor(v + 0.5);

// --- Performance tile ---------------------------------------------------------------------------

/**
 * The boat speed as a % of the polar: SignalK's ratio when there is one, else speed / polar speed.
 * Null when neither is known or the result is not a finite number from 0 to 999.
 */
export function polarPercent(
  ratio: number | null | undefined,
  speed: number | null | undefined,
  polarSpeed: number | null | undefined,
): number | null {
  let p: number | null = null;
  if (finite(ratio)) p = ratio * 100;
  else if (finite(speed) && finite(polarSpeed) && polarSpeed > 0) p = (speed / polarSpeed) * 100;
  return p !== null && p >= 0 && p <= 999 ? p : null;
}

/** "97%", or "--%" when unknown. */
export function percentText(p: number | null): string {
  return p === null ? '--%' : `${round(p)}%`;
}

/** VMG from the speed through water and the true wind angle (radians), for a boat without a polar plugin. */
export function fallbackVmg(speed: number, twaRad: number): number {
  return speed * Math.cos(twaRad);
}

export type SteerHint = 'up' | 'down';

/**
 * Which way to steer to reach the target true wind angle (degrees, any sign): heading up lowers
 * |TWA|, upwind and downwind alike. Null within SAILING_FIT.deadband of the target, or unknown.
 */
export function steerHint(
  twa: number | null | undefined,
  target: number | null | undefined,
): SteerHint | null {
  if (!finite(twa) || !finite(target)) return null;
  const t = Math.abs(target);
  const a = Math.abs(twa);
  if (!(t > 0 && t < 180) || a > 180) return null;
  if (a > t + SAILING_FIT.deadband) return 'up';
  if (a < t - SAILING_FIT.deadband) return 'down';
  return null;
}

export function steerText(hint: SteerHint | null): string {
  return hint === 'up' ? 'Head up' : hint === 'down' ? 'Bear away' : '';
}

/** A speed (m/s) in `unit` with one decimal, "--" when unknown. */
export function speedText(si: number | null | undefined, unit: keyof typeof UNITS): string {
  return finite(si) ? toDisplay(si, unit).toFixed(1) : '--';
}

/** An angle's size in whole degrees, "--" when unknown: "44°". */
export function angleText(deg: number | null | undefined): string {
  return finite(deg) && Math.abs(deg) <= 360 ? `${round(Math.abs(deg))}°` : '--';
}

// --- Tack tile ----------------------------------------------------------------------------------

export interface TackHeadings {
  /** Upwind (|TWA| < 90, as the wind rose): a tack; else a gybe. */
  upwind: boolean;
  /** On starboard (the wind from starboard, or dead ahead or astern). */
  starboard: boolean;
  /** The beat or gybe angle used. */
  angle: number;
  /** The heading on this tack at that angle, and on the other after the tack or gybe, [0, 360). */
  current: number;
  next: number;
}

/** The headings on both tacks from the true wind direction and the heading (the rose's laylines). */
export function tackHeadings(
  twd: number,
  heading: number,
  beat: number | undefined,
  gybe: number | undefined,
  fixed: { beat: number; gybe: number } = {
    beat: WIND_ROSE_TACK.beat.fixed,
    gybe: WIND_ROSE_TACK.gybe.fixed,
  },
): TackHeadings {
  const l = roseLaylines(twd, heading, beat, gybe, fixed);
  const starboard = trueWindAngle(twd, heading) >= 0;
  return {
    upwind: l.upwind,
    starboard,
    angle: l.angle,
    current: norm(starboard ? twd - l.angle : twd + l.angle),
    next: norm(starboard ? twd + l.angle : twd - l.angle),
  };
}

/**
 * The way to the mark at `distance` metres on `bearing` split into a leg on this tack's heading
 * `current` and one on the other's `next`: a + b, in metres. A negative leg means the mark is
 * outside the wedge between the two headings.
 */
export function laylineLegs(
  bearing: number,
  distance: number,
  current: number,
  next: number,
): { a: number; b: number } {
  const r = Math.PI / 180;
  const s = Math.sin((current - next) * r);
  return {
    a: (distance * Math.sin((bearing - next) * r)) / s,
    b: (distance * Math.sin((current - bearing) * r)) / s,
  };
}

export type TackState = 'sail' | 'laying' | 'now' | 'off';

export interface TackAdvice {
  state: TackState;
  /** sail: metres to the layline, metres after the tack, and seconds to the layline (null when slow). */
  toLayline: number;
  after: number;
  seconds: number | null;
}

/**
 * What to do from the legs and the speed over ground: sail on to the layline; laying the mark
 * (it is on or below this tack's heading); tack now (past the layline, or under
 * SAILING_FIT.nowSeconds from it); or the mark is off the wind (behind both headings).
 */
export function tackAdvice(
  legs: { a: number; b: number },
  sog: number | null | undefined,
): TackAdvice {
  const { a, b } = legs;
  const none = { toLayline: 0, after: 0, seconds: null };
  if (a < 0 && b < 0) return { state: 'off', ...none };
  if (b < 0) return { state: 'laying', ...none };
  if (a < 0) return { state: 'now', ...none };
  const seconds = finite(sog) && sog >= SAILING_FIT.minSpeed ? a / sog : null;
  if (seconds !== null && seconds <= SAILING_FIT.nowSeconds) return { state: 'now', ...none };
  return { state: 'sail', toLayline: a, after: b, seconds };
}

/** A compass heading as three digits: "015°", "--" when unknown. */
export function headingText(deg: number | null | undefined): string {
  if (!finite(deg)) return '--';
  return `${String(round(norm(deg)) % 360).padStart(3, '0')}°`;
}

/** A distance (metres) in `unit`: two decimals under 1, one under 100, else none. "0.82 nm". */
export function distanceText(m: number, unit: 'nmi' | 'km'): string {
  const v = Math.max(0, toDisplay(m, unit));
  const d = v < 1 ? 2 : v < 100 ? 1 : 0;
  return `${v.toFixed(d)} ${UNITS[unit].label}`;
}

export function tackCaption(upwind: boolean): string {
  return upwind ? 'After tack' : 'After gybe';
}

/**
 * The tile's advice row as a left and a right text: "Layline 0.82 nm" and "6 min"; "Laying the
 * mark"; "Tack now" or "Gybe now"; "Mark downwind" or "Mark upwind" when it is off the wind.
 */
export function adviceTexts(
  advice: TackAdvice,
  upwind: boolean,
  unit: 'nmi' | 'km',
): { left: string; right: string } {
  switch (advice.state) {
    case 'sail':
      return {
        left: `Layline ${distanceText(advice.toLayline, unit)}`,
        right: advice.seconds === null ? '' : timeLeft(advice.seconds),
      };
    case 'laying':
      return { left: 'Laying the mark', right: '' };
    case 'now':
      return { left: upwind ? 'Tack now' : 'Gybe now', right: '' };
    default:
      return { left: upwind ? 'Mark downwind' : 'Mark upwind', right: '' };
  }
}

/** The leg after the tack: "then 2.1 nm on port" ("stbd" when the boat is on port now). */
export function afterText(advice: TackAdvice, starboard: boolean, unit: 'nmi' | 'km'): string {
  return advice.state === 'sail'
    ? `then ${distanceText(advice.after, unit)} on ${starboard ? 'port' : 'stbd'}`
    : '';
}

// --- Rows ---------------------------------------------------------------------------------------

/** The performance tile's rows, in this order: the caption above the %, the rest below its bar. */
export const PERFORMANCE_ROWS = ['caption', 'speed', 'vmg', 'angle', 'hint'] as const;
/** Dropped first to last while the % is short of room. */
export const PERFORMANCE_DROP = [2, 4, 3, 1, 0] as const;
/** The tack tile's rows: the caption above the heading, the rest below it. */
export const TACK_ROWS = ['caption', 'advice', 'after', 'mark'] as const;
export const TACK_DROP = [3, 2, 0, 1] as const;

export interface SailingRows {
  /** Line height of the rows' font. */
  line: number;
  /** Which rows show, by index. */
  show: boolean[];
  /** Where the big value's band starts below the content top, and how tall it is. */
  top: number;
  height: number;
}

/**
 * Rows for a `width` x `height` content box (device pixels) with the full fonts' line heights
 * `ladder`: the rows' font is the largest at most SAILING_FIT.linePercent % of the height that fits
 * SAILING_FIT.lineWidths times in the width; the rows `want`ed are dropped in `drop` order while the
 * band left would be under SAILING_FIT.minBody. Row 0 sits above the band, the others below it.
 */
export function sailingRows(
  width: number,
  height: number,
  ladder: readonly number[],
  want: readonly boolean[],
  drop: readonly number[],
): SailingRows {
  const sorted = [...ladder].sort((x, y) => x - y);
  let line = sorted[0] ?? 0;
  for (const l of sorted) {
    if (l * 100 <= height * SAILING_FIT.linePercent && l * SAILING_FIT.lineWidths <= width)
      line = l;
  }
  const show = [...want];
  const count = () => show.filter(Boolean).length;
  for (const i of drop) {
    if (height - count() * line >= SAILING_FIT.minBody) break;
    show[i] = false;
  }
  return { line, show, top: show[0] ? line : 0, height: height - count() * line };
}

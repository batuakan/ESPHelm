/**
 * Race start timer (ADR-0063): its countdown, beeps, text and rows, the one definition shared by
 * the editor preview and the firmware (firmware/components/esphelm_runtime/esphelm_race.h mirrors
 * it; fixtures/race.cases.json proves they agree). The timer and the start line are the
 * signalk-racer plugin's: it publishes the time to the start, the distance and time to the line,
 * the time to burn and the line's bias under `navigation.racing`, and the display only shows them.
 * Times in milliseconds or seconds as named, distances in metres.
 *
 * The countdown is kept as the time left to the gun, `leftMs`: above zero it counts down, at or
 * below zero the race is on and `-leftMs` is the race time.
 */
import { RACE_FIT } from './tiles.js';
import { UNITS, toDisplay } from './units.js';

/** Rounded half up, as the firmware's floor(v + 0.5). */
const round = (v: number) => Math.floor(v + 0.5);

/** signalk-racer's paths (navigation.racing.*) the race timer reads. */
export const RACE_PATHS = {
  timeToStart: 'navigation.racing.timeToStart',
  startTime: 'navigation.racing.startTime',
  distanceStartline: 'navigation.racing.distanceStartline',
  timeToLine: 'navigation.racing.timeToLine',
  timeToBurn: 'navigation.racing.timeToBurn',
  stbLineBias: 'navigation.racing.stbLineBias',
  startLineStb: 'navigation.racing.startLineStb',
  startLinePort: 'navigation.racing.startLinePort',
} as const;
/** signalk-racer's PUT handlers the race timer's buttons use. */
export const RACE_PUTS = {
  startTime: 'navigation.racing.setStartTime',
  startLine: 'navigation.racing.setStartLine',
} as const;

// --- Countdown ----------------------------------------------------------------------------------

export type RacePhase = 'idle' | 'counting' | 'racing';

/** Whole seconds as "4:59", from an hour "1:04:12". Negative counts as zero; stops at 99:59:59. */
export function clockText(seconds: number): string {
  const s = Math.min(359999, Math.max(0, Math.floor(seconds)));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/**
 * The big text. Idle: signalk-racer's countdown length (`idleSeconds`). Counting: the seconds left
 * rounded up, so "0:01" shows until the gun. Racing: the race time rounded down. "--:--" when
 * unknown (no signalk-racer, or the race on and the display's clock not set).
 */
export function countdownText(
  phase: RacePhase,
  leftMs: number | null,
  idleSeconds: number | null,
): string {
  if (phase === 'idle') return idleSeconds === null ? '--:--' : clockText(idleSeconds);
  if (leftMs === null) return '--:--';
  if (phase === 'counting') return clockText(Math.ceil(leftMs / 1000));
  return clockText(Math.floor(-leftMs / 1000));
}

export function raceCaption(phase: RacePhase): string {
  return phase === 'idle' ? 'Start' : phase === 'counting' ? 'Start in' : 'Racing';
}

export type RaceBeep = 'none' | 'short' | 'long' | 'gun';

/**
 * The beep due as the time left went from `prevMs` to `leftMs` (one loop of the display): a long
 * one at each whole minute, a short one every 10 s in the last minute and every second in the
 * last 10, the gun at zero. Marks are crossings, so a late loop neither misses nor repeats one;
 * when several were crossed at once only the loudest plays. Nothing when time didn't go forward.
 */
export function raceBeep(prevMs: number, leftMs: number): RaceBeep {
  if (!(prevMs > leftMs)) return 'none';
  if (prevMs > 0 && leftMs <= 0) return 'gun';
  if (leftMs <= 0) return 'none';
  const crossed = (step: number) =>
    Math.floor((prevMs - 1) / step) > Math.floor((leftMs - 1) / step);
  if (crossed(60000)) return 'long';
  if (leftMs <= 60000 && crossed(10000)) return 'short';
  if (leftMs <= 10000 && crossed(1000)) return 'short';
  return 'none';
}

// --- Text ---------------------------------------------------------------------------------------

export type RaceDistanceUnitId = 'm' | 'ft';

/** "84 m", "276 ft": whole units. */
export function raceDistanceText(m: number, unit: RaceDistanceUnitId): string {
  return `${round(Math.max(0, toDisplay(m, unit)))} ${UNITS[unit].label}`;
}

/** What the line row can say: no signalk-racer, an end to ping, or the line. */
export type LineStatus = 'no_racer' | 'ping_both' | 'ping_boat' | 'ping_pin' | 'ok';

/**
 * The line row: the distance to the line, "Line 12 m", or "OCS 3 m" before the gun on the course
 * side (signalk-racer's distance is negative there; after the gun crossing is the start), and the
 * time to it; or what is missing.
 */
export function lineTexts(
  status: LineStatus,
  phase: RacePhase,
  distance: number | null,
  seconds: number | null,
  unit: RaceDistanceUnitId,
): { left: string; right: string } {
  switch (status) {
    case 'no_racer':
      return { left: 'No signalk-racer', right: '' };
    case 'ping_both':
      return { left: 'Ping both ends', right: '' };
    case 'ping_boat':
      return { left: 'Ping boat end', right: '' };
    case 'ping_pin':
      return { left: 'Ping pin end', right: '' };
    default: {
      if (distance === null) return { left: 'Line', right: '--' };
      const ocs = distance < 0 && phase !== 'racing';
      return {
        left: `${ocs ? 'OCS' : 'Line'} ${raceDistanceText(Math.abs(distance), unit)}`,
        right: seconds === null ? '' : clockText(round(seconds)),
      };
    }
  }
}

/** True when the line row shows OCS (in the alarm colour). */
export function raceOcs(status: LineStatus, phase: RacePhase, distance: number | null): boolean {
  return status === 'ok' && distance !== null && distance < 0 && phase !== 'racing';
}

/**
 * signalk-racer's time to burn while counting: "+2:37", or "-0:12" when late; "--" when unknown or
 * not counting.
 */
export function burnText(phase: RacePhase, seconds: number | null): string {
  if (seconds === null || phase !== 'counting') return '--';
  const burn = round(seconds);
  return `${burn < 0 ? '-' : '+'}${clockText(Math.abs(burn))}`;
}

/**
 * signalk-racer's line bias for the starboard (boat) end, in metres: "Boat +4 m" when positive,
 * "Pin +12 m" when negative, "Square" when it rounds to nothing in the unit, "--" when unknown.
 */
export function favouredText(bias: number | null, unit: RaceDistanceUnitId): string {
  if (bias === null) return '--';
  if (round(toDisplay(Math.abs(bias), unit)) === 0) return 'Square';
  return `${bias > 0 ? 'Boat' : 'Pin'} +${raceDistanceText(Math.abs(bias), unit)}`;
}

// --- Rows ---------------------------------------------------------------------------------------

/**
 * The race timer's rows, in this order: the caption above the countdown; below it the buttons
 * (Start or Sync, −1, +1, Reset), the line, the time to burn, the favoured end, and the ping
 * buttons (Boat end, Pin end).
 */
export const RACE_ROWS = ['caption', 'controls', 'line', 'burn', 'favoured', 'pings'] as const;
/** Dropped first to last while the countdown is short of room; the buttons always stay. */
export const RACE_DROP = [5, 4, 3, 2, 0] as const;
/** The rows that are buttons, `button` tall. */
export const RACE_BUTTON_ROWS = [1, 5] as const;

export interface RaceRows {
  /** Line height of the rows' font. */
  line: number;
  /** Height of a button row. */
  button: number;
  /** Which rows show, by index. */
  show: boolean[];
  /** Where the countdown's band starts below the content top, and how tall it is. */
  top: number;
  height: number;
}

/**
 * Rows for a `width` x `height` content box (device pixels) with the full fonts' line heights
 * `ladder`, as the sailing tiles' (sailingRows) but with button rows: the rows `want`ed are
 * dropped in RACE_DROP order while the band left would be under RACE_FIT.minBody.
 */
export function raceRows(
  width: number,
  height: number,
  ladder: readonly number[],
  want: readonly boolean[],
): RaceRows {
  const sorted = [...ladder].sort((x, y) => x - y);
  let line = sorted[0] ?? 0;
  for (const l of sorted) {
    if (l * 100 <= height * RACE_FIT.linePercent && l * RACE_FIT.lineWidths <= width) line = l;
  }
  const button = Math.max(RACE_FIT.minButton, round((line * RACE_FIT.buttonLines) / 10));
  const show = [...want];
  show[1] = true;
  const used = () =>
    show.reduce(
      (sum, on, i) =>
        sum + (on ? ((RACE_BUTTON_ROWS as readonly number[]).includes(i) ? button : line) : 0),
      0,
    );
  for (const i of RACE_DROP) {
    if (height - used() >= RACE_FIT.minBody) break;
    show[i] = false;
  }
  return { line, button, show, top: show[0] ? line : 0, height: height - used() };
}

import Type from 'typebox';
import type { UnitId } from './primitives.js';
import { HISTORY } from './tiles.js';
import { UNITS, toDisplay } from './units.js';

/**
 * History from the server (ADR-0049): the plugin asks SignalK's History API for a value the
 * display records (historySeries) and sends it resampled to the display's own grid, so a graph
 * or history popup is full right after a boot. The display fills only the points it hasn't
 * recorded itself. Parsed and checked again on the device (history_backfill.h).
 */

/**
 * One point: mean, min and max in SI units (the display converts them as it does live values),
 * or null for a gap. For an angle (ADR-0052) the mean is the circular mean, and min and max are
 * the extremes unwrapped around it, so they may lie outside the unit's range.
 */
export const HistoryBackfillPoint = Type.Union([
  Type.Tuple([Type.Number(), Type.Number(), Type.Number()]),
  Type.Null(),
]);
export type HistoryBackfillPoint = Type.Static<typeof HistoryBackfillPoint>;

/** GET /signalk/v1/api/esphelm/devices/:id/history/:key?windows=N */
export const HistoryBackfill = Type.Object(
  {
    key: Type.String({
      minLength: 1,
      maxLength: 160,
      description: 'The series key (historySeries): the tile id, or "<tile id>/<name>".',
    }),
    windows: Type.Array(
      Type.Array(HistoryBackfillPoint, {
        minItems: HISTORY.points,
        maxItems: HISTORY.points,
        description: 'The window, oldest point first, the last one ending now.',
      }),
      {
        minItems: 1,
        maxItems: HISTORY.windows.length,
        description: 'The windows of HISTORY.windows the display keeps, shortest first.',
      },
    ),
  },
  { additionalProperties: false },
);
export type HistoryBackfill = Type.Static<typeof HistoryBackfill>;

/**
 * Whether a value is an angle (its unit wraps, ADR-0052). The plugin fills it from samples of the
 * provider (`first`), averaged on the circle: providers average raw radians, so 359° and 1° would
 * become 180°. Mirrored by ValueHistory::circular() on the display.
 */
export function historyIsAngle(unit: UnitId | undefined): boolean {
  return unit !== undefined && UNITS[unit].wrap !== null;
}

/**
 * A point of the answer in display units, as the display reads it (parse_history_backfill): the
 * mean through toDisplay, and for an angle min and max, sent unwrapped around the mean, moved by
 * the same whole turns as the mean. Null stays null.
 */
export function backfillPointToDisplay(
  point: HistoryBackfillPoint,
  unit: UnitId | undefined,
): [number, number, number] | null {
  if (point === null) return null;
  if (unit === undefined) return [point[0], point[1], point[2]];
  const u = UNITS[unit];
  const linear = (si: number): number => si * u.factor + u.offset;
  const mean = toDisplay(point[0], unit);
  const turn = u.wrap ? mean - linear(point[0]) : 0;
  return u.wrap
    ? [mean, linear(point[1]) + turn, linear(point[2]) + turn]
    : [mean, toDisplay(point[1], unit), toDisplay(point[2], unit)];
}

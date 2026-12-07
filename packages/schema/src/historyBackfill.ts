import Type from 'typebox';
import type { UnitId } from './primitives.js';
import { HISTORY } from './tiles.js';
import { UNITS } from './units.js';

/**
 * History from the server (ADR-0049): the plugin asks SignalK's History API for a value the
 * display records (historySeries) and sends it resampled to the display's own grid, so a graph
 * or history popup is full right after a boot. The display fills only the points it hasn't
 * recorded itself. Parsed and checked again on the device (history_backfill.h).
 */

/**
 * One point: mean, min and max in SI units (the display converts them as it does live values),
 * or null for a gap.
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
 * Whether a value can be filled from the server. Angles can't (v1): providers average raw
 * radians, so 359° and 1° become 180°. Mirrored by ValueHistory::circular() on the display.
 */
export function historyBackfillEligible(unit: UnitId | undefined): boolean {
  return unit === undefined || UNITS[unit].wrap === null;
}

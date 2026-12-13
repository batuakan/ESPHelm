import { describe, expect, it } from 'vitest';
import {
  HISTORY,
  backfillPointToDisplay,
  historyIsAngle,
  type UnitId,
  UNIT_IDS,
  UNITS,
  validateHistoryBackfill,
} from '../src/index.js';
import { HISTORY_BACKFILL_CASES, historyBackfillBody } from './fixtures.js';

describe('history response (ADR-0049)', () => {
  it.each(HISTORY_BACKFILL_CASES)('$note', (c) => {
    let doc: unknown;
    let parsed = true;
    try {
      doc = JSON.parse(historyBackfillBody(c));
    } catch {
      parsed = false;
    }
    expect(parsed && validateHistoryBackfill(doc).ok).toBe(c.expected.valid);
  });

  it('every accepted case is valid, and reads in display units as the display reads it', () => {
    for (const c of HISTORY_BACKFILL_CASES) {
      if (c.expected.ok) expect(c.expected.valid).toBe(true);
      // The first point of an accepted case, as the editor converts it (backfillPointToDisplay).
      if (!c.expected.ok || !c.expected.first || !c.body || c.body.gapEvery !== undefined) continue;
      const got = backfillPointToDisplay(c.body.fill, c.unit as UnitId | undefined)!;
      c.expected.first.forEach((v, k) => expect(got[k], c.note).toBeCloseTo(v, 6));
    }
  });

  it('fits the largest response in the body limit', () => {
    const point = '[-1.23457e+06,-1.23457e+06,-1.23457e+06]';
    const window = `[${Array<string>(HISTORY.points).fill(point).join(',')}]`;
    const body = `{"key":"${'k'.repeat(160)}","windows":[${Array<string>(HISTORY.windows.length).fill(window).join(',')}]}`;
    expect(body.length).toBeLessThanOrEqual(HISTORY.backfillMaxBody);
  });
});

describe('historyIsAngle', () => {
  it('is true for the units that wrap', () => {
    for (const id of UNIT_IDS) expect(historyIsAngle(id)).toBe(UNITS[id].wrap !== null);
    expect(historyIsAngle(undefined)).toBe(false);
    expect(historyIsAngle('deg')).toBe(true);
    expect(historyIsAngle('kn')).toBe(false);
  });
});

describe('backfillPointToDisplay', () => {
  it('keeps null, and passes a point without a unit through', () => {
    expect(backfillPointToDisplay(null, 'kn')).toBeNull();
    expect(backfillPointToDisplay([1, 2, 3], undefined)).toEqual([1, 2, 3]);
  });
});

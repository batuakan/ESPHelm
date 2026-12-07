import { describe, expect, it } from 'vitest';
import {
  HISTORY,
  historyBackfillEligible,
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

  it('every accepted case is valid, and angles are never accepted', () => {
    for (const c of HISTORY_BACKFILL_CASES) {
      if (c.expected.ok) expect(c.expected.valid).toBe(true);
      if (c.unit && !historyBackfillEligible(c.unit as UnitId)) expect(c.expected.ok).toBe(false);
    }
  });

  it('fits the largest response in the body limit', () => {
    const point = '[-1.23457e+06,-1.23457e+06,-1.23457e+06]';
    const window = `[${Array<string>(HISTORY.points).fill(point).join(',')}]`;
    const body = `{"key":"${'k'.repeat(160)}","windows":[${Array<string>(HISTORY.windows.length).fill(window).join(',')}]}`;
    expect(body.length).toBeLessThanOrEqual(HISTORY.backfillMaxBody);
  });
});

describe('historyBackfillEligible', () => {
  it('leaves out exactly the units that wrap', () => {
    for (const id of UNIT_IDS) expect(historyBackfillEligible(id)).toBe(UNITS[id].wrap === null);
    expect(historyBackfillEligible(undefined)).toBe(true);
    expect(historyBackfillEligible('deg')).toBe(false);
    expect(historyBackfillEligible('kn')).toBe(true);
  });
});

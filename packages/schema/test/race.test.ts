// Race start timer (ADR-0063): race.ts must reproduce fixtures/race.cases.json, as esphelm_race.h
// must (race.cpp.test.ts).
import { describe, expect, it } from 'vitest';
import {
  burnText,
  clockText,
  countdownText,
  favouredText,
  lineTexts,
  raceBeep,
  raceCaption,
  raceDistanceText,
  raceOcs,
  raceRows,
} from '../src/index.js';
import { RACE_CASES as C } from './fixtures.js';

describe('race timer countdown', () => {
  it('writes times', () => {
    for (const c of C.clockText) expect(clockText(c.seconds)).toBe(c.expected);
    for (const c of C.countdownText)
      expect(countdownText(c.phase, c.leftMs, c.idleSeconds), JSON.stringify(c)).toBe(c.expected);
    for (const c of C.caption) expect(raceCaption(c.phase)).toBe(c.expected);
  });
  it('beeps on crossings', () => {
    for (const c of C.beep)
      expect(raceBeep(c.prevMs, c.leftMs), JSON.stringify(c)).toBe(c.expected);
  });
});

describe("race timer rows from signalk-racer's values", () => {
  it('writes the rows', () => {
    for (const c of C.distanceText) expect(raceDistanceText(c.m, c.unit)).toBe(c.expected);
    for (const c of C.lineTexts) {
      expect(
        lineTexts(c.status, c.phase, c.distance, c.seconds, c.unit),
        JSON.stringify(c),
      ).toEqual(c.expected);
      expect(raceOcs(c.status, c.phase, c.distance), JSON.stringify(c)).toBe(c.ocs);
    }
    for (const c of C.burnText)
      expect(burnText(c.phase, c.seconds), JSON.stringify(c)).toBe(c.expected);
    for (const c of C.favouredText)
      expect(favouredText(c.bias, c.unit), JSON.stringify(c)).toBe(c.expected);
  });
  it('fits the rows', () => {
    for (const c of C.rows)
      expect(raceRows(c.width, c.height, c.ladder, c.want), JSON.stringify(c)).toEqual(c.expected);
  });
  it('drops rows in order and never the buttons', () => {
    const r = raceRows(100, 40, [10], [true, true, true, true, true, true]);
    expect(r.show).toEqual([false, true, false, false, false, false]);
  });
});

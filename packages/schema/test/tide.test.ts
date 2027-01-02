import { describe, expect, it } from 'vitest';
import {
  parseIsoUtc,
  TIDE_FETCH,
  tideCaption,
  tideExtremeText,
  tideFit,
  tideHeight,
  tideKeel,
  tideKeelShown,
  tideKeelText,
  tideLevelAt,
  tideNext,
  tideRange,
  tideRising,
  tideTime,
  validateLayout,
  validateTide,
} from '../src/index.js';
import { TIDE_CASES } from './fixtures.js';

const { series, extremes } = TIDE_CASES;

describe('tide maths (tide.ts)', () => {
  it.each(TIDE_CASES.levelAt)('level at $t', ({ t, expected }) => {
    const v = tideLevelAt(series, t);
    if (expected === null) expect(v).toBeNull();
    else expect(v).toBeCloseTo(expected, 9);
  });
  it.each(TIDE_CASES.next)('next after $t', ({ t, high, low }) => {
    const n = tideNext(extremes, t);
    expect(n.high?.time ?? null).toBe(high);
    expect(n.low?.time ?? null).toBe(low);
  });
  it.each(TIDE_CASES.rising)('rising at $t', ({ t, expected }) => {
    expect(tideRising(series, extremes, t)).toBe(expected);
  });
  it.each(TIDE_CASES.range)('range $from..$to keel $keel', ({ from, to, keel, expected }) => {
    const r = tideRange(series, extremes, from, to, keel);
    if (expected === null) return expect(r).toBeNull();
    expect(r!.lo).toBeCloseTo(expected.lo, 9);
    expect(r!.hi).toBeCloseTo(expected.hi, 9);
  });
});

describe('the keel on the curve (ADR-0058)', () => {
  it.each(TIDE_CASES.keel)('$note', ({ now, to, underKeel, expected }) => {
    const k = tideKeel(series, extremes, now, to, underKeel);
    if (expected === null) return expect(k).toBeNull();
    expect(k!.level).toBeCloseTo(expected.level, 9);
    expect(k!.least).toBeCloseTo(expected.least, 9);
    expect(k!.dry).toBe(expected.dry);
  });
  it.each(TIDE_CASES.keelShown)('least $least under $shallow at $speed', (c) => {
    expect(tideKeelShown({ level: 0, least: c.least, dry: null }, c.shallow, c.speed)).toBe(
      c.expected,
    );
  });
  it('is not shown without a keel', () => {
    expect(tideKeelShown(null, 2, null)).toBe(false);
  });
  it.each(TIDE_CASES.keelText)('$expected', (c) => {
    const k = { level: 0, least: c.least, dry: c.dry };
    expect(tideKeelText(k, c.now, c.offset, c.hour12, c.unit)).toBe(c.expected);
  });
});

describe('tide tile text and layout (tide.ts)', () => {
  it.each(TIDE_CASES.fit)('$width x $height', (c) => {
    expect(tideFit(c.width, c.height, c.line, c.header)).toEqual(c.expected);
  });
  it.each(TIDE_CASES.height)('$m in $unit', ({ m, unit, expected }) => {
    expect(tideHeight(m, unit)).toBe(expected);
  });
  it.each(TIDE_CASES.time)('$utc offset $offset', ({ utc, offset, hour12, expected }) => {
    expect(tideTime(utc, offset, hour12)).toBe(expected);
  });
  it.each(TIDE_CASES.extremeText)('$expected', ({ high, time, height, long, expected }) => {
    expect(tideExtremeText(high, time, height, long)).toBe(expected);
  });
  it.each(TIDE_CASES.caption)('caption $expected', ({ label, station, noStation, expected }) => {
    expect(tideCaption(label, station ?? undefined, noStation)).toBe(expected);
  });
});

describe('tide answer (ADR-0057)', () => {
  it.each(TIDE_CASES.answers)('$note', (c) => {
    let doc: unknown;
    let parsed = true;
    try {
      doc = JSON.parse(c.raw);
    } catch {
      parsed = false;
    }
    // Times the schema only types as strings: the display refuses one that isn't a time.
    const times = (d: { updated?: unknown; start?: unknown; extremes?: { time?: unknown }[] }) =>
      [d.updated, d.start, ...(d.extremes ?? []).map((e) => e.time)].every(
        (t) => typeof t === 'string' && parseIsoUtc(t) !== null,
      );
    const ok = parsed && validateTide(doc).ok && times(doc as never);
    expect(ok).toBe(c.ok);
    if (c.ok) {
      const t = doc as { levels: unknown[]; extremes: unknown[] };
      expect(t.levels.length).toBe(c.levels);
      expect(t.extremes.length).toBe(c.extremes);
    }
  });

  it('fits the largest answer in the body limit', () => {
    const long = -1.2345678901234567e-300;
    const body = JSON.stringify({
      updated: '2030-01-07T10:00:00.000Z',
      station: 'x'.repeat(TIDE_FETCH.stationMax),
      datum: 'MLLW',
      start: '2030-01-06T22:00:00.000Z',
      step: TIDE_FETCH.stepSeconds,
      // The plugin rounds to the millimetre: at most "-12.345".
      levels: Array<number>(TIDE_FETCH.maxLevels).fill(-12.345),
      extremes: Array(TIDE_FETCH.maxExtremes).fill({
        time: '2030-01-07T10:00:00.000Z',
        level: long,
        high: false,
      }),
    });
    expect(validateTide(JSON.parse(body)).ok).toBe(true);
    expect(body.length).toBeLessThanOrEqual(TIDE_FETCH.maxBody);
  });
});

describe('tide tile', () => {
  const layout = (tile: object) => ({
    version: 1,
    id: 'l',
    name: 'L',
    theme: 'day',
    pages: [{ id: 'p', kind: 'grid', title: 'P', grid: { cols: 3, rows: 3 }, tiles: [tile] }],
  });
  it('accepts a tile with no fields of its own', () => {
    expect(validateLayout(layout({ type: 'tide', id: 't', x: 0, y: 0, w: 3, h: 1 })).ok).toBe(true);
  });
  it('accepts a keel with its paths and a shallow limit (ADR-0058)', () => {
    const tile = {
      type: 'tide',
      id: 't',
      x: 0,
      y: 0,
      w: 3,
      h: 1,
      depth: 'environment.depth.belowKeel',
      speed: 'navigation.speedOverGround',
      shallow: 1.5,
    };
    expect(validateLayout(layout(tile)).ok).toBe(true);
  });
  it('refuses a shallow limit of zero or less', () => {
    const tile = { type: 'tide', id: 't', x: 0, y: 0, w: 3, h: 1, depth: 'a.b', shallow: 0 };
    expect(validateLayout(layout(tile)).ok).toBe(false);
  });
  it('accepts feet and 12-hour times', () => {
    const tile = { type: 'tide', id: 't', x: 0, y: 0, w: 3, h: 1, unit: 'ft', hour12: true };
    expect(validateLayout(layout(tile)).ok).toBe(true);
  });
});

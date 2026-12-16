import { describe, expect, it } from 'vitest';
import {
  FORECAST_FETCH,
  FORECAST_MAX_DAYS,
  forecastFit,
  forecastIcon,
  forecastRain,
  forecastWind,
  forecastArrowDegrees,
  forecastTemps,
  forecastWeekday,
  validateForecast,
  validateLayout,
  WEATHER_DESCRIPTION_MAX,
} from '../src/index.js';
import { FORECAST_CASES } from './fixtures.js';

describe('forecast tile text (forecast.ts)', () => {
  it.each(FORECAST_CASES.icons)('icon of "$text" is $expected', ({ text, expected }) => {
    expect(forecastIcon(text)).toBe(expected);
  });
  it.each(FORECAST_CASES.weekdays)('$date (today $today) is "$expected"', (c) => {
    expect(forecastWeekday(c.date, c.today)).toBe(c.expected);
  });
  it.each(FORECAST_CASES.temps)('high $high low $low $unit', (c) => {
    expect(forecastTemps(c.high, c.low, c.unit)).toBe(c.expected);
  });
  it.each(FORECAST_CASES.rain)('rain $m m', ({ m, expected }) => {
    expect(forecastRain(m)).toBe(expected);
  });
  it.each(FORECAST_CASES.wind)('wind $speed $gust $unit', ({ speed, gust, unit, expected }) => {
    expect(forecastWind(speed, gust, unit)).toBe(expected);
  });
  it.each(FORECAST_CASES.arrow)('arrow from $dir', ({ dir, expected }) => {
    expect(forecastArrowDegrees(dir)).toBe(expected);
  });
  it.each(FORECAST_CASES.fit)('$width x $height, $days days', (c) => {
    expect(forecastFit(c.width, c.height, c.line, c.header, c.days, c.third)).toEqual(c.expected);
  });
});

describe('forecast answer (ADR-0055)', () => {
  it.each(FORECAST_CASES.answers)('$note', (c) => {
    let doc: unknown;
    let parsed = true;
    try {
      doc = JSON.parse(c.raw);
    } catch {
      parsed = false;
    }
    const result = parsed ? validateForecast(doc) : { ok: false };
    expect(result.ok).toBe(c.ok);
    if (c.ok) expect((doc as { days: unknown[] }).days.length).toBe(c.days);
  });

  it('fits the largest answer in the body limit', () => {
    const day = {
      date: '2026-12-16',
      icon: 'lightning_rainy',
      text: 'x'.repeat(WEATHER_DESCRIPTION_MAX),
      low: -1.2345678901234567e-300,
      high: -1.2345678901234567e-300,
      wind: -1.2345678901234567e-300,
      gust: -1.2345678901234567e-300,
      dir: -1.2345678901234567e-300,
      rain: -1.2345678901234567e-300,
    };
    const body = JSON.stringify({
      updated: '2026-12-16T09:00:00.000Z',
      days: Array<typeof day>(FORECAST_MAX_DAYS).fill(day),
    });
    expect(validateForecast(JSON.parse(body)).ok).toBe(true);
    expect(body.length).toBeLessThanOrEqual(FORECAST_FETCH.maxBody);
  });
});

describe('forecast tile', () => {
  const layout = (tile: object) => ({
    version: 1,
    id: 'l',
    name: 'L',
    theme: 'day',
    pages: [{ id: 'p', kind: 'grid', title: 'P', grid: { cols: 3, rows: 3 }, tiles: [tile] }],
  });
  it('accepts a tile with no fields of its own', () => {
    expect(validateLayout(layout({ type: 'forecast', id: 'f', x: 0, y: 0, w: 3, h: 1 })).ok).toBe(
      true,
    );
  });
  it('refuses days outside 1..7', () => {
    for (const days of [0, 8]) {
      const r = validateLayout(layout({ type: 'forecast', id: 'f', x: 0, y: 0, w: 3, h: 1, days }));
      expect(r.ok).toBe(false);
      expect(r.errors[0]!.code).toBe('OUT_OF_RANGE');
    }
  });
});

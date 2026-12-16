import { describe, expect, it } from 'vitest';
import {
  compassPoint,
  validateLayout,
  WEATHER_ICON_NAMES,
  WEATHER_ICONS,
  weatherDescription,
  weatherForecastDefaults,
  weatherIcon,
  weatherLowHigh,
  weatherRows,
  weatherSensorDefaults,
  weatherWind,
} from '../src/index.js';
import { WEATHER_CASES } from './fixtures.js';

describe('weather tile text (weather.ts)', () => {
  it.each(WEATHER_CASES.icons)('icon of $value is $expected', ({ value, expected }) => {
    expect(weatherIcon(value)).toBe(expected);
  });
  it.each(WEATHER_CASES.compass)('$rad rad is $expected', ({ rad, expected }) => {
    expect(compassPoint(rad)).toBe(expected);
  });
  it.each(WEATHER_CASES.descriptions)('description "$text"', ({ text, expected }) => {
    expect(weatherDescription(text)).toBe(expected);
  });
  it.each(WEATHER_CASES.lowHigh)('low $low high $high $unit', ({ low, high, unit, expected }) => {
    expect(weatherLowHigh(low, high, unit)).toBe(expected);
  });
  it.each(WEATHER_CASES.wind)(
    'wind $speed $point $gust',
    ({ speed, unit, point, gust, expected }) => {
      expect(weatherWind(speed, unit, point, gust)).toBe(expected);
    },
  );
  it.each(WEATHER_CASES.rows)(
    '$rows rows in $height px',
    ({ height, line, header, rows, expected }) => {
      expect(weatherRows(height, line, header, rows)).toBe(expected);
    },
  );
});

describe('weather icons', () => {
  it.each(WEATHER_ICON_NAMES)('%s flattens to closed contours inside the box', (name) => {
    const contours = WEATHER_ICONS[name];
    expect(contours.length).toBeGreaterThan(0);
    for (const c of contours) {
      expect(c.length % 2).toBe(0);
      expect(c.length).toBeGreaterThanOrEqual(6);
      for (const v of c) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('weather presets', () => {
  const layout = (tile: object) => ({
    version: 1,
    id: 'w',
    theme: 'day',
    pages: [
      {
        kind: 'grid',
        id: 'p',
        grid: { cols: 1, rows: 1 },
        tiles: [{ type: 'weather', id: 't', x: 0, y: 0, w: 1, h: 1, ...tile }],
      },
    ],
  });
  it('the forecast and sensor presets are valid tiles', () => {
    expect(validateLayout(layout(weatherForecastDefaults())).ok).toBe(true);
    expect(validateLayout(layout(weatherSensorDefaults())).ok).toBe(true);
  });
  it('the forecast preset keeps hourly values fresh for two hours', () => {
    const d = weatherForecastDefaults('environment.forecast');
    for (const item of [d.temperature, d.low, d.high, d.wind, d.gust, ...d.details])
      expect(item.staleAfter).toBe(7200);
  });
});

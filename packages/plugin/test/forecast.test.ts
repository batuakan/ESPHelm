import { FORECAST_MAX_DAYS, validateForecast, type Hello } from '@esphelm/schema';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ForecastService,
  forecastDay,
  selfPosition,
  toForecast,
  type Position,
  type WeatherSource,
} from '../src/forecast.js';
import { ADMIN, device, fixture, startHarness, type Harness, type Principal } from './harness.js';

const NOW = new Date('2026-12-16T09:00:00Z');

/** Daily WeatherData as signalk-virtual-weather-sensors sends them (Open-Meteo). */
function weatherData(date: string, description: string, extra: object = {}) {
  return {
    date: `${date}T00:00:00.000Z`,
    type: 'daily',
    description,
    outside: { minTemperature: 276.15, maxTemperature: 281.15, precipitationVolume: 0.0024 },
    wind: { speedTrue: 7.2, directionTrue: 3.93, gust: 11 },
    ...extra,
  };
}

const WEEK = [
  weatherData('2026-12-15', 'Clear sky'),
  weatherData('2026-12-16', 'Light rain'),
  weatherData('2026-12-17', 'Overcast'),
  weatherData('2026-12-18', 'Partly cloudy'),
  weatherData('2026-12-19', 'Moderate snowfall'),
  weatherData('2026-12-20', 'Thunderstorm'),
  weatherData('2026-12-21', 'Fog'),
  weatherData('2026-12-22', 'Clear sky'),
];

function fakeWeather(list: () => unknown[] | Promise<unknown[]> = () => WEEK) {
  const asked: { position: Position; count: number; auth: unknown }[] = [];
  const source: WeatherSource = {
    available: () => Promise.resolve(true),
    daily: async (position, count, auth) => {
      asked.push({ position, count, auth });
      return list();
    },
  };
  return { source, asked };
}

describe('forecastDay', () => {
  it('takes the date, icon, text and values of a WeatherData', () => {
    expect(forecastDay(WEEK[1])).toEqual({
      date: '2026-12-16',
      icon: 'rainy',
      text: 'Light rain',
      low: 276.15,
      high: 281.15,
      wind: 7.2,
      gust: 11,
      dir: 3.93,
      rain: 0.0024,
    });
  });

  it('keeps what a provider leaves out out, and drops a day without a date', () => {
    expect(forecastDay({ date: '2026-12-16', type: 'daily' })).toEqual({ date: '2026-12-16' });
    expect(forecastDay({ date: 'tomorrow', description: 'Fog' })).toBeUndefined();
    expect(forecastDay(null)).toBeUndefined();
    expect(
      forecastDay({
        date: '2026-12-16',
        description: 'Bruine légère',
        outside: { maxTemperature: 'x' },
      }),
    ).toEqual({ date: '2026-12-16', text: 'Bruine lgre' });
  });
});

describe('toForecast', () => {
  it('starts at yesterday (UTC), one day more than asked, in date order', () => {
    const f = toForecast([...WEEK].reverse(), 3, NOW);
    expect(f.updated).toBe(NOW.toISOString());
    expect(f.days.map((d) => d.date)).toEqual([
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
    ]);
    expect(validateForecast(f).ok).toBe(true);
  });

  it('never sends more than FORECAST_MAX_DAYS, nor older days or doubles', () => {
    const list = [weatherData('2026-12-10', 'Fog'), ...WEEK, WEEK[2]];
    const f = toForecast(list, FORECAST_MAX_DAYS, NOW);
    expect(f.days).toHaveLength(FORECAST_MAX_DAYS);
    expect(f.days[0]!.date).toBe('2026-12-15');
    expect(validateForecast(f).ok).toBe(true);
  });
});

describe('selfPosition', () => {
  it('reads navigation.position and refuses anything else', () => {
    expect(selfPosition({ value: { latitude: 60.1, longitude: 24.9 } })).toEqual({
      latitude: 60.1,
      longitude: 24.9,
    });
    expect(selfPosition(undefined)).toBeUndefined();
    expect(selfPosition({ value: { latitude: 91, longitude: 0 } })).toBeUndefined();
    expect(selfPosition({ value: { latitude: '60', longitude: 24 } })).toBeUndefined();
  });
});

describe('ForecastService', () => {
  const pos = { latitude: 60.12, longitude: 24.94 };

  it('shares one provider answer near the same position for half an hour', async () => {
    let t = NOW.getTime();
    let here: Position = pos;
    const { source, asked } = fakeWeather();
    const s = new ForecastService(
      source,
      () => here,
      () => t,
    );
    await s.forecast(5);
    await s.forecast(3);
    here = { latitude: 60.13, longitude: 24.92 };
    await s.forecast(5);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.count).toBe(FORECAST_MAX_DAYS + 1);
    here = { latitude: 60.4, longitude: 24.95 };
    await s.forecast(5);
    expect(asked).toHaveLength(2);
    t += 31 * 60 * 1000;
    await s.forecast(5);
    expect(asked).toHaveLength(3);
  });

  it('asks again after a failure, and says NO_POSITION without one', async () => {
    let fail = true;
    const { source, asked } = fakeWeather(() => {
      if (fail) throw new Error('down');
      return WEEK;
    });
    const s = new ForecastService(
      source,
      () => pos,
      () => NOW.getTime(),
    );
    await expect(s.forecast(5)).rejects.toThrow('down');
    fail = false;
    expect((await s.forecast(5)).days.length).toBe(6);
    expect(asked).toHaveLength(2);
    const none = new ForecastService(
      source,
      () => undefined,
      () => NOW.getTime(),
    );
    await expect(none.forecast(5)).rejects.toMatchObject({ status: 409, code: 'NO_POSITION' });
  });

  it('is not available when turned off or without a provider', async () => {
    const { source } = fakeWeather();
    expect(await new ForecastService(source, () => pos).available(false)).toBe(false);
    expect(await new ForecastService(source, () => pos).available(true)).toBe(true);
    const down: WeatherSource = { ...source, available: () => Promise.reject(new Error('x')) };
    expect(await new ForecastService(down, () => pos).available(true)).toBe(false);
  });
});

describe('GET devices/:id/forecast', () => {
  let h: Harness;
  afterEach(() => h.close());
  const p4 = fixture<Hello>('hello/valid/p4.json');
  const ID = p4.deviceId;
  const hello = () =>
    h.call('POST', '/signalk/v1/api/esphelm/devices/hello', { as: device(ID), body: p4 });
  const get = (query = '?days=5', as: Principal | null = device(ID)) =>
    h.call('GET', `/signalk/v1/api/esphelm/devices/${ID}/forecast${query}`, as ? { as } : {});

  it('serves the forecast at the vessel position with the display token, and says so in hello', async () => {
    const { source, asked } = fakeWeather();
    h = await startHarness({ weather: source });
    expect(await (await hello()).json()).toMatchObject({ forecast: true });
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(validateForecast(body).ok).toBe(true);
    expect(asked[0]!.position).toEqual({ latitude: 60.15, longitude: 24.95 });
    expect(asked[0]!.auth).toBeUndefined(); // the harness sends no Authorization header
  });

  it('needs the device token of that device, and a hello first', async () => {
    h = await startHarness({ weather: fakeWeather().source });
    expect((await get()).status).toBe(404);
    await hello();
    expect((await get('', null)).status).toBe(401);
    expect((await get('', device('aabbccdd-0011-2233-0ba2-aabbccddeeff'))).status).toBe(403);
  });

  it('answers 400 for a bad day count, 409 without a position, 502 when the provider fails', async () => {
    let fail = false;
    h = await startHarness({
      weather: fakeWeather(() => {
        if (fail) throw new Error('down');
        return WEEK;
      }).source,
    });
    await hello();
    expect((await get('?days=0')).status).toBe(400);
    expect((await get('?days=8')).status).toBe(400);
    expect((await get('?days=x')).status).toBe(400);
    h.setSelf('navigation.position', undefined);
    expect((await get()).status).toBe(409);
    h.setSelf('navigation.position', { latitude: 10, longitude: 10 });
    fail = true;
    expect((await get()).status).toBe(502);
  });

  it('answers 404 without a provider, and hello says false', async () => {
    h = await startHarness({});
    expect(await (await hello()).json()).toMatchObject({ forecast: false });
    expect((await get()).status).toBe(404);
  });
});

describe('GET /plugins/esphelm/api/forecast (the editor)', () => {
  let h: Harness;
  afterEach(() => h.close());
  const get = (query: string, headers?: Record<string, string>) =>
    h.call('GET', `/plugins/esphelm/api/forecast${query}`, {
      as: ADMIN,
      ...(headers ? { headers } : {}),
    });

  it('serves the forecast, passing the editor session on', async () => {
    const { source, asked } = fakeWeather();
    h = await startHarness({ weather: source });
    const res = await get('?days=5', { Cookie: 'JAUTHENTICATION=abc' });
    expect(res.status).toBe(200);
    expect(validateForecast(await res.json()).ok).toBe(true);
    expect(asked[0]!.auth).toMatchObject({ cookie: 'JAUTHENTICATION=abc' });
  });

  it('answers 204 without a provider or a position, 400 for a bad count', async () => {
    h = await startHarness({});
    expect((await get('?days=5')).status).toBe(204);
    await h.close();
    h = await startHarness({ weather: fakeWeather().source });
    expect((await get('?days=9')).status).toBe(400);
    h.setSelf('navigation.position', undefined);
    expect((await get('?days=5')).status).toBe(204);
  });
});

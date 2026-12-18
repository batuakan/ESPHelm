import { TIDE_FETCH, validateTide, type Hello } from '@esphelm/schema';
import { afterEach, describe, expect, it } from 'vitest';
import {
  TIDE_LEVELS,
  tideGridStart,
  TideService,
  tideStationName,
  toTide,
  vesselTime,
  type TidePrediction,
  type TideSource,
} from '../src/tide.js';
import { ADMIN, device, fixture, startHarness, type Harness, type Principal } from './harness.js';

const NOW = Date.parse('2030-01-07T10:07:00Z');
const M2 = 44712; // s

/** A timeline every 10 minutes and its extremes, as signalk-tides answers (a pure M2 tide). */
function prediction(
  start: number,
  end: number,
  extra: Partial<TidePrediction> = {},
): TidePrediction {
  const level = (t: number) => 1.5 + 1.2 * Math.cos(((t / 1000) * 2 * Math.PI) / M2);
  const timeline = [];
  for (let t = Math.ceil(start / 600_000) * 600_000; t <= end; t += 600_000)
    timeline.push({ time: new Date(t).toISOString(), level: level(t) });
  const extremes = [];
  for (let k = Math.ceil(start / 1000 / (M2 / 2)); (k * M2 * 1000) / 2 <= end; k++) {
    const t = (k * M2 * 1000) / 2;
    const high = k % 2 === 0;
    extremes.push({
      time: new Date(t).toISOString(),
      level: level(t),
      high,
      low: !high,
      label: high ? 'High' : 'Low',
    });
  }
  return { station: 'Test Harbour', datum: 'LAT', timeline, extremes, ...extra };
}

function fakeTides(make: (start: number, end: number) => TidePrediction = prediction) {
  const asked: { start: number; end: number; auth: unknown }[] = [];
  const source: TideSource = {
    available: () => Promise.resolve(true),
    predictions: async (start, end, auth) => {
      asked.push({ start, end, auth });
      return make(start, end);
    },
  };
  return { source, asked };
}

describe('toTide', () => {
  it('resamples the timeline onto the 15-minute grid from 12 h back, with the extremes in it', () => {
    const start = tideGridStart(NOW);
    const tide = toTide(prediction(start - 3600_000, start + 62 * 3600_000), NOW);
    expect(validateTide(tide).ok).toBe(true);
    expect(tide.start).toBe('2030-01-06T22:00:00.000Z');
    expect(tide.step).toBe(TIDE_FETCH.stepSeconds);
    expect(tide.levels).toHaveLength(TIDE_LEVELS);
    expect(TIDE_LEVELS).toBe(241);
    expect(tide.station).toBe('Test Harbour');
    expect(tide.datum).toBe('LAT');
    expect(tide.updated).toBe('2030-01-07T10:07:00.000Z');
    // Levels are interpolated on the grid, to the millimetre.
    const t15 = start + 15 * 60_000;
    expect(tide.levels[1]).toBeCloseTo(1.5 + 1.2 * Math.cos(((t15 / 1000) * 2 * Math.PI) / M2), 2);
    // Every extreme in the levels' time, in order, alternating.
    const end = start + 60 * 3600_000;
    const times = tide.extremes.map((e) => Date.parse(e.time));
    expect(times.every((t) => t >= start && t <= end)).toBe(true);
    expect(tide.extremes.length).toBeGreaterThanOrEqual(9);
    expect(tide.extremes.map((e) => e.high)).toEqual(
      tide.extremes.map((_, i) => tide.extremes[0]!.high === (i % 2 === 0)),
    );
  });

  it('keeps the run of levels the timeline covers, and refuses one that covers none', () => {
    const start = tideGridStart(NOW);
    const short = toTide(prediction(start + 3600_000, start + 7200_000), NOW);
    expect(short.start).toBe(new Date(start + 3600_000).toISOString());
    expect(short.levels).toHaveLength(5);
    expect(() => toTide(prediction(start - 7200_000, start - 3600_000), NOW)).toThrow(
      'no predictions',
    );
    expect(() => toTide({ ...prediction(0, 0), timeline: [{ time: 'x' }] }, NOW)).toThrow();
  });

  it('drops a station or datum the display could not show', () => {
    const start = tideGridStart(NOW);
    const p = prediction(start, start + 3600_000, { station: '☃', datum: 'TOO LONG DATUM' });
    const tide = toTide(p, NOW);
    expect(tide.station).toBeUndefined();
    expect(tide.datum).toBeUndefined();
  });
});

describe('tideStationName', () => {
  it('drops accents and anything else not printable ASCII, and shortens', () => {
    expect(tideStationName("Île d'Yeu  (Port-Joinville)")).toBe("Ile d'Yeu (Port-Joinvill");
    expect(tideStationName('Göteborg')).toBe('Goteborg');
    expect(tideStationName('  ')).toBeUndefined();
    expect(tideStationName(7)).toBeUndefined();
  });
});

describe('vesselTime', () => {
  const server = Date.parse('2026-10-24T12:00:00Z');
  it('takes navigation.datetime received in the last five minutes, moved on since', () => {
    const node = { value: '2030-01-07T10:00:00.000Z', timestamp: '2026-10-24T11:59:00.000Z' };
    expect(vesselTime(node, server)).toBe(Date.parse('2030-01-07T10:01:00Z'));
  });
  it("uses the server's clock without one, or an old one", () => {
    expect(vesselTime(undefined, server)).toBe(server);
    expect(vesselTime({ value: 'soon', timestamp: '2026-10-24T12:00:00Z' }, server)).toBe(server);
    const old = { value: '2030-01-07T10:00:00.000Z', timestamp: '2026-10-24T11:50:00.000Z' };
    expect(vesselTime(old, server)).toBe(server);
  });
});

describe('TideService', () => {
  it('shares one answer for half an hour, and asks again when the vessel time jumps', async () => {
    let t = NOW;
    let vessel = NOW;
    const { source, asked } = fakeTides();
    const s = new TideService(
      source,
      () => vessel,
      () => t,
    );
    const a = await s.tide();
    t += 60_000;
    vessel += 60_000;
    expect(await s.tide()).toBe(a);
    expect(asked).toHaveLength(1);
    // The window asked: an hour before the grid to two hours after it.
    expect(asked[0]!.start).toBe(tideGridStart(NOW) - 3600_000);
    expect(asked[0]!.end - asked[0]!.start).toBe(62 * 3600_000);
    vessel += 3600_000; // a GPS clock that jumped
    await s.tide();
    expect(asked).toHaveLength(2);
    t += 31 * 60_000;
    vessel += 31 * 60_000;
    await s.tide();
    expect(asked).toHaveLength(3);
  });

  it('asks again after a failure', async () => {
    let fail = true;
    const { source, asked } = fakeTides((start, end) => {
      if (fail) throw new Error('down');
      return prediction(start, end);
    });
    const s = new TideService(
      source,
      () => NOW,
      () => NOW,
    );
    await expect(s.tide()).rejects.toThrow('down');
    fail = false;
    expect((await s.tide()).levels).toHaveLength(241);
    expect(asked).toHaveLength(2);
  });

  it('is not available when turned off or without signalk-tides', async () => {
    const { source } = fakeTides();
    expect(await new TideService(source, () => NOW).available(false)).toBe(false);
    expect(await new TideService(source, () => NOW).available(true)).toBe(true);
    const down: TideSource = { ...source, available: () => Promise.reject(new Error('x')) };
    expect(await new TideService(down, () => NOW).available(true)).toBe(false);
  });
});

describe('GET devices/:id/tide', () => {
  let h: Harness;
  afterEach(() => h.close());
  const p4 = fixture<Hello>('hello/valid/p4.json');
  const ID = p4.deviceId;
  const hello = () =>
    h.call('POST', '/signalk/v1/api/esphelm/devices/hello', { as: device(ID), body: p4 });
  const get = (as: Principal | null = device(ID)) =>
    h.call('GET', `/signalk/v1/api/esphelm/devices/${ID}/tide`, as ? { as } : {});

  it("serves the tide for the vessel's time with the display token, and says so in hello", async () => {
    const { source, asked } = fakeTides();
    h = await startHarness({ tides: source });
    h.setSelf('navigation.datetime', '2030-01-07T10:07:00.000Z');
    expect(await (await hello()).json()).toMatchObject({ tide: true });
    const res = await get();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { start: string };
    expect(validateTide(body).ok).toBe(true);
    expect(body.start).toBe('2030-01-06T22:00:00.000Z');
    expect(asked[0]!.auth).toBeUndefined(); // the harness sends no Authorization header
  });

  it('needs the device token of that device, and a hello first', async () => {
    h = await startHarness({ tides: fakeTides().source });
    expect((await get()).status).toBe(404);
    await hello();
    expect((await get(null)).status).toBe(401);
    expect((await get(device('aabbccdd-0011-2233-0ba2-aabbccddeeff'))).status).toBe(403);
  });

  it('passes on what signalk-tides says: no position, no station, a failure', async () => {
    let fail: Error | undefined;
    h = await startHarness({
      tides: fakeTides((start, end) => {
        if (fail) throw fail;
        return prediction(start, end);
      }).source,
    });
    await hello();
    const { TideError } = await import('../src/tide.js');
    fail = new TideError(409, 'NO_POSITION', 'x');
    expect((await get()).status).toBe(409);
    fail = new TideError(404, 'NO_STATION', 'x');
    expect(await (await get()).json()).toMatchObject({ error: 'NO_STATION' });
    fail = new Error('down');
    expect((await get()).status).toBe(502);
  });

  it('answers 404 without signalk-tides, and hello says false', async () => {
    h = await startHarness({});
    expect(await (await hello()).json()).toMatchObject({ tide: false });
    expect((await get()).status).toBe(404);
  });
});

describe('GET /plugins/esphelm/api/tide (the editor)', () => {
  let h: Harness;
  afterEach(() => h.close());
  const get = (headers?: Record<string, string>) =>
    h.call('GET', '/plugins/esphelm/api/tide', { as: ADMIN, ...(headers ? { headers } : {}) });

  it('serves the tide, passing the editor session on', async () => {
    const { source, asked } = fakeTides();
    h = await startHarness({ tides: source });
    const res = await get({ Cookie: 'JAUTHENTICATION=abc' });
    expect(res.status).toBe(200);
    expect(validateTide(await res.json()).ok).toBe(true);
    expect(asked[0]!.auth).toMatchObject({ cookie: 'JAUTHENTICATION=abc' });
  });

  it('answers 204 without signalk-tides or a station near', async () => {
    h = await startHarness({});
    expect((await get()).status).toBe(204);
    await h.close();
    const { TideError } = await import('../src/tide.js');
    h = await startHarness({
      tides: fakeTides(() => {
        throw new TideError(404, 'NO_STATION', 'x');
      }).source,
    });
    expect((await get()).status).toBe(204);
  });
});

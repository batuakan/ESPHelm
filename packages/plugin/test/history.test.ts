import {
  HISTORY,
  historyIsAngle,
  historySeries,
  validateHistoryBackfill,
  type Hello,
  type Layout,
} from '@esphelm/schema';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HistoryError,
  HistoryService,
  resample,
  resampleAngles,
  type HistorySource,
  type HistoryValues,
} from '../src/history.js';
import { ADMIN, device, fixture, startHarness, type Harness, type Principal } from './harness.js';

const T0 = Date.parse('2026-12-07T12:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
const SOG = 'navigation.speedOverGround';

const answer = (rows: unknown[][], path = SOG): HistoryValues => ({
  values: [
    { path, method: 'average' },
    { path, method: 'min' },
    { path, method: 'max' },
  ],
  data: rows,
});

describe('resample', () => {
  it('puts rows into their points: mean of averages, least min, greatest max', () => {
    const a = answer([
      [iso(T0 + 1000), 2, 1, 3],
      [iso(T0 + 4000), 4, 3.5, 6],
      [iso(T0 + 5000), 10, 9, 11],
    ]);
    const pts = resample(a, SOG, T0, 5000, 4);
    expect(pts).toEqual([[3, 1, 6], [10, 9, 11], null, null]);
  });

  it('skips rows outside the window, without a value, or with a bad time', () => {
    const a = answer([
      [iso(T0 - 1), 1, 1, 1],
      [iso(T0 + 20000), 1, 1, 1],
      [iso(T0 + 1000), null, 1, 1],
      ['not a time', 1, 1, 1],
      [42, 1, 1, 1],
      'not a row' as unknown as unknown[],
      [iso(T0 + 6000), 7, null, 'x'],
    ]);
    expect(resample(a, SOG, T0, 5000, 4)).toEqual([null, [7, 7, 7], null, null]);
  });

  it('takes the columns of its own path, in any order', () => {
    const a: HistoryValues = {
      values: [
        { path: 'other', method: 'average' },
        { path: SOG, method: 'max' },
        { path: SOG, method: 'average' },
      ],
      data: [[iso(T0), 99, 5, 4]],
    };
    expect(resample(a, SOG, T0, 1000, 1)).toEqual([[4, 4, 5]]);
    expect(resample(a, 'missing', T0, 1000, 1)).toEqual([null]);
  });

  it('rounds to six significant digits', () => {
    const a = answer([[iso(T0), 101325.4321, 101320.123456, 101330.98765]]);
    expect(resample(a, SOG, T0, 1000, 1)).toEqual([[101325, 101320, 101331]]);
  });
});

describe('resampleAngles', () => {
  const HDG = 'navigation.headingTrue';
  const samples = (rows: unknown[][]): HistoryValues => ({
    values: [{ path: HDG, method: 'first' }],
    data: rows,
  });
  const deg = Math.PI / 180;

  it('averages on the circle, with min and max around the mean', () => {
    const pts = resampleAngles(
      samples([
        [iso(T0 + 1000), 355 * deg],
        [iso(T0 + 2000), 5 * deg],
        [iso(T0 + 3000), 15 * deg],
        [iso(T0 + 6000), 90 * deg],
      ]),
      HDG,
      T0,
      5000,
      3,
    );
    expect(pts[0]![0]).toBeCloseTo(5 * deg, 4);
    expect(pts[0]![1]).toBeCloseTo(-5 * deg, 4); // 355° unwrapped around 5°
    expect(pts[0]![2]).toBeCloseTo(15 * deg, 4);
    expect(pts[1]).toEqual([
      expect.closeTo(90 * deg, 4),
      expect.closeTo(90 * deg, 4),
      expect.closeTo(90 * deg, 4),
    ]);
    expect(pts[2]).toBeNull();
  });

  it('takes the first sample when they cancel out, and skips what is not a sample', () => {
    const pts = resampleAngles(
      samples([
        [iso(T0), 0],
        [iso(T0 + 1000), Math.PI],
        [iso(T0 + 6000), null],
        ['bad', 1],
      ]),
      HDG,
      T0,
      5000,
      2,
    );
    expect(pts[0]![0]).toBe(0);
    expect(pts[1]).toBeNull();
    expect(resampleAngles(samples([[iso(T0), 1]]), 'other', T0, 5000, 1)).toEqual([null]);
  });
});

const graphLayout = (): Layout => fixture<Layout>('valid/graph.json');
/** The first series of a layout that isn't an angle. */
const historySeriesKey = (layout: Layout): string =>
  historySeries(layout).find((s) => !historyIsAngle(s.unit))!.key;

function fakeSource(rows: (from: Date, to: Date, step: number) => unknown[][]) {
  const calls: {
    paths: string[];
    methods: readonly string[];
    from: Date;
    to: Date;
    resolutionS: number;
  }[] = [];
  const source: HistorySource = {
    available: () => Promise.resolve(true),
    values: (q) => {
      calls.push(q);
      const r = rows(q.from, q.to, q.resolutionS * 1000);
      return Promise.resolve({
        values: q.paths.flatMap((path) => q.methods.map((method) => ({ path, method }))),
        data: r,
      });
    },
  };
  return { source, calls };
}

describe('HistoryService', () => {
  it('asks once per window for every path of the layout, and fills a series', async () => {
    const layout = graphLayout();
    const { source, calls } = fakeSource((from, to, step) => {
      const out: unknown[][] = [];
      for (let t = from.getTime() + step / 2; t < to.getTime(); t += step) {
        out.push([iso(t), ...Array<number>(calls[calls.length - 1]!.paths.length * 3).fill(1.5)]);
      }
      return out;
    });
    const svc = new HistoryService(source, () => T0);
    const key = (await import('@esphelm/schema')).historySeries(layout)[0]!.key;
    const body = await svc.series(layout, 'tag', key, 3, 'Bearer x');
    expect(validateHistoryBackfill(body).ok).toBe(true);
    expect(calls.map((c) => c.resolutionS)).toEqual([5, 30, 180]);
    expect(body.windows[0]!.slice(1).every((p) => p !== null && p[0] === 1.5)).toBe(true);
    // Another value of the same layout: the answers are reused.
    await svc.series(layout, 'tag', key, 3);
    expect(calls).toHaveLength(3);
  });

  it('refuses keys the layout lacks', async () => {
    const svc = new HistoryService(fakeSource(() => []).source, () => T0);
    await expect(svc.series(graphLayout(), 't', 'nope', 2)).rejects.toMatchObject({
      status: 404,
      code: 'NO_HISTORY',
    });
  });

  it('asks angles as samples in their own query, and averages them on the circle (ADR-0052)', async () => {
    // Every sample alternates 350° and 10°: the mean is north, not south.
    const deg = Math.PI / 180;
    const { source, calls } = fakeSource((from, to, step) => {
      const out: unknown[][] = [];
      let k = 0;
      for (let t = from.getTime(); t < to.getTime(); t += step)
        out.push([iso(t), (k++ % 2 === 0 ? 350 : 10) * deg]);
      return out;
    });
    const svc = new HistoryService(source, () => T0);
    const body = await svc.series(graphLayout(), 'tag', 'hdg', 2);
    expect(validateHistoryBackfill(body).ok).toBe(true);
    expect(calls.map((c) => [c.paths, c.methods, c.resolutionS])).toEqual([
      [['navigation.headingTrue'], ['first'], 1],
      [['navigation.headingTrue'], ['first'], 5],
    ]);
    const p = body.windows[1]![60]!;
    const mean = p[0] > Math.PI ? p[0] - 2 * Math.PI : p[0];
    expect(Math.abs(mean)).toBeLessThan(1e-4);
    expect(p[1]).toBeCloseTo(-10 * deg, 4);
    expect(p[2]).toBeCloseTo(10 * deg, 4);
    // The values of the layout are asked in another query, not this one.
    await svc.series(graphLayout(), 'tag', historySeriesKey(graphLayout()), 2);
    expect(calls.slice(2).every((c) => c.methods.join() === 'average,min,max')).toBe(true);
  });

  it('answers NO_HISTORY for an angle when the provider refuses samples', async () => {
    const source: HistorySource = {
      available: () => Promise.resolve(true),
      values: (q) =>
        q.methods.includes('first')
          ? Promise.reject(
              new HistoryError(502, 'HISTORY_FAILED', 'the History API answered 400', 400),
            )
          : Promise.reject(new HistoryError(502, 'HISTORY_FAILED', 'down', 503)),
    };
    const svc = new HistoryService(source, () => T0);
    await expect(svc.series(graphLayout(), 't', 'hdg', 2)).rejects.toMatchObject({
      status: 404,
      code: 'NO_HISTORY',
    });
    // A failing provider stays a failure for the other values.
    await expect(
      svc.series(graphLayout(), 't', historySeriesKey(graphLayout()), 2),
    ).rejects.toMatchObject({ status: 502 });
  });

  it('serves a path for the editor, in every window (ADR-0052)', async () => {
    const { source, calls } = fakeSource((from) => [[iso(from.getTime() + 60_000), 2, 1, 3]]);
    const svc = new HistoryService(source, () => T0);
    const body = await svc.pathSeries(SOG, 'kn');
    expect(body.key).toBe(SOG);
    expect(body.windows).toHaveLength(HISTORY.windows.length);
    expect(validateHistoryBackfill(body).ok).toBe(true);
    expect(calls.every((c) => c.paths.join() === SOG)).toBe(true);
  });

  it('believes available() for a minute, and never when turned off', async () => {
    let asked = 0;
    let now = T0;
    const source: HistorySource = {
      available: () => Promise.resolve(++asked > 0),
      values: () => Promise.reject(new Error('unused')),
    };
    const svc = new HistoryService(source, () => now);
    expect(await svc.available(true)).toBe(true);
    expect(await svc.available(true)).toBe(true);
    expect(asked).toBe(1);
    now += 61000;
    await svc.available(true);
    expect(asked).toBe(2);
    expect(await svc.available(false)).toBe(false);
  });

  it('treats a failing provider as unavailable', async () => {
    const source: HistorySource = {
      available: () => Promise.reject(new Error('down')),
      values: () => Promise.reject(new Error('down')),
    };
    expect(await new HistoryService(source, () => T0).available(true)).toBe(false);
  });
});

describe('GET devices/:id/history/:key', () => {
  let h: Harness;
  afterEach(() => h.close());
  const p4 = fixture<Hello>('hello/valid/p4.json');
  const ID = p4.deviceId;

  async function adopt(history?: HistorySource) {
    h = await startHarness(history ? { history } : {});
    await h.call('POST', '/signalk/v1/api/esphelm/devices/hello', { as: device(ID), body: p4 });
    await h.call('PUT', '/plugins/esphelm/api/layouts/graph', { as: ADMIN, body: graphLayout() });
    await h.call('PUT', `/plugins/esphelm/api/devices/${ID}`, {
      as: ADMIN,
      body: { state: 'adopted', layoutId: 'graph' },
    });
  }
  const key = async () => (await import('@esphelm/schema')).historySeries(graphLayout())[0]!.key;
  const get = async (k: string, query = '?windows=2', as: Principal | null = device(ID)) =>
    h.call(
      'GET',
      `/signalk/v1/api/esphelm/devices/${ID}/history/${encodeURIComponent(k)}${query}`,
      as ? { as } : {},
    );

  it('serves a series in the windows asked for, and says so in hello', async () => {
    await adopt(fakeSource(() => []).source);
    const hello = await h.call('POST', '/signalk/v1/api/esphelm/devices/hello', {
      as: device(ID),
      body: p4,
    });
    expect(await hello.json()).toMatchObject({ history: true });
    const res = await get(await key());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { windows: unknown[][] };
    expect(validateHistoryBackfill(body).ok).toBe(true);
    expect(body.windows).toHaveLength(2);
    expect(body.windows[0]).toHaveLength(HISTORY.points);
  });

  it('needs the device token of that device', async () => {
    await adopt(fakeSource(() => []).source);
    expect((await get(await key(), '', null)).status).toBe(401);
    expect(
      (await get(await key(), '', device('aabbccdd-0011-2233-0ba2-aabbccddeeff'))).status,
    ).toBe(403);
  });

  it('answers 400 for a bad windows count and 404 for an unknown key', async () => {
    await adopt(fakeSource(() => []).source);
    expect((await get(await key(), '?windows=4')).status).toBe(400);
    expect((await get(await key(), '?windows=x')).status).toBe(400);
    expect((await get('nope')).status).toBe(404);
  });

  it('answers 502 when the provider fails, and hello says false without one', async () => {
    await adopt({
      available: () => Promise.resolve(false),
      values: () => Promise.reject(new Error('down')),
    });
    const hello = await h.call('POST', '/signalk/v1/api/esphelm/devices/hello', {
      as: device(ID),
      body: p4,
    });
    expect(await hello.json()).toMatchObject({ history: false });
    expect((await get(await key())).status).toBe(502);
  });

  it('answers 404 to a device without a layout', async () => {
    h = await startHarness({ history: fakeSource(() => []).source });
    await h.call('POST', '/signalk/v1/api/esphelm/devices/hello', { as: device(ID), body: p4 });
    expect((await get('x')).status).toBe(404);
  });
});

describe('GET /plugins/esphelm/api/history (the editor, ADR-0052)', () => {
  let h: Harness;
  afterEach(() => h.close());
  const get = (query: string, as: Principal | null = ADMIN, headers?: Record<string, string>) =>
    h.call('GET', `/plugins/esphelm/api/history${query}`, {
      ...(as ? { as } : {}),
      ...(headers ? { headers } : {}),
    });

  it('serves a path in every window, passing the editor session on', async () => {
    const seen: unknown[] = [];
    const { source } = fakeSource(() => []);
    const values = source.values.bind(source);
    source.values = (q, auth) => {
      seen.push(auth);
      return values(q, auth);
    };
    h = await startHarness({ history: source });
    const res = await get(`?path=${SOG}&unit=kn`, ADMIN, { Cookie: 'JAUTHENTICATION=abc' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { key: string; windows: unknown[][] };
    expect(body.key).toBe(SOG);
    expect(body.windows).toHaveLength(HISTORY.windows.length);
    expect(validateHistoryBackfill(body).ok).toBe(true);
    expect(seen[0]).toMatchObject({ cookie: 'JAUTHENTICATION=abc' });
  });

  it('checks its query (signalk-server keeps it admin-only, see the e2e)', async () => {
    h = await startHarness({ history: fakeSource(() => []).source });
    expect((await get('?path=')).status).toBe(400);
    expect((await get(`?path=${SOG}&unit=furlongs`)).status).toBe(400);
    expect((await get('?path=a%20b')).status).toBe(400);
  });

  it('answers 204 without a history provider', async () => {
    h = await startHarness({});
    expect((await get(`?path=${SOG}`)).status).toBe(204);
  });
});

/**
 * Throwaway signalk-server for end-to-end tests: security enabled, an admin user, the
 * signalk-esphelm plugin symlinked in and enabled, a fresh config dir in the OS temp dir.
 * Never touches ~/.signalk. Used by scripts/e2e.ts and firmware/test/e2e_sdl.ts.
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLUGIN_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const ADMIN_PASSWORD = 'e2e-admin-password';

/** The subset of the `ws` client used here (loaded from the server's own dependencies). */
export interface WsClient {
  once(event: 'open', cb: () => void): void;
  once(event: 'error', cb: (err: Error) => void): void;
  on(event: 'message', cb: (data: Buffer) => void): void;
  send(data: string): void;
  close(): void;
}
type WsConstructor = new (
  url: string,
  opts: { headers: Record<string, string>; rejectUnauthorized?: boolean },
) => WsClient;

export interface JsonResponse {
  status: number;
  headers: Headers;
  body: Record<string, unknown>;
}

export interface SignalKHarness {
  base: string;
  port: number;
  version: string;
  bin: string;
  admin: string;
  log(): string;
  /** The history stand-in's mode ("ok", "empty" or "fail"), and how many queries it has had. */
  historySim: { mode(m: 'ok' | 'empty' | 'fail'): void; count(): number };
  /** The weather stand-in's mode ("ok", "empty" or "fail"), and how many forecasts it has given. */
  weatherSim: { mode(m: 'ok' | 'empty' | 'fail'): void; count(): number };
  /** The signalk-tides stand-in's mode, and how many questions it has had. */
  tideSim: { mode(m: 'ok' | 'nostation' | 'noposition' | 'fail'): void; count(): number };
  /** The PUTs the signalk-racer stand-in has had, oldest first: `<path> <value as JSON>`. */
  racerSim: { commands(): string[] };
  json(
    method: string,
    path: string,
    token?: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<JsonResponse>;
  /** Request access for a clientId and approve it; returns the device token. */
  deviceToken(clientId: string, permissions: string, expiration?: string): Promise<string>;
  /** Approve an access request a device created itself (`expiration` as in SignalK's UI, e.g. '20d'). */
  approve(clientId: string, permissions: string, expiration?: string): Promise<JsonResponse>;
  /** Open a stream as the given token; returns the socket and every received message. */
  stream(token: string): Promise<{ ws: WsClient; messages: unknown[] }>;
  /** The throwaway config dir (plugin data under plugin-config-data/<plugin id>). */
  config: string;
  /** Stops the server and starts it again on the same config dir and ports. */
  restart(): Promise<void>;
  stop(): Promise<void>;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

export async function waitFor(pred: () => boolean, ms = 5000): Promise<boolean> {
  const t0 = Date.now();
  while (!pred() && Date.now() - t0 < ms) await new Promise((res) => setTimeout(res, 50));
  return pred();
}

/**
 * A tiny plugin that accepts PUTs on the given paths and echoes each value back as a delta,
 * standing in for real switching hardware.
 */
const PUT_ECHO_PLUGIN = `
module.exports = (app) => ({
  id: 'esphelm-put-echo',
  name: 'ESPHelm e2e PUT echo',
  schema: {},
  start(config) {
    for (const path of config.paths || []) {
      app.registerPutHandler('vessels.self', path, (context, p, value) => {
        app.handleMessage('esphelm-put-echo', { updates: [{ values: [{ path: p, value }] }] });
        return { state: 'COMPLETED', statusCode: 200 };
      });
    }
  },
  stop() {},
});
`;

/**
 * A stand-in for an autopilot plugin with the classic PUT interface (what the legacy app and
 * the autopilot tile use): `steering.autopilot.state` is echoed, and
 * `steering.autopilot.actions.adjustHeading` (degrees) moves `steering.autopilot.target`
 * (radians) only while engaged, like a real pilot. It reads the current values from the
 * server, so tests can also set them with plain deltas.
 */
const AUTOPILOT_SIM_PLUGIN = `
module.exports = (app) => {
  const current = (path) => {
    const v = app.getSelfPath(path);
    return v && typeof v === 'object' && 'value' in v ? v.value : v;
  };
  const send = (path, value) =>
    app.handleMessage('esphelm-autopilot-sim', { updates: [{ values: [{ path, value }] }] });
  return {
    id: 'esphelm-autopilot-sim',
    name: 'ESPHelm e2e autopilot stand-in',
    schema: {},
    start() {
      app.registerPutHandler('vessels.self', 'steering.autopilot.state', (c, p, value) => {
        send('steering.autopilot.state', value);
        return { state: 'COMPLETED', statusCode: 200 };
      });
      app.registerPutHandler('vessels.self', 'steering.autopilot.actions.adjustHeading', (c, p, value) => {
        const state = current('steering.autopilot.state');
        if (!state || state === 'standby') return { state: 'COMPLETED', statusCode: 400 };
        const target = Number(current('steering.autopilot.target')) || 0;
        const next = (target + (Number(value) * Math.PI) / 180 + 2 * Math.PI) % (2 * Math.PI);
        send('steering.autopilot.target', next);
        return { state: 'COMPLETED', statusCode: 200 };
      });
    },
    stop() {},
  };
};
`;

/**
 * A stand-in for a SignalK charts plugin: a resources-API provider with one PNG chart
 * ("test-chart") whose tiles are generated: a checkerboard tinted per tile with a dark border,
 * so stitching and offsets show in screenshots. Tiles are served where real chart plugins put
 * them (/signalk/chart-tiles/...), readable with any read token. PNGs are written with the
 * plugin package's own pngjs.
 */
const CHART_SIM_PLUGIN = (pngjsPath: string) => `
const { PNG } = require(${JSON.stringify(pngjsPath)});
// The v2 resources shape (format, type, url), as signalk-charts-provider-simple publishes it.
const CHART = {
  identifier: 'test-chart', name: 'Test chart', description: 'generated tiles',
  format: 'png', type: 'tilelayer', url: '/signalk/chart-tiles/test-chart/{z}/{x}/{y}.png',
  bounds: [[-180, -85], [180, 85]],
};
const ROUTE = {
  name: 'E2E route', description: 'through the chart stand-in',
  feature: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [
    [24.940, 60.145], [24.948, 60.149], [24.955, 60.153], [24.962, 60.156], [24.975, 60.160],
  ] } },
};
function tile(z, x, y) {
  const png = new PNG({ width: 256, height: 256 });
  const hue = ((x * 7 + y * 13 + z * 3) % 6);
  const tints = [[200, 230, 255], [210, 245, 210], [255, 240, 200], [235, 215, 250], [255, 220, 220], [215, 240, 240]];
  const [tr, tg, tb] = tints[hue];
  for (let py = 0; py < 256; py++)
    for (let px = 0; px < 256; px++) {
      const i = (py * 256 + px) * 4;
      const border = px < 3 || py < 3 || px > 252 || py > 252;
      const dark = ((px >> 5) + (py >> 5)) % 2 === 1;
      const f = border ? 0.25 : dark ? 0.85 : 1;
      png.data[i] = tr * f; png.data[i + 1] = tg * f; png.data[i + 2] = tb * f; png.data[i + 3] = 255;
    }
  return PNG.sync.write(png);
}
module.exports = (app) => ({
  id: 'esphelm-chart-sim',
  name: 'ESPHelm e2e chart stand-in',
  schema: {},
  start() {
    app.registerResourceProvider({
      type: 'charts',
      methods: {
        listResources: async () => ({ 'test-chart': CHART }),
        getResource: async (id) => { if (id !== 'test-chart') throw new Error('not found'); return CHART; },
        setResource: async () => { throw new Error('read only'); },
        deleteResource: async () => { throw new Error('read only'); },
      },
    });
    // A route for the chart's active route (ADR-0037), GeoJSON as resources-provider stores it.
    app.registerResourceProvider({
      type: 'routes',
      methods: {
        listResources: async () => ({ 'e2e-route': ROUTE }),
        getResource: async (id) => { if (id !== 'e2e-route') throw new Error('not found'); return ROUTE; },
        setResource: async () => { throw new Error('read only'); },
        deleteResource: async () => { throw new Error('read only'); },
      },
    });
    app.get('/signalk/chart-tiles/test-chart/:z/:x/:y.png', (req, res) => {
      app.tileRequests = (app.tileRequests || 0) + 1;
      res.type('image/png').send(tile(Number(req.params.z), Number(req.params.x), Number(req.params.y)));
    });
  },
  stop() {},
});
`;

/**
 * A stand-in for a history provider plugin (SignalK's History API, ADR-0049): every path in
 * CURVES has a row per `resolution` seconds, its value a function of the row's age; other paths
 * have no rows. The age counts back from one instant, the time of the first answer with rows
 * (kept in `history-sim-anchor`, so a server restart keeps it; setting the mode forgets it): the
 * first fill has its newest rows at age 0, and a later query (a refill after an outage) continues
 * that same curve, whenever it comes. The file `history-sim-mode` in the config dir switches it:
 * "ok" (default), "empty" (no rows at all) or "fail" (every query throws). Requests are counted
 * in `history-sim-count`.
 */
const HISTORY_SIM_PLUGIN = (modeFile: string, countFile: string, anchorFile: string) => `
const fs = require('fs');
// SI values: speeds in m/s, depth in m, pressure in Pa, temperature in K, angles in rad.
const turn = (a) => a - 2 * Math.PI * Math.floor(a / (2 * Math.PI));
const CURVES = {
  'navigation.speedOverGround': (age) => 3 + 1.2 * Math.sin(age / 900 * 2 * Math.PI),
  'navigation.speedThroughWater': (age) => 2.8 + 0.6 * Math.cos(age / 400 * 2 * Math.PI),
  'environment.depth.belowTransducer': (age) => 12 - 6 * Math.exp(-age / 1800),
  'environment.outside.pressure': (age) => 101325 + age * 0.08,
  'environment.wind.speedApparent': (age) => 6 + 2 * Math.sin(age / 120 * 2 * Math.PI),
  // Angles in radians (ADR-0052): a heading swinging across north, a wind angle off the bow.
  'navigation.headingTrue': (age) => turn(0.35 * Math.sin(age / 700 * 2 * Math.PI)),
  'environment.wind.angleApparent': (age) => 0.6 + 0.15 * Math.sin(age / 300 * 2 * Math.PI),
  'environment.wind.directionTrue': (age) => turn(-0.2 + 0.3 * Math.cos(age / 1100 * 2 * Math.PI)),
};
const mode = () => { try { return fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8').trim(); } catch { return 'ok'; } };
const count = () => { let n = 0; try { n = Number(fs.readFileSync(${JSON.stringify(countFile)}, 'utf8')) || 0; } catch {} fs.writeFileSync(${JSON.stringify(countFile)}, String(n + 1)); };
const anchor = () => {
  try { const a = Number(fs.readFileSync(${JSON.stringify(anchorFile)}, 'utf8')); if (a > 0) return a; } catch {}
  const a = Date.now();
  fs.writeFileSync(${JSON.stringify(anchorFile)}, String(a));
  return a;
};
const ms = (instant) => instant ? Number(instant.epochMilliseconds) : undefined;
module.exports = (app) => ({
  id: 'esphelm-history-sim',
  name: 'ESPHelm e2e history stand-in',
  schema: {},
  start() {
    app.registerHistoryApiProvider({
      async getValues(query) {
        count();
        const m = mode();
        if (m === 'fail') throw new Error('history stand-in: failing on purpose');
        const durMs = query.duration ? query.duration.total({ unit: 'milliseconds' }) : undefined;
        const to = ms(query.to) ?? (ms(query.from) !== undefined && durMs ? ms(query.from) + durMs : Date.now());
        const from = ms(query.from) ?? to - durMs;
        const step = Math.max(1, query.resolution || 60) * 1000;
        const data = [];
        const at = m === 'empty' ? to : anchor();
        for (let t = from + step / 2; m !== 'empty' && t < to; t += step) {
          const age = (at - t) / 1000;
          const row = [new Date(t).toISOString()];
          for (const spec of query.pathSpecs) {
            const f = CURVES[spec.path];
            if (!f) { row.push(null); continue; }
            const v = f(age);
            row.push(spec.aggregate === 'min' ? v - 0.1 * Math.abs(v) * 0.01 : spec.aggregate === 'max' ? v + 0.1 * Math.abs(v) * 0.01 : v);
          }
          data.push(row);
        }
        return {
          context: query.context || 'vessels.self',
          range: { from: new Date(from).toISOString(), to: new Date(to).toISOString() },
          values: query.pathSpecs.map((s) => ({ path: s.path, method: s.aggregate })),
          data,
        };
      },
      async getContexts() { return ['vessels.self']; },
      async getPaths() { return Object.keys(CURVES); },
    });
  },
  stop() {},
});
`;

/**
 * A stand-in for signalk-tides (ADR-0057): it mounts /signalk/v2/api/tides as signalk-tides does
 * (app.use, its Slackwater API) for one station, "Test Harbour" (datum LAT), whose tide is a fixed
 * function of time (an M2 and an S2 cosine), so the same instant always has the same height: the
 * e2e fixes the vessel's time with navigation.datetime. vessel/default answers with a redirect to
 * the station, as signalk-tides does; the timeline every 10 minutes, the extremes found on it to
 * the minute. The file `tide-sim-mode` switches it: "ok" (default), "nostation" (404 as with no
 * station within 100 km), "noposition" (503) or "fail" (500). Questions are counted in
 * `tide-sim-count`.
 */
const TIDE_SIM_PLUGIN = (modeFile: string, countFile: string) => `
const fs = require('fs');
const API = '/signalk/v2/api/tides';
const REF = Date.parse('2030-01-07T08:00:00Z') / 1000;
const level = (t) => 1.6 + 1.1 * Math.cos((2 * Math.PI * (t - REF)) / 44714) +
  0.25 * Math.cos((2 * Math.PI * (t - REF)) / 43200);
const mode = () => { try { return fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8').trim(); } catch { return 'ok'; } };
const count = () => { let n = 0; try { n = Number(fs.readFileSync(${JSON.stringify(countFile)}, 'utf8')) || 0; } catch {} fs.writeFileSync(${JSON.stringify(countFile)}, String(n + 1)); };
const station = { id: 'test/harbour', name: 'Test Harbour', latitude: 59.3, longitude: 18.1 };
const window = (q) => {
  const start = q.start ? Date.parse(q.start) / 1000 : Date.now() / 1000;
  const end = q.end ? Date.parse(q.end) / 1000 : start + 7 * 86400;
  return [start, end];
};
const iso = (t) => new Date(t * 1000).toISOString();
module.exports = (app) => {
  app.use(API, (req, res, next) => {
    if (req.method !== 'GET') return next();
    if (req.path === '/' || req.path === '') return res.json({ name: 'Slackwater API', version: 'e2e' });
    const vessel = /^\\/stations\\/vessel\\/default\\/(timeline|extremes)$/.exec(req.path);
    if (vessel) {
      count();
      const m = mode();
      if (m === 'nostation') return res.status(404).json({ message: 'No nearby stations found' });
      if (m === 'noposition') return res.status(503).json({ message: 'Vessel position not available' });
      if (m === 'fail') return res.status(500).json({ message: 'failing on purpose' });
      return res.redirect(303, req.baseUrl + req.url.replace('/stations/vessel/default', '/stations/test/harbour'));
    }
    const own = /^\\/stations\\/test\\/harbour\\/(timeline|extremes)$/.exec(req.path);
    if (!own) return next();
    const [start, end] = window(req.query);
    const head = { datum: 'LAT', units: 'meters', station, distance: 1200 };
    if (own[1] === 'timeline') {
      const timeline = [];
      for (let t = Math.ceil(start / 600) * 600; t <= end; t += 600) timeline.push({ time: iso(t), level: level(t) });
      return res.json({ ...head, timeline });
    }
    const extremes = [];
    for (let t = Math.ceil(start / 60) * 60 + 60; t < end; t += 60) {
      const a = level(t - 60), b = level(t), c = level(t + 60);
      if (b > a && b >= c) extremes.push({ time: iso(t), level: b, high: true, low: false, label: 'High' });
      if (b < a && b <= c) extremes.push({ time: iso(t), level: b, high: false, low: true, label: 'Low' });
    }
    return res.json({ ...head, extremes });
  });
  return {
    id: 'esphelm-tide-sim',
    name: 'ESPHelm e2e signalk-tides stand-in',
    schema: {},
    start() {},
    stop() {},
  };
};
`;

/**
 * A stand-in for a weather provider plugin (SignalK's Weather API, ADR-0055), shaped like
 * signalk-virtual-weather-sensors' Open-Meteo daily forecasts: eight days from 2030-01-07 (fixed
 * dates, so screenshots show the same weekdays every day; the display has no clock then), each
 * with a description, temperatures, wind and rain. The file `weather-sim-mode` switches it: "ok"
 * (default), "empty" (no days) or "fail" (every query throws). Forecasts asked are counted in
 * `weather-sim-count`; the position asked for is written to `weather-sim-position`.
 */
const WEATHER_SIM_PLUGIN = (modeFile: string, countFile: string, positionFile: string) => `
const fs = require('fs');
const DAYS = [
  ['2030-01-07', 'Partly cloudy', 4, 9, 6, 225, 0],
  ['2030-01-08', 'Light rain', 6, 10, 9, 200, 4.2],
  ['2030-01-09', 'Heavy rain showers', 7, 11, 13, 180, 18],
  ['2030-01-10', 'Overcast', 5, 8, 7, 270, 0.4],
  ['2030-01-11', 'Clear sky', -2, 6, 4, 315, 0],
  ['2030-01-12', 'Rain and thunder', 6, 12, 11, 190, 9],
  ['2030-01-13', 'Fog', 3, 6, 2, 90, 0],
  ['2030-01-14', 'Moderate snowfall', -4, 0, 8, 20, 6],
];
const mode = () => { try { return fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8').trim(); } catch { return 'ok'; } };
const count = () => { let n = 0; try { n = Number(fs.readFileSync(${JSON.stringify(countFile)}, 'utf8')) || 0; } catch {} fs.writeFileSync(${JSON.stringify(countFile)}, String(n + 1)); };
module.exports = (app) => ({
  id: 'esphelm-weather-sim',
  name: 'ESPHelm e2e weather stand-in',
  schema: {},
  start() {
    app.registerWeatherProvider({
      name: 'ESPHelm e2e weather stand-in',
      methods: {
        async getObservations() { return []; },
        async getWarnings() { return []; },
        async getForecasts(position, type, options) {
          count();
          fs.writeFileSync(${JSON.stringify(positionFile)}, JSON.stringify(position));
          const m = mode();
          if (m === 'fail') throw new Error('weather stand-in: failing on purpose');
          if (m === 'empty' || type !== 'daily') return [];
          const n = options && options.maxCount ? options.maxCount : DAYS.length;
          return DAYS.slice(0, n).map(([date, description, low, high, wind, from, rain]) => ({
            date: date + 'T00:00:00.000Z',
            type: 'daily',
            description,
            outside: { minTemperature: low + 273.15, maxTemperature: high + 273.15, precipitationVolume: rain / 1000 },
            wind: { speedTrue: wind, directionTrue: from * Math.PI / 180, gust: wind * 1.5 },
          }));
        },
      },
    });
  },
  stop() {},
});
`;

/**
 * A stand-in for signalk-racer (ADR-0063): its two PUT handlers, navigation.racing.setStartTime
 * ({command: start | sync | reset | adjust, delta}) and navigation.racing.setStartLine ({end: stb |
 * port, position: "bow"}), answered as signalk-racer does but without its clock: each command
 * publishes the time to start and the start time once, so a display's frozen clock draws the same
 * every run, and the test publishes the rest (the countdown moving on, the distance to the line).
 * The ends are set at fixed positions. Every PUT is appended to `log` as `<path> <value>`.
 */
const RACER_SIM_PLUGIN = (log: string) => `
const fs = require('fs');
const START = Date.parse('2030-01-07T12:05:00Z');
const BOW = { stb: { latitude: 60.15, longitude: 24.95 }, port: { latitude: 60.15, longitude: 24.9536 } };
module.exports = (app) => {
  let tts = 300, started = false;
  const send = (values) => app.handleMessage('esphelm-racer-sim', { updates: [{ values }] });
  const timer = () => send([
    { path: 'navigation.racing.timeToStart', value: tts },
    { path: 'navigation.racing.startTime', value: started ? new Date(START - (300 - tts) * 1000).toISOString() : null },
  ]);
  const record = (path, value) => fs.appendFileSync(${JSON.stringify(log)}, path + ' ' + JSON.stringify(value) + '\\n');
  return {
    id: 'esphelm-racer-sim',
    name: 'ESPHelm e2e signalk-racer stand-in',
    schema: {},
    start() {
      timer();
      send([
        { path: 'navigation.racing.startLineStb', value: null },
        { path: 'navigation.racing.startLinePort', value: null },
      ]);
      app.registerPutHandler('vessels.self', 'navigation.racing.setStartTime', (c, p, v) => {
        record(p, v);
        const cmd = v && v.command;
        if (cmd === 'start') started = true;
        else if (cmd === 'reset') { started = false; tts = 300; }
        else if (cmd === 'sync' && started) tts = Math.round(tts / 60) * 60;
        else if (cmd === 'adjust' && typeof v.delta === 'number' && tts + v.delta > 0) tts += v.delta;
        else return { state: 'COMPLETED', statusCode: 400, message: 'bad command' };
        timer();
        return { state: 'COMPLETED', statusCode: 200 };
      });
      // Test only: the e2e sets the values signalk-racer would publish, under the stand-in's own
      // source, so the display never sees two sources for one path.
      app.registerPutHandler('vessels.self', 'navigation.racing.esphelmTestSet', (c, p, v) => {
        if (!v || typeof v !== 'object') return { state: 'COMPLETED', statusCode: 400 };
        if (typeof v.timeToStart === 'number') tts = v.timeToStart;
        send(Object.entries(v).map(([k, value]) => ({ path: 'navigation.racing.' + k, value })));
        return { state: 'COMPLETED', statusCode: 200 };
      });
      app.registerPutHandler('vessels.self', 'navigation.racing.setStartLine', (c, p, v) => {
        record(p, v);
        const end = v && v.end;
        if ((end !== 'stb' && end !== 'port') || v.position !== 'bow')
          return { state: 'COMPLETED', statusCode: 400, message: 'bad end' };
        send([{ path: end === 'stb' ? 'navigation.racing.startLineStb' : 'navigation.racing.startLinePort', value: BOW[end] }]);
        return { state: 'COMPLETED', statusCode: 200 };
      });
    },
    stop() {},
  };
};
`;

/**
 * Start the server. SIGNALK_SERVER=/path/to/bin/signalk-server picks an install; default: the
 * first `signalk-server` on PATH. `port` fixes the HTTP port (default: a free one);
 * `sampleData` feeds the server's bundled NMEA 0183 sample (live wind, speed, depth, ...);
 * `putEcho` lists paths whose PUTs are accepted and echoed back as deltas; `autopilotSim`
 * installs the autopilot stand-in above; `chartSim` the charts stand-in (a test chart and a route);
 * `historySim` the history provider stand-in.
 */
export async function startSignalK(
  opts: {
    port?: number;
    sampleData?: boolean;
    putEcho?: string[];
    autopilotSim?: boolean;
    chartSim?: boolean;
    /** The history provider stand-in above (servers with the History API: 2.19 and later). */
    historySim?: boolean;
    /** The weather provider stand-in above (servers with the Weather API). */
    weatherSim?: boolean;
    /** The signalk-tides stand-in above (ADR-0057). */
    tideSim?: boolean;
    /** The signalk-racer stand-in above (ADR-0063). */
    racerSim?: boolean;
    /**
     * HTTPS and WSS on `port` with the server's own self-signed certificate (generated into the
     * config dir as ssl-cert.pem / ssl-key.pem); the plain port then only redirects. The harness's
     * own requests accept that certificate.
     */
    ssl?: boolean;
  } = {},
): Promise<SignalKHarness> {
  if (!existsSync(join(PLUGIN_DIR, 'dist/index.js'))) throw new Error('run `npm run build` first');
  const bin = realpathSync(
    process.env.SIGNALK_SERVER ??
      execFileSync('which', ['signalk-server'], { encoding: 'utf8' }).trim(),
  );
  const serverRequire = createRequire(bin);
  // Reuse the server's own dependencies: bcrypt for the admin user, ws for the stream.
  const bcrypt = serverRequire('bcryptjs') as { hashSync(pw: string, rounds: number): string };
  const WebSocket = serverRequire('ws') as WsConstructor;
  const version = (
    JSON.parse(readFileSync(join(dirname(bin), '../package.json'), 'utf8')) as { version: string }
  ).version;

  const config = mkdtempSync(join(tmpdir(), 'esphelm-e2e-'));
  mkdirSync(join(config, 'node_modules'));
  mkdirSync(join(config, 'plugin-config-data'));
  symlinkSync(PLUGIN_DIR, join(config, 'node_modules', 'signalk-esphelm'));
  const dependencies: Record<string, string> = { 'signalk-esphelm': '*' };
  if (opts.putEcho) {
    const echo = join(config, 'node_modules', 'esphelm-put-echo');
    mkdirSync(echo);
    writeFileSync(
      join(echo, 'package.json'),
      JSON.stringify({
        name: 'esphelm-put-echo',
        version: '1.0.0',
        main: 'index.js',
        keywords: ['signalk-node-server-plugin'],
      }),
    );
    writeFileSync(join(echo, 'index.js'), PUT_ECHO_PLUGIN);
    writeFileSync(
      join(config, 'plugin-config-data', 'esphelm-put-echo.json'),
      JSON.stringify({ enabled: true, configuration: { paths: opts.putEcho } }),
    );
    dependencies['esphelm-put-echo'] = '*';
  }
  if (opts.autopilotSim) {
    const sim = join(config, 'node_modules', 'esphelm-autopilot-sim');
    mkdirSync(sim);
    writeFileSync(
      join(sim, 'package.json'),
      JSON.stringify({
        name: 'esphelm-autopilot-sim',
        version: '1.0.0',
        main: 'index.js',
        keywords: ['signalk-node-server-plugin'],
      }),
    );
    writeFileSync(join(sim, 'index.js'), AUTOPILOT_SIM_PLUGIN);
    writeFileSync(
      join(config, 'plugin-config-data', 'esphelm-autopilot-sim.json'),
      JSON.stringify({ enabled: true, configuration: {} }),
    );
    dependencies['esphelm-autopilot-sim'] = '*';
  }
  if (opts.chartSim) {
    const sim = join(config, 'node_modules', 'esphelm-chart-sim');
    mkdirSync(sim);
    writeFileSync(
      join(sim, 'package.json'),
      JSON.stringify({
        name: 'esphelm-chart-sim',
        version: '1.0.0',
        main: 'index.js',
        keywords: ['signalk-node-server-plugin'],
      }),
    );
    const pngjs = createRequire(join(PLUGIN_DIR, 'package.json')).resolve('pngjs');
    writeFileSync(join(sim, 'index.js'), CHART_SIM_PLUGIN(pngjs));
    writeFileSync(
      join(config, 'plugin-config-data', 'esphelm-chart-sim.json'),
      JSON.stringify({ enabled: true, configuration: {} }),
    );
    dependencies['esphelm-chart-sim'] = '*';
  }
  if (opts.historySim) {
    const sim = join(config, 'node_modules', 'esphelm-history-sim');
    mkdirSync(sim);
    writeFileSync(
      join(sim, 'package.json'),
      JSON.stringify({
        name: 'esphelm-history-sim',
        version: '1.0.0',
        main: 'index.js',
        keywords: ['signalk-node-server-plugin'],
      }),
    );
    writeFileSync(
      join(sim, 'index.js'),
      HISTORY_SIM_PLUGIN(
        join(config, 'history-sim-mode'),
        join(config, 'history-sim-count'),
        join(config, 'history-sim-anchor'),
      ),
    );
    writeFileSync(
      join(config, 'plugin-config-data', 'esphelm-history-sim.json'),
      JSON.stringify({ enabled: true, configuration: {} }),
    );
    dependencies['esphelm-history-sim'] = '*';
  }
  if (opts.weatherSim) {
    const sim = join(config, 'node_modules', 'esphelm-weather-sim');
    mkdirSync(sim);
    writeFileSync(
      join(sim, 'package.json'),
      JSON.stringify({
        name: 'esphelm-weather-sim',
        version: '1.0.0',
        main: 'index.js',
        keywords: ['signalk-node-server-plugin'],
      }),
    );
    writeFileSync(
      join(sim, 'index.js'),
      WEATHER_SIM_PLUGIN(
        join(config, 'weather-sim-mode'),
        join(config, 'weather-sim-count'),
        join(config, 'weather-sim-position'),
      ),
    );
    writeFileSync(
      join(config, 'plugin-config-data', 'esphelm-weather-sim.json'),
      JSON.stringify({ enabled: true, configuration: {} }),
    );
    dependencies['esphelm-weather-sim'] = '*';
  }
  if (opts.tideSim) {
    const sim = join(config, 'node_modules', 'esphelm-tide-sim');
    mkdirSync(sim);
    writeFileSync(
      join(sim, 'package.json'),
      JSON.stringify({
        name: 'esphelm-tide-sim',
        version: '1.0.0',
        main: 'index.js',
        keywords: ['signalk-node-server-plugin'],
      }),
    );
    writeFileSync(
      join(sim, 'index.js'),
      TIDE_SIM_PLUGIN(join(config, 'tide-sim-mode'), join(config, 'tide-sim-count')),
    );
    writeFileSync(
      join(config, 'plugin-config-data', 'esphelm-tide-sim.json'),
      JSON.stringify({ enabled: true, configuration: {} }),
    );
    dependencies['esphelm-tide-sim'] = '*';
  }
  if (opts.racerSim) {
    const sim = join(config, 'node_modules', 'esphelm-racer-sim');
    mkdirSync(sim);
    writeFileSync(
      join(sim, 'package.json'),
      JSON.stringify({
        name: 'esphelm-racer-sim',
        version: '1.0.0',
        main: 'index.js',
        keywords: ['signalk-node-server-plugin'],
      }),
    );
    writeFileSync(join(sim, 'index.js'), RACER_SIM_PLUGIN(join(config, 'racer-sim-log')));
    writeFileSync(
      join(config, 'plugin-config-data', 'esphelm-racer-sim.json'),
      JSON.stringify({ enabled: true, configuration: {} }),
    );
    dependencies['esphelm-racer-sim'] = '*';
  }
  writeFileSync(
    join(config, 'package.json'),
    JSON.stringify({ name: 'e2e', private: true, dependencies }),
  );
  writeFileSync(
    join(config, 'plugin-config-data', 'esphelm.json'),
    JSON.stringify({ enabled: true, configuration: {} }),
  );
  writeFileSync(
    join(config, 'security.json'),
    JSON.stringify({
      allow_readonly: true,
      expiration: 'NEVER',
      secretKey: `e2e-${Date.now()}-${Math.random()}`,
      users: [{ username: 'admin', type: 'admin', password: bcrypt.hashSync(ADMIN_PASSWORD, 10) }],
      devices: [],
      allowDeviceAccessRequests: true,
      allowNewUserRegistration: false,
    }),
  );

  if (opts.ssl) {
    // Settings are top level in settings.json; the ports come from the environment.
    writeFileSync(join(config, 'settings.json'), JSON.stringify({ ssl: true }));
    // The server's certificate is self-signed: this test process (only) accepts it.
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  }
  const port = opts.port ?? (await freePort());
  const [nmeaPort, tcpPort, redirectPort] = [await freePort(), await freePort(), await freePort()];
  const base = `${opts.ssl ? 'https' : 'http'}://127.0.0.1:${port}`;
  let log = '';
  const args = ['-c', config, '--securityenabled'];
  if (opts.sampleData) args.push('--sample-nmea0183-data');
  let server: ChildProcess | undefined;
  const sockets: WsClient[] = [];
  const kill = async () => {
    sockets.forEach((s) => s.close());
    sockets.length = 0;
    server?.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 500));
  };
  const stop = async () => {
    await kill();
    rmSync(config, { recursive: true, force: true });
  };
  const launch = async () => {
    server = spawn(bin, args, {
      env: {
        ...process.env,
        ...(opts.ssl
          ? { PORT: String(redirectPort), SSLPORT: String(port) }
          : { PORT: String(port) }),
        NMEA0183PORT: String(nmeaPort),
        TCPSTREAMPORT: String(tcpPort),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout?.on('data', (d: Buffer) => (log += d.toString()));
    server.stderr?.on('data', (d: Buffer) => (log += d.toString()));
    for (let i = 0; ; i++) {
      if (i > 60) throw new Error(`server did not start:\n${log}`);
      const up = await fetch(`${base}/signalk`).then(
        (r) => r.ok,
        () => false,
      );
      if (up) break;
      await new Promise((r) => setTimeout(r, 500));
    }
  };

  try {
    await launch();
  } catch (e) {
    await stop();
    throw e;
  }

  const json: SignalKHarness['json'] = async (method, path, token, body, headers = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      // keep text
    }
    return { status: res.status, headers: res.headers, body: parsed as Record<string, unknown> };
  };

  const login = await json('POST', '/signalk/v1/auth/login', undefined, {
    username: 'admin',
    password: ADMIN_PASSWORD,
  });
  const admin = String(login.body.token);
  // Servers bundle KIP, which registers a history provider of its own and is the default.
  if (opts.historySim)
    await json(
      'POST',
      '/signalk/v2/api/history/_providers/_default/esphelm-history-sim',
      admin,
    ).catch(() => undefined);
  if (opts.weatherSim)
    await json(
      'POST',
      '/signalk/v2/api/weather/_providers/_default/esphelm-weather-sim',
      admin,
    ).catch(() => undefined);

  const approve: SignalKHarness['approve'] = (clientId, permissions, expiration = 'NEVER') =>
    json('PUT', `/skServer/security/access/requests/${clientId}/approved`, admin, {
      permissions,
      expiration,
    });

  return {
    base,
    port,
    version,
    bin,
    admin,
    config,
    log: () => log,
    historySim: {
      mode: (m) => {
        writeFileSync(join(config, 'history-sim-mode'), m);
        rmSync(join(config, 'history-sim-anchor'), { force: true });
      },
      count: () => {
        try {
          return Number(readFileSync(join(config, 'history-sim-count'), 'utf8')) || 0;
        } catch {
          return 0;
        }
      },
    },
    racerSim: {
      commands: () => {
        try {
          return readFileSync(join(config, 'racer-sim-log'), 'utf8').split('\n').filter(Boolean);
        } catch {
          return [];
        }
      },
    },
    tideSim: {
      mode: (m) => writeFileSync(join(config, 'tide-sim-mode'), m),
      count: () => {
        try {
          return Number(readFileSync(join(config, 'tide-sim-count'), 'utf8')) || 0;
        } catch {
          return 0;
        }
      },
    },
    weatherSim: {
      mode: (m) => writeFileSync(join(config, 'weather-sim-mode'), m),
      count: () => {
        try {
          return Number(readFileSync(join(config, 'weather-sim-count'), 'utf8')) || 0;
        } catch {
          return 0;
        }
      },
    },
    restart: async () => {
      await kill();
      await launch();
    },
    json,
    approve,
    deviceToken: async (clientId, permissions, expiration) => {
      const req = await json('POST', '/signalk/v1/access/requests', undefined, {
        clientId,
        description: `e2e ${permissions}`,
        permissions,
      });
      await approve(clientId, permissions, expiration);
      const done = await json('GET', String(req.body.href));
      return String((done.body.accessRequest as Record<string, unknown>).token);
    },
    stream: async (token) => {
      const ws = new WebSocket(
        `${opts.ssl ? 'wss' : 'ws'}://127.0.0.1:${port}/signalk/v1/stream?subscribe=none`,
        { headers: { Authorization: `Bearer ${token}` }, rejectUnauthorized: false },
      );
      sockets.push(ws);
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      const messages: unknown[] = [];
      ws.on('message', (data: Buffer) => messages.push(JSON.parse(data.toString())));
      return { ws, messages };
    },
    stop,
  };
}

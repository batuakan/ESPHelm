/**
 * The editor's preview modules (ADR-0048, firmware/preview/build.sh) draw like the firmware: pages
 * rendered by the committed WebAssembly modules match the SDL goldens of the same layouts and
 * values, with the tolerance of compare_images.py. A module built from older firmware sources
 * than the goldens fails here; rebuild with `npm run generate:preview`.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { toForecast } from '../../packages/plugin/src/forecast.js';
import { toTide } from '../../packages/plugin/src/tide.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..');
const MODULES = join(REPO, 'packages/editor/src/preview/modules');
const GOLDEN = join(REPO, 'firmware/test/golden');
const FIXTURES = join(REPO, 'packages/schema/fixtures/valid');
// compare_images.py: a pixel changed when a channel differs by more than 16; at most 0.2 % changed.
const TOLERANCE = 16;
const MAX_CHANGED_FRACTION = 0.002;

interface PreviewModule {
  _ep_init(w: number, h: number): number;
  _ep_info(): number;
  _ep_set_layout(json: number, len: number, page: number, theme: number): number;
  _ep_error(): number;
  _ep_set_value(path: number, json: number): number;
  _ep_frame(ms: number): number;
  _ep_set_footer(on: number): number;
  _ep_set_utc(seconds: number): void;
  _ep_set_forecast(json: number, len: number): number;
  _ep_set_tide(json: number, len: number): number;
  _free(ptr: number): void;
  stringToNewUTF8(s: string): number;
  UTF8ToString(ptr: number): string;
  HEAPU8: Uint8Array;
}

const loaded = new Map<string, PreviewModule>();
async function load(name: string): Promise<PreviewModule> {
  let m = loaded.get(name);
  if (!m) {
    const mod = (await import(pathToFileURL(join(MODULES, `${name}.js`)).href)) as {
      default: (opts: object) => Promise<PreviewModule>;
    };
    m = await mod.default({ print: () => {}, printErr: () => {} });
    loaded.set(name, m);
  }
  return m;
}

interface Case {
  golden: string;
  module: string;
  size: [number, number];
  layout: string | object;
  page?: number;
  theme?: number;
  values?: Record<string, unknown>;
  footer?: boolean;
  utc?: number;
  /** The plugin's forecast answer (ADR-0055) for forecast tiles. */
  forecast?: object;
  /** The plugin's tide answer (ADR-0057) for tide tiles. */
  tide?: object;
}

/** The screen as RGBA after a second of ticks (throttled redraws land), as the e2e waits. */
async function render(c: Case): Promise<Uint8Array> {
  const m = await load(c.module);
  const [w, h] = c.size;
  expect(m._ep_init(w, h)).toBe(0);
  m._ep_set_utc(c.utc ?? 0);
  m._ep_set_footer(c.footer === false ? 0 : 1);
  const json =
    typeof c.layout === 'string' ? readFileSync(c.layout, 'utf8') : JSON.stringify(c.layout);
  const p = m.stringToNewUTF8(json);
  const rc = m._ep_set_layout(p, Buffer.byteLength(json), c.page ?? 0, c.theme ?? -1);
  m._free(p);
  expect(rc, m.UTF8ToString(m._ep_error())).toBe(0);
  for (const [path, value] of Object.entries(c.values ?? {})) {
    const a = m.stringToNewUTF8(path);
    const b = m.stringToNewUTF8(JSON.stringify(value));
    m._ep_set_value(a, b);
    m._free(a);
    m._free(b);
  }
  if (c.forecast) {
    const f = JSON.stringify(c.forecast);
    const fp = m.stringToNewUTF8(f);
    const frc = m._ep_set_forecast(fp, Buffer.byteLength(f));
    m._free(fp);
    expect(frc, m.UTF8ToString(m._ep_error())).toBe(0);
  }
  if (c.tide) {
    const t = JSON.stringify(c.tide);
    const tp = m.stringToNewUTF8(t);
    const trc = m._ep_set_tide(tp, Buffer.byteLength(t));
    m._free(tp);
    expect(trc, m.UTF8ToString(m._ep_error())).toBe(0);
  }
  let ptr = 0;
  for (let i = 0; i < 10; i++) ptr = m._ep_frame(100);
  return m.HEAPU8.slice(ptr, ptr + w * h * 4);
}

/** A non-interlaced 8-bit RGB or RGBA PNG (the goldens, saved by Pillow) as RGBA. */
function readPng(file: string): { width: number; height: number; rgba: Uint8Array } {
  const buf = readFileSync(file);
  let pos = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0 || (data[9] !== 2 && data[9] !== 6))
        throw new Error(`${file}: only 8-bit RGB/RGBA, non-interlaced`);
      channels = data[9] === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels]! : 0;
      const b = prev[x]!;
      const c = x >= channels ? prev[x - channels]! : 0;
      let v = line[x]!;
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 0xff;
    }
    for (let x = 0; x < width; x++) {
      out.set(cur.subarray(x * channels, x * channels + 3), (y * width + x) * 4);
      out[(y * width + x) * 4 + 3] = 255;
    }
    prev = cur;
  }
  return { width, height, rgba: out };
}

/** Share of pixels whose largest channel difference is over TOLERANCE. */
function changedFraction(a: Uint8Array, b: Uint8Array): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.max(
      Math.abs(a[i]! - b[i]!),
      Math.abs(a[i + 1]! - b[i + 1]!),
      Math.abs(a[i + 2]! - b[i + 2]!),
    );
    if (d > TOLERANCE) changed++;
  }
  return changed / (a.length / 4);
}

// The values each golden's e2e step published (firmware/test/e2e_sdl.ts).
const LIVE = {
  'navigation.speedOverGround': 5.0,
  'environment.wind.speedApparent': 7.2,
  'environment.wind.speedTrue': 6.0,
  'navigation.speedThroughWater': 4.8,
};
const MULTI = {
  'navigation.speedOverGround': 3.2,
  'electrical.batteries.house.capacity.stateOfCharge': 0.82,
  'electrical.batteries.house.voltage': 12.6,
  'environment.wind.angleApparent': -0.6,
  'environment.wind.speedApparent': 7.0,
  'environment.wind.speedTrue': 5.0,
  'environment.wind.directionTrue': 0.4,
  'navigation.headingTrue': 1.2,
  'propulsion.main.revolutions': 40,
  'propulsion.main.oilPressure': 350000,
  'electrical.switches.bilgePump.state': false,
};
const HELM = {
  ...MULTI,
  'steering.autopilot.state': 'standby',
  'steering.autopilot.target': 3.0,
  'navigation.headingMagnetic': 3.05,
};
const COLOURS = {
  'navigation.speedOverGround': 3.1,
  'environment.depth.belowTransducer': 2.6,
  'electrical.batteries.house.voltage': 11.5,
  'propulsion.p0.temperature': 353.15,
};
const MONO = {
  'navigation.speedOverGround': 3.2,
  'environment.depth.belowTransducer': 2.4,
  'environment.water.temperature': 300.15,
  'navigation.position': { latitude: 60.1508, longitude: 24.9497 },
  'electrical.batteries.house.voltage': 11.5,
  'electrical.batteries.house.current': -12.4,
};
const fixture = (name: string) => join(FIXTURES, name);
// The days of the e2e weather stand-in (packages/plugin/scripts/sk-harness.ts): date, description,
// low and high (°C), wind (m/s), from (°), rain (mm).
const WEATHER_SIM_DAYS: [string, string, number, number, number, number, number][] = [
  ['2030-01-07', 'Partly cloudy', 4, 9, 6, 225, 0],
  ['2030-01-08', 'Light rain', 6, 10, 9, 200, 4.2],
  ['2030-01-09', 'Heavy rain showers', 7, 11, 13, 180, 18],
  ['2030-01-10', 'Overcast', 5, 8, 7, 270, 0.4],
  ['2030-01-11', 'Clear sky', -2, 6, 4, 315, 0],
  ['2030-01-12', 'Rain and thunder', 6, 12, 11, 190, 9],
  ['2030-01-13', 'Fog', 3, 6, 2, 90, 0],
  ['2030-01-14', 'Moderate snowfall', -4, 0, 8, 20, 6],
];
// The plugin's answer to the forecast tiles of the e2e (seven days asked).
const SIM_FORECAST = toForecast(
  WEATHER_SIM_DAYS.map(([date, description, low, high, wind, from, rain]) => ({
    date: `${date}T00:00:00.000Z`,
    description,
    outside: {
      minTemperature: low + 273.15,
      maxTemperature: high + 273.15,
      precipitationVolume: rain / 1000,
    },
    wind: { speedTrue: wind, directionTrue: (from * Math.PI) / 180, gust: wind * 1.5 },
  })),
  7,
  new Date('2030-01-07T12:00:00Z'),
);

/** The e2e's week page: the forecast fixture with seven days of wind over five with rain. */
function forecastWeek(): object {
  const layout = JSON.parse(readFileSync(fixture('forecast.json'), 'utf8')) as {
    pages: { grid: object; tiles: object[] }[];
  };
  layout.pages[0]!.grid = { cols: 1, rows: 2 };
  layout.pages[0]!.tiles = [
    { type: 'forecast', id: 'seven', x: 0, y: 0, w: 1, h: 1, label: 'Week', days: 7 },
    { type: 'forecast', id: 'wet', x: 0, y: 1, w: 1, h: 1, label: 'Rain', show: 'rain' },
  ];
  return layout;
}

// The e2e's signalk-tides stand-in (sk-harness.ts tideSim): a fixed tide at "Test Harbour", the
// timeline every 10 minutes and the extremes to the minute, as the plugin answers it at TIDE_TIME.
const TIDE_TIME = Date.parse('2030-01-07T10:00:00.000Z');
function simTide(): object {
  const REF = Date.parse('2030-01-07T08:00:00Z') / 1000;
  const level = (t: number) =>
    1.6 +
    1.1 * Math.cos((2 * Math.PI * (t - REF)) / 44714) +
    0.25 * Math.cos((2 * Math.PI * (t - REF)) / 43200);
  const iso = (t: number) => new Date(t * 1000).toISOString();
  // What the plugin asks for: an hour before its grid (12 h back on 15 min) for 62 hours.
  const start = Math.floor((TIDE_TIME / 1000 - 12 * 3600) / 900) * 900 - 3600;
  const end = start + 62 * 3600;
  const timeline = [];
  for (let t = Math.ceil(start / 600) * 600; t <= end; t += 600)
    timeline.push({ time: iso(t), level: level(t) });
  const extremes = [];
  for (let t = Math.ceil(start / 60) * 60 + 60; t < end; t += 60) {
    const [a, b, c] = [level(t - 60), level(t), level(t + 60)];
    if (b > a && b >= c) extremes.push({ time: iso(t), level: b, high: true, low: false });
    if (b < a && b <= c) extremes.push({ time: iso(t), level: b, high: false, low: true });
  }
  return toTide({ station: 'Test Harbour', datum: 'LAT', timeline, extremes }, TIDE_TIME);
}

const monoLayout = JSON.parse(readFileSync(fixture('mono-400.json'), 'utf8')) as {
  pages: unknown[];
};
const monoBoat = { ...monoLayout, id: 'mono-boat', pages: monoLayout.pages.slice(0, 1) };

// e2e_sdl.ts's TANK_VALUES: every tank at a normal level, ballast's volume from its capacity.
const TANK_VALUES = {
  'tanks.freshWater.0.currentLevel': 0.65,
  'tanks.freshWater.0.currentVolume': 0.102,
  'tanks.freshWater.0.capacity': 0.16,
  'tanks.fuel.0.currentLevel': 0.29,
  'tanks.fuel.0.currentVolume': 0.0341,
  'tanks.blackWater.0.currentLevel': 0.07,
  'tanks.ballast.port.currentLevel': 0.5,
  'tanks.ballast.port.capacity': 0.4,
};

const deg = (d: number) => (d * Math.PI) / 180;
const SAILING_UPWIND = {
  'navigation.headingTrue': deg(315),
  'environment.wind.directionTrue': 0,
  'environment.wind.angleTrueWater': deg(44),
  'navigation.speedThroughWater': 3.29,
  'navigation.speedOverGround': 3.2,
  'performance.polarSpeedRatio': 0.9,
  'performance.polarSpeed': 3.66,
  'performance.targetSpeed': 3.4,
  'performance.velocityMadeGood': 2.37,
  'performance.targetVelocityMadeGood': 2.47,
  'performance.targetAngle': deg(41),
  'performance.beatAngle': deg(42),
  'performance.gybeAngle': deg(150),
  'navigation.course.calcValues.bearingTrue': deg(10),
  'navigation.course.calcValues.distance': 3500,
};

const CASES: Case[] = [
  // The marks on the tiles that record (ADR-0018), from the layout as on the display.
  {
    golden: '34-history-page',
    module: 'color-480',
    size: [480, 480],
    layout: fixture('value-history.json'),
    values: {
      'navigation.speedOverGround': 3.1,
      'environment.depth.belowTransducer': 12.4,
      'navigation.headingTrue': 4.2,
    },
  },
  // The forecast tile (ADR-0055): the e2e weather stand-in's days, as the plugin answers them.
  {
    golden: 'forecast-01-days',
    module: 'color-480',
    size: [480, 480],
    layout: fixture('forecast.json'),
    forecast: SIM_FORECAST,
  },
  // A page of seven days with the wind (arrows on their own line, speed to gust) over five with
  // rain, as e2e_sdl.ts builds it.
  {
    golden: 'forecast-03-week',
    module: 'color-480',
    size: [480, 480],
    layout: forecastWeek(),
    forecast: SIM_FORECAST,
  },
  // The tide tile (ADR-0057): the stand-in's tide at the e2e's fixed time, wide, 1x1 and in feet.
  {
    golden: 'tide-01-day',
    module: 'color-480',
    size: [480, 480],
    layout: fixture('tide.json'),
    utc: TIDE_TIME / 1000,
    tide: simTide(),
  },
  // The keel on the curve (ADR-0058): enough water under it, and too little, the boat still.
  {
    golden: 'tide-06-keel',
    module: 'color-480',
    size: [480, 480],
    layout: fixture('tide-keel.json'),
    utc: TIDE_TIME / 1000,
    tide: simTide(),
    values: {
      'navigation.speedOverGround': 0.1,
      'environment.depth.belowKeel': 2.6,
      'environment.depth.testShallow': 1.2,
    },
  },
  // The performance and tack tiles (ADR-0062), upwind below target with the layline 9 min on,
  // the values of e2e_sdl.ts's SAILING_UPWIND; in colour and in black and white.
  {
    golden: '99b-sailing-upwind',
    module: 'color-480',
    size: [480, 480],
    layout: fixture('sailing.json'),
    values: SAILING_UPWIND,
  },
  {
    golden: 'mono-15-sailing',
    module: 'mono-400',
    size: [400, 300],
    layout: fixture('sailing.json'),
    values: SAILING_UPWIND,
  },
  // The tank tile (ADR-0067), the values of e2e_sdl.ts's TANK_VALUES; in colour and in black and
  // white.
  {
    golden: '98c-tanks',
    module: 'color-480',
    size: [480, 480],
    layout: fixture('tank.json'),
    values: TANK_VALUES,
  },
  {
    golden: 'mono-13b-tanks',
    module: 'mono-400',
    size: [400, 300],
    layout: fixture('tank.json'),
    values: TANK_VALUES,
  },
  // The weather tile (ADR-0054): the next hour from a forecast plugin's paths, every row.
  {
    golden: 'weather-01-day',
    module: 'color-480',
    size: [480, 480],
    layout: fixture('weather.json'),
    values: {
      'environment.forecast.weather.icon': '02d',
      'environment.forecast.description': 'partly cloudy',
      'environment.forecast.temperature': 291.65,
      'environment.forecast.today.temperature.minimum': 285.15,
      'environment.forecast.today.temperature.maximum': 293.15,
      'environment.forecast.wind.speed': 7.2,
      'environment.forecast.wind.direction': 3.93,
      'environment.forecast.wind.gust': 11.3,
      'environment.forecast.precipitation.probability': 0.2,
      'environment.forecast.pressure': 101320,
    },
  },
  // The hvac tile (ADR-0053): the heater off in level mode, the fridge on, as published in 9b4.
  {
    golden: 'hvac-01-off',
    module: 'color-480',
    size: [480, 480],
    layout: fixture('hvac.json'),
    values: {
      'environment.inside.heater.on': false,
      'environment.inside.heater.mode': 'level',
      'environment.inside.heater.level': 3,
      'environment.inside.heater.targetTemperature': 295.15,
      'environment.inside.heater.temperature': 290.65,
      'environment.inside.heater.phase': 'Off',
      'electrical.switches.fridge.state': true,
      'environment.inside.refrigerator.temperature': 278.35,
      'environment.inside.refrigerator.targetTemperature': 277.15,
    },
  },
  {
    golden: '03-live-values',
    module: 'color-480',
    size: [480, 480],
    layout: fixture('grid-2x2-values-480.json'),
    values: LIVE,
  },
  {
    golden: '05-multi-mixed',
    module: 'color-480',
    size: [480, 480],
    layout: fixture('multi-page-widgets-480.json'),
    values: MULTI,
  },
  {
    golden: '06-multi-wind',
    module: 'color-480',
    size: [480, 480],
    layout: fixture('multi-page-widgets-480.json'),
    page: 1,
    values: MULTI,
  },
  {
    golden: '07-multi-engine',
    module: 'color-480',
    size: [480, 480],
    layout: fixture('multi-page-widgets-480.json'),
    page: 2,
    values: MULTI,
  },
  {
    golden: '09-multi-helm',
    module: 'color-480',
    size: [480, 480],
    layout: fixture('multi-page-widgets-480.json'),
    page: 3,
    values: HELM,
  },
  {
    golden: '30-value-colors-day',
    module: 'color-480',
    size: [480, 480],
    layout: fixture('value-colors.json'),
    values: COLOURS,
  },
  {
    golden: '31-value-colors-night',
    module: 'color-480',
    size: [480, 480],
    layout: fixture('value-colors.json'),
    theme: 1,
    values: COLOURS,
  },
  // Offline 720 renders: every value "--". (Graph tiles are left out: the module has no value
  // history, so the editor keeps their HTML preview.)
  {
    golden: '720-01-helm',
    module: 'color-720',
    size: [720, 720],
    layout: fixture('rose-and-engine-720.json'),
  },
  {
    golden: '720-02-small-roses',
    module: 'color-720',
    size: [720, 720],
    layout: fixture('rose-and-engine-720.json'),
    page: 1,
  },
  {
    golden: '720-04-value-sizes',
    module: 'color-720',
    size: [720, 720],
    layout: fixture('value-sizes.json'),
  },
  {
    golden: '720-08-heading-tape',
    module: 'color-720',
    size: [720, 720],
    layout: fixture('heading-tape.json'),
  },
  {
    golden: '720-09-center-zero',
    module: 'color-720',
    size: [720, 720],
    layout: fixture('center-zero.json'),
  },
  {
    golden: '720-16-engine',
    module: 'color-720',
    size: [720, 720],
    layout: fixture('engine.json'),
  },
  // Black and white: zones as inverted tiles and heavy frames, the clock at 09:05 UTC in July.
  {
    golden: 'mono-01-zones',
    module: 'mono-400',
    size: [400, 300],
    layout: monoBoat,
    values: MONO,
    utc: Date.UTC(2026, 6, 14, 9, 5) / 1000,
  },
];

describe('editor preview modules draw like the firmware (ADR-0048)', () => {
  it.each(CASES.map((c) => [c.golden, c] as const))('%s', async (_name, c) => {
    const golden = readPng(join(GOLDEN, `${c.golden}.png`));
    expect([golden.width, golden.height]).toEqual(c.size);
    const actual = await render(c);
    expect(changedFraction(actual, golden.rgba)).toBeLessThanOrEqual(MAX_CHANGED_FRACTION);
  });

  it('the manifest lists each module with the line heights its display reports in hello', async () => {
    const manifest = JSON.parse(readFileSync(join(MODULES, 'manifest.json'), 'utf8')) as {
      modules: {
        name: string;
        kind: string;
        fontLineHeights: number[];
        digitFontLineHeights: number[];
      }[];
    };
    expect(manifest.modules.map((m) => m.name)).toEqual([
      'color-480',
      'color-720',
      'color-cyd',
      'mono-400',
    ]);
    for (const entry of manifest.modules) {
      const m = await load(entry.name);
      m._ep_init(64, 64);
      const info = JSON.parse(m.UTF8ToString(m._ep_info())) as Record<string, unknown>;
      expect(info).toEqual({
        kind: entry.kind,
        fontLineHeights: entry.fontLineHeights,
        digitFontLineHeights: entry.digitFontLineHeights,
      });
    }
  });

  it('marks a value tile that records, as the display does, and not one that does not', async () => {
    const layout = {
      version: 1,
      id: 'marks',
      name: 'Marks',
      theme: 'day',
      pages: [
        {
          kind: 'grid',
          id: 'p',
          title: 'P',
          grid: { cols: 1, rows: 1 },
          tiles: [
            {
              type: 'value',
              id: 'sog',
              x: 0,
              y: 0,
              w: 1,
              h: 1,
              path: 'navigation.speedOverGround',
              unit: 'kn',
            },
          ],
        },
      ],
    };
    const recording = structuredClone(layout);
    (recording.pages[0]!.tiles[0] as Record<string, unknown>).history = true;
    const base = { golden: '', module: 'color-480', size: [480, 480] as [number, number] };
    const values = { 'navigation.speedOverGround': 3.1 };
    const plain = await render({ ...base, layout, values });
    const marked = await render({ ...base, layout: recording, values });
    // Only the mark differs: a few hundred pixels at the tile's bottom left.
    let changed = 0;
    let left = 480;
    for (let i = 0; i < plain.length; i += 4) {
      if (
        plain[i] === marked[i] &&
        plain[i + 1] === marked[i + 1] &&
        plain[i + 2] === marked[i + 2]
      )
        continue;
      changed++;
      left = Math.min(left, (i / 4) % 480);
    }
    expect(changed).toBeGreaterThan(20);
    expect(left).toBeLessThan(60);
  });

  it('lists the notifications it is given in alarms tiles, as the display does, and drops cleared ones', async () => {
    const c = {
      golden: '',
      module: 'color-480',
      size: [480, 480] as [number, number],
      layout: fixture('alarms.json'),
    };
    const path = 'notifications.electrical.batteries.house.voltage';
    const none = await render(c);
    const warn = await render({
      ...c,
      values: { [path]: { state: 'warn', message: 'House battery low', method: ['visual'] } },
    });
    // The tile listing every alarm (the top row) and the electrical one (bottom left) change,
    // the depth value (bottom right) doesn't.
    const changedIn = (
      a: Uint8Array,
      b: Uint8Array,
      x0: number,
      y0: number,
      x1: number,
      y1: number,
    ) => {
      let n = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const i = (y * 480 + x) * 4;
          if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++;
        }
      return n;
    };
    expect(changedIn(none, warn, 0, 0, 480, 200)).toBeGreaterThan(200);
    expect(changedIn(none, warn, 0, 240, 230, 420)).toBeGreaterThan(200);
    expect(changedIn(none, warn, 250, 240, 480, 420)).toBe(0);
    // Cleared (the editor sends null for a notification that is gone): no alarms again.
    const cleared = await render({ ...c, values: { [path]: null } });
    expect(changedIn(none, cleared, 0, 0, 480, 480)).toBe(0);
  });

  it('a refused layout returns the parser error instead of drawing', async () => {
    const m = await load('color-480');
    m._ep_init(480, 480);
    const json = '{"version":1,"pages":[]}';
    const p = m.stringToNewUTF8(json);
    expect(m._ep_set_layout(p, json.length, 0, -1)).toBeGreaterThan(0);
    m._free(p);
    expect(m.UTF8ToString(m._ep_error())).toMatch(/^[A-Z_]+ at /);
  });
});

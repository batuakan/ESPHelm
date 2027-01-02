import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AlarmSoundAction,
  AlarmSoundInput,
  BatteryRows,
  BatteryState,
  LineStatus,
  RaceBeep,
  RacePhase,
  RaceRows,
  SailingRows,
  SteerHint,
  TackAdvice,
  TackHeadings,
  TankFluid,
  TankRows,
  ValueZone,
} from '../src/index.js';
import { PACKAGE_ROOT } from '../scripts/render.js';

export interface ExpectedError {
  code: string;
  pointer: string;
}

export interface InvalidFixture {
  name: string;
  description: string;
  expect: ExpectedError[];
  document: unknown;
}

export const FIXTURES = join(PACKAGE_ROOT, 'fixtures');

function readDir(rel: string): { name: string; json: unknown }[] {
  const dir = join(FIXTURES, rel);
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ({ name: f, json: JSON.parse(readFileSync(join(dir, f), 'utf8')) as unknown }));
}

export function validFixtures(rel: string): { name: string; json: unknown }[] {
  return readDir(rel);
}

/** Invalid fixtures wrap the document under `key` ("layout" or "hello") next to the expectations. */
export function invalidFixtures(rel: string, key: 'layout' | 'hello'): InvalidFixture[] {
  return readDir(rel).map(({ name, json }) => {
    const f = json as { description: string; expect: ExpectedError[] } & Record<string, unknown>;
    return { name, description: f.description, expect: f.expect, document: f[key] };
  });
}

export function unitCases(): { si: number; unit: string; expected: number }[] {
  const file = JSON.parse(readFileSync(join(FIXTURES, 'units.cases.json'), 'utf8')) as {
    cases: { si: number; unit: string; expected: number }[];
  };
  return file.cases;
}

export interface ValueZoneCase {
  n: number;
  zones: ValueZone[];
  expected: ValueZone['state'] | null;
  note: string;
}

export interface ServerZoneCase {
  note: string;
  zones: unknown;
  unit?: string;
  range?: { min: number; max: number };
  expected: { from?: number; to?: number; state: string }[];
}

export function serverZoneCases(): ServerZoneCase[] {
  const file = JSON.parse(readFileSync(join(FIXTURES, 'server-zones.cases.json'), 'utf8')) as {
    cases: ServerZoneCase[];
  };
  return file.cases;
}

export function valueZoneCases(): ValueZoneCase[] {
  const file = JSON.parse(readFileSync(join(FIXTURES, 'value-zones.cases.json'), 'utf8')) as {
    cases: ValueZoneCase[];
  };
  return file.cases;
}

/** Heading tape geometry cases (ADR-0022), shared by the TS and C++ tests. */
export interface TapeCases {
  marks: {
    note: string;
    heading: number;
    span: number;
    width: number;
    expected: { deg: number; x: number; kind: string; label?: string }[];
  }[];
  markers: {
    note: string;
    value: number;
    heading: number;
    span: number;
    width: number;
    expected: { x: number; off: number };
  }[];
}

export const TAPE_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'heading-tape.cases.json'), 'utf8'),
) as TapeCases;

/** Engine tile geometry cases (ADR-0032), shared by the TS and C++ tests. */
export interface EngineCases {
  scales: {
    note: string;
    min: number;
    max: number;
    radius: number;
    expected: {
      step: number;
      divisor: number;
      ticks: { value: number; kind: 'minor' | 'medium' | 'major'; label?: string }[];
    };
  }[];
  angles: {
    gauge: 'rpm' | 'left' | 'right' | 'bottom';
    value: number;
    min: number;
    max: number;
    expected: number;
  }[];
}

export const ENGINE_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'engine.cases.json'), 'utf8'),
) as EngineCases;

/** Wind rose performance cases (ADR-0029), shared by the TS and C++ tests. */
export interface RoseCases {
  laylines: {
    note: string;
    twd: number;
    heading: number;
    beat?: number;
    gybe?: number;
    fixed?: { beat: number; gybe: number };
    expected: { upwind: boolean; angle: number; starboard: number; port: number };
  }[];
  targets: {
    note: string;
    twd: number;
    heading: number;
    target: number;
    expected: number | null;
  }[];
}

export const ROSE_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'wind-rose.cases.json'), 'utf8'),
) as RoseCases;

/** Centre-zero text cases (ADR-0023), shared by the TS and C++ tests. */
export interface CenterZeroCases {
  text: { n: number; decimals?: number; sides: string; expected: { text: string; side: string } }[];
  ticks: { v: number; m: number; sides: string; expected: string }[];
  spans: { min: number; max: number; expected: number }[];
}

export const CENTER_ZERO_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'center-zero.cases.json'), 'utf8'),
) as CenterZeroCases;

/** Clock cases (ADR-0024), shared by the TS and C++ tests. */
export interface ClockCases {
  offsets: { zone?: string; posix: string; utc: string; expected: number }[];
  times: {
    local: number;
    hour12: boolean;
    seconds: boolean;
    expected: { text: string; suffix: string };
  }[];
  dates: { local: number; format: string; expected: string }[];
  iso: { text: string; expected: number | null }[];
  posix: { zone: string; year: number; expected: string }[];
}

export const CLOCK_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'clock.cases.json'), 'utf8'),
) as ClockCases;

/** Alarm tone cases (ADR-0033), shared by the TS and C++ tests. */
export interface SoundCases {
  cases: { name: string; input: AlarmSoundInput; expected: AlarmSoundAction }[];
}

export const SOUND_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'sound.cases.json'), 'utf8'),
) as SoundCases;

/** Chart route cases (ADR-0037), shared by the TS and C++ tests. */
export interface ChartRouteCases {
  arrows: {
    note: string;
    dx: number;
    dy: number;
    w: number;
    h: number;
    inset: number;
    expected: { onScreen: boolean; x: number; y: number; angle: number };
  }[];
  ids: { href: string; expected: string | null }[];
}

export const CHART_ROUTE_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'chart-route.cases.json'), 'utf8'),
) as ChartRouteCases;

/** Alarms panel cases (ADR-0038), shared by the TS and C++ tests. */
export interface AlarmsCases {
  ages: { seconds: number; expected: string }[];
  prefixes: { path: string; prefix: string; expected: boolean }[];
}

export const ALARMS_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'alarms.cases.json'), 'utf8'),
) as AlarmsCases;

/** Battery tile cases (ADR-0046), shared by the TS and C++ tests. */
export interface BatteryCases {
  timeLeft: { seconds: number | null; expected: string }[];
  states: { current: number | null; invert: boolean; expected: BatteryState | null }[];
  modes: { mode: unknown; expected: string }[];
  status: {
    state: BatteryState | null;
    seconds: number | null;
    mode: string | null;
    expected: string;
  }[];
  rows: {
    width: number;
    height: number;
    ladder: number[];
    want: { caption: boolean; power: boolean; status: boolean; solar: boolean };
    expected: BatteryRows;
  }[];
}

export const BATTERY_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'battery.cases.json'), 'utf8'),
) as BatteryCases;

/** Tank tile cases (ADR-0067), shared by tank.test.ts and tank.cpp.test.ts. */
export interface TankCases {
  fluids: { path: string; fluid?: TankFluid; expected: TankFluid | null }[];
  colors: { fluid: TankFluid | null; expected: number }[];
  textOnFill: { rgb: number; expected: 'black' | 'white' }[];
  fractions: { level: number | null; expected: number | null }[];
  volumes: {
    level: number | null;
    volume: number | null;
    capacity: number | null;
    expected: number | null;
  }[];
  volumeText: { m3: number; unit: 'L' | 'gal' | 'm3'; decimals: number | null; expected: string }[];
  rows: {
    width: number;
    height: number;
    ladder: number[];
    want: { label: boolean; volume: boolean };
    expected: TankRows;
  }[];
}

export const TANK_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'tank.cases.json'), 'utf8'),
) as TankCases;

/** Weather tile cases (ADR-0054), shared by weather.test.ts and weather.cpp.test.ts. */
export interface WeatherCases {
  icons: { value: unknown; expected: string | null }[];
  compass: { rad: unknown; expected: string }[];
  descriptions: { text: unknown; expected: string }[];
  lowHigh: { low: string; high: string; unit: string; expected: string }[];
  wind: { speed: string; unit: string; point: string; gust: string; expected: string }[];
  rows: { height: number; line: number; header: number; rows: number; expected: number }[];
}

export const WEATHER_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'weather.cases.json'), 'utf8'),
) as WeatherCases;

/** Forecast tile cases (ADR-0055), shared by forecast.test.ts and the C++ tests. */
export interface ForecastCases {
  icons: { text: unknown; expected: string | null }[];
  weekdays: { date: string; today: number | null; expected: string }[];
  temps: { high: string; low: string; unit: string; expected: string }[];
  rain: { m: number | null; expected: string }[];
  wind: { speed: string; gust: string; unit: string; expected: string }[];
  arrow: { dir: number | null; expected: number | null }[];
  fit: {
    width: number;
    height: number;
    line: number;
    header: number;
    days: number;
    third: boolean;
    expected: { count: number; vertical: boolean; third: boolean; icon: number };
  }[];
  answers: {
    note: string;
    raw: string;
    ok: boolean;
    days?: number;
    first?: Record<string, string | number | null>;
  }[];
}

export const FORECAST_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'forecast.cases.json'), 'utf8'),
) as ForecastCases;

/** Tide tile cases (ADR-0057), shared by tide.ts and esphelm_tide.h / tide_parse.h tests. */
export interface TideCases {
  series: { start: number; step: number; levels: number[] };
  extremes: { time: number; level: number; high: boolean }[];
  levelAt: { t: number; expected: number | null }[];
  next: { t: number; high: number | null; low: number | null }[];
  rising: { t: number; expected: boolean | null }[];
  range: {
    from: number;
    to: number;
    keel?: number;
    expected: { lo: number; hi: number } | null;
  }[];
  keel: {
    note: string;
    now: number;
    to: number;
    underKeel: number;
    expected: { level: number; least: number; dry: number | null } | null;
  }[];
  keelShown: { least: number; shallow: number; speed: number | null; expected: boolean }[];
  keelText: {
    least: number;
    dry: number | null;
    now: number;
    offset: number;
    hour12: boolean;
    unit: 'm' | 'ft';
    expected: string;
  }[];
  fit: {
    width: number;
    height: number;
    line: number;
    header: number;
    expected: { plot: number; rows: number; oneRow: boolean; long: boolean; labels: boolean };
  }[];
  height: { m: number | null; unit: 'm' | 'ft'; expected: string }[];
  time: { utc: number; offset: number; hour12: boolean; expected: string }[];
  extremeText: { high: boolean; time: string; height: string; long: boolean; expected: string }[];
  caption: { label: string; station: string | null; noStation: boolean; expected: string }[];
  answers: { note: string; raw: string; ok: boolean; levels?: number; extremes?: number }[];
}

export const TIDE_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'tide.cases.json'), 'utf8'),
) as TideCases;

/** History response cases (ADR-0049), shared by the TS validator and C++ parser tests. */
export interface HistoryBackfillCase {
  note: string;
  key: string;
  windows: number;
  unit?: string;
  body?: {
    key: string;
    windowCount: number;
    points: number;
    fill: [number, number, number];
    ramp?: number;
    gapEvery?: number;
    override?: { w: number; i: number; raw: string };
  };
  raw?: string;
  expected: {
    valid: boolean;
    ok: boolean;
    first?: [number, number, number] | null;
    gaps?: number;
  };
}

export const HISTORY_BACKFILL_CASES = (
  JSON.parse(readFileSync(join(FIXTURES, 'history-backfill.cases.json'), 'utf8')) as {
    cases: HistoryBackfillCase[];
  }
).cases;

/** The body text of a history case, built as history_backfill.cpp.test builds it. */
export function historyBackfillBody(c: HistoryBackfillCase): string {
  if (c.raw !== undefined) return c.raw;
  const b = c.body!;
  const windows: string[] = [];
  for (let w = 0; w < b.windowCount; w++) {
    const points: string[] = [];
    for (let i = 0; i < b.points; i++) {
      if (b.override && b.override.w === w && b.override.i === i) points.push(b.override.raw);
      else if (b.gapEvery && i % b.gapEvery === 0) points.push('null');
      else points.push(`[${b.fill.map((v) => v + i * (b.ramp ?? 0)).join(',')}]`);
    }
    windows.push(`[${points.join(',')}]`);
  }
  return `{"key":${JSON.stringify(b.key)},"windows":[${windows.join(',')}]}`;
}

/** Performance and tack tile cases (ADR-0062), shared by sailing.test.ts and sailing.cpp.test.ts. */
export interface SailingCases {
  polarPercent: {
    ratio: number | null;
    speed: number | null;
    polarSpeed: number | null;
    expected: number | null;
    text: string;
  }[];
  steerHint: {
    twa: number | null;
    target: number | null;
    expected: SteerHint | null;
    text: string;
  }[];
  fallbackVmg: { speed: number; twa: number; expected: number }[];
  speedText: { si: number | null; unit: 'kn' | 'mps' | 'kmh' | 'mph'; expected: string }[];
  angleText: { deg: number | null; expected: string }[];
  tackHeadings: {
    twd: number;
    heading: number;
    beat: number | null;
    gybe: number | null;
    expected: TackHeadings;
  }[];
  laylineLegs: {
    bearing: number;
    distance: number;
    current: number;
    next: number;
    expected: { a: number; b: number };
  }[];
  tackAdvice: { a: number; b: number; sog: number | null; expected: TackAdvice }[];
  headingText: { deg: number | null; expected: string }[];
  distanceText: { m: number; unit: 'nmi' | 'km'; expected: string }[];
  texts: {
    advice: TackAdvice;
    upwind: boolean;
    starboard: boolean;
    unit: 'nmi' | 'km';
    caption: string;
    advice_texts: { left: string; right: string };
    after: string;
  }[];
  rows: {
    tile: 'performance' | 'tack';
    width: number;
    height: number;
    ladder: number[];
    want: boolean[];
    expected: SailingRows;
  }[];
}

export const SAILING_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'sailing.cases.json'), 'utf8'),
) as SailingCases;
/** Hvac tile arithmetic and text (ADR-0053), shared by hvac.ts and esphelm_hvac.h. */
export interface HvacCases {
  decimals: { step: number | null; decimals: number | null; expected: number }[];
  steps: {
    value: number;
    delta: number;
    min: number;
    max: number;
    step: number | null;
    decimals: number | null;
    expected: number;
  }[];
  adjusts: {
    hasTarget: boolean;
    hasLevel: boolean;
    options: { value: string; adjusts: 'target' | 'level' | 'none' }[] | null;
    mode: string | null;
    expected: 'target' | 'level' | 'none';
  }[];
  text: {
    value: number;
    unit: string | null;
    step: number | null;
    decimals: number | null;
    expected: string;
  }[];
  titles: { value: string; label: string | null; expected: string }[];
}

export const HVAC_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'hvac.cases.json'), 'utf8'),
) as HvacCases;

/** Race start timer cases (ADR-0063), shared by race.test.ts and race.cpp.test.ts. */
export interface RaceCases {
  clockText: { seconds: number; expected: string }[];
  countdownText: {
    phase: RacePhase;
    leftMs: number | null;
    idleSeconds: number | null;
    expected: string;
  }[];
  caption: { phase: RacePhase; expected: string }[];
  beep: { prevMs: number; leftMs: number; expected: RaceBeep }[];
  distanceText: { m: number; unit: 'm' | 'ft'; expected: string }[];
  lineTexts: {
    status: LineStatus;
    phase: RacePhase;
    distance: number | null;
    seconds: number | null;
    unit: 'm' | 'ft';
    expected: { left: string; right: string };
    ocs: boolean;
  }[];
  burnText: { phase: RacePhase; seconds: number | null; expected: string }[];
  favouredText: { bias: number | null; unit: 'm' | 'ft'; expected: string }[];
  rows: { width: number; height: number; ladder: number[]; want: boolean[]; expected: RaceRows }[];
}

export const RACE_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'race.cases.json'), 'utf8'),
) as RaceCases;
/** Switch buttons (ADR-0065), shared by switchButton.ts and esphelm_switch.h. */
export interface SwitchButtonCases {
  text: { label: string | null; path: string; expected: string }[];
  led: {
    online: boolean;
    known: boolean;
    on: boolean;
    pending: boolean;
    failed: boolean;
    expected: 'unknown' | 'off' | 'on' | 'pending' | 'failed';
  }[];
}

export const SWITCH_BUTTON_CASES = JSON.parse(
  readFileSync(join(FIXTURES, 'switch-button.cases.json'), 'utf8'),
) as SwitchButtonCases;

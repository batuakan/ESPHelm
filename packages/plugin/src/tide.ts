// The tide (ADR-0057): tide tiles show the tide's curve from signalk-tides' Tides API
// (/signalk/v2/api/tides, the Slackwater API it mounts), asked here over HTTP on localhost with the
// caller's own token, as the forecast is (ADR-0055). signalk-tides picks the station: the one set
// in its settings, else the nearest to the vessel. The display gets a compact answer
// (@esphelm/schema Tide): levels on a regular grid and the highs and lows, so it only ever talks to
// this plugin; the editor gets the same answer for its previews.
import { TIDE_FETCH, type Tide, type TideExtreme } from '@esphelm/schema';
import { historyHeaders, type HistoryAuth } from './history.js';

export const TIDES_API = '/signalk/v2/api/tides';

/** One point of signalk-tides' timeline or extremes, as it answers (times ISO, levels m). */
export interface TidePrediction {
  station: string | undefined;
  datum: string | undefined;
  timeline: unknown[];
  extremes: unknown[];
}

export interface TideSource {
  /** Whether the server has signalk-tides (its API answers). */
  available(authorization?: HistoryAuth): Promise<boolean>;
  /** The vessel station's timeline and extremes from `start` to `end` (ms). */
  predictions(start: number, end: number, authorization?: HistoryAuth): Promise<TidePrediction>;
}

export class TideError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function obj(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
}

/** signalk-tides' Tides API on this server, over HTTP on localhost. */
export function serverTideSource(port: () => number, timeoutMs = 10000): TideSource {
  const get = async (rel: string, authorization?: HistoryAuth): Promise<Response> =>
    fetch(`http://127.0.0.1:${port()}${TIDES_API}${rel}`, {
      headers: historyHeaders(authorization),
      signal: AbortSignal.timeout(timeoutMs),
    });
  // One of the station's predictions; the vessel/default station answers with a redirect (303) to
  // the station signalk-tides picked, which fetch follows on the same origin with the headers.
  const station = async (what: string, params: URLSearchParams, authorization?: HistoryAuth) => {
    let res: Response;
    try {
      res = await get(`/stations/vessel/default/${what}?${params.toString()}`, authorization);
    } catch (err) {
      const timeout = err instanceof Error && err.name === 'TimeoutError';
      throw new TideError(
        timeout ? 504 : 502,
        timeout ? 'TIDE_TIMEOUT' : 'TIDE_FAILED',
        timeout ? 'signalk-tides did not answer in time' : String(err),
      );
    }
    if (res.status === 503)
      throw new TideError(409, 'NO_POSITION', 'signalk-tides has no vessel position yet');
    if (res.status === 404)
      throw new TideError(404, 'NO_STATION', 'signalk-tides has no tide station near the vessel');
    if (!res.ok) throw new TideError(502, 'TIDE_FAILED', `the Tides API answered ${res.status}`);
    const body = (await res.json().catch(() => null)) as unknown;
    if (typeof body !== 'object' || body === null)
      throw new TideError(502, 'TIDE_FAILED', 'the Tides API answered something else');
    return obj(body);
  };
  return {
    async available(authorization) {
      const res = await get('', authorization).catch(() => undefined);
      return res?.ok === true;
    },
    async predictions(start, end, authorization) {
      const params = new URLSearchParams({
        start: new Date(start).toISOString(),
        end: new Date(end).toISOString(),
        units: 'meters',
      });
      const [timeline, extremes] = await Promise.all([
        station('timeline', params, authorization),
        station('extremes', params, authorization),
      ]);
      const name = obj(timeline.station).name;
      return {
        station: typeof name === 'string' ? name : undefined,
        datum: typeof timeline.datum === 'string' ? timeline.datum : undefined,
        timeline: Array.isArray(timeline.timeline) ? timeline.timeline : [],
        extremes: Array.isArray(extremes.extremes) ? extremes.extremes : [],
      };
    },
  };
}

/**
 * A station's name as the display can show it: accents dropped ("Île d'Yeu" becomes "Ile d'Yeu"),
 * anything else not printable ASCII removed, spaces collapsed, at most TIDE_FETCH.stationMax
 * characters; undefined when nothing is left.
 */
export function tideStationName(name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined;
  const ascii = name
    .normalize('NFD')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const short = ascii.slice(0, TIDE_FETCH.stationMax).trim();
  return short || undefined;
}

/** A datum name for the display ("LAT", "MLLW"); undefined when not short printable ASCII. */
function datumName(datum: unknown): string | undefined {
  return typeof datum === 'string' && /^[\x20-\x7E]{1,8}$/.test(datum) ? datum : undefined;
}

/** A timeline or extremes point as [ms, metres]; undefined when it isn't one. */
function point(p: unknown): [number, number] | undefined {
  const o = obj(p);
  const t = typeof o.time === 'string' ? Date.parse(o.time) : NaN;
  const level = o.level;
  if (!Number.isFinite(t) || typeof level !== 'number' || !Number.isFinite(level)) return undefined;
  return [t, level];
}

/** Millimetres: the display stores floats, and the body stays small. */
const mm = (v: number): number => Math.round(v * 1000) / 1000;

/** The first level's time for an answer asked at `now` (ms): TIDE_FETCH.pastHours back, on the step. */
export function tideGridStart(now: number): number {
  const step = TIDE_FETCH.stepSeconds * 1000;
  return Math.floor((now - TIDE_FETCH.pastHours * 3600_000) / step) * step;
}

/** How many levels an answer has: TIDE_FETCH.pastHours back to futureHours ahead (241). */
export const TIDE_LEVELS = Math.min(
  TIDE_FETCH.maxLevels,
  ((TIDE_FETCH.pastHours + TIDE_FETCH.futureHours) * 3600) / TIDE_FETCH.stepSeconds + 1,
);

/**
 * signalk-tides' predictions as the answer for `now` (ms): the timeline resampled linearly onto
 * the grid from tideGridStart(now), TIDE_LEVELS levels or the longest run of them the timeline
 * covers; the highs and lows in that time, at most TIDE_FETCH.maxExtremes. A TideError when the
 * timeline covers fewer than two levels.
 */
export function toTide(p: TidePrediction, now: number): Tide {
  const pts = p.timeline
    .map(point)
    .filter((x): x is [number, number] => x !== undefined)
    .sort((a, b) => a[0] - b[0]);
  const step = TIDE_FETCH.stepSeconds * 1000;
  const grid0 = tideGridStart(now);
  const levels: number[] = [];
  let first = -1;
  let j = 0;
  for (let k = 0; k < TIDE_LEVELS; k++) {
    const t = grid0 + k * step;
    while (j + 1 < pts.length && pts[j + 1]![0] <= t) j++;
    const a = pts[j];
    const b = pts[j + 1];
    let v: number | undefined;
    if (a && a[0] === t) v = a[1];
    else if (a && b && a[0] <= t && t <= b[0])
      v = a[1] + ((b[1] - a[1]) * (t - a[0])) / (b[0] - a[0]);
    if (v === undefined) {
      if (first >= 0) break; // the timeline ends: keep what it covered
      continue;
    }
    if (first < 0) first = k;
    levels.push(mm(v));
  }
  if (levels.length < 2)
    throw new TideError(502, 'TIDE_FAILED', 'the Tides API had no predictions for now');
  const start = grid0 + first * step;
  const end = start + (levels.length - 1) * step;
  const extremes: TideExtreme[] = [];
  for (const e of p.extremes) {
    const pt = point(e);
    const high = obj(e).high;
    if (!pt || typeof high !== 'boolean' || pt[0] < start || pt[0] > end) continue;
    extremes.push({ time: new Date(pt[0]).toISOString(), level: mm(pt[1]), high });
  }
  extremes.sort((a, b) => a.time.localeCompare(b.time));
  const tide: Tide = {
    updated: new Date(now).toISOString(),
    start: new Date(start).toISOString(),
    step: TIDE_FETCH.stepSeconds,
    levels,
    extremes: extremes.slice(0, TIDE_FETCH.maxExtremes),
  };
  const station = tideStationName(p.station);
  const datum = datumName(p.datum);
  if (station) tide.station = station;
  if (datum) tide.datum = datum;
  return tide;
}

/** How long an answer is reused (predictions don't change; the window moves slowly). */
const ANSWER_TTL_MS = 30 * 60 * 1000;
/** How long `available()` is believed. */
const AVAILABLE_TTL_MS = 5 * 60 * 1000;

interface CachedAnswer {
  /** The server's clock when asked. */
  at: number;
  /** The vessel's time less the server's then. */
  vesselOffset: number;
  tide: Promise<Tide>;
}

export class TideService {
  private availableAt = -Infinity;
  private availableValue: Promise<boolean> = Promise.resolve(false);
  private cached: CachedAnswer | undefined;

  constructor(
    private readonly source: TideSource,
    /** The vessel's time (ms): navigation.datetime when it is fresh, else the server's clock. */
    private readonly now: () => number,
    /** The server's clock (ms), for the caches. */
    private readonly clock: () => number = Date.now,
  ) {}

  /** Whether displays are told to ask (the setting, and signalk-tides answering). */
  async available(enabled: boolean, authorization?: HistoryAuth): Promise<boolean> {
    if (!enabled) return false;
    const t = this.clock();
    if (t - this.availableAt > AVAILABLE_TTL_MS) {
      this.availableAt = t;
      this.availableValue = this.source.available(authorization).catch(() => false);
    }
    return this.availableValue;
  }

  /**
   * The answer for now. Every question within ANSWER_TTL_MS shares one; a failed one is not
   * kept. Asked again sooner when the vessel's time moved away from the answer's (a GPS clock
   * that jumped).
   */
  async tide(authorization?: HistoryAuth): Promise<Tide> {
    const t = this.clock();
    const now = this.now();
    const cached = this.cached;
    const fresh =
      cached && t - cached.at <= ANSWER_TTL_MS && Math.abs(now - t - cached.vesselOffset) < 60_000;
    if (!fresh) {
      const asked = (async () => {
        const start = tideGridStart(now) - 3600_000;
        const end = start + (TIDE_FETCH.pastHours + TIDE_FETCH.futureHours + 2) * 3600_000;
        return toTide(await this.source.predictions(start, end, authorization), now);
      })();
      const entry: CachedAnswer = {
        at: t,
        tide: asked,
        vesselOffset: now - t,
      };
      this.cached = entry;
      asked.catch(() => {
        if (this.cached === entry) this.cached = undefined;
      });
    }
    return this.cached!.tide;
  }
}

/** How old navigation.datetime may be to be believed (when it was received). */
const VESSEL_TIME_MAX_AGE_MS = 5 * 60 * 1000;

/**
 * The vessel's time (ms) from a getSelfPath('navigation.datetime') node: its value moved on by
 * the time since it was received, when it was received within five minutes; else `serverNow`.
 * The display's clock comes from the same path (ADR-0024), so its now and the answer's agree.
 */
export function vesselTime(node: unknown, serverNow: number): number {
  const n = obj(node);
  const value = typeof n.value === 'string' ? Date.parse(n.value) : NaN;
  const received = typeof n.timestamp === 'string' ? Date.parse(n.timestamp) : NaN;
  if (!Number.isFinite(value) || !Number.isFinite(received)) return serverNow;
  const age = serverNow - received;
  if (age < -60_000 || age > VESSEL_TIME_MAX_AGE_MS) return serverNow;
  return value + Math.max(0, age);
}

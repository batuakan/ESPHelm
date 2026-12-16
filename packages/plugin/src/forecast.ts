// The forecast (ADR-0055): forecast tiles show the next days from SignalK's Weather API
// (/signalk/v2/api/weather, served by whichever weather provider plugin the boat runs, such as
// signalk-virtual-weather-sensors), asked here for the vessel's position over HTTP on localhost
// with the caller's own token, as the history is (ADR-0049). The display gets a compact answer
// (@esphelm/schema Forecast) with an icon picked from each day's description, so it only ever
// talks to this plugin; the editor gets the same answer for its previews.
import {
  FORECAST_MAX_DAYS,
  forecastDateDays,
  forecastIcon,
  weatherDescription,
  type Forecast,
  type ForecastDay,
} from '@esphelm/schema';
import { historyHeaders, type HistoryAuth } from './history.js';

export const WEATHER_API = '/signalk/v2/api/weather';

export interface Position {
  latitude: number;
  longitude: number;
}

export interface WeatherSource {
  /** Whether the server has a weather provider. */
  available(authorization?: HistoryAuth): Promise<boolean>;
  /** The provider's daily forecasts (WeatherData[]) for a position, at most `count`. */
  daily(position: Position, count: number, authorization?: HistoryAuth): Promise<unknown[]>;
}

export class ForecastError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The Weather API of this server, over HTTP on localhost. */
export function serverWeatherSource(port: () => number, timeoutMs = 10000): WeatherSource {
  const get = async (rel: string, authorization?: HistoryAuth): Promise<Response> =>
    fetch(`http://127.0.0.1:${port()}${WEATHER_API}${rel}`, {
      headers: historyHeaders(authorization),
      signal: AbortSignal.timeout(timeoutMs),
    });
  return {
    async available(authorization) {
      // Older servers have no Weather API (404); a server without a provider lists none.
      const res = await get('/_providers', authorization).catch(() => undefined);
      if (!res?.ok) return false;
      const body = (await res.json().catch(() => null)) as unknown;
      return typeof body === 'object' && body !== null && Object.keys(body).length > 0;
    },
    async daily(position, count, authorization) {
      const params = new URLSearchParams({
        lat: String(position.latitude),
        lon: String(position.longitude),
        count: String(count),
      });
      let res: Response;
      try {
        res = await get(`/forecasts/daily?${params.toString()}`, authorization);
      } catch (err) {
        const timeout = err instanceof Error && err.name === 'TimeoutError';
        throw new ForecastError(
          timeout ? 504 : 502,
          timeout ? 'FORECAST_TIMEOUT' : 'FORECAST_FAILED',
          timeout ? 'the weather provider did not answer in time' : String(err),
        );
      }
      if (!res.ok)
        throw new ForecastError(502, 'FORECAST_FAILED', `the Weather API answered ${res.status}`);
      const body = (await res.json().catch(() => null)) as unknown;
      if (!Array.isArray(body))
        throw new ForecastError(502, 'FORECAST_FAILED', 'the Weather API answered something else');
      return body;
    },
  };
}

/** Six significant digits: the display stores floats, and the body stays small. */
const round = (v: number): number => Number(v.toPrecision(6));

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? round(v) : undefined;
}

function obj(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
}

/**
 * One WeatherData of the provider as a day of the answer; undefined without a usable date. The
 * date is the provider's own day (its first ten characters), which is the forecast's local day.
 */
export function forecastDay(data: unknown): ForecastDay | undefined {
  const d = obj(data);
  const date = typeof d.date === 'string' ? d.date.slice(0, 10) : '';
  if (forecastDateDays(date) === null) return undefined;
  const outside = obj(d.outside);
  const wind = obj(d.wind);
  const text = weatherDescription(d.description);
  const icon = forecastIcon(d.description);
  const day: ForecastDay = { date };
  if (icon) day.icon = icon;
  if (text) day.text = text;
  const values: [keyof ForecastDay, unknown][] = [
    ['low', outside.minTemperature],
    ['high', outside.maxTemperature],
    ['wind', wind.speedTrue],
    ['gust', wind.gust],
    ['dir', wind.directionTrue],
    ['rain', outside.precipitationVolume],
  ];
  for (const [k, v] of values) {
    const n = num(v);
    if (n !== undefined) (day as Record<string, unknown>)[k] = n;
  }
  return day;
}

/**
 * The provider's daily forecasts as the answer for `days` days: in date order, one per date, from
 * yesterday (UTC) on, so a display west of UTC still finds its own today; one more than asked
 * (the display skips a day already past where it is), at most FORECAST_MAX_DAYS.
 */
export function toForecast(list: unknown[], days: number, now: Date): Forecast {
  const yesterday = Math.floor(now.getTime() / 86400000) - 1;
  const byDate = new Map<string, ForecastDay>();
  for (const item of list) {
    const day = forecastDay(item);
    if (!day || byDate.has(day.date)) continue;
    if (forecastDateDays(day.date)! < yesterday) continue;
    byDate.set(day.date, day);
  }
  const sorted = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
  return {
    updated: now.toISOString(),
    days: sorted.slice(0, Math.min(FORECAST_MAX_DAYS, days + 1)),
  };
}

/** How long a provider answer is reused (providers refresh hourly at most). */
const ANSWER_TTL_MS = 30 * 60 * 1000;
/** How long `available()` is believed. */
const AVAILABLE_TTL_MS = 5 * 60 * 1000;

interface CachedAnswer {
  at: number;
  key: string;
  list: Promise<unknown[]>;
}

export class ForecastService {
  private availableAt = -Infinity;
  private availableValue: Promise<boolean> = Promise.resolve(false);
  private cached: CachedAnswer | undefined;

  constructor(
    private readonly source: WeatherSource,
    private readonly position: () => Position | undefined,
    private readonly now: () => number = Date.now,
  ) {}

  /** Whether displays are told to ask (the setting, and a provider that answers). */
  async available(enabled: boolean, authorization?: HistoryAuth): Promise<boolean> {
    if (!enabled) return false;
    const t = this.now();
    if (t - this.availableAt > AVAILABLE_TTL_MS) {
      this.availableAt = t;
      this.availableValue = this.source.available(authorization).catch(() => false);
    }
    return this.availableValue;
  }

  /**
   * The answer for `days` days at the vessel's position. Every question within ANSWER_TTL_MS
   * near the same position (0.1°) shares one provider answer; a failed one is not kept.
   */
  async forecast(days: number, authorization?: HistoryAuth): Promise<Forecast> {
    const pos = this.position();
    if (!pos)
      throw new ForecastError(409, 'NO_POSITION', 'the vessel has no navigation.position yet');
    const key = `${pos.latitude.toFixed(1)},${pos.longitude.toFixed(1)}`;
    const t = this.now();
    if (!this.cached || this.cached.key !== key || t - this.cached.at > ANSWER_TTL_MS) {
      const list = this.source.daily(pos, FORECAST_MAX_DAYS + 1, authorization);
      const entry: CachedAnswer = { at: t, key, list };
      this.cached = entry;
      list.catch(() => {
        if (this.cached === entry) this.cached = undefined;
      });
    }
    const list = await this.cached.list;
    return toForecast(list, days, new Date(t));
  }
}

/** navigation.position of the vessel, from a getSelfPath() node; undefined when it has none. */
export function selfPosition(node: unknown): Position | undefined {
  const v = obj(obj(node).value);
  const latitude = v.latitude;
  const longitude = v.longitude;
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return undefined;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return undefined;
  return { latitude, longitude };
}

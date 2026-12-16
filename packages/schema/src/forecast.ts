/**
 * Forecast tile (ADR-0055): the answer the plugin sends, the icon it picks from a provider's
 * description, and the tile's text and layout, the one definition shared by the plugin, the
 * editor preview and the firmware (firmware/components/esphelm_runtime/esphelm_forecast.h
 * mirrors the text and layout, forecast_parse.h reads the answer; fixtures/forecast.cases.json
 * proves they agree).
 */
import Type from 'typebox';
import { daysFromCivil } from './clock.js';
import { FORECAST_FIT, FORECAST_MAX_DAYS } from './tiles.js';
import { WEATHER_DESCRIPTION_MAX, WEATHER_ICON_NAMES, type WeatherIconName } from './weather.js';

/** One day of the forecast, values in SI units (K, m/s, rad, m), each one optional. */
export const ForecastDay = Type.Object(
  {
    date: Type.String({
      pattern: '^\\d{4}-\\d{2}-\\d{2}$',
      description: "The day (YYYY-MM-DD), as the provider dates it: the forecast's local day.",
    }),
    icon: Type.Optional(
      Type.Unsafe<WeatherIconName>({
        type: 'string',
        enum: [...WEATHER_ICON_NAMES],
        description: "Picked by the plugin from the provider's description (forecastIcon).",
      }),
    ),
    text: Type.Optional(
      Type.String({
        maxLength: WEATHER_DESCRIPTION_MAX,
        pattern: '^[\\x20-\\x7E]*$',
        description: "The provider's description, through weatherDescription().",
      }),
    ),
    low: Type.Optional(Type.Number({ description: 'Lowest temperature, K.' })),
    high: Type.Optional(Type.Number({ description: 'Highest temperature, K.' })),
    wind: Type.Optional(Type.Number({ description: 'Wind speed, m/s.' })),
    gust: Type.Optional(Type.Number({ description: 'Gusts, m/s.' })),
    dir: Type.Optional(Type.Number({ description: 'Where the wind comes from, rad true.' })),
    rain: Type.Optional(Type.Number({ description: 'Precipitation over the day, m.' })),
  },
  { additionalProperties: false },
);
export type ForecastDay = Type.Static<typeof ForecastDay>;

/**
 * GET /signalk/v1/api/esphelm/devices/:id/forecast?days=N (the display) and
 * GET /plugins/esphelm/api/forecast?days=N (the editor's preview).
 */
export const Forecast = Type.Object(
  {
    updated: Type.String({ description: 'When the provider was asked, ISO 8601 UTC.' }),
    days: Type.Array(ForecastDay, {
      maxItems: FORECAST_MAX_DAYS,
      description: 'Today first, then the following days.',
    }),
  },
  { additionalProperties: false },
);
export type Forecast = Type.Static<typeof Forecast>;

/**
 * The icon for a provider's daily description ("Light rain", "Partly cloudy", "Rain and thunder",
 * "Intermittent clouds"): SignalK's Weather API carries text only. Words are looked for in order
 * of what matters most at sea; null when none match.
 */
export function forecastIcon(description: unknown): WeatherIconName | null {
  if (typeof description !== 'string') return null;
  const t = description.toLowerCase();
  const wet = /\brain|shower|drizzle/.test(t);
  if (/thunder|lightning|t-storm/.test(t)) return wet ? 'lightning_rainy' : 'lightning';
  if (/hail/.test(t)) return 'hail';
  if (/sleet|freezing|ice pellet|wintry/.test(t) || (/snow|flurr/.test(t) && wet))
    return 'snowy_rainy';
  if (/snow|flurr/.test(t)) return 'snowy';
  if (/heavy|violent|torrential|downpour/.test(t) && wet) return 'pouring';
  if (wet) return 'rainy';
  if (/fog|mist|haze\b/.test(t)) return 'fog';
  if (
    /partly|mainly clear|mostly clear|mostly sunny|partly sunny|few clouds|fair|scattered|intermittent/.test(
      t,
    )
  )
    return 'partly_cloudy';
  if (/overcast|cloud|dreary/.test(t)) return 'cloudy';
  if (/clear|sun/.test(t)) return 'sunny';
  return null;
}

/** A forecast date ("YYYY-MM-DD") as days since 1970-01-01; null when it is not one. */
export function forecastDateDays(date: unknown): number | null {
  if (typeof date !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return daysFromCivil(y, mo, d);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * A day's heading: "Today" when `date` is `today` (local days since 1970-01-01, null while the
 * display has no clock), else its weekday ("Mon"); "" when the date isn't one.
 */
export function forecastWeekday(date: unknown, today: number | null): string {
  const days = forecastDateDays(date);
  if (days === null) return '';
  if (today !== null && days === today) return 'Today';
  return WEEKDAYS[(((days + 4) % 7) + 7) % 7]!;
}

/**
 * A day's temperatures: "8°/3°", high first. `high` and `low` are the formatted numbers ("" when
 * unknown, shown as "--"), `unit` their unit label ("°C" and "°F" become "°"). "--" when neither.
 */
export function forecastTemps(high: string, low: string, unit: string): string {
  if (!high && !low) return '--';
  const u = unit.startsWith('°') ? '°' : unit ? ` ${unit}` : '';
  return `${high ? high + u : '--'}/${low ? low + u : '--'}`;
}

/**
 * A day's precipitation from metres: "0 mm" below 0.05 mm, one decimal while that stays below 10 mm
 * ("2.4 mm"), whole millimetres from there ("12 mm"); "" when not a finite number.
 */
export function forecastRain(m: unknown): string {
  if (typeof m !== 'number' || !Number.isFinite(m)) return '';
  const mm = Math.max(0, m * 1000);
  if (mm < 0.05) return '0 mm';
  return mm < 9.95 ? `${mm.toFixed(1)} mm` : `${mm.toFixed(0)} mm`;
}

/**
 * A day's wind: "12-18 kn", the speed to the gust; "12 kn" without a gust or when the gust isn't
 * above the speed. `speed` and `gust` are the formatted numbers ("" when unknown), `unit` the
 * unit's label ("" for none: "12-18"). "" without a speed.
 */
export function forecastWind(speed: string, gust: string, unit: string): string {
  if (!speed) return '';
  const s = gust && Number(gust) > Number(speed) ? `${speed}-${gust}` : speed;
  return unit ? `${s} ${unit}` : s;
}

/**
 * Where a day's wind arrow points, in degrees clockwise from up (north): the way the wind blows,
 * downwind of `dir`, the direction it comes from in radians. null when not a finite number.
 */
export function forecastArrowDegrees(dir: unknown): number | null {
  if (typeof dir !== 'number' || !Number.isFinite(dir)) return null;
  const d = ((((dir * 180) / Math.PI + 180) % 360) + 360) % 360;
  return Math.round(d * 10) / 10;
}

/** How a forecast tile is laid out. */
export interface ForecastFit {
  /** Days shown. */
  count: number;
  /** Days in rows (the tile is taller than wide), else in columns. */
  vertical: boolean;
  /** Whether the third line (wind or rain) is shown. */
  third: boolean;
  /** The icon's side in px, 0 for none. */
  icon: number;
}

/**
 * The layout of a forecast tile's content box (ADR-0055): `width` x `height` px, a caption
 * `header` px tall (0 without), text lines `line` px, `days` asked for, `third` whether a third
 * line is wanted (show is not "none").
 */
export function forecastFit(
  width: number,
  height: number,
  line: number,
  header: number,
  days: number,
  third: boolean,
): ForecastFit {
  const f = FORECAST_FIT;
  const avail = Math.max(0, height - header);
  if (height > width) {
    const count = Math.max(1, Math.min(days, Math.floor(avail / f.minRow)));
    const row = Math.floor(avail / count);
    let icon = Math.min(row - 4, Math.floor(width / 4));
    if (icon < f.minIcon) icon = 0;
    return { count, vertical: true, third: third && width >= f.rowThirdWidth, icon };
  }
  const count = Math.max(1, Math.min(days, Math.floor(width / f.minColumn)));
  const column = Math.floor(width / count);
  const widest = Math.floor((column * f.iconPercent) / 100);
  let icon = Math.min(widest, avail - 3 * line);
  let shown = third;
  if (!third || icon < f.minIcon) {
    shown = false;
    icon = Math.min(widest, avail - 2 * line);
  }
  if (icon < f.minIcon) icon = 0;
  return { count, vertical: false, third: shown, icon };
}

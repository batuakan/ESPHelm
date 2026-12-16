// The forecast for the editor's previews (ADR-0055): forecast tiles draw what the server's
// Weather API has for the vessel's position, through the plugin (GET /plugins/esphelm/api/forecast),
// as displays are sent it. Without one (no provider, no position, an error) they draw an example
// week, so the tile still looks as it will.
import { createContext, useContext, useEffect, useState } from 'react';
import {
  FORECAST_MAX_DAYS,
  type Forecast,
  type ForecastDay,
  type WeatherIconName,
} from '@esphelm/schema';
import type { Api } from './api';

/** How long an answer (or "none") is shown before it is asked again. */
export const FORECAST_TTL_MS = 10 * 60_000;

/** What the previews draw: the server's forecast, or the example; `real` says which. */
export interface PreviewForecast {
  forecast: Forecast;
  real: boolean;
}

const EXAMPLE: [WeatherIconName, string, number, number, number, number, number][] = [
  // icon, text, low °C, high °C, wind m/s, from °, rain mm
  ['partly_cloudy', 'Partly cloudy', 4, 9, 6, 225, 0],
  ['rainy', 'Light rain', 6, 10, 9, 200, 4.2],
  ['pouring', 'Heavy rain', 7, 11, 13, 180, 18],
  ['cloudy', 'Overcast', 5, 8, 7, 270, 0.4],
  ['sunny', 'Clear sky', 2, 8, 4, 315, 0],
  ['lightning_rainy', 'Rain and thunder', 6, 12, 11, 190, 9],
  ['fog', 'Fog', 3, 6, 2, 90, 0],
];

/** An example week from the local `today` (YYYY-MM-DD), dated as a provider dates it. */
export function exampleForecast(today: Date = new Date()): Forecast {
  const start = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const days: ForecastDay[] = EXAMPLE.slice(0, FORECAST_MAX_DAYS).map(
    ([icon, text, low, high, wind, from, rain], i) => ({
      date: new Date(start + i * 86400000).toISOString().slice(0, 10),
      icon,
      text,
      low: low + 273.15,
      high: high + 273.15,
      wind,
      gust: Math.round(wind * 1.5 * 10) / 10,
      dir: (from * Math.PI) / 180,
      rain: rain / 1000,
    }),
  );
  return { updated: today.toISOString(), days };
}

/**
 * The forecast for the previews while `wanted` (the layout has a forecast tile): asked when it
 * becomes wanted and again every FORECAST_TTL_MS; the example until (or unless) the server has one.
 */
export function useServerForecastStore(
  api: Pick<Api, 'forecast'> | undefined,
  wanted: boolean,
): PreviewForecast {
  const [state, setState] = useState<PreviewForecast>(() => ({
    forecast: exampleForecast(),
    real: false,
  }));
  useEffect(() => {
    if (!api || !wanted) return;
    let live = true;
    const ask = () => {
      api.forecast(FORECAST_MAX_DAYS).then(
        (body) => {
          if (!live) return;
          setState(
            body && body.days.length > 0
              ? { forecast: body, real: true }
              : { forecast: exampleForecast(), real: false },
          );
        },
        () => live && setState({ forecast: exampleForecast(), real: false }),
      );
    };
    ask();
    const timer = window.setInterval(ask, FORECAST_TTL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [api, wanted]);
  return state;
}

export const ServerForecastContext = createContext<PreviewForecast>({
  forecast: exampleForecast(),
  real: false,
});

/** The forecast a preview draws. */
export function useServerForecast(): PreviewForecast {
  return useContext(ServerForecastContext);
}

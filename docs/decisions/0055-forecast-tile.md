# ADR-0055: Forecast tile from the Weather API

Status: **Accepted** (2026-12-16)

## Context
- **What exists:** the `weather` tile (ADR-0054) shows the next hour and today from SignalK paths. The legacy weather screen also had five days, which no path carries.
- **Where several days come from:** SignalK's **Weather API** (`/signalk/v2/api/weather`, signalk-server 2.x).
  - `GET /forecasts/daily?lat&lon&count` returns a list of `WeatherData` from the default provider plugin. Each has a `date`, an English `description` ("Light rain", "Partly cloudy"), `outside.minTemperature` and `maxTemperature` (K), `outside.precipitationVolume` (m) and `wind.speedTrue`, `directionTrue` and `gust`.
  - There is no icon code.
  - Providers: signalk-virtual-weather-sensors (Apache-2.0; Open-Meteo or Met.no without a key, AccuWeather with one), signalk-meteoblue (needs a key). openmeteo-signalk publishes paths only and is not a provider.
- **What the display can carry:** a display only talks to its server through the plugin and with its own token, and it should not parse a provider's full answer (several KB per day with hourly fields on some providers).
- **Open question #3** asked whether the plugin should proxy non-SignalK data such as weather.

## Decision
- **A new `forecast` tile**, separate from `weather`, so both widgets stay simple. Settings:
  - `days` 1..7 (5);
  - `temperatureUnit` °C or °F;
  - `show`: the line under the temperatures, `wind` (an arrow the way the wind blows, then the speed to the gust, "12-18 kn"), `rain` (mm) or `none`;
  - `windUnit`.

  It follows no paths.
- **The plugin proxies the Weather API, as it does history (ADR-0049):**
  - Device route `GET /signalk/v1/api/esphelm/devices/:id/forecast?days=N`, with the display's own token.
  - Editor route `GET /plugins/esphelm/api/forecast?days=N`, answering 204 without a provider or a position.
  - Hello says `forecast: true` when a provider answers.
  - A plugin setting `weatherForecast` (on).
- **The plugin asks for the vessel's position** (`navigation.position`). It caches one provider answer per position (0.1°) for 30 minutes. A display gets a compact answer (`Forecast` in `packages/schema/src/forecast.ts`): per day the date, an icon name, the description and six SI values, about 150 bytes a day.
  - Days start at yesterday (UTC), one more than asked, at most 7: the display drops a day already past where it is, so one west of UTC still finds its today.
  - Errors: 409 without a position, 502 when the provider fails, 404 when turned off or without one.
- **The icon is picked by the plugin** from the description's words (`forecastIcon`). The order is what matters at sea: thunder, hail, sleet, snow, heavy rain, rain, fog, partly cloudy, cloudy, clear. It uses the 13 weather icons of ADR-0054, so the display needs no text matching.
- **The display:**
  - Asks after a hello says `forecast: true` while its layout has a forecast tile, for the most days any of its tiles shows. It asks again hourly, after 5 minutes when it failed, and not again after a 404 until the next hello.
  - Checks the answer (`forecast_parse.h`). Anything not of that shape is refused and the last answer kept.
  - Saves the last answer in flash (`Slot::FORECAST`, only when it changed), so a display that starts offline still shows it.
  - Draws an answer older than 12 hours muted. Without one the tile says "No forecast".
- **The tile's layout** (`forecastFit`, `FORECAST_FIT`):
  - Days sit in columns at least 56 px wide, or in rows at least 32 px tall when the tile is taller than wide. Days that don't fit are dropped from the end.
  - A column has the weekday, the icon (at most 60 % of its width), "high/low" and the third line. The third line goes before the icon would get under 20 px.
  - Rows show the third line from 220 px wide. A row gives the weekday and "high/low" their width first; the icon gets what is left, and none under 20 px.
  - The wind arrow points downwind, as on weather maps (the screen's up is north). Where the wind doesn't fit a day, every day shown drops the unit ("12-18"), then the gust ("12"). This is drawing only, so `forecastFit` is unchanged.
  - The editor names the tile *Weather forecast*; its `type` stays `forecast`.
  - The weekday is "Today" when the display knows its date (the layout's time zone, as the clock's, ADR-0024).
- **Defined once:** text and layout in `forecast.ts`, mirrored in `esphelm_forecast.h`. `fixtures/forecast.cases.json` covers both, and the answers the TS validator and the firmware parser accept.
- **Colour displays only**, as the weather tile.

## Consequences
- **Open question #3 is answered for weather:** the plugin proxies SignalK's Weather API, and the display still only talks to its server. Nothing leaves the boat that the provider plugin doesn't already send.
- **Memory:** 4 LVGL objects per day (at most 28), an A8 mask per icon shown (side² bytes each, about 1 KB for a 32 px icon), the answer in RAM (`forecast::Data`, about 450 bytes) and in flash (the JSON, under 1.5 KB).
- **A provider plugin is needed.** Without one the tile says "No forecast", and the editor previews an example week and says why.
- **The e2e** uses a stand-in provider (`weatherSim` in `sk-harness.ts`) with fixed dates in 2030, so its screenshots show the same weekdays every day.
- **Older firmware** refuses a layout with a forecast tile (`UNKNOWN_TILE_TYPE`), and the plugin doesn't send one to a display that doesn't list `forecast` in `hello.widgets`.
- **Not covered:** hourly forecasts, weather warnings, a choice of provider per tile, a fixed position (the tile follows the vessel), black-and-white displays.

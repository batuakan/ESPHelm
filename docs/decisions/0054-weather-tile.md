# ADR-0054: Weather tile

Status: **Accepted** (2026-12-16)

## Context
- **Before:** the legacy weather screen showed a five-day forecast from HomeAssistant. The runtime had no weather, and where its data should come from was open question #2.
- **SignalK has weather two ways:**
  - **Paths.** A forecast plugin publishes deltas like any sensor. openmeteo-signalk (Open-Meteo, no API key) publishes:
    - the next hour under `environment.forecast.*`: temperature, wind speed, direction and gust, rain chance, pressure, and the condition as `weather` ("Clouds"), `weather.code` (WMO) and `weather.icon` ("04n", the OpenWeather convention);
    - today under `environment.forecast.today.*`: low and high, rain chance, gust, WMO code and description.

    The boat's own sensors publish `environment.outside.*` and the true wind.
  - **The Weather API** (`/signalk/v2/api/weather`, signalk-server 2.x): observations, point and daily forecasts and warnings, from a provider plugin. None is installed on most servers yet, and openmeteo-signalk doesn't register as one.
- **Hourly refresh.** A forecast changes once an hour, while the display marks a value stale after 15 s without an update.

## Decision
- **A `weather` tile fed from paths** the layout names. It shows:
  - an icon for the conditions;
  - the temperature, large;
  - under them a description, today's low and high, the wind ("18 kn SW, gust 24") and up to three more values (rain chance, pressure).

  It goes through the same subscriptions, stale handling and offline cache as any tile; the plugin is unchanged.
- **Every field is optional**, so a tile works with a forecast plugin, the boat's sensors, or both, and shows what it is given (a wind-only tile is fine).
- **The condition is read three ways**, so any provider's form works:
  - an OpenWeather icon id ("01d".."50n", the `n` picks the night icon);
  - a WMO code (an integer);
  - a group text ("Clear", "Clouds", "Rain", "Drizzle", "Thunderstorm", "Snow", "Mist", "Fog", "Haze").

  Anything else shows no icon.
- **13 icons** from Material Design Icons (Apache-2.0, as the engine's): sun, moon, partly cloudy by day and night, cloudy, fog, rain, pouring, snow, sleet, hail, lightning, thunderstorm.
  - They are flattened by `svgPath.ts` and generated into `esphelm_weather_shapes.h`.
  - The display fills one into an A8 mask at its size (`esphelm_icon_raster.h`), drawn in the theme's text colour: red at night, muted when stale.
- **The editor's preset for a forecast:**
  - When the server has `environment.forecast.temperature`, a new tile takes openmeteo-signalk's paths, with `staleAfter` 7200 s on each value: two refreshes may be missed before it greys out.
  - Text paths go stale after the tile's longest `staleAfter`.
  - Without a forecast, the tile starts from the boat's sensors.
- **Rows give way to the icon and temperature.**
  - They are dropped (the details from the last, then low and high, the description, the wind) while those two would get less than `WEATHER_FIT` (40 px and 40 % of the height).
  - A 1x1 tile on a small display keeps the icon and the temperature.
- **Text, rows and icon choice are defined once.** `weather.ts` holds them, `esphelm_weather.h` mirrors them, and `fixtures/weather.cases.json` proves the two agree.
- **Colour displays only** for now. The mono tile set doesn't list `weather`, and shows its placeholder for one.

## Consequences
- **Memory:**
  - 7 LVGL objects plus 2 per detail row (at most 13), and the shown icon's mask (side² bytes: at most 45 % of the tile's width squared, about 40 KB on a full 480×480 tile, 4 KB on a 1x1 CYD tile);
  - no allocation per update.
  - The icons cost about 20 KB of flash (2,513 points as floats).
- **Open question #2 is settled for the display:** weather comes from SignalK paths, whatever publishes them, and HomeAssistant is not needed.
- **Older firmware** refuses a layout with a weather tile (`UNKNOWN_TILE_TYPE`), and the plugin doesn't send one to a display that doesn't list `weather` in `hello.widgets`.
- **Not covered:**
  - a multi-day or hourly forecast strip, which would come from the Weather API through the plugin (a possible later step, like history, ADR-0049);
  - weather warnings;
  - black-and-white displays.

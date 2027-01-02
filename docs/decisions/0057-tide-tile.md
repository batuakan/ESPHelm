# ADR-0057: Tide tile from signalk-tides

Status: **Accepted** (2026-12-18)

## Context
- **What people want to see:** the tide as a curve, where it is now on that curve, and when the next high and low water come.
- **Where the tide comes from:** the **signalk-tides** plugin (Apache-2.0) predicts tides offline from harmonic constituents, for the station nearest the vessel or one picked in its settings. It gives its data in two ways:
  - **Paths:** `environment.tide.heightHigh`, `timeHigh`, `heightLow`, `timeLow` and `heightNow`. These carry only the next high and the next low, not enough for a curve.
  - **The Tides API** at `/signalk/v2/api/tides`:
    - `GET /stations/vessel/default/timeline?start&end` gives the predicted level every few minutes (`{station, datum, timeline:[{time, level}]}`).
    - `…/extremes` gives the highs and lows (`{extremes:[{time, level, high, low}]}`).
    - `vessel/default` redirects (303) to the station the plugin picks.
    - It answers 503 without a vessel position and 404 without a station within 100 km.
- **What the display can carry:** a display talks only to its server, through this plugin and with its own token (ADR-0003). A day of the timeline at signalk-tides' resolution is too much to parse on a C3.
- **The pattern exists:** the forecast tile (ADR-0055) has the plugin ask a SignalK API for the display, send it a compact answer, and the display keep it in flash.

## Decision
- **A new `tide` tile.** Settings: `label` (the editor starts with "Tide"; none without it), `unit` `m` or `ft` (default m), and `hour12`. It follows no paths.
- **The plugin proxies the Tides API:**

  | Route | Who | Answer |
  |---|---|---|
  | `GET /signalk/v1/api/esphelm/devices/:id/tide` | the display, with its own token | `Tide`; 409 `NO_POSITION`, 404 `NO_STATION`, 502 `TIDE_FAILED`, 404 `NO_TIDES` when off or missing |
  | `GET /plugins/esphelm/api/tide` | the editor's previews | `Tide`, or 204 without one |

  - Hello says `tide: true` when the Tides API answers.
  - A plugin setting `tides` (on by default).
- **The answer is compact** (`Tide` in `packages/schema/src/tide.ts`):
  - `station` (ASCII, at most 24 characters) and `datum`;
  - `start` and `step` (900 s), and the `levels` in metres rounded to the millimetre, on a regular grid from 12 h back to 48 h ahead (241 levels, about 1.6 KB of JSON);
  - the highs and lows in that time (at most 16).

  A regular grid keeps the display's maths to one division. 48 hours ahead keep the curve going for about 30 hours on a display that loses its server.
- **The plugin resamples signalk-tides' timeline** onto the grid (linear), keeps the longest run it covers and the extremes inside it. It caches one answer for 30 minutes.
- **The plugin's "now":** `navigation.datetime` when it was updated in the last 5 minutes, else the server's clock. The display's clock follows the same path (ADR-0024), so a server without a real-time clock still sends the window the display draws, and the e2e can fix the date.
- **The display:**
  - Asks after a hello with `tide: true` while its layout has a tide tile, after a new layout, every 6 hours, and 10 minutes after a failure.
  - After a 404 `NO_STATION` it asks again in 6 hours; after any other 404 it stops asking until the next hello.
  - After a 404 `NO_STATION` the last answer is for a station the boat has left: the tiles draw it stale at once (as an answer older than 36 hours) with "No station near" in the caption, until an answer comes again. The answer in flash is saved again tagged `tide-no-station`, so it is stale after a restart too.
  - Checks the answer (`tide_parse.h`) and refuses it whole on anything outside the shape. The last answer is kept.
  - Saves the last answer in flash (`Slot::TIDE`), only when it changed.
  - Draws an answer older than 36 hours muted.
  - Says "No clock" without a time, and "No tide" when no answer covers now.
- **The tile** (`tideFit`, `TIDE_FIT`):
  - A caption with the station the answer is for ("Euro Platform"), else the label, and on the right the height now and a triangle pointing up while it rises, down while it falls.
  - The curve from 6 hours back to 18 hours ahead (`TIDE_WINDOW`), scaled to what it shows with a tenth of the span (at least 5 cm) above and below.
  - **Colour:** the water under the curve in the accent colour, dimmer behind now; the curve muted behind now, accent ahead; a dashed line and a dot at now.
  - **Black and white:** no fill; the past dashed and the future solid; an answer older than 36 hours dashed throughout.
  - **Highs and lows:** their times above the highs and under the lows, when the curve is at least 90 px tall and the tile 160 px wide.
  - **The next high and low under the curve,** sooner first: "High 14:32 2.1 m", or "H 14:32" under 150 px. They share one row from 300 px wide, else take two.
  - **Small tiles:** under a 40 px curve, the text alone.
  - Times are in the layout's time zone, as the clock's.
- **Defined once:** text, maths and layout in `tide.ts`, mirrored in `esphelm_tide.h`. `fixtures/tide.cases.json` covers both, and the answers the TS validator and the firmware parser accept or refuse.
- **Colour and black-and-white displays** (`widget_tide.cpp`, `mono_tide.cpp`).

## Consequences
- **signalk-tides is needed,** with the vessel's position and a station within 100 km. Without it the tile says "No tide", and the editor previews an example tide and says why.
- **Memory:** about 1.3 KB for the answer in RAM (`tide::Data`, fixed arrays), a 2.4 KB plot buffer shared by all tide tiles, 7 LVGL objects per tile, and the JSON in flash (under 6 KB, `TIDE_MAX_BODY`). Redraws happen once a minute or when the answer changes.
- **The e2e** uses a stand-in for signalk-tides (`tideSim` in `sk-harness.ts`, a fixed cosine tide at "Test Harbour") and a fixed date in 2030, so its screenshots are the same every day. `ESPHELM_TEST_CLOCK=frozen@<ISO time>` sets and stops the SDL build's clock for the offline renders.
- **Older firmware** refuses a layout with a tide tile (`UNKNOWN_TILE_TYPE`), and the editor warns about it on a display that doesn't list `tide` in `hello.widgets`.
- **The station in the caption** (added after 0.9.0) replaces the tile's label whenever the answer names one, so a label set in the editor shows only while there's no answer. The editor's preview does the same with the server's tide; its example tide has no station, so it shows the label.
- **Not covered:** tidal currents (signalk-tides has none), a station picked per tile (signalk-tides' setting picks it for the vessel), a tap that opens more days.
